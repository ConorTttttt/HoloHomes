#!/usr/bin/env bash
# The canonical HoloHomes build (docs/REPRODUCIBLE_BUILDS.md): refuses a non-canonical toolchain or
# cargo configuration, builds and packs the hApp, writes the distribution directory and checks the
# DNA identity against release/dna-identity.json.
#
#   scripts/build-canonical.sh            (npm run build:canonical)
#
# HH_DIST_DIR   output directory (default ./dist): holo_airbnb.happ, rentals.dna, wasm/,
#               holohomes-manifest.json (reproducible), build-info.json (time, CI run), SHA256SUMS;
#               and the optional media artefacts: media.dna, holo_airbnb_media.happ, media-manifest.json,
#               MEDIA_SHA256SUMS (scripts/media-release.mjs).
# HH_SKIP_IDENTITY_CHECK=1   build and write the manifest without comparing the DNA identity
#               (scripts/verify-reproducible.sh compares builds with each other instead).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
export HH_CANONICAL_STRICT=1
bash "$ROOT/scripts/build-happ.sh"

# shellcheck source=canonical-env.sh
source "$ROOT/scripts/canonical-env.sh"
DIST="${HH_DIST_DIR:-$ROOT/dist}"
CONFIG="$(mktemp "${TMPDIR:-/tmp}/hh-build-config-XXXXXX")"
trap 'rm -f "$CONFIG"' EXIT
hh_config_description >"$CONFIG"
rm -rf "$DIST"
node "$ROOT/scripts/release.mjs" manifest --dist "$DIST" --config "$CONFIG"
# The optional media DNA and the combined rentals+media hApp, beside (never inside) the rentals manifest.
node "$ROOT/scripts/media-release.mjs" stage --dist "$DIST"
if [ "${HH_SKIP_IDENTITY_CHECK:-0}" != 1 ]; then
  node "$ROOT/scripts/release.mjs" verify-dna --dist "$DIST"
  node "$ROOT/scripts/media-release.mjs" verify --dist "$DIST"
fi
