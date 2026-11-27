;; 3D game engine core — hand-written WebAssembly assembly (text format).
;; Assemble: wat2wasm engine.wat -o asm.wasm
;;
;; Same specification as engines/c/engine.c; output is bit-identical.
;;
;; Memory map
;;   256      uniforms: mat4 view-projection (16 f32) + eye xyz + pad
;;   352      cube mesh, 8 vertices * 3 f32
;;   448      cube indices, 36 * u16
;;   65536    entities, 64 bytes each (MAX 200000)
;;   12865536 instance buffer, 64 bytes each
;;
;; Entity layout (f32 each)
;;    0 px   4 py   8 pz      12 vx  16 vy  20 vz
;;   24 c   28 s  (spin angle)   32 dc  36 ds  (spin step)
;;   40 scale    44 r  48 g  52 b
(module
  (memory (export "memory") 392)

  (global $rng   (mut i32) (i32.const 0))
  (global $n     (mut i32) (i32.const 0))
  (global $score (mut i32) (i32.const 0))
  (global $plx   (mut f32) (f32.const 0))   ;; player / camera position
  (global $ply   (mut f32) (f32.const 0))
  (global $plz   (mut f32) (f32.const 0))
  (global $yc    (mut f32) (f32.const 1))   ;; cos(yaw)
  (global $ys    (mut f32) (f32.const 0))   ;; sin(yaw)

  ;; cube vertices: bit0 -> x, bit1 -> y, bit2 -> z  (-0.5 = 0xbf000000, +0.5 = 0x3f000000)
  (data (i32.const 352)
    "\00\00\00\bf\00\00\00\bf\00\00\00\bf"  "\00\00\00\3f\00\00\00\bf\00\00\00\bf"
    "\00\00\00\bf\00\00\00\3f\00\00\00\bf"  "\00\00\00\3f\00\00\00\3f\00\00\00\bf"
    "\00\00\00\bf\00\00\00\bf\00\00\00\3f"  "\00\00\00\3f\00\00\00\bf\00\00\00\3f"
    "\00\00\00\bf\00\00\00\3f\00\00\00\3f"  "\00\00\00\3f\00\00\00\3f\00\00\00\3f")
  ;; cube indices: +x -x +y -y +z -z
  (data (i32.const 448)
    "\01\00\03\00\07\00\01\00\07\00\05\00"  "\00\00\04\00\06\00\00\00\06\00\02\00"
    "\02\00\06\00\07\00\02\00\07\00\03\00"  "\00\00\01\00\05\00\00\00\05\00\04\00"
    "\04\00\05\00\07\00\04\00\07\00\06\00"  "\00\00\02\00\03\00\00\00\03\00\01\00")

  (func (export "uni_ptr")   (result i32) i32.const 256)
  (func (export "inst_ptr")  (result i32) i32.const 12865536)
  (func (export "mesh_ptr")  (result i32) i32.const 352)
  (func (export "index_ptr") (result i32) i32.const 448)
  (func (export "score")     (result i32) global.get $score)

  ;; LCG -> uniform f32 in [0,1)
  (func $rnd (result f32)
    global.get $rng
    i32.const 1664525
    i32.mul
    i32.const 1013904223
    i32.add
    global.set $rng
    global.get $rng
    i32.const 8
    i32.shr_u
    f32.convert_i32_u
    f32.const 0x1p-24
    f32.mul)

  ;; (rnd() - 0.5) * span
  (func $rndc (param $span f32) (result f32)
    call $rnd
    f32.const 0.5
    f32.sub
    local.get $span
    f32.mul)

  ;; 0.2 + rnd() * 0.8
  (func $rndcol (result f32)
    f32.const 0.2
    call $rnd
    f32.const 0.8
    f32.mul
    f32.add)

  ;; input bit `plus` minus input bit `minus`, as f32 in {-1, 0, 1}
  (func $axis (param $in i32) (param $plus i32) (param $minus i32) (result f32)
    local.get $in
    local.get $plus
    i32.shr_u
    i32.const 1
    i32.and
    f32.convert_i32_s
    local.get $in
    local.get $minus
    i32.shr_u
    i32.const 1
    i32.and
    f32.convert_i32_s
    f32.sub)

  ;; ------------------------------------------------------------------ init
  (func (export "init") (param $n i32) (param $seed i32)
    (local $p i32) (local $end i32) (local $t f32) (local $tt f32) (local $inv f32)
    ;; n = min(n, 200000)
    local.get $n
    i32.const 200000
    local.get $n
    i32.const 200000
    i32.lt_s
    select
    global.set $n
    local.get $seed
    global.set $rng
    i32.const 0
    global.set $score
    f32.const 0
    global.set $plx
    f32.const 0
    global.set $ply
    f32.const 0
    global.set $plz
    f32.const 1
    global.set $yc
    f32.const 0
    global.set $ys

    i32.const 65536
    local.set $p
    global.get $n
    i32.const 6
    i32.shl
    i32.const 65536
    i32.add
    local.set $end
    block $done
      loop $next
        local.get $p
        local.get $end
        i32.ge_u
        br_if $done

        local.get $p
        f32.const 128
        call $rndc
        f32.store offset=0      ;; px
        local.get $p
        f32.const 64
        call $rndc
        f32.store offset=4      ;; py
        local.get $p
        f32.const 128
        call $rndc
        f32.store offset=8      ;; pz
        local.get $p
        f32.const 8
        call $rndc
        f32.store offset=12     ;; vx
        local.get $p
        f32.const 8
        call $rndc
        f32.store offset=16     ;; vy
        local.get $p
        f32.const 8
        call $rndc
        f32.store offset=20     ;; vz
        local.get $p
        f32.const 1
        f32.store offset=24     ;; c
        local.get $p
        f32.const 0
        f32.store offset=28     ;; s

        ;; spin step from a rational parametrisation (no sin/cos needed):
        ;; t in [-0.05, 0.05); dc = (1-t^2)/(1+t^2); ds = 2t/(1+t^2)
        f32.const 0.1
        call $rndc
        local.tee $t
        local.get $t
        f32.mul
        local.set $tt
        f32.const 1
        f32.const 1
        local.get $tt
        f32.add
        f32.div
        local.set $inv
        local.get $p
        f32.const 1
        local.get $tt
        f32.sub
        local.get $inv
        f32.mul
        f32.store offset=32     ;; dc
        local.get $p
        local.get $t
        local.get $t
        f32.add
        local.get $inv
        f32.mul
        f32.store offset=36     ;; ds

        local.get $p
        f32.const 0.25
        call $rnd
        f32.const 0.5
        f32.mul
        f32.add
        f32.store offset=40     ;; scale
        local.get $p
        call $rndcol
        f32.store offset=44     ;; r
        local.get $p
        call $rndcol
        f32.store offset=48     ;; g
        local.get $p
        call $rndcol
        f32.store offset=52     ;; b

        local.get $p
        i32.const 64
        i32.add
        local.set $p
        br $next
      end
    end)

  ;; ---------------------------------------------------------------- update
  ;; One fixed 1/60 s step.
  ;; input bits: 1 forward, 2 back, 4 turn right, 8 turn left, 16 up, 32 down
  (func (export "update") (param $in i32)
    (local $p i32) (local $end i32)
    (local $turn f32) (local $ts f32) (local $nc f32) (local $ns f32) (local $k f32)
    (local $mv f32) (local $x f32) (local $y f32) (local $z f32)
    (local $px f32) (local $py f32) (local $pz f32) (local $d f32)

    ;; ---- player yaw
    local.get $in
    i32.const 2
    i32.const 3
    call $axis
    local.tee $turn
    f32.const 0
    f32.ne
    if
      f32.const 0.029995501
      local.get $turn
      f32.mul
      local.set $ts
      ;; nc = yc*TC - ys*ts
      global.get $yc
      f32.const 0.99955004
      f32.mul
      global.get $ys
      local.get $ts
      f32.mul
      f32.sub
      local.set $nc
      ;; ns = ys*TC + yc*ts
      global.get $ys
      f32.const 0.99955004
      f32.mul
      global.get $yc
      local.get $ts
      f32.mul
      f32.add
      local.set $ns
      ;; k = (3 - (nc*nc + ns*ns)) * 0.5   (first-order renormalisation)
      f32.const 3
      local.get $nc
      local.get $nc
      f32.mul
      local.get $ns
      local.get $ns
      f32.mul
      f32.add
      f32.sub
      f32.const 0.5
      f32.mul
      local.set $k
      local.get $nc
      local.get $k
      f32.mul
      global.set $yc
      local.get $ns
      local.get $k
      f32.mul
      global.set $ys
    end

    ;; ---- player position, clamped to the arena
    local.get $in
    i32.const 0
    i32.const 1
    call $axis
    f32.const 0.3
    f32.mul
    local.set $mv
    ;; x = clamp(plx + ys*mv, -64, 64)
    global.get $plx
    global.get $ys
    local.get $mv
    f32.mul
    f32.add
    f32.const -64
    f32.max
    f32.const 64
    f32.min
    local.tee $x
    global.set $plx
    ;; y = clamp(ply + up, -32, 32)
    global.get $ply
    local.get $in
    i32.const 4
    i32.const 5
    call $axis
    f32.const 0.3
    f32.mul
    f32.add
    f32.const -32
    f32.max
    f32.const 32
    f32.min
    local.tee $y
    global.set $ply
    ;; z = clamp(plz + yc*mv, -64, 64)
    global.get $plz
    global.get $yc
    local.get $mv
    f32.mul
    f32.add
    f32.const -64
    f32.max
    f32.const 64
    f32.min
    local.tee $z
    global.set $plz

    ;; ---- entities
    i32.const 65536
    local.set $p
    global.get $n
    i32.const 6
    i32.shl
    i32.const 65536
    i32.add
    local.set $end
    block $done
      loop $next
        local.get $p
        local.get $end
        i32.ge_u
        br_if $done

        ;; integrate + bounce, x
        local.get $p
        f32.load offset=0
        local.get $p
        f32.load offset=12
        f32.const 0.016666668
        f32.mul
        f32.add
        local.tee $px
        f32.abs
        f32.const 64
        f32.gt
        if
          local.get $p
          local.get $p
          f32.load offset=12
          local.get $px
          f32.neg
          f32.copysign
          f32.store offset=12
        end
        ;; y
        local.get $p
        f32.load offset=4
        local.get $p
        f32.load offset=16
        f32.const 0.016666668
        f32.mul
        f32.add
        local.tee $py
        f32.abs
        f32.const 32
        f32.gt
        if
          local.get $p
          local.get $p
          f32.load offset=16
          local.get $py
          f32.neg
          f32.copysign
          f32.store offset=16
        end
        ;; z
        local.get $p
        f32.load offset=8
        local.get $p
        f32.load offset=20
        f32.const 0.016666668
        f32.mul
        f32.add
        local.tee $pz
        f32.abs
        f32.const 64
        f32.gt
        if
          local.get $p
          local.get $p
          f32.load offset=20
          local.get $pz
          f32.neg
          f32.copysign
          f32.store offset=20
        end

        ;; spin: (c,s) *= (dc,ds), then renormalise
        local.get $p
        f32.load offset=24
        local.get $p
        f32.load offset=32
        f32.mul
        local.get $p
        f32.load offset=28
        local.get $p
        f32.load offset=36
        f32.mul
        f32.sub
        local.set $nc
        local.get $p
        f32.load offset=28
        local.get $p
        f32.load offset=32
        f32.mul
        local.get $p
        f32.load offset=24
        local.get $p
        f32.load offset=36
        f32.mul
        f32.add
        local.set $ns
        f32.const 3
        local.get $nc
        local.get $nc
        f32.mul
        local.get $ns
        local.get $ns
        f32.mul
        f32.add
        f32.sub
        f32.const 0.5
        f32.mul
        local.set $k
        local.get $p
        local.get $nc
        local.get $k
        f32.mul
        f32.store offset=24
        local.get $p
        local.get $ns
        local.get $k
        f32.mul
        f32.store offset=28

        ;; picked up by the player?  |pos - player|^2 < 4
        local.get $px
        local.get $x
        f32.sub
        local.tee $d
        local.get $d
        f32.mul
        local.get $py
        local.get $y
        f32.sub
        local.tee $d
        local.get $d
        f32.mul
        f32.add
        local.get $pz
        local.get $z
        f32.sub
        local.tee $d
        local.get $d
        f32.mul
        f32.add
        f32.const 4
        f32.lt
        if
          global.get $score
          i32.const 1
          i32.add
          global.set $score
          f32.const 128
          call $rndc
          local.set $px
          f32.const 64
          call $rndc
          local.set $py
          f32.const 128
          call $rndc
          local.set $pz
        end

        local.get $p
        local.get $px
        f32.store offset=0
        local.get $p
        local.get $py
        f32.store offset=4
        local.get $p
        local.get $pz
        f32.store offset=8

        local.get $p
        i32.const 64
        i32.add
        local.set $p
        br $next
      end
    end)

  ;; ---------------------------------------------------------------- render
  ;; Writes the view-projection matrix, frustum-culls every entity and emits
  ;; one 64-byte instance per visible entity. Returns the visible count.
  (func (export "render") (param $aspect f32) (result i32)
    (local $p i32) (local $end i32) (local $o i32)
    (local $c f32) (local $s f32) (local $ex f32) (local $ey f32) (local $ez f32)
    (local $fx f32) (local $kx f32) (local $ky f32) (local $t2 f32)
    (local $dx f32) (local $dy f32) (local $dz f32) (local $r f32) (local $zf f32)
    (local $ec f32) (local $es f32) (local $a f32) (local $b f32)

    global.get $yc
    local.set $c
    global.get $ys
    local.set $s
    global.get $plx
    local.set $ex
    global.get $ply
    local.set $ey
    global.get $plz
    local.set $ez
    ;; fx = F / aspect; kx = fx + 1; ky = F + 1
    f32.const 1.7320508
    local.get $aspect
    f32.div
    local.tee $fx
    f32.const 1
    f32.add
    local.set $kx
    f32.const 1.7320508
    f32.const 1
    f32.add
    local.set $ky

    ;; view-projection matrix, column major (zero entries stay zero)
    i32.const 0
    local.get $fx
    local.get $c
    f32.mul
    f32.store offset=256        ;; m[0]  = fx*c
    i32.const 0
    f32.const 1.0003334
    local.get $s
    f32.mul
    f32.store offset=264        ;; m[2]  = A*s
    i32.const 0
    local.get $s
    f32.store offset=268        ;; m[3]  = s
    i32.const 0
    f32.const 1.7320508
    f32.store offset=276        ;; m[5]  = F
    i32.const 0
    local.get $fx
    local.get $s
    f32.mul
    f32.neg
    f32.store offset=288        ;; m[8]  = -(fx*s)
    i32.const 0
    f32.const 1.0003334
    local.get $c
    f32.mul
    f32.store offset=296        ;; m[10] = A*c
    i32.const 0
    local.get $c
    f32.store offset=300        ;; m[11] = c
    i32.const 0
    local.get $fx
    local.get $c
    local.get $ex
    f32.mul
    local.get $s
    local.get $ez
    f32.mul
    f32.sub
    f32.mul
    f32.neg
    f32.store offset=304        ;; m[12] = -(fx*(c*ex - s*ez))
    i32.const 0
    f32.const 1.7320508
    local.get $ey
    f32.mul
    f32.neg
    f32.store offset=308        ;; m[13] = -(F*ey)
    local.get $s
    local.get $ex
    f32.mul
    local.get $c
    local.get $ez
    f32.mul
    f32.add
    local.set $t2               ;; t2 = s*ex + c*ez
    i32.const 0
    f32.const -0.10003334
    f32.const 1.0003334
    local.get $t2
    f32.mul
    f32.sub
    f32.store offset=312        ;; m[14] = B - A*t2
    i32.const 0
    local.get $t2
    f32.neg
    f32.store offset=316        ;; m[15] = -t2
    i32.const 0
    local.get $ex
    f32.store offset=320
    i32.const 0
    local.get $ey
    f32.store offset=324
    i32.const 0
    local.get $ez
    f32.store offset=328

    i32.const 12865536
    local.set $o
    i32.const 65536
    local.set $p
    global.get $n
    i32.const 6
    i32.shl
    i32.const 65536
    i32.add
    local.set $end
    block $done
      loop $next
        local.get $p
        local.get $end
        i32.ge_u
        br_if $done

        block $culled
          local.get $p
          f32.load offset=0
          local.get $ex
          f32.sub
          local.set $dx
          local.get $p
          f32.load offset=4
          local.get $ey
          f32.sub
          local.set $dy
          local.get $p
          f32.load offset=8
          local.get $ez
          f32.sub
          local.set $dz
          local.get $p
          f32.load offset=40
          local.set $r
          ;; zf = s*dx + c*dz  (view-space depth);  behind the camera?
          local.get $s
          local.get $dx
          f32.mul
          local.get $c
          local.get $dz
          f32.mul
          f32.add
          local.tee $zf
          local.get $r
          f32.neg
          f32.gt
          i32.eqz
          br_if $culled
          ;; left/right planes: |c*dx - s*dz| * fx - zf <= r*kx
          local.get $c
          local.get $dx
          f32.mul
          local.get $s
          local.get $dz
          f32.mul
          f32.sub
          f32.abs
          local.get $fx
          f32.mul
          local.get $zf
          f32.sub
          local.get $r
          local.get $kx
          f32.mul
          f32.le
          i32.eqz
          br_if $culled
          ;; top/bottom planes: |dy| * F - zf <= r*ky
          local.get $dy
          f32.abs
          f32.const 1.7320508
          f32.mul
          local.get $zf
          f32.sub
          local.get $r
          local.get $ky
          f32.mul
          f32.le
          i32.eqz
          br_if $culled

          ;; visible: emit instance.  R = Ry(angle) * Rx(angle), scaled
          local.get $p
          f32.load offset=24
          local.tee $ec
          local.get $r
          f32.mul
          local.set $a          ;; a = ec*r
          local.get $p
          f32.load offset=28
          local.tee $es
          local.get $r
          f32.mul
          local.set $b          ;; b = es*r

          local.get $o
          local.get $a
          f32.store offset=0
          local.get $o
          f32.const 0
          f32.store offset=4
          local.get $o
          local.get $b
          f32.neg
          f32.store offset=8
          local.get $o
          local.get $p
          f32.load offset=44
          f32.store offset=12   ;; red

          local.get $o
          local.get $es
          local.get $b
          f32.mul
          f32.store offset=16
          local.get $o
          local.get $a
          f32.store offset=20
          local.get $o
          local.get $ec
          local.get $b
          f32.mul
          f32.store offset=24
          local.get $o
          local.get $p
          f32.load offset=48
          f32.store offset=28   ;; green

          local.get $o
          local.get $es
          local.get $a
          f32.mul
          f32.store offset=32
          local.get $o
          local.get $b
          f32.neg
          f32.store offset=36
          local.get $o
          local.get $ec
          local.get $a
          f32.mul
          f32.store offset=40
          local.get $o
          local.get $p
          f32.load offset=52
          f32.store offset=44   ;; blue

          local.get $o
          local.get $p
          f32.load offset=0
          f32.store offset=48
          local.get $o
          local.get $p
          f32.load offset=4
          f32.store offset=52
          local.get $o
          local.get $p
          f32.load offset=8
          f32.store offset=56
          local.get $o
          f32.const 1
          f32.store offset=60

          local.get $o
          i32.const 64
          i32.add
          local.set $o
        end

        local.get $p
        i32.const 64
        i32.add
        local.set $p
        br $next
      end
    end
    ;; visible count = (o - INST) / 64
    local.get $o
    i32.const 12865536
    i32.sub
    i32.const 6
    i32.shr_u)
)
