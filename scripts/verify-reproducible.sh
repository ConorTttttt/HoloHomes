#!/usr/bin/env bash
# Builds one commit twice, from two exported checkouts at different absolute paths (the second
# with a space in it), each with its own cargo target and temporary directories, then byte-compares
# every artefact and checks the DNA identity (docs/REPRODUCIBLE_BUILDS.md).
#
#   scripts/verify-reproducible.sh [rev]          (npm run verify:reproducible; default HEAD)
#
# Builds committed source only: uncommitted changes are not included.
# HH_REPRO_DIR          working directory (default: a new directory under $TMPDIR); kept afterwards
# HH_REPRO_CARGO_HOME_B a separate CARGO_HOME for the second build (dependencies downloaded afresh)
# HH_SKIP_IDENTITY_CHECK=1  compare the two builds only, not release/dna-identity.json
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REV="${1:-HEAD}"
COMMIT="$(git -C "$ROOT" rev-parse --verify "$REV^{commit}")"
WORK="${HH_REPRO_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/hh-repro-XXXXXX")}"
mkdir -p "$WORK"
WORK="$(cd "$WORK" && pwd)"
echo "reproducibility check of $COMMIT in $WORK"

build() { # side, checkout dir, [cargo home]
  local side="$1" dir="$2" cargo_home="${3:-}"
  rm -rf "$dir" "$WORK/dist-$side" "$WORK/tmp-$side"
  mkdir -p "$dir" "$WORK/tmp-$side"
  git -C "$ROOT" archive "$COMMIT" | tar -x -C "$dir"
  echo "== build $side: $dir"
  (
    cd "$dir"
    unset CARGO_TARGET_DIR
    [ -n "$cargo_home" ] && export CARGO_HOME="$cargo_home"
    HH_SOURCE_COMMIT="$COMMIT" HH_SOURCE_MODIFIED=false HH_DIST_DIR="$WORK/dist-$side" HH_SKIP_IDENTITY_CHECK=1 \
      TMPDIR="$WORK/tmp-$side" bash scripts/build-canonical.sh
  )
}

build a "$WORK/a/holohomes"
build b "$WORK/b/second checkout/hh-repro" "${HH_REPRO_CARGO_HOME_B:-}"

node "$ROOT/scripts/release.mjs" compare "$WORK/dist-a" "$WORK/dist-b"
node "$ROOT/scripts/media-release.mjs" compare "$WORK/dist-a" "$WORK/dist-b"
if [ "${HH_SKIP_IDENTITY_CHECK:-0}" != 1 ]; then
  node "$ROOT/scripts/release.mjs" verify-dna --dist "$WORK/dist-a" --identity "$(node "$ROOT/scripts/dna-identity.mjs")"
  node "$ROOT/scripts/media-release.mjs" verify --dist "$WORK/dist-a"
fi
echo "REPRODUCIBLE: $COMMIT builds byte-identically from two locations ($WORK)"
