// 3D game engine core — C++20 (freestanding, no standard library, no libraries).
// Build: clang++ --target=wasm32 -O3 -std=c++20 -nostdlib -ffreestanding -fno-exceptions -fno-rtti
//
// Same specification as engines/c/engine.c, written with C++ abstractions
// (value types, operator overloading, constexpr data, templates).
// Output must stay bit-identical to the other engines.

using u32 = unsigned int;
using u16 = unsigned short;
using f32 = float;

#define EXPORT(name) __attribute__((export_name(#name)))

namespace cfg {
constexpr int max_entities = 200000;
constexpr f32 dt = 0.016666668f;
constexpr f32 turn_c = 0.99955004f;
constexpr f32 turn_s = 0.029995501f;
constexpr f32 move = 0.3f;
constexpr f32 pick_r2 = 4.0f;
constexpr f32 focal = 1.7320508f;
constexpr f32 proj_a = 1.0003334f;
constexpr f32 proj_b = -0.10003334f;
}  // namespace cfg

struct Vec3 {
    f32 x, y, z;
    constexpr Vec3 operator+(Vec3 o) const { return {x + o.x, y + o.y, z + o.z}; }
    constexpr Vec3 operator-(Vec3 o) const { return {x - o.x, y - o.y, z - o.z}; }
    constexpr Vec3 operator*(f32 k) const { return {x * k, y * k, z * k}; }
    constexpr f32 dot(Vec3 o) const { return x * o.x + y * o.y + z * o.z; }
};

constexpr Vec3 arena{64.0f, 32.0f, 64.0f};

// Unit complex number used as a rotation that never needs sin/cos:
// it is advanced by multiplying with a fixed step and renormalised with
// a first-order correction.
struct Rotor {
    f32 c, s;
    static constexpr Rotor identity() { return {1.0f, 0.0f}; }
    constexpr Rotor advanced(f32 dc, f32 ds) const {
        const f32 nc = c * dc - s * ds;
        const f32 ns = s * dc + c * ds;
        const f32 k = (3.0f - (nc * nc + ns * ns)) * 0.5f;
        return {nc * k, ns * k};
    }
};

class Random {
    u32 state_ = 0;

public:
    void seed(u32 s) { state_ = s; }
    f32 next() {
        state_ = state_ * 1664525u + 1013904223u;
        return static_cast<f32>(state_ >> 8) * 5.9604645e-8f;
    }
    // (next() - 0.5) * span
    f32 centered(f32 span) { return (next() - 0.5f) * span; }
    Vec3 in_box(Vec3 span) {
        const f32 x = centered(span.x);
        const f32 y = centered(span.y);
        const f32 z = centered(span.z);
        return {x, y, z};
    }
};

struct Entity {
    Vec3 pos;
    Vec3 vel;
    Rotor rot;
    f32 dc, ds;
    f32 scale;
    Vec3 color;
    f32 pad[2];
};
static_assert(sizeof(Entity) == 64);
// Must stay trivial: a static constructor would be re-run by the linker's
// export wrappers on every call into the module.
static_assert(__is_trivial(Entity));

struct Instance {
    f32 m[16];
};

template <typename T>
constexpr T clamp(T v, T lo, T hi) {
    if (v < lo) v = lo;
    if (v > hi) v = hi;
    return v;
}

static void bounce(f32 p, f32 limit, f32& v) {
    if (__builtin_fabsf(p) > limit) v = __builtin_copysignf(v, -p);
}

constexpr f32 mesh[24] = {
    -0.5f, -0.5f, -0.5f, 0.5f, -0.5f, -0.5f, -0.5f, 0.5f, -0.5f, 0.5f, 0.5f, -0.5f,
    -0.5f, -0.5f, 0.5f,  0.5f, -0.5f, 0.5f,  -0.5f, 0.5f, 0.5f,  0.5f, 0.5f, 0.5f,
};
constexpr u16 indices[36] = {
    1, 3, 7, 1, 7, 5, 0, 4, 6, 0, 6, 2, 2, 6, 7, 2, 7, 3,
    0, 1, 5, 0, 5, 4, 4, 5, 7, 4, 7, 6, 0, 2, 3, 0, 3, 1,
};

static Entity ents[cfg::max_entities];
static Instance inst[cfg::max_entities];
static f32 uni[20];

class Engine {
    Random rng_;
    int count_ = 0;
    int score_ = 0;
    Vec3 player_{};
    Rotor yaw_ = Rotor::identity();

public:
    int score() const { return score_; }

