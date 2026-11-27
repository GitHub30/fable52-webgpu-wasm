import { ENGINES, loadEngine, createRenderer } from './host.js';
import { cpuBench, pipelineBench, checksum, scriptedInput } from './bench.js';

const $ = (id) => document.getElementById(id);
const canvas = $('canvas');
const fmt = (v, d = 3) => v.toFixed(d);

const engines = await Promise.all(ENGINES.map(async (meta) => ({ ...meta, ...(await loadEngine(meta.id)) })));

let renderer = null;
try {
  renderer = await createRenderer(canvas, { offscreen: new URLSearchParams(location.search).has('offscreen') });
  renderer.device.lost.then((info) => {
    renderer = null;
    $('msg').style.display = 'flex';
    $('msg').textContent = `GPU デバイスが失われました (${info.message})。ページを再読み込みしてください。`;
  });
  const info = renderer.adapterInfo;
  $('adapter').textContent = `GPU: ${[info.vendor, info.architecture, info.description].filter(Boolean).join(' ') || '不明'}`;
} catch (err) {
  $('msg').style.display = 'flex';
  $('msg').textContent = `${err.message}。描画はできませんが、下の CPU ベンチマークは実行できます。`;
  $('help').hidden = true;
}

// ------------------------------------------------------------------- game
let current = engines[0];
let count = +$('count').value;
let input = 0;
let autopilot = true;      // demo flight until the first key / touch
let frameNo = 0;
let paused = false;

function start(engine) {
  current = engine;
  engine.x.init(count, (Math.random() * 2 ** 32) >>> 0);
  renderer?.useEngine(engine);
  for (const b of $('engines').children) b.setAttribute('aria-pressed', b.dataset.id === engine.id);
}

for (const engine of engines) {
  const b = document.createElement('button');
  b.className = 'engine';
  b.dataset.id = engine.id;
  b.innerHTML = `${engine.name}<small>${engine.note}・${engine.size.toLocaleString()} B</small>`;
  b.onclick = () => start(engine);
  $('engines').append(b);
}
$('count').onchange = () => { count = +$('count').value; start(current); };

const KEYS = {
  KeyW: 1, ArrowUp: 1, KeyS: 2, ArrowDown: 2,
  KeyD: 4, ArrowRight: 4, KeyA: 8, ArrowLeft: 8,
  Space: 16, KeyE: 16, ShiftLeft: 32, ShiftRight: 32, KeyQ: 32,
};
addEventListener('keydown', (e) => {
  const bit = KEYS[e.code];
  if (!bit || e.target.tagName === 'SELECT') return;
  input |= bit; autopilot = false; e.preventDefault();
});
addEventListener('keyup', (e) => { input &= ~(KEYS[e.code] ?? 0); });
addEventListener('blur', () => { input = 0; });
for (const b of document.querySelectorAll('#pad button')) {
  const bit = +b.dataset.bit;
  b.onpointerdown = (e) => { input |= bit; autopilot = false; b.setPointerCapture(e.pointerId); };
  b.onpointerup = b.onpointercancel = () => { input &= ~bit; };
}

function resize() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
}

const STEP = 1000 / 60;
let last = performance.now(), acc = 0;
let fps = 0, simMs = 0, drawMs = 0, hudAt = 0;

function tick(now) {
  requestAnimationFrame(tick);
  if (paused) { last = now; return; }
  resize();
  const dt = Math.min(now - last, 100);
  last = now;
  acc += dt;
  const t0 = performance.now();
  let steps = 0;
  while (acc >= STEP && steps < 4) {            // fixed 60 Hz simulation
    current.x.update(autopilot ? scriptedInput(frameNo) : input);
    acc -= STEP; steps++; frameNo++;
  }
  if (steps === 4) acc = 0;
  const t1 = performance.now();
  const visible = renderer ? renderer.frame(current) : 0;
  const t2 = performance.now();
  fps += (1000 / Math.max(dt, 0.001) - fps) * 0.05;
  if (steps) simMs += ((t1 - t0) / steps - simMs) * 0.05;
  drawMs += (t2 - t1 - drawMs) * 0.05;
  if (now - hudAt > 200) {
    hudAt = now;
    $('hud').textContent =
      `${current.name}\n` +
      `${fps.toFixed(0)} fps\n` +
      `update ${fmt(simMs)} ms/step\n` +
      `cull+draw ${fmt(drawMs)} ms\n` +
      `visible ${visible.toLocaleString()} / ${count.toLocaleString()}\n` +
      `score ${current.x.score()}` + (autopilot ? '\n(デモ飛行中 — キーを押すと操作開始)' : '');
  }
}
start(current);
requestAnimationFrame(tick);
window.__game = { get renderer() { return renderer; }, engines, start };   // for tools/

