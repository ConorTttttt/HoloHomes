#!/usr/bin/env bash
# Builds the zomes to wasm and packs workdir/homesdemo.happ, with the canonical compiler flags and
# path remapping (scripts/canonical-env.sh, docs/REPRODUCIBLE_BUILDS.md). With the canonical toolchain
# (`nix develop`, or rustup reading rust-toolchain.toml) the result is byte-identical to the canonical
# build; with another compiler it warns, and the DNA hash will differ.
#
# The DNA manifest (dnas/rentals/workdir/dna.yaml) names the wasm files under ./target. When cargo
# builds somewhere else (CARGO_TARGET_DIR, as in CI caches or on a machine whose root disk is
# small), this stages the four zome wasm files into ./target first, so `hc app pack` finds them.
# The wasm bytes are what the DNA hash depends on; the manifest paths are not part of it.
#
# --zomes-only builds the wasm without staging or packing (no `hc` needed).
# HH_CANONICAL_STRICT=1 refuses a non-canonical toolchain or cargo configuration (npm run build:canonical).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
# shellcheck source=canonical-env.sh
source "$ROOT/scripts/canonical-env.sh"

hh_clear_build_env
hh_check_toolchain
hh_check_cargo_config

TARGET_DIR="$(cargo metadata --format-version 1 --no-deps | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).target_directory))')"
CARGO_ENCODED_RUSTFLAGS="$(hh_canonical_flags "$TARGET_DIR")"
export CARGO_ENCODED_RUSTFLAGS
# The whole workspace, as before canonical builds: selecting packages could unify dependency features differently.
cargo build --locked --release --target "$HH_WASM_TARGET"

[ "${1:-}" = --zomes-only ] && exit 0

WASM_SUBDIR="$HH_WASM_TARGET/release"
if [ "$(realpath -m "$TARGET_DIR")" != "$(realpath -m "$ROOT/target")" ]; then
  mkdir -p "$ROOT/target/$WASM_SUBDIR"
  for zome in rentals_integrity agent_linking_integrity rentals agent_linking media_integrity media; do
    cp "$TARGET_DIR/$WASM_SUBDIR/$zome.wasm" "$ROOT/target/$WASM_SUBDIR/$zome.wasm"
  done
  echo "staged zome wasm from $TARGET_DIR into ./target"
fi

# The manifests keep the former app name: it is part of each bundle's bytes, and a network only
# admits participants whose bundle has the same sha256. Only the file names change.
hc app pack workdir --recursive --output workdir/homesdemo.happ
# The optional shared-media hApp (rentals + media roles). The rentals-only hApp above is unchanged.
hc app pack workdir-media --recursive --output workdir-media/homesdemo_media.happ
# The media-only provider hApp (docs/MEDIA_PROVIDER_GUIDE.md): the same media DNA, no rentals role.
hc app pack workdir-media-provider --output workdir-media-provider/homesdemo_media_provider.happ
