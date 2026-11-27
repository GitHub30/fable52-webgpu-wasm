// CPU benchmark of all engines under Node (V8), no GPU involved.
//   node tools/bench-node.mjs [entities] [--json out.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { ENGINES, wasmPath } from './engines.mjs';
import { cpuBench, checksum } from '../docs/bench.js';

const n = +(process.argv[2] ?? 200000);
const jsonAt = process.argv.indexOf('--json');
const engines = ENGINES.map((e) => {
  const bytes = readFileSync(wasmPath(e.id));
  return { ...e, size: bytes.length, x: new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports };
});
const rows = (await cpuBench(engines, { n, frames: 120, rounds: 15 })).map((r, k) => ({
  ...r, name: engines[k].name, size: engines[k].size, checksum: checksum(engines[k].x, n),
}));
const fastest = Math.min(...rows.map((r) => r.total));
console.log(`entities=${n}  node ${process.version}  (ms per frame, median of 15 rounds x 120 frames)`);
console.table(rows.map((r) => ({
  engine: r.name, update: +r.update.toFixed(3), render: +r.render.toFixed(3), total: +r.total.toFixed(3),
  best: +r.best.toFixed(3), relative: +(r.total / fastest).toFixed(2), 'wasm bytes': r.size, checksum: r.checksum,
})));
if (jsonAt > 0) writeFileSync(process.argv[jsonAt + 1], JSON.stringify({ n, runtime: `node ${process.version}`, rows }, null, 2));
