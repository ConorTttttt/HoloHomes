#!/usr/bin/env bash
# Alpha 1.2 standalone media acceptance (e2e/tests/standalone-live-media.spec.ts): a fresh operator
# that advertises shared media (--media-dist dist; its own media cell stays disabled, so the
# independent provider the spec starts is the only always-on photo holder), real standalone launchers
# serving the production ui/dist, and five real photographs with sensitive metadata.
#
#   HOLOHOMES_STANDALONE_E2E_DIR=/mnt/holochain/hh-tmp/<new> HH_MEDIA_PHOTOS_DIR=<make-real-photos.py out> \
#     bash scripts/e2e-standalone-media.sh
#
# Heavy (operator + provider + up to two participant conductors + Chromium): run alone, under a memory cap.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_DIR="${HOLOHOMES_STANDALONE_E2E_DIR:?set HOLOHOMES_STANDALONE_E2E_DIR to a NEW directory}"
if [ -e "$RUN_DIR/operator" ]; then echo "$RUN_DIR was already used: give each run a new directory" >&2; exit 1; fi
mkdir -p "$RUN_DIR"
RUN_DIR="$(cd "$RUN_DIR" && pwd)"
: "${HH_MEDIA_PHOTOS_DIR:?set HH_MEDIA_PHOTOS_DIR (python3 -I e2e/media-live/make-real-photos.py <dir> <photos...>)}"
[ -f "$HH_MEDIA_PHOTOS_DIR/photos.json" ] || { echo "no photos.json in $HH_MEDIA_PHOTOS_DIR" >&2; exit 1; }

for f in holo_airbnb.happ holohomes-manifest.json holo_airbnb_media.happ holo_airbnb_media_provider.happ media-manifest.json; do
  [ -f "$ROOT/dist/$f" ] || { echo "dist/$f missing: run npm run build:canonical first" >&2; exit 1; }
done
node "$ROOT/scripts/media-release.mjs" verify --dist "$ROOT/dist"
[ -f "$ROOT/ui/dist/index.html" ] || npm --prefix "$ROOT" run build -w ui

OP_PORT="${HOLOHOMES_OPERATOR_PORT:-47520}"
OP_DIR="$RUN_DIR/operator"
export HOLOHOMES_STANDALONE_E2E_RUN_DIR="$RUN_DIR"
export HOLOHOMES_OPERATOR_NETWORK_JSON="$OP_DIR/network.json"
export HOLOHOMES_UI_URL="http://127.0.0.1:${HOLOHOMES_STANDALONE_PORT:-48730}"
export HH_MEDIA_PHOTOS_DIR
echo "[e2e-standalone-media] run directory: $RUN_DIR"

OP_PID=""
cleanup() {
  if [ -n "$OP_PID" ] && kill -0 "$OP_PID" 2>/dev/null; then
    kill -TERM -- "-$OP_PID" 2>/dev/null || true
    for _ in $(seq 1 30); do kill -0 "$OP_PID" 2>/dev/null || break; sleep 1; done
    kill -KILL -- "-$OP_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

setsid node "$ROOT/unyt/devnet/network-node.ts" operator \
  --listen "127.0.0.1:$OP_PORT" --public-url "http://127.0.0.1:$OP_PORT" \
  --happ "$ROOT/dist/holo_airbnb.happ" --manifest "$ROOT/dist/holohomes-manifest.json" \
  --media-dist "$ROOT/dist" --data "$OP_DIR" >"$RUN_DIR/operator.log" 2>&1 &
OP_PID=$!
export HOLOHOMES_OPERATOR_PID="$OP_PID"

for _ in $(seq 1 240); do
  grep -q "test executor running" "$RUN_DIR/operator.log" 2>/dev/null && break
  kill -0 "$OP_PID" 2>/dev/null || { echo "[e2e-standalone-media] operator exited early:" >&2; tail -40 "$RUN_DIR/operator.log" >&2; exit 1; }
  sleep 1
done
grep -q "test executor running" "$RUN_DIR/operator.log" || { tail -40 "$RUN_DIR/operator.log" >&2; exit 1; }
grep "shared media enabled" "$RUN_DIR/operator.log"

cd "$ROOT/e2e"
npx playwright test --project=standalone-live --output="$RUN_DIR/test-results" tests/standalone-live-media.spec.ts "$@"
