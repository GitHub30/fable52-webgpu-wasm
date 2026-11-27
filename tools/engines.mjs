import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
export const wasmPath = (id) => `${root}docs/wasm/${id}.wasm`;
export const ENGINES = [
  { id: 'rust', name: 'Rust' },
  { id: 'c', name: 'C' },
  { id: 'cpp', name: 'C++' },
  { id: 'asm', name: 'Assembly (WAT)' },
  { id: 'machine', name: 'Machine code (hex)' },
  { id: 'gen', name: 'Generated .wasm' },
].filter((e) => existsSync(wasmPath(e.id)));