    void init(int n, u32 seed) {
        count_ = n > cfg::max_entities ? cfg::max_entities : n;
        rng_.seed(seed);
        score_ = 0;
        player_ = {};
        yaw_ = Rotor::identity();
        for (Entity* e = ents; e != ents + count_; ++e) {
            e->pos = rng_.in_box(arena * 2.0f);
            e->vel = rng_.in_box({8.0f, 8.0f, 8.0f});
            e->rot = Rotor::identity();
            const f32 t = rng_.centered(0.1f);
            const f32 tt = t * t;
            const f32 inv = 1.0f / (1.0f + tt);
            e->dc = (1.0f - tt) * inv;
            e->ds = (t + t) * inv;
            e->scale = 0.25f + rng_.next() * 0.5f;
            const f32 r = 0.2f + rng_.next() * 0.8f;
            const f32 g = 0.2f + rng_.next() * 0.8f;
            const f32 b = 0.2f + rng_.next() * 0.8f;
            e->color = {r, g, b};
        }
    }

    void update(int input) {
        const auto axis = [input](int plus, int minus) {
            return static_cast<f32>((input >> plus) & 1) - static_cast<f32>((input >> minus) & 1);
        };
        const f32 turn = axis(2, 3);
        if (turn != 0.0f) yaw_ = yaw_.advanced(cfg::turn_c, cfg::turn_s * turn);
        const f32 mv = axis(0, 1) * cfg::move;
        const f32 up = axis(4, 5) * cfg::move;
        const Vec3 p{clamp(player_.x + yaw_.s * mv, -arena.x, arena.x),
                     clamp(player_.y + up, -arena.y, arena.y),
                     clamp(player_.z + yaw_.c * mv, -arena.z, arena.z)};
        player_ = p;

        for (Entity* e = ents; e != ents + count_; ++e) {
            Vec3 pos = e->pos + e->vel * cfg::dt;
            bounce(pos.x, arena.x, e->vel.x);
            bounce(pos.y, arena.y, e->vel.y);
            bounce(pos.z, arena.z, e->vel.z);
            e->rot = e->rot.advanced(e->dc, e->ds);
            const Vec3 d = pos - p;
            if (d.dot(d) < cfg::pick_r2) {
                ++score_;
                pos = rng_.in_box(arena * 2.0f);
            }
            e->pos = pos;
        }
    }

    int render(f32 aspect) const {
        const f32 c = yaw_.c, s = yaw_.s;
        const Vec3 eye = player_;
        const f32 fx = cfg::focal / aspect;
        const f32 kx = fx + 1.0f;
        const f32 ky = cfg::focal + 1.0f;
        const f32 t1 = c * eye.x - s * eye.z;
        const f32 t2 = s * eye.x + c * eye.z;
        uni[0] = fx * c;
        uni[2] = cfg::proj_a * s;
        uni[3] = s;
        uni[5] = cfg::focal;
        uni[8] = -(fx * s);
        uni[10] = cfg::proj_a * c;
        uni[11] = c;
        uni[12] = -(fx * t1);
        uni[13] = -(cfg::focal * eye.y);
        uni[14] = cfg::proj_b - cfg::proj_a * t2;
        uni[15] = -t2;
        uni[16] = eye.x;
        uni[17] = eye.y;
        uni[18] = eye.z;

        Instance* out = inst;
        for (const Entity* e = ents; e != ents + count_; ++e) {
            const Vec3 d = e->pos - eye;
            const f32 r = e->scale;
            const f32 zf = s * d.x + c * d.z;
            if (!(zf > -r)) continue;
            const f32 xr = c * d.x - s * d.z;
            if (!(__builtin_fabsf(xr) * fx - zf <= r * kx)) continue;
            if (!(__builtin_fabsf(d.y) * cfg::focal - zf <= r * ky)) continue;
            const f32 ec = e->rot.c, es = e->rot.s;
            const f32 a = ec * r, b = es * r;
            *out++ = Instance{{
                a,        0.0f,     -b,       e->color.x,
                es * b,   a,        ec * b,   e->color.y,
                es * a,   -b,       ec * a,   e->color.z,
                e->pos.x, e->pos.y, e->pos.z, 1.0f,
            }};
        }
        return static_cast<int>(out - inst);
    }
};

static constinit Engine engine;

extern "C" {
EXPORT(uni_ptr) f32* uni_ptr() { return uni; }
EXPORT(inst_ptr) Instance* inst_ptr() { return inst; }
EXPORT(mesh_ptr) const f32* mesh_ptr() { return mesh; }
EXPORT(index_ptr) const u16* index_ptr() { return indices; }
EXPORT(score) int score() { return engine.score(); }
EXPORT(init) void init(int n, u32 seed) { engine.init(n, seed); }
EXPORT(update) void update(int input) { engine.update(input); }
EXPORT(render) int render(f32 aspect) { return engine.render(aspect); }
}
