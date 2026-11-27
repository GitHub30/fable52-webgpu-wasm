// Shared platform layer: loads an engine .wasm and draws its instance buffer
// with WebGPU. Every engine is driven through the exact same code path, so
// the only thing that differs between languages is the wasm module itself.
// No libraries.

export const ENGINES = [
  { id: 'rust', name: 'Rust', note: 'no_std・クレートなし (rustc -O3)' },
  { id: 'c', name: 'C', note: 'libc なし (clang -O3)' },
  { id: 'cpp', name: 'C++', note: '標準ライブラリなし (clang++ -O3)' },
  { id: 'asm', name: 'アセンブリ (WAT)', note: '手書き WebAssembly テキスト' },
  { id: 'machine', name: '機械語 (hex)', note: '.wasm バイナリを 16 進で手書き' },
  { id: 'gen', name: '.wasm 直接生成', note: '自作ジェネレータがバイト列を出力' },
];

export const MAX_ENTITIES = 200000;
const INSTANCE_BYTES = 64;
const UNIFORM_BYTES = 80;

export async function loadEngine(id) {
  const res = await fetch(new URL(`wasm/${id}.wasm`, import.meta.url));
  const bytes = await res.arrayBuffer();
  const t0 = performance.now();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  return { id, x: instance.exports, size: bytes.byteLength, instantiateMs: performance.now() - t0 };
}

const SHADER = /* wgsl */ `
struct Uniforms { viewProj: mat4x4f, eye: vec4f };
@group(0) @binding(0) var<uniform> u: Uniforms;

struct VSOut {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) color: vec3f,
};

// Instance = 3 columns of rotation*scale (color packed into .w) + translation.
@vertex fn vs(@location(0) p: vec3f,
              @location(1) c0: vec4f, @location(2) c1: vec4f,
              @location(3) c2: vec4f, @location(4) c3: vec4f) -> VSOut {
  let world = c0.xyz * p.x + c1.xyz * p.y + c2.xyz * p.z + c3.xyz;
  var o: VSOut;
  o.pos = u.viewProj * vec4f(world, 1.0);
  o.world = world;
  o.color = vec3f(c0.w, c1.w, c2.w);
  return o;
}

const FOG = vec3f(0.035, 0.045, 0.075);

@fragment fn fs(i: VSOut) -> @location(0) vec4f {
  // flat shading: face normal from screen-space derivatives
  var n = normalize(cross(dpdx(i.world), dpdy(i.world)));
  let toEye = u.eye.xyz - i.world;
  let dist = length(toEye);
  if (dot(n, toEye) < 0.0) { n = -n; }
  let light = normalize(vec3f(0.45, 0.8, -0.35));
  let diffuse = max(dot(n, light), 0.0);
  let lit = i.color * (0.28 + 0.72 * diffuse) + vec3f(0.12) * pow(max(dot(n, normalize(light + toEye / dist)), 0.0), 24.0);
  let fog = 1.0 - exp(-dist * 0.016);
  return vec4f(mix(lit, FOG, fog), 1.0);
}`;

// `offscreen: true` renders into a texture instead of the canvas swap chain
// (used by the headless benchmark tool, where there is no display surface).
export async function createRenderer(canvas, { offscreen = false } = {}) {
  if (!navigator.gpu) throw new Error('このブラウザは WebGPU に対応していません');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('WebGPU アダプタを取得できません');
  const device = await adapter.requestDevice();
  const format = offscreen ? 'rgba8unorm' : navigator.gpu.getPreferredCanvasFormat();
  const context = offscreen ? null : canvas.getContext('webgpu');
  context?.configure({ device, format, alphaMode: 'opaque' });

  const module = device.createShaderModule({ code: SHADER });
  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: {
      module, entryPoint: 'vs',
      buffers: [
        { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
        {
          arrayStride: INSTANCE_BYTES, stepMode: 'instance',
          attributes: [0, 1, 2, 3].map((c) => ({ shaderLocation: 1 + c, offset: 16 * c, format: 'float32x4' })),
        },
      ],
    },
    fragment: { module, entryPoint: 'fs', targets: [{ format }] },
    // world is x-right / y-up / z-forward (left handed), so outward faces are clockwise
    primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'cw' },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
  });

  const uniformBuffer = device.createBuffer({ size: UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const instanceBuffer = device.createBuffer({ size: MAX_ENTITIES * INSTANCE_BYTES, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  const vertexBuffer = device.createBuffer({ size: 96, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  const indexBuffer = device.createBuffer({ size: 72, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
  });

  // (re)creates a canvas-sized texture on demand
  const sized = (format, usage) => {
    let texture = null;
    return () => {
      if (!texture || texture.width !== canvas.width || texture.height !== canvas.height) {
        texture?.destroy();
        texture = device.createTexture({ size: [canvas.width, canvas.height], format, usage });
      }
      return texture;
    };
  };
  const depth = sized('depth24plus', GPUTextureUsage.RENDER_ATTACHMENT);
  const target = sized(format, GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC);

  return {
    device,
    adapterInfo: adapter.info ?? {},
    isFallbackAdapter: adapter.info?.isFallbackAdapter ?? adapter.isFallbackAdapter ?? null,
    // Offscreen mode only: RGBA8 pixels of the last frame.
    async readPixels() {
      const { width, height } = canvas;
      const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
      const buffer = device.createBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const encoder = device.createCommandEncoder();
      encoder.copyTextureToBuffer({ texture: target() }, { buffer, bytesPerRow }, [width, height]);
      device.queue.submit([encoder.finish()]);
      await buffer.mapAsync(GPUMapMode.READ);
      const src = new Uint8Array(buffer.getMappedRange());
      const pixels = new Uint8ClampedArray(width * height * 4);
      for (let y = 0; y < height; y++) pixels.set(src.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), y * width * 4);
      buffer.destroy();
      return new ImageData(pixels, width, height);
    },
    // The cube mesh lives inside the engine's memory; upload it once per engine.
    useEngine(engine) {
      const { x } = engine;
      device.queue.writeBuffer(vertexBuffer, 0, x.memory.buffer, x.mesh_ptr(), 96);
      device.queue.writeBuffer(indexBuffer, 0, x.memory.buffer, x.index_ptr(), 72);
    },
    // Culls + builds instances inside wasm, uploads them, issues one draw call.
    frame(engine) {
      const { x } = engine;
      const visible = x.render(canvas.width / canvas.height);
      const buffer = x.memory.buffer;
      device.queue.writeBuffer(uniformBuffer, 0, buffer, x.uni_ptr(), UNIFORM_BYTES);
      if (visible) device.queue.writeBuffer(instanceBuffer, 0, buffer, x.inst_ptr(), visible * INSTANCE_BYTES);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [{
          view: (offscreen ? target() : context.getCurrentTexture()).createView(),
          clearValue: { r: 0.035, g: 0.045, b: 0.075, a: 1 }, loadOp: 'clear', storeOp: 'store',
        }],
        depthStencilAttachment: { view: depth().createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.setVertexBuffer(0, vertexBuffer);
      pass.setVertexBuffer(1, instanceBuffer);
      pass.setIndexBuffer(indexBuffer, 'uint16');
      if (visible) pass.drawIndexed(36, visible);
      pass.end();
      device.queue.submit([encoder.finish()]);
      return visible;
    },
  };
}