// -------------------------------------------------------------- benchmark
const SAVE_URL = 'https://fable52-webgpu-wasm-bench.6u.workers.dev/api/runs';
const params = new URLSearchParams(location.search);

const APP_VERSION = '1.1.0';
const API = SAVE_URL.replace(/\/runs$/, '');

// Unmasked WebGL renderer string: usually the most readable GPU name.
function webglInfo() {
  try {
    const gl = document.createElement('canvas').getContext('webgl2') ?? document.createElement('canvas').getContext('webgl');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    const info = {
      webglRenderer: gl?.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? null,
      webglVendor: gl?.getParameter(ext ? ext.UNMASKED_VENDOR_WEBGL : gl.VENDOR) ?? null,
    };
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return info;
  } catch { return {}; }
}

// () -> v128 { i32.const 0; i8x16.splat; i8x16.popcnt }: validates only with SIMD128
const wasmSimd = () => WebAssembly.validate(new Uint8Array(
  [0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));

// Device description stored with each run. The user-agent string itself is
// taken from the request header by the server.
async function describeDevice(fs) {
  const d = {
    pageUrl: location.origin + location.pathname,
    cores: navigator.hardwareConcurrency ?? null,
    memoryGb: navigator.deviceMemory ?? null,
    maxTouchPoints: navigator.maxTouchPoints ?? null,
    screenWidth: screen.width, screenHeight: screen.height,
    viewportWidth: canvas.width, viewportHeight: canvas.height,
    dpr: devicePixelRatio,
    orientation: screen.orientation?.type ?? (innerWidth >= innerHeight ? 'landscape' : 'portrait'),
    fullscreen: fs.fullscreen, orientationLocked: fs.orientationLocked,
    offscreen: params.has('offscreen'),
    wasmSimd: wasmSimd(),
    language: navigator.language,
    languages: navigator.languages?.slice(0, 5),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? null,
    webgpu: !!navigator.gpu,
    ...webglInfo(),
  };
  const info = renderer?.adapterInfo;
  if (info) {
    Object.assign(d, {
      gpuVendor: info.vendor, gpuArchitecture: info.architecture, gpuDevice: info.device, gpuDescription: info.description,
      gpuFallback: renderer.isFallbackAdapter,
    });
  }
  const uad = navigator.userAgentData;           // UA client hints (Chromium): model, OS version, CPU
  if (uad) {
    d.mobile = uad.mobile;
    d.platform = uad.platform;
    try {
      const h = await uad.getHighEntropyValues(['model', 'platformVersion', 'architecture', 'bitness', 'fullVersionList']);
      d.model = h.model;
      d.platformVersion = h.platformVersion;
      d.architecture = [h.architecture, h.bitness].filter(Boolean).join('-');
      d.brands = h.fullVersionList;
      const brand = (h.fullVersionList ?? []).filter((b) => !/not.?a.?brand/i.test(b.brand)).pop();
      if (brand) d.browser = `${brand.brand} ${brand.version}`;
    } catch { /* hints denied: the user-agent string is still stored */ }
  } else {
    d.platform = navigator.platform;
  }
  return d;
}

// Benchmarks run in landscape fullscreen where the browser allows it, so
// that every device renders a comparable, uncluttered viewport.
// Must be called synchronously from the click handler (user gesture).
function enterFullscreen() {
  const stage = $('stage');
  const request = stage.requestFullscreen ?? stage.webkitRequestFullscreen;
  if (!request || params.has('nofullscreen')) return Promise.resolve({ fullscreen: false, orientationLocked: false });
  return Promise.resolve(request.call(stage)).then(async () => {
    const orientationLocked = await (screen.orientation?.lock?.('landscape').then(() => true, () => false) ?? false);
    await new Promise((r) => setTimeout(r, 400));          // let the transition settle
    return { fullscreen: !!(document.fullscreenElement ?? document.webkitFullscreenElement), orientationLocked };
  }, () => ({ fullscreen: false, orientationLocked: false }));
}

async function exitFullscreen() {
  try { screen.orientation?.unlock?.(); } catch { /* not locked */ }
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
  else if (document.webkitFullscreenElement) document.webkitExitFullscreen();
}

// ---- recent runs from all devices
const cell = (text, cls) => { const td = document.createElement('td'); td.textContent = text; if (cls) td.className = cls; return td; };
const gpuLabel = (run) => {
  const raw = run.webgl_renderer || run.gpu_description || [run.gpu_vendor, run.gpu_architecture].filter(Boolean).join(' ') || '-';
  const short = raw.replace(/^ANGLE \(([^,]+), /, '').replace(/ \(0x[0-9a-f]+\).*$/i, '').replace(/, (Direct3D|OpenGL|Vulkan|Metal).*$/, '').replace(/\)$/, '');
  return (/swiftshader/i.test(raw) ? 'SwiftShader (software)' : short || raw).slice(0, 44);
};
const deviceLabel = (run) => [run.model, run.platform && `${run.platform}${run.platform_version ? ` ${run.platform_version.split('.')[0]}` : ''}`, run.browser?.replace(/\.\d+\.\d+\.\d+$/, '')]
  .filter(Boolean).join(' · ') || (run.user_agent ?? '-').slice(0, 44);

async function showRecent() {
  try {
    const { runs, totalRuns } = await (await fetch(`${API}/runs?limit=20`)).json();
    const table = document.createElement('table');
    const head = table.insertRow();
    for (const h of ['#', '日時', '端末', 'GPU', '数', ...engines.map((e) => e.name)]) {
      const th = document.createElement('th'); th.textContent = h; if (h === '端末' || h === 'GPU') th.className = 'l'; head.append(th);
    }
    for (const run of runs) {
      const tr = table.insertRow();
      const totals = engines.map((e) => run.results.find((r) => r.engine === e.id)?.total_ms ?? null);
      const fastest = Math.min(...totals.filter((t) => t !== null));
      tr.append(cell(run.id), cell(new Date(run.created_at).toLocaleString()), cell(deviceLabel(run), 'l'), cell(gpuLabel(run), 'l'),
        cell(run.entities.toLocaleString()), ...totals.map((t) => cell(t === null ? '-' : fmt(t, 2), t === fastest ? 'ok' : '')));
    }
    const wrap = document.createElement('div');
    wrap.className = 'tablewrap';
    wrap.append(table);
    $('recent').replaceChildren(wrap);
    $('recentTitle').textContent = `みんなの計測結果（全 ${totalRuns} 件中の直近 ${runs.length} 件、合計 ms/frame）`;
  } catch {
    $('recent').textContent = '取得できませんでした';
  }
}
showRecent();

async function saveRun(n, rows, fs) {
  if (params.has('nosave')) return '（保存はスキップ）';
  try {
    const body = {
      appVersion: APP_VERSION,
      n,
      device: await describeDevice(fs),
      rows: rows.map(({ id, update, render, total, best, visible, fps, cpuMs, size, checksum, instantiateMs }) =>
        ({ id, update, render, total, best, visible, fps, cpuMs, size, checksum, instantiateMs })),
    };
    const res = await fetch(SAVE_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const out = await res.json();
    if (!res.ok) throw new Error(out.error ?? res.status);
    window.__saved = out;
    showRecent();
    return `結果を保存しました (#${out.id})`;
  } catch (err) {
    window.__saved = { error: String(err) };
    return `結果の保存に失敗しました (${err.message})`;
  }
}
function showResults(n, rows) {
  const fastest = Math.min(...rows.map((r) => r.total));
  const slowest = Math.max(...rows.map((r) => r.total));
  const sums = new Set(rows.map((r) => r.checksum));
  const hasGpu = rows.some((r) => r.fps);
  const table = `
    <div class="tablewrap"><table>
      <tr><th>実装</th><th>update (ms)</th><th>render (ms)</th><th>合計 (ms/frame)</th><th>相対</th>
          ${hasGpu ? '<th>実描画 (fps)</th>' : ''}<th>.wasm (B)</th><th>検証</th></tr>
      ${rows.map((r) => `<tr class="${r.total === fastest ? 'fastest' : ''}">
        <td>${r.name}</td><td>${fmt(r.update)}</td><td>${fmt(r.render)}</td><td>${fmt(r.total)}</td>
        <td>${fmt(r.total / fastest, 2)}×</td>
        ${hasGpu ? `<td>${r.fps ? fmt(r.fps, 1) : '-'}</td>` : ''}
        <td>${r.size.toLocaleString()}</td>
        <td class="${sums.size === 1 ? 'ok' : 'ng'}">${r.checksum}</td></tr>`).join('')}
    </table></div>`;
  const bars = `
    <div class="bars">${rows.map((r) => `
      <span>${r.name}</span>
      <span class="bar"><i class="u" style="width:${(r.update / slowest) * 100}%"></i><i class="r" style="width:${(r.render / slowest) * 100}%"></i></span>
      <span>${fmt(r.total)} ms</span>`).join('')}
    </div>
    <div class="legend"><span><i style="background:var(--update)"></i>update</span><span><i style="background:var(--render)"></i>render</span>
      <span>エンティティ ${n.toLocaleString()} 個・1 フレームあたりの CPU 時間（中央値、短いほど速い）</span></div>`;
  $('results').innerHTML = bars + table +
    `<p class="${sums.size === 1 ? 'ok' : 'ng'}">${sums.size === 1 ? '✔ 全エンジンの出力がビット単位で一致しました' : '✘ エンジン間で出力が一致しません'}</p>`;
}

async function runBenchmark() {
  const entering = enterFullscreen();            // before any await: needs the click's user activation
  const n = +$('benchCount').value;
  const yieldUi = () => new Promise((r) => setTimeout(r, 0));
  paused = true;
  $('run').disabled = true;
  $('progress').hidden = false;
  const say = (text) => { $('status').textContent = text; $('hud').textContent = text; };
  let fs = { fullscreen: false, orientationLocked: false };
  try {
    fs = await entering;
    say('CPU 計測中…');
    const cpu = await cpuBench(engines, {
      n,
      onProgress: async (done, total) => { $('progress').value = (done / total) * 0.7; await yieldUi(); },
    });
    const rows = cpu.map((r, k) => ({ ...r, name: engines[k].name, size: engines[k].size, instantiateMs: engines[k].instantiateMs }));
    for (const [k, engine] of engines.entries()) {
      rows[k].checksum = checksum(engine.x, n);
      if (renderer) {
        say(`実描画計測中… ${engine.name}`);
        resize();
        Object.assign(rows[k], await pipelineBench(engine, renderer, { n }));
      }
      $('progress').value = 0.7 + ((k + 1) / engines.length) * 0.3;
      await yieldUi();
    }
    // describe the device while still in the fullscreen layout that was measured
    const saving = saveRun(n, rows, fs);
    await exitFullscreen();
    showResults(n, rows);
    $('status').textContent = '完了・保存中…';
    $('status').textContent = `完了・${await saving}`;
    window.__bench = { n, userAgent: navigator.userAgent, gpu: renderer ? [renderer.adapterInfo.vendor, renderer.adapterInfo.architecture, renderer.adapterInfo.description].filter(Boolean).join(' ') : null, rows };
  } catch (err) {
    $('status').textContent = `失敗: ${err.message}`;
    window.__bench = { error: String(err) };
  } finally {
    await exitFullscreen();
    $('progress').hidden = true;
    $('run').disabled = false;
    start(current);
    paused = false;
  }
}
$('run').onclick = runBenchmark;
if (params.has('autobench')) {
  const n = params.get('autobench');
  if ([...$('benchCount').options].some((o) => o.value === n)) $('benchCount').value = n;
  runBenchmark();
}
