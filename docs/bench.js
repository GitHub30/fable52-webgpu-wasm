// Benchmark shared by the browser page and tools/bench-node.mjs.
// No libraries.

// Deterministic scripted play session (same as tools/verify.mjs).
// Flies in wide arcs (alternating turn direction, bobbing up and down), so the
// camera stays inside the arena and sweeps across the whole swarm.
export const scriptedInput = (f) =>
  1 | (f % 600 < 400 ? 4 : 8) | (f % 240 < 60 ? 16 : f % 240 < 120 ? 32 : 0);

const ASPECT = 16 / 9;
const median = (a) => { const s = [...a].sort((p, q) => p - q); return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2; };

function fnv(h, bytes) {
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 16777619);
  return h >>> 0;
}

// Hash of what the engine would hand to the GPU after a fixed session;
// identical across engines if and only if they computed the same thing.
export function checksum(x, n) {
  x.init(n, 12345);
  let visible = 0;
  for (let f = 0; f < 60; f++) { x.update(scriptedInput(f)); visible = x.render(ASPECT); }
  const m = new Uint8Array(x.memory.buffer);
  let h = fnv(2166136261, m.subarray(x.uni_ptr(), x.uni_ptr() + 80));
  h = fnv(h, m.subarray(x.inst_ptr(), x.inst_ptr() + visible * 64));
  return h.toString(16).padStart(8, '0');
}

// CPU benchmark: times update() and render() separately in batches of
// `frames` calls (timer resolution in browsers is coarse), interleaving the
// engines across `rounds` so that thermal / scheduling drift hits them evenly.
// Returns per-engine median and best ms per frame.
export async function cpuBench(engines, { n, frames = 120, rounds = 7, now = () => performance.now(), onProgress = async () => {} }) {
  const samples = engines.map(() => ({ update: [], render: [] }));
  const visible = engines.map(() => 0);
  for (let round = -1; round < rounds; round++) {       // round -1 is warm-up (JIT tier-up)
    for (let e = 0; e < engines.length; e++) {
      const x = engines[e].x;
      x.init(n, 12345);
      let t0 = now();
      for (let f = 0; f < frames; f++) x.update(scriptedInput(f));
      let t1 = now();
      let vis = 0;
      for (let f = 0; f < frames; f++) vis += x.render(ASPECT);
      let t2 = now();
      if (round >= 0) {
        samples[e].update.push((t1 - t0) / frames);
        samples[e].render.push((t2 - t1) / frames);
        visible[e] = vis / frames;
      }
      await onProgress((round + 1) * engines.length + e + 1, (rounds + 1) * engines.length);
    }
  }
  return engines.map((engine, e) => {
    const { update, render } = samples[e];
    const total = update.map((u, k) => u + render[k]);
    return {
      id: engine.id,
      update: median(update), render: median(render), total: median(total),
      best: Math.min(...total),
      visible: visible[e],
    };
  });
}

// Full pipeline benchmark: update + cull/instance build + buffer upload +
// draw, waiting for the GPU to finish every frame (not vsync limited).
export async function pipelineBench(engine, renderer, { n, frames = 90 }) {
  const { x } = engine;
  renderer.useEngine(engine);
  x.init(n, 12345);
  const run = async (count) => {
    let cpu = 0;
    const t0 = performance.now();
    for (let f = 0; f < count; f++) {
      const c0 = performance.now();
      x.update(scriptedInput(f));
      renderer.frame(engine);
      cpu += performance.now() - c0;
      await renderer.device.queue.onSubmittedWorkDone();
    }
    return { wall: (performance.now() - t0) / count, cpu: cpu / count };
  };
  await run(10);
  const r = await run(frames);
  return { id: engine.id, frameMs: r.wall, cpuMs: r.cpu, fps: 1000 / r.wall };
}
