// 3D game engine core — emitted directly as a .wasm binary by this program.
// No assembler, no compiler, no libraries: this file contains its own LEB128
// encoder, section writer and a small macro/expression layer that
// concatenates WebAssembly opcodes.
//
//   node engines/gen/gen.mjs out.wasm
//
// Same specification as engines/c/engine.c (bit-identical output), but the
// generator makes different code-shape choices than the hand-written
// versions, the kind that are tedious by hand and free when generating:
//   * everything is inlined (no calls at all, not even for the RNG)
//   * loops are bottom-tested (one branch per iteration)
//   * the three frustum tests are combined branch-free with i32.and
//   * entity fields are loaded once into locals
import { writeFileSync } from 'node:fs';

// ---------------------------------------------------------------- encoding
const uleb = (n) => { const o = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; o.push(b); } while (n); return o; };
const sleb = (n) => { const o = []; for (;;) { const b = n & 0x7f; n >>= 7; if ((n === 0 && !(b & 0x40)) || (n === -1 && b & 0x40)) { o.push(b); return o; } o.push(b | 0x80); } };
const str = (s) => [...uleb(s.length), ...[...s].map((c) => c.charCodeAt(0))];
const vec = (items) => [...uleb(items.length), ...items.flat(Infinity)];
const section = (id, content) => { const c = content.flat(Infinity); return [id, ...uleb(c.length), ...c]; };
const f32bytes = (v) => [...new Uint8Array(new Float32Array([v]).buffer)];

const I32 = 0x7f, F32 = 0x7d;

// ------------------------------------------------------------ instructions
// Every helper returns a (nested) array of bytes: operands first, then opcode.
const i = (v) => [0x41, sleb(v)];                 // i32.const
const f = (v) => [0x43, f32bytes(v)];             // f32.const
const op2 = (code) => (a, b) => [a, b, code];
const op1 = (code) => (a) => [a, code];
const add = op2(0x92), sub = op2(0x93), mul = op2(0x94), div = op2(0x95);
const fmin = op2(0x96), fmax = op2(0x97), copysign = op2(0x98);
const abs = op1(0x8b), neg = op1(0x8c);
const lt = op2(0x5d), gt = op2(0x5e), le = op2(0x5f), ne = op2(0x5c);
const iadd = op2(0x6a), isub = op2(0x6b), imul = op2(0x6c), iand = op2(0x71);
const shl = op2(0x74), shru = op2(0x76), ltu = op2(0x49), lts = op2(0x48);
const tofs = op1(0xb2), tofu = op1(0xb3);         // f32.convert_i32_s / _u
const select = (a, b, cond) => [a, b, cond, 0x1b];
const load = (ptr, off) => [ptr, 0x2a, 2, uleb(off)];           // f32.load align=4
const store = (ptr, off, val) => [ptr, val, 0x38, 2, uleb(off)]; // f32.store
const when = (cond, ...then) => [cond, 0x04, 0x40, then, 0x0b];  // if ... end
const sq = (x) => mul(x, x);   // macro: `x` is emitted twice, so it must be side-effect free

// ------------------------------------------------------------------ module
const globals = [];   // { type, init }
const global = (type, init) => {
  const idx = globals.push({ type, init }) - 1;
  return { get: [0x23, idx], set: (v) => [v, 0x24, idx] };
};

const funcs = [];     // { name, params, result, locals, body }
// Declares named locals; `body(v)` receives accessors for params and locals.
const func = (name, params, result, locals, body) => {
  const names = [...Object.keys(params), ...Object.keys(locals)];
  const v = {};
  names.forEach((n, idx) => {
    v[n] = { get: [0x20, idx], set: (x) => [x, 0x21, idx], tee: (x) => [x, 0x22, idx] };
  });
  funcs.push({ name, params: Object.values(params), result, locals: Object.values(locals), body: body(v) });
};

