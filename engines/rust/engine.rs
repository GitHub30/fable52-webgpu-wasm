//! 3D game engine core — Rust (`no_std`, no crates, no libraries).
//! Build: rustc --target wasm32-unknown-unknown -C opt-level=3 -C panic=abort --crate-type cdylib
//!
//! Same specification as engines/c/engine.c. Output must stay bit-identical
//! to the other engines.
#![no_std]
#![allow(static_mut_refs)]

use core::panic::PanicInfo;

#[panic_handler]
fn panic(_: &PanicInfo) -> ! {
    loop {}
}

const MAX_N: usize = 200_000;
const DT: f32 = 0.016666668;
const TURN_C: f32 = 0.99955004;
const TURN_S: f32 = 0.029995501;
const MOVE: f32 = 0.3;
const ARENA: Vec3 = Vec3::new(64.0, 32.0, 64.0);
const SPAN: Vec3 = Vec3::new(128.0, 64.0, 128.0);
const PICK_R2: f32 = 4.0;
const FOCAL: f32 = 1.7320508;
const PROJ_A: f32 = 1.0003334;
const PROJ_B: f32 = -0.10003334;

#[derive(Clone, Copy)]
#[repr(C)]
struct Vec3 {
    x: f32,
    y: f32,
    z: f32,
}

impl Vec3 {
    const ZERO: Vec3 = Vec3::new(0.0, 0.0, 0.0);
    const fn new(x: f32, y: f32, z: f32) -> Self {
        Vec3 { x, y, z }
    }
    fn sub(self, o: Vec3) -> Vec3 {
        Vec3::new(self.x - o.x, self.y - o.y, self.z - o.z)
    }
    fn add_scaled(self, o: Vec3, k: f32) -> Vec3 {
        Vec3::new(self.x + o.x * k, self.y + o.y * k, self.z + o.z * k)
    }
    fn len2(self) -> f32 {
        self.x * self.x + self.y * self.y + self.z * self.z
    }
}

/// Unit complex number used as a rotation that never needs sin/cos.
#[derive(Clone, Copy)]
#[repr(C)]
struct Rotor {
    c: f32,
    s: f32,
}

impl Rotor {
    const IDENTITY: Rotor = Rotor { c: 1.0, s: 0.0 };
    fn advanced(self, dc: f32, ds: f32) -> Rotor {
        let nc = self.c * dc - self.s * ds;
        let ns = self.s * dc + self.c * ds;
        let k = (3.0 - (nc * nc + ns * ns)) * 0.5;
        Rotor { c: nc * k, s: ns * k }
    }
}

#[derive(Clone, Copy)]
#[repr(C)]
struct Entity {
    pos: Vec3,
    vel: Vec3,
    rot: Rotor,
    dc: f32,
    ds: f32,
    scale: f32,
    color: Vec3,
    pad: [f32; 2],
}

const ENTITY_ZERO: Entity = Entity {
    pos: Vec3::ZERO,
    vel: Vec3::ZERO,
    rot: Rotor { c: 0.0, s: 0.0 },
    dc: 0.0,
    ds: 0.0,
    scale: 0.0,
    color: Vec3::ZERO,
    pad: [0.0; 2],
};

struct Random(u32);

impl Random {
    fn next(&mut self) -> f32 {
        self.0 = self.0.wrapping_mul(1664525).wrapping_add(1013904223);
        (self.0 >> 8) as f32 * 5.9604645e-8
    }
    fn centered(&mut self, span: f32) -> f32 {
        (self.next() - 0.5) * span
    }
    fn in_box(&mut self, span: Vec3) -> Vec3 {
        let x = self.centered(span.x);
        let y = self.centered(span.y);
        let z = self.centered(span.z);
        Vec3::new(x, y, z)
    }
}

struct State {
    rng: Random,
    count: usize,
    score: i32,
    player: Vec3,
    yaw: Rotor,
}

static mut ENTS: [Entity; MAX_N] = [ENTITY_ZERO; MAX_N];
static mut INST: [[f32; 16]; MAX_N] = [[0.0; 16]; MAX_N];
static mut UNI: [f32; 20] = [0.0; 20];
static mut STATE: State = State {
    rng: Random(0),
    count: 0,
    score: 0,
    player: Vec3::ZERO,
    yaw: Rotor::IDENTITY,
};

static MESH: [f32; 24] = [
    -0.5, -0.5, -0.5, 0.5, -0.5, -0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, //
    -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5, 0.5,
];
static INDICES: [u16; 36] = [
    1, 3, 7, 1, 7, 5, 0, 4, 6, 0, 6, 2, 2, 6, 7, 2, 7, 3, //
    0, 1, 5, 0, 5, 4, 4, 5, 7, 4, 7, 6, 0, 2, 3, 0, 3, 1,
];

fn bounce(p: f32, limit: f32, v: &mut f32) {
    if p.abs() > limit {
        *v = v.copysign(-p);
    }
}

fn clamp(mut v: f32, lo: f32, hi: f32) -> f32 {
    if v < lo {
        v = lo;
    }
    if v > hi {
        v = hi;
    }
    v
}

fn axis(input: i32, plus: u32, minus: u32) -> f32 {
    ((input >> plus) & 1) as f32 - ((input >> minus) & 1) as f32
}

