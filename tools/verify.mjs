// Cross-checks that every engine produces bit-identical output for the same
// scripted play session. Usage: node tools/verify.mjs
import { readFileSync } from 'node:fs';
import { ENGINES, wasmPath } from './engines.mjs';
import { scriptedInput } from '../docs/bench.js';

function fnv(h, bytes) {
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 16777619);
  return h >>> 0;
}

export function runSession(bytes, n = 20000, frames = 900) {
  const x = new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports;
  x.init(n, 12345);
  let h = 2166136261, visible = 0;
  for (let f = 0; f < frames; f++) {
    x.update(scriptedInput(f) | (f % 200 > 180 ? 2 : 0));   // also exercise "back"
    visible = x.render(1.5 + (f % 7) * 0.05);
    if (f % 10 === 9) {
      const m = new Uint8Array(x.memory.buffer);
      h = fnv(h, m.subarray(x.uni_ptr(), x.uni_ptr() + 80));
      h = fnv(h, m.subarray(x.inst_ptr(), x.inst_ptr() + visible * 64));
    }
  }
  const m = new Uint8Array(x.memory.buffer);
  h = fnv(h, m.subarray(x.mesh_ptr(), x.mesh_ptr() + 96));
  h = fnv(h, m.subarray(x.index_ptr(), x.index_ptr() + 72));
  return { hash: h.toString(16).padStart(8, '0'), visible, score: x.score() };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let ref = null, ok = true;
  for (const e of ENGINES) {
    const bytes = readFileSync(wasmPath(e.id));
    const r = runSession(bytes);
    ref ??= r;
    const same = r.hash === ref.hash && r.visible === ref.visible && r.score === ref.score;
    ok &&= same;
    console.log(`${same ? 'OK ' : 'BAD'} ${e.id.padEnd(8)} hash=${r.hash} visible=${r.visible} score=${r.score} size=${bytes.length}B`);
  }
  if (!ok) { console.error('MISMATCH'); process.exit(1); }
  console.log('all engines bit-identical');
}