// ------------------------------------------------------------------ engine
const MAX_N = 200000;
const UNI = 256, MESH = 352, INDEX = 448, ENT = 65536, INST = ENT + MAX_N * 64;
const PAGES = Math.ceil((INST + MAX_N * 64) / 65536);
const DT = 0.016666668, TURN_C = 0.99955004, TURN_S = 0.029995501, MOVE = 0.3;
const FOCAL = 1.7320508, PROJ_A = 1.0003334, PROJ_B = -0.10003334;
// entity field offsets
const PX = 0, PY = 4, PZ = 8, VX = 12, VY = 16, VZ = 20, C = 24, S = 28, DC = 32, DS = 36, SCALE = 40, COL = 44;

const rng = global(I32, i(0));
const count = global(I32, i(0));
const score = global(I32, i(0));
const plx = global(F32, f(0)), ply = global(F32, f(0)), plz = global(F32, f(0));
const yc = global(F32, f(1)), ys = global(F32, f(0));

// Inlined LCG; needs an i32 scratch local.
const rnd = (v) => mul(tofu(shru([v.tmp.tee(iadd(imul(rng.get, i(1664525)), i(1013904223))), 0x24, 0 /* global.set rng */, v.tmp.get], i(8))), f(2 ** -24));
const rndc = (v, span) => mul(sub(rnd(v), f(0.5)), f(span));
const axis = (input, plus, minus) => sub(tofs(iand(shru(input, i(plus)), i(1))), tofs(iand(shru(input, i(minus)), i(1))));
const clamp = (x, lim) => fmin(fmax(x, f(-lim)), f(lim));

// (c,s) *= (dc,ds) followed by first-order renormalisation; `out` stores it.
const rotor = (v, c, s, dc, ds, out) => [
  v.nc.set(sub(mul(c, dc), mul(s, ds))),
  v.ns.set(add(mul(s, dc), mul(c, ds))),
  v.k.set(mul(sub(f(3), add(sq(v.nc.get), sq(v.ns.get))), f(0.5))),
  out(mul(v.nc.get, v.k.get), mul(v.ns.get, v.k.get)),
];

// for (p = ENT, end = ENT + count*64; p < end; p += 64) body   — bottom tested
const forEachEntity = (v, body) => [
  v.p.set(i(ENT)),
  v.end.set(iadd(shl(count.get, i(6)), i(ENT))),
  when(ltu(v.p.get, v.end.get),
    0x03, 0x40,                                     // loop
    body,
    ltu(v.p.tee(iadd(v.p.get, i(64))), v.end.get),
    0x0d, 0x00,                                     // br_if 0
    0x0b),
];

func('uni_ptr', {}, I32, {}, () => i(UNI));
func('inst_ptr', {}, I32, {}, () => i(INST));
func('mesh_ptr', {}, I32, {}, () => i(MESH));
func('index_ptr', {}, I32, {}, () => i(INDEX));
func('score', {}, I32, {}, () => score.get);

func('init', { n: I32, seed: I32 }, null, { p: I32, end: I32, tmp: I32, t: F32, tt: F32, inv: F32 }, (v) => [
  count.set(select(v.n.get, i(MAX_N), lts(v.n.get, i(MAX_N)))),
  rng.set(v.seed.get),
  score.set(i(0)),
  plx.set(f(0)), ply.set(f(0)), plz.set(f(0)),
  yc.set(f(1)), ys.set(f(0)),
  forEachEntity(v, [
    store(v.p.get, PX, rndc(v, 128)),
    store(v.p.get, PY, rndc(v, 64)),
    store(v.p.get, PZ, rndc(v, 128)),
    [VX, VY, VZ].map((off) => store(v.p.get, off, rndc(v, 8))),
    store(v.p.get, C, f(1)),
    store(v.p.get, S, f(0)),
    v.t.set(rndc(v, 0.1)),
    v.tt.set(sq(v.t.get)),
    v.inv.set(div(f(1), add(f(1), v.tt.get))),
    store(v.p.get, DC, mul(sub(f(1), v.tt.get), v.inv.get)),
    store(v.p.get, DS, mul(add(v.t.get, v.t.get), v.inv.get)),
    store(v.p.get, SCALE, add(f(0.25), mul(rnd(v), f(0.5)))),
    [0, 4, 8].map((ch) => store(v.p.get, COL + ch, add(f(0.2), mul(rnd(v), f(0.8))))),
  ]),
]);

