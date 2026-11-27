/* 3D game engine core — C (freestanding, no libc, no libraries).
 * Build: clang --target=wasm32 -O3 -nostdlib -ffreestanding
 *
 * All six engines implement exactly this specification and must produce
 * bit-identical output (checked by tools/verify.mjs).
 */
typedef unsigned int u32;
typedef unsigned short u16;
typedef float f32;

#define EXPORT(name) __attribute__((export_name(#name))) 

#define MAX_N 200000
#define DT 0.016666668f
#define TURN_C 0.99955004f
#define TURN_S 0.029995501f
#define MOVE 0.3f
#define HX 64.0f
#define HY 32.0f
#define HZ 64.0f
#define PICK_R2 4.0f
#define FOCAL 1.7320508f   /* 1/tan(60deg/2) */
#define PROJ_A 1.0003334f  /* far/(far-near), near=0.1 far=300 */
#define PROJ_B -0.10003334f

typedef struct {
    f32 px, py, pz;
    f32 vx, vy, vz;
    f32 c, s;       /* cos/sin of current spin angle */
    f32 dc, ds;     /* cos/sin of spin step          */
    f32 scale;
    f32 r, g, b;
    f32 pad[2];
} Entity;

static Entity ents[MAX_N];
static f32 inst[MAX_N * 16];
static f32 uni[20];

static const f32 mesh[24] = {
    -0.5f, -0.5f, -0.5f,   0.5f, -0.5f, -0.5f,
    -0.5f,  0.5f, -0.5f,   0.5f,  0.5f, -0.5f,
    -0.5f, -0.5f,  0.5f,   0.5f, -0.5f,  0.5f,
    -0.5f,  0.5f,  0.5f,   0.5f,  0.5f,  0.5f,
};
static const u16 indices[36] = {
    1, 3, 7, 1, 7, 5,   0, 4, 6, 0, 6, 2,
    2, 6, 7, 2, 7, 3,   0, 1, 5, 0, 5, 4,
    4, 5, 7, 4, 7, 6,   0, 2, 3, 0, 3, 1,
};

static u32 rng;
static int count;
static int points;
static f32 plx, ply, plz;      /* player / camera position */
static f32 yc = 1.0f, ys;      /* cos/sin of yaw           */

static f32 rnd(void) {
    rng = rng * 1664525u + 1013904223u;
    return (f32)(rng >> 8) * 5.9604645e-8f;
}

EXPORT(uni_ptr)   f32 *uni_ptr(void)   { return uni; }
EXPORT(inst_ptr)  f32 *inst_ptr(void)  { return inst; }
EXPORT(mesh_ptr)  const f32 *mesh_ptr(void)  { return mesh; }
EXPORT(index_ptr) const u16 *index_ptr(void) { return indices; }
EXPORT(score)     int score(void)      { return points; }

EXPORT(init) void init(int n, u32 seed) {
    if (n > MAX_N) n = MAX_N;
    count = n;
    rng = seed;
    points = 0;
    plx = ply = plz = 0.0f;
    yc = 1.0f;
    ys = 0.0f;
    for (int i = 0; i < n; i++) {
        Entity *e = &ents[i];
        e->px = (rnd() - 0.5f) * 128.0f;
        e->py = (rnd() - 0.5f) * 64.0f;
        e->pz = (rnd() - 0.5f) * 128.0f;
        e->vx = (rnd() - 0.5f) * 8.0f;
        e->vy = (rnd() - 0.5f) * 8.0f;
        e->vz = (rnd() - 0.5f) * 8.0f;
        e->c = 1.0f;
        e->s = 0.0f;
        f32 t = (rnd() - 0.5f) * 0.1f;
        f32 tt = t * t;
        f32 inv = 1.0f / (1.0f + tt);
        e->dc = (1.0f - tt) * inv;
        e->ds = (t + t) * inv;
        e->scale = 0.25f + rnd() * 0.5f;
        e->r = 0.2f + rnd() * 0.8f;
        e->g = 0.2f + rnd() * 0.8f;
        e->b = 0.2f + rnd() * 0.8f;
    }
}

/* One fixed 1/60 s simulation step.
 * input bits: 1 forward, 2 back, 4 turn right, 8 turn left, 16 up, 32 down */
