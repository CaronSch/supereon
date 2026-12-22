#!/usr/bin/env bash
# Builds the threaded wasm simulation into web/src/sim/pkg.
set -euo pipefail
cd "$(dirname "$0")/../.."

pkg=web/src/sim/pkg
# Its own target directory, so these flags don't invalidate native builds.
target=${CARGO_TARGET_DIR:-target}/wasm
raw=$target/wasm32-unknown-unknown/release/sim_wasm.wasm
features=+atomics,+bulk-memory,+mutable-globals,+nontrapping-fptoint,+sign-ext,+simd128

# relaxed-simd must stay off: its results differ between CPUs, which breaks replay.
flags=(-C "target-feature=$features")
for arg in --shared-memory --import-memory --max-memory=1073741824 \
  --export=__wasm_init_tls --export=__tls_size --export=__tls_align --export=__tls_base; do
  flags+=(-C "link-arg=$arg")
done
RUSTFLAGS="${flags[*]}" cargo build --quiet --release -p sim-wasm \
  --target wasm32-unknown-unknown --target-dir "$target" -Z build-std=panic_abort,std

stamp=$(cat "$raw" "$0" | shasum -a 256 | cut -c1-16)
[ "$(cat "$pkg/stamp" 2>/dev/null)" = "$stamp" ] && exit 0

out=$(mktemp -d)
wasm-bindgen --target web --out-name index --out-dir "$out" "$raw"
wasm-opt -O3 --enable-threads --enable-bulk-memory --enable-mutable-globals \
  --enable-nontrapping-float-to-int --enable-sign-ext --enable-simd --enable-reference-types \
  --enable-multivalue "$out/index_bg.wasm" -o "$out/index_bg.wasm"
printf '{ "build": "%s" }\n' "$(shasum -a 256 <"$out/index_bg.wasm" | cut -c1-12)" >"$out/build.json"
echo "$stamp" >"$out/stamp"
rm -rf "$pkg"
mv "$out" "$pkg"
