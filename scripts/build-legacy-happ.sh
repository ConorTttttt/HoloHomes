#!/usr/bin/env bash
# Builds the HoloHomes hApp as it was at an earlier commit, for the live legacy-compatibility
# tests (unyt/test/live/11-booking-sync.test.ts): an agent running that older coordinator joins
# the same network as agents running this one.
#
#   scripts/build-legacy-happ.sh [rev]   (default: 55fc01b, the last commit before acceptance tags)
#
# Output: unyt/.devnet/legacy/<rev>/holo_airbnb.happ (git-ignored). Needs the commit in the local
# history (CI: checkout with fetch-depth 0), cargo with the wasm32 target, and hc.
#
# It refuses to finish unless the older hApp's DNA hash equals this checkout's: two coordinator
# versions only share a network when their integrity zomes are byte-identical.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REV="${1:-55fc01b}"
OUT="$ROOT/unyt/.devnet/legacy/$REV"
if [ -f "$OUT/holo_airbnb.happ" ]; then
  echo "$OUT/holo_airbnb.happ"
  exit 0
fi

SRC="$(mktemp -d "${TMPDIR:-/tmp}/hh-legacy-XXXXXX")"
trap 'rm -rf "$SRC"' EXIT
git -C "$ROOT" archive "$REV" | tar -x -C "$SRC"

# Share the main build's dependency artefacts when a target dir is configured.
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$ROOT/target}/legacy-$REV"
(cd "$SRC" && RUSTFLAGS='--cfg getrandom_backend="custom" -C link-arg=--allow-undefined' \
  cargo build --release --target wasm32-unknown-unknown --quiet)
mkdir -p "$SRC/target/wasm32-unknown-unknown/release"
for zome in rentals_integrity agent_linking_integrity rentals agent_linking; do
  cp "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/$zome.wasm" "$SRC/target/wasm32-unknown-unknown/release/"
done
(cd "$SRC" && hc app pack workdir --recursive >/dev/null)

current="$(hc dna hash "$ROOT/dnas/rentals/workdir/rentals.dna")"
legacy="$(hc dna hash "$SRC/dnas/rentals/workdir/rentals.dna")"
if [ "$current" != "$legacy" ]; then
  echo "DNA hash differs: $REV has $legacy, this checkout $current (build:happ first?)" >&2
  exit 1
fi

mkdir -p "$OUT"
cp "$SRC/workdir/holo_airbnb.happ" "$OUT/holo_airbnb.happ"
echo "$OUT/holo_airbnb.happ"
