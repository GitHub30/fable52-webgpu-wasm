#!/usr/bin/env bash
# Builds all six engines into docs/wasm/ and cross-checks their output.
# Needs: clang + wasm-ld, rustc with the wasm32-unknown-unknown target,
#        wat2wasm (wabt), node. No libraries or frameworks are involved.
set -euo pipefail
cd "$(dirname "$0")"
out=docs/wasm
mkdir -p "$out"

cflags=(--target=wasm32 -O3 -nostdlib -ffreestanding -Wall -Wextra -Wl,--no-entry -Wl,--strip-all)

echo "[rust]    rustc (no_std)"
rustc --edition 2021 --target wasm32-unknown-unknown --crate-type cdylib \
  -C opt-level=3 -C panic=abort -C codegen-units=1 -C strip=symbols \
  -o "$out/rust.wasm" engines/rust/engine.rs

echo "[c]       clang"
clang "${cflags[@]}" -std=c11 -o "$out/c.wasm" engines/c/engine.c

echo "[cpp]     clang++"
clang++ "${cflags[@]}" -std=c++20 -fno-exceptions -fno-rtti -o "$out/cpp.wasm" engines/cpp/engine.cpp

echo "[asm]     wat2wasm"
wat2wasm engines/asm/engine.wat -o "$out/asm.wasm"

echo "[machine] hex -> bytes"
node tools/hex2bin.mjs engines/machine/engine.hex "$out/machine.wasm"

echo "[gen]     node generator"
node engines/gen/gen.mjs "$out/gen.wasm"

node tools/verify.mjs