EXPORT(update) void update(int input) {
    f32 turn = (f32)((input >> 2) & 1) - (f32)((input >> 3) & 1);
    if (turn != 0.0f) {
        f32 ts = TURN_S * turn;
        f32 nc = yc * TURN_C - ys * ts;
        f32 ns = ys * TURN_C + yc * ts;
        f32 k = (3.0f - (nc * nc + ns * ns)) * 0.5f;
        yc = nc * k;
        ys = ns * k;
    }
    f32 mv = ((f32)(input & 1) - (f32)((input >> 1) & 1)) * MOVE;
    f32 up = ((f32)((input >> 4) & 1) - (f32)((input >> 5) & 1)) * MOVE;
    f32 x = plx + ys * mv;
    f32 y = ply + up;
    f32 z = plz + yc * mv;
    if (x < -HX) x = -HX;
    if (x > HX) x = HX;
    if (y < -HY) y = -HY;
    if (y > HY) y = HY;
    if (z < -HZ) z = -HZ;
    if (z > HZ) z = HZ;
    plx = x;
    ply = y;
    plz = z;

    Entity *e = ents, *end = ents + count;
    for (; e != end; e++) {
        f32 px = e->px + e->vx * DT;
        f32 py = e->py + e->vy * DT;
        f32 pz = e->pz + e->vz * DT;
        if (__builtin_fabsf(px) > HX) e->vx = __builtin_copysignf(e->vx, -px);
        if (__builtin_fabsf(py) > HY) e->vy = __builtin_copysignf(e->vy, -py);
        if (__builtin_fabsf(pz) > HZ) e->vz = __builtin_copysignf(e->vz, -pz);

        f32 nc = e->c * e->dc - e->s * e->ds;
        f32 ns = e->s * e->dc + e->c * e->ds;
        f32 k = (3.0f - (nc * nc + ns * ns)) * 0.5f;
        e->c = nc * k;
        e->s = ns * k;

        f32 dx = px - x, dy = py - y, dz = pz - z;
        if (dx * dx + dy * dy + dz * dz < PICK_R2) {
            points++;
            px = (rnd() - 0.5f) * 128.0f;
            py = (rnd() - 0.5f) * 64.0f;
            pz = (rnd() - 0.5f) * 128.0f;
        }
        e->px = px;
        e->py = py;
        e->pz = pz;
    }
}

/* Builds the view-projection matrix, frustum-culls every entity and writes
 * one 64-byte instance (3x3 rotation*scale + color in w, translation) per
 * visible entity. Returns the number of visible instances. */
EXPORT(render) int render(f32 aspect) {
    f32 c = yc, s = ys, ex = plx, ey = ply, ez = plz;
    f32 fx = FOCAL / aspect;
    f32 kx = fx + 1.0f;
    f32 ky = FOCAL + 1.0f;
    f32 t1 = c * ex - s * ez;
    f32 t2 = s * ex + c * ez;
    uni[0] = fx * c;
    uni[2] = PROJ_A * s;
    uni[3] = s;
    uni[5] = FOCAL;
    uni[8] = -(fx * s);
    uni[10] = PROJ_A * c;
    uni[11] = c;
    uni[12] = -(fx * t1);
    uni[13] = -(FOCAL * ey);
    uni[14] = PROJ_B - PROJ_A * t2;
    uni[15] = -t2;
    uni[16] = ex;
    uni[17] = ey;
    uni[18] = ez;

    f32 *o = inst;
    const Entity *e = ents, *end = ents + count;
    for (; e != end; e++) {
        f32 dx = e->px - ex, dy = e->py - ey, dz = e->pz - ez;
        f32 r = e->scale;
        f32 zf = s * dx + c * dz;
        if (!(zf > -r)) continue;
        f32 xr = c * dx - s * dz;
        if (!(__builtin_fabsf(xr) * fx - zf <= r * kx)) continue;
        if (!(__builtin_fabsf(dy) * FOCAL - zf <= r * ky)) continue;
        f32 ec = e->c, es = e->s;
        f32 a = ec * r, b = es * r;
        o[0] = a;       o[1] = 0.0f;  o[2] = -b;      o[3] = e->r;
        o[4] = es * b;  o[5] = a;     o[6] = ec * b;  o[7] = e->g;
        o[8] = es * a;  o[9] = -b;    o[10] = ec * a; o[11] = e->b;
        o[12] = e->px;  o[13] = e->py; o[14] = e->pz; o[15] = 1.0f;
        o += 16;
    }
    return (int)((o - inst) >> 4);
}