#[no_mangle]
pub extern "C" fn uni_ptr() -> *const f32 {
    unsafe { UNI.as_ptr() }
}
#[no_mangle]
pub extern "C" fn inst_ptr() -> *const f32 {
    unsafe { INST.as_ptr().cast() }
}
#[no_mangle]
pub extern "C" fn mesh_ptr() -> *const f32 {
    MESH.as_ptr()
}
#[no_mangle]
pub extern "C" fn index_ptr() -> *const u16 {
    INDICES.as_ptr()
}
#[no_mangle]
pub extern "C" fn score() -> i32 {
    unsafe { STATE.score }
}

#[no_mangle]
pub extern "C" fn init(n: i32, seed: u32) {
    let st = unsafe { &mut STATE };
    let ents = unsafe { &mut ENTS };
    st.count = (n.max(0) as usize).min(MAX_N);
    st.rng = Random(seed);
    st.score = 0;
    st.player = Vec3::ZERO;
    st.yaw = Rotor::IDENTITY;
    let rng = &mut st.rng;
    for e in ents[..st.count].iter_mut() {
        e.pos = rng.in_box(SPAN);
        e.vel = rng.in_box(Vec3::new(8.0, 8.0, 8.0));
        e.rot = Rotor::IDENTITY;
        let t = rng.centered(0.1);
        let tt = t * t;
        let inv = 1.0 / (1.0 + tt);
        e.dc = (1.0 - tt) * inv;
        e.ds = (t + t) * inv;
        e.scale = 0.25 + rng.next() * 0.5;
        let r = 0.2 + rng.next() * 0.8;
        let g = 0.2 + rng.next() * 0.8;
        let b = 0.2 + rng.next() * 0.8;
        e.color = Vec3::new(r, g, b);
    }
}

/// One fixed 1/60 s simulation step.
/// input bits: 1 forward, 2 back, 4 turn right, 8 turn left, 16 up, 32 down
#[no_mangle]
pub extern "C" fn update(input: i32) {
    let st = unsafe { &mut STATE };
    let ents = unsafe { &mut ENTS };
    let turn = axis(input, 2, 3);
    if turn != 0.0 {
        st.yaw = st.yaw.advanced(TURN_C, TURN_S * turn);
    }
    let mv = axis(input, 0, 1) * MOVE;
    let up = axis(input, 4, 5) * MOVE;
    let p = Vec3::new(
        clamp(st.player.x + st.yaw.s * mv, -ARENA.x, ARENA.x),
        clamp(st.player.y + up, -ARENA.y, ARENA.y),
        clamp(st.player.z + st.yaw.c * mv, -ARENA.z, ARENA.z),
    );
    st.player = p;

    for e in ents[..st.count].iter_mut() {
        let mut pos = e.pos.add_scaled(e.vel, DT);
        bounce(pos.x, ARENA.x, &mut e.vel.x);
        bounce(pos.y, ARENA.y, &mut e.vel.y);
        bounce(pos.z, ARENA.z, &mut e.vel.z);
        e.rot = e.rot.advanced(e.dc, e.ds);
        if pos.sub(p).len2() < PICK_R2 {
            st.score += 1;
            pos = st.rng.in_box(SPAN);
        }
        e.pos = pos;
    }
}

/// Builds the view-projection matrix, frustum-culls every entity and writes
/// one 64-byte instance per visible entity. Returns the visible count.
#[no_mangle]
pub extern "C" fn render(aspect: f32) -> i32 {
    let st = unsafe { &STATE };
    let ents = unsafe { &ENTS };
    let inst = unsafe { &mut INST };
    let uni = unsafe { &mut UNI };
    let (c, s) = (st.yaw.c, st.yaw.s);
    let eye = st.player;
    let fx = FOCAL / aspect;
    let kx = fx + 1.0;
    let ky = FOCAL + 1.0;
    let t1 = c * eye.x - s * eye.z;
    let t2 = s * eye.x + c * eye.z;
    uni[0] = fx * c;
    uni[2] = PROJ_A * s;
    uni[3] = s;
    uni[5] = FOCAL;
    uni[8] = -(fx * s);
    uni[10] = PROJ_A * c;
    uni[11] = c;
    uni[12] = -(fx * t1);
    uni[13] = -(FOCAL * eye.y);
    uni[14] = PROJ_B - PROJ_A * t2;
    uni[15] = -t2;
    uni[16] = eye.x;
    uni[17] = eye.y;
    uni[18] = eye.z;

    let mut visible = 0usize;
    for e in ents[..st.count].iter() {
        let d = e.pos.sub(eye);
        let r = e.scale;
        let zf = s * d.x + c * d.z;
        if !(zf > -r) {
            continue;
        }
        let xr = c * d.x - s * d.z;
        if !(xr.abs() * fx - zf <= r * kx) {
            continue;
        }
        if !(d.y.abs() * FOCAL - zf <= r * ky) {
            continue;
        }
        let (ec, es) = (e.rot.c, e.rot.s);
        let (a, b) = (ec * r, es * r);
        // `visible` never exceeds the number of entities iterated (<= MAX_N).
        *unsafe { inst.get_unchecked_mut(visible) } = [
            a, 0.0, -b, e.color.x, //
            es * b, a, ec * b, e.color.y, //
            es * a, -b, ec * a, e.color.z, //
            e.pos.x, e.pos.y, e.pos.z, 1.0,
        ];
        visible += 1;
    }
    visible as i32
}
