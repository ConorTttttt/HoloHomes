#!/usr/bin/env bash
# Builds the Holo Web Conductor add-on with the changes Firefox for Android needs.
set -euo pipefail

if [[ $# != 1 || -e "$1" ]]; then
  echo "Usage: $0 NEW_CHECKOUT_DIRECTORY" >&2
  exit 2
fi
patch=$(cd "$(dirname "$0")/.." && pwd)/mobile/hwc-firefox-android.patch

git clone https://github.com/Holo-Host/holo-web-conductor.git "$1"
cd "$1"
# The same upstream commit Imposter's browser release uses.
git checkout --detach 0c391226e78769d44ccb4661881ed8998b15f903
git apply "$patch"
npm ci
npm run build:firefox --workspace @hwc/extension
echo "Add-on: $PWD/packages/extension/dist-firefox"