func('update', { input: I32 }, null, {
  p: I32, end: I32, tmp: I32,
  turn: F32, nc: F32, ns: F32, k: F32, mv: F32, x: F32, y: F32, z: F32,
  px: F32, py: F32, pz: F32, vel: F32, c: F32, s: F32, dc: F32, ds: F32,
}, (v) => {
  // integrate one axis, reflect the velocity when outside the arena
  const integrate = (pos, off, voff, lim) => [
    pos.set(add(load(v.p.get, off), mul(v.vel.tee(load(v.p.get, voff)), f(DT)))),
    when(gt(abs(pos.get), f(lim)), store(v.p.get, voff, copysign(v.vel.get, neg(pos.get)))),
  ];
  return [
    when(ne(v.turn.tee(axis(v.input.get, 2, 3)), f(0)),
      rotor(v, yc.get, ys.get, f(TURN_C), mul(f(TURN_S), v.turn.get), (c, s) => [yc.set(c), ys.set(s)])),
    v.mv.set(mul(axis(v.input.get, 0, 1), f(MOVE))),
    plx.set(v.x.tee(clamp(add(plx.get, mul(ys.get, v.mv.get)), 64))),
    ply.set(v.y.tee(clamp(add(ply.get, mul(axis(v.input.get, 4, 5), f(MOVE))), 32))),
    plz.set(v.z.tee(clamp(add(plz.get, mul(yc.get, v.mv.get)), 64))),
    forEachEntity(v, [
      integrate(v.px, PX, VX, 64),
      integrate(v.py, PY, VY, 32),
      integrate(v.pz, PZ, VZ, 64),
      v.c.set(load(v.p.get, C)), v.s.set(load(v.p.get, S)),
      v.dc.set(load(v.p.get, DC)), v.ds.set(load(v.p.get, DS)),
      rotor(v, v.c.get, v.s.get, v.dc.get, v.ds.get, (c, s) => [store(v.p.get, C, c), store(v.p.get, S, s)]),
      when(lt(add(add(sq(sub(v.px.get, v.x.get)), sq(sub(v.py.get, v.y.get))), sq(sub(v.pz.get, v.z.get))), f(4)),
        score.set(iadd(score.get, i(1))),
        v.px.set(rndc(v, 128)),
        v.py.set(rndc(v, 64)),
        v.pz.set(rndc(v, 128))),
      store(v.p.get, PX, v.px.get),
      store(v.p.get, PY, v.py.get),
      store(v.p.get, PZ, v.pz.get),
    ]),
  ];
});

