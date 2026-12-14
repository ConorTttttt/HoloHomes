#!/usr/bin/env bash
# Builds the zomes to wasm and packs workdir/holo_airbnb.happ.
#
# The DNA manifest (dnas/rentals/workdir/dna.yaml) names the wasm files under ./target. When cargo
# builds somewhere else (CARGO_TARGET_DIR, as in CI caches or on a machine whose root disk is
# small), this stages the four zome wasm files into ./target first, so `hc app pack` finds them.
# The wasm bytes are what the DNA hash depends on; the manifest paths are not part of it.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

RUSTFLAGS='--cfg getrandom_backend="custom" -C link-arg=--allow-undefined' \
  cargo build --release --target wasm32-unknown-unknown

TARGET_DIR="$(cargo metadata --format-version 1 --no-deps | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).target_directory))')"
WASM_SUBDIR="wasm32-unknown-unknown/release"
if [ "$(realpath -m "$TARGET_DIR")" != "$(realpath -m "$ROOT/target")" ]; then
  mkdir -p "$ROOT/target/$WASM_SUBDIR"
  for zome in rentals_integrity agent_linking_integrity rentals agent_linking; do
    cp "$TARGET_DIR/$WASM_SUBDIR/$zome.wasm" "$ROOT/target/$WASM_SUBDIR/$zome.wasm"
  done
  echo "staged zome wasm from $TARGET_DIR into ./target"
fi

hc app pack workdir --recursive
