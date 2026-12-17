#!/usr/bin/env bash
# Downloads the pinned Unyt release that the HoloHomes integration is built and tested against,
# and verifies every file against the sha256 digests GitHub publishes for those release assets.
#
#   unyt.happ / alliance.dna  — the Unyt hApp (DNA "alliance", zome "transactor"), from
#                               https://github.com/unytco/unyt-sandbox/releases/tag/v1.0.0-dev.1
#   smart_agreement_library   — the library templates the network setup publishes
#                               (__system_credit_limit_computation, __system_transaction_fee_collection),
#                               pinned to the commit unyt-app pins as its submodule.
#
# Bump UNYT_TAG and the digests together, then re-run `npm run test:live --workspace unyt`.
set -euo pipefail

UNYT_TAG="v1.0.0-dev.1"
HAPP_SHA256="e8a283195718bbad94d746ab31cf9a67d452f593ebb67bd8697c36d9aaf72dcd"
DNA_SHA256="5ef488a86689d4135004937b691b4896e9d2a53ede64de43a0165896e152658e"
LIBRARY_REPO="https://github.com/unytco/smart_agreement_library.git"
LIBRARY_COMMIT="b1b5b60cf1f917b8871d283f1832897b77ef3e47"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENDOR="$HERE/vendor"
mkdir -p "$VENDOR"
cd "$VENDOR"

fetch() {
  local name="$1" sha="$2"
  if [ -f "$name" ] && echo "$sha  $name" | sha256sum --check --status; then
    echo "ok      $name (cached)"
    return
  fi
  curl -fsSL -o "$name.part" \
    "https://github.com/unytco/unyt-sandbox/releases/download/$UNYT_TAG/$name"
  echo "$sha  $name.part" | sha256sum --check --status || {
    echo "sha256 mismatch for $name from $UNYT_TAG" >&2
    rm -f "$name.part"
    exit 1
  }
  mv "$name.part" "$name"
  echo "fetched $name ($UNYT_TAG)"
}

fetch unyt.happ "$HAPP_SHA256"
fetch alliance.dna "$DNA_SHA256"

if [ ! -d smart_agreement_library/.git ]; then
  git clone --quiet "$LIBRARY_REPO" smart_agreement_library
fi
git -C smart_agreement_library fetch --quiet origin "$LIBRARY_COMMIT" 2>/dev/null || true
git -C smart_agreement_library checkout --quiet "$LIBRARY_COMMIT"
echo "ok      smart_agreement_library @ ${LIBRARY_COMMIT:0:7}"
echo "$UNYT_TAG" > VERSION