func('render', { aspect: F32 }, I32, {
  p: I32, end: I32, o: I32,
  c: F32, s: F32, ex: F32, ey: F32, ez: F32, fx: F32, kx: F32, ky: F32, t2: F32,
  px: F32, py: F32, pz: F32, dx: F32, dy: F32, dz: F32, r: F32, zf: F32,
  ec: F32, es: F32, a: F32, b: F32,
}, (v) => {
  const uni = (index, val) => store(i(0), UNI + index * 4, val);
  const out = (vals) => vals.map((val, idx) => store(v.o.get, idx * 4, val));
  return [
    v.c.set(yc.get), v.s.set(ys.get),
    v.ex.set(plx.get), v.ey.set(ply.get), v.ez.set(plz.get),
    v.kx.set(add(v.fx.tee(div(f(FOCAL), v.aspect.get)), f(1))),
    v.ky.set(add(f(FOCAL), f(1))),
    uni(0, mul(v.fx.get, v.c.get)),
    uni(2, mul(f(PROJ_A), v.s.get)),
    uni(3, v.s.get),
    uni(5, f(FOCAL)),
    uni(8, neg(mul(v.fx.get, v.s.get))),
    uni(10, mul(f(PROJ_A), v.c.get)),
    uni(11, v.c.get),
    uni(12, neg(mul(v.fx.get, sub(mul(v.c.get, v.ex.get), mul(v.s.get, v.ez.get))))),
    uni(13, neg(mul(f(FOCAL), v.ey.get))),
    v.t2.set(add(mul(v.s.get, v.ex.get), mul(v.c.get, v.ez.get))),
    uni(14, sub(f(PROJ_B), mul(f(PROJ_A), v.t2.get))),
    uni(15, neg(v.t2.get)),
    uni(16, v.ex.get), uni(17, v.ey.get), uni(18, v.ez.get),
    v.o.set(i(INST)),
    forEachEntity(v, [
      v.dx.set(sub(v.px.tee(load(v.p.get, PX)), v.ex.get)),
      v.dy.set(sub(v.py.tee(load(v.p.get, PY)), v.ey.get)),
      v.dz.set(sub(v.pz.tee(load(v.p.get, PZ)), v.ez.get)),
      v.r.set(load(v.p.get, SCALE)),
      v.zf.set(add(mul(v.s.get, v.dx.get), mul(v.c.get, v.dz.get))),
      when(
        iand(
          iand(
            gt(v.zf.get, neg(v.r.get)),
            le(sub(mul(abs(sub(mul(v.c.get, v.dx.get), mul(v.s.get, v.dz.get))), v.fx.get), v.zf.get), mul(v.r.get, v.kx.get))),
          le(sub(mul(abs(v.dy.get), f(FOCAL)), v.zf.get), mul(v.r.get, v.ky.get))),
        v.a.set(mul(v.ec.tee(load(v.p.get, C)), v.r.get)),
        v.b.set(mul(v.es.tee(load(v.p.get, S)), v.r.get)),
        out([
          v.a.get, f(0), neg(v.b.get), load(v.p.get, COL),
          mul(v.es.get, v.b.get), v.a.get, mul(v.ec.get, v.b.get), load(v.p.get, COL + 4),
          mul(v.es.get, v.a.get), neg(v.b.get), mul(v.ec.get, v.a.get), load(v.p.get, COL + 8),
          v.px.get, v.py.get, v.pz.get, f(1),
        ]),
        v.o.set(iadd(v.o.get, i(64)))),
    ]),
    shru(isub(v.o.get, i(INST)), i(6)),
  ];
});

// cube: vertex i has bit0 -> x, bit1 -> y, bit2 -> z
const mesh = Array.from({ length: 8 }, (_, n) => [n & 1, (n >> 1) & 1, (n >> 2) & 1].map((bit) => f32bytes(bit - 0.5)));
const quad = (a, b, c, d) => [a, b, c, a, c, d];
const indices = [quad(1, 3, 7, 5), quad(0, 4, 6, 2), quad(2, 6, 7, 3), quad(0, 1, 5, 4), quad(4, 5, 7, 6), quad(0, 2, 3, 1)]
  .flat().map((n) => [n, 0]);

// -------------------------------------------------------------- assembling
const types = [];
const typeIndex = (fn) => {
  const sig = [0x60, vec(fn.params), vec(fn.result ? [fn.result] : [])].flat(Infinity);
  let idx = types.findIndex((t) => t.join() === sig.join());
  if (idx < 0) idx = types.push(sig) - 1;
  return idx;
};
const typeIdx = funcs.map(typeIndex);
const code = (fn) => {
  const body = [vec(fn.locals.map((t) => [1, t])), fn.body, 0x0b].flat(Infinity);
  return [uleb(body.length), body];
};
const data = (addr, bytes) => { const b = bytes.flat(Infinity); return [0x00, i(addr), 0x0b, uleb(b.length), b]; };

const wasm = Uint8Array.from([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  section(1, [vec(types)]),
  section(3, [vec(typeIdx.map(uleb))]),
  section(5, [vec([[0x00, uleb(PAGES)]])]),
  section(6, [vec(globals.map((g) => [g.type, 0x01, g.init, 0x0b]))]),
  section(7, [vec([[str('memory'), 0x02, 0x00], ...funcs.map((fn, idx) => [str(fn.name), 0x00, uleb(idx)])])]),
  section(10, [vec(funcs.map(code))]),
  section(11, [vec([data(MESH, mesh), data(INDEX, indices)])]),
].flat(Infinity));

if (!WebAssembly.validate(wasm)) throw new Error('generated module is invalid');
const outPath = process.argv[2] ?? 'gen.wasm';
writeFileSync(outPath, wasm);
console.log(`gen: wrote ${wasm.length} bytes to ${outPath}`);
