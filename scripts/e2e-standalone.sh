#!/usr/bin/env bash
# Runs the live Standalone Wallet & First-Run Onboarding Playwright suite against:
#   1. A real `net:operator` bootstrap/relay + conductor + executor (canonical dist/holo_airbnb.happ)
#   2. Real `standalone/server.ts` participant launcher processes serving production `ui/dist/`
#      (NO Vite dev server, NO `?devnet=` URL parameters, NO predefined guest/host identities).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [ -n "${HOLOHOMES_STANDALONE_E2E_DIR:-}" ]; then
  RUN_DIR="$HOLOHOMES_STANDALONE_E2E_DIR"
elif [ -d "/mnt/holochain/hh-work" ] && [ -w "/mnt/holochain/hh-work" ]; then
  RUN_DIR="$(mktemp -d "/mnt/holochain/hh-work/e2e-standalone.XXXXXX")"
else
  RUN_DIR="$(mktemp -d "${TMPDIR:-/tmp}/holohomes-standalone-e2e.XXXXXX")"
fi
mkdir -p "$RUN_DIR"
RUN_DIR="$(cd "$RUN_DIR" && pwd)"

OP_PORT="${HOLOHOMES_OPERATOR_PORT:-47500}"
OP_DIR="$RUN_DIR/operator"
# Uses Alpha 1.1 shared NETWORK_DEFAULTS (10s bootstrap poll, 15s agent-info refresh,
# 20s min publish interval, 60s request timeout) unless explicitly overridden in env.
export HOLOHOMES_STANDALONE_E2E_RUN_DIR="$RUN_DIR"
export HOLOHOMES_OPERATOR_NETWORK_JSON="$OP_DIR/network.json"
export HOLOHOMES_SCREENSHOTS_DIR="${HOLOHOMES_SCREENSHOTS_DIR:-$ROOT/docs/screenshots}"
export HOLOHOMES_UI_URL="http://127.0.0.1:${HOLOHOMES_STANDALONE_PORT:-48710}"

if [ ! -f "$ROOT/dist/holo_airbnb.happ" ] || [ ! -f "$ROOT/dist/holohomes-manifest.json" ]; then
  echo "Canonical artefacts missing in dist/; run \`npm run build:canonical\` first." >&2
  exit 1
fi
if [ ! -f "$ROOT/ui/dist/index.html" ]; then
  echo "Production UI missing in ui/dist/; building now..."
  npm --prefix "$ROOT" run build -w ui
fi

mkdir -p "$HOLOHOMES_SCREENSHOTS_DIR"
echo "[e2e-standalone] run directory: $RUN_DIR"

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
  --listen "127.0.0.1:$OP_PORT" \
  --public-url "http://127.0.0.1:$OP_PORT" \
  --happ "$ROOT/dist/holo_airbnb.happ" \
  --manifest "$ROOT/dist/holohomes-manifest.json" \
  --data "$OP_DIR" \
  >"$RUN_DIR/operator.log" 2>&1 &
OP_PID=$!
export HOLOHOMES_OPERATOR_PID="$OP_PID"

for _ in $(seq 1 180); do
  if [ -f "$HOLOHOMES_OPERATOR_NETWORK_JSON" ] && grep -q "test executor running" "$RUN_DIR/operator.log" 2>/dev/null; then
    break
  fi
  if ! kill -0 "$OP_PID" 2>/dev/null; then
    echo "[e2e-standalone] operator exited early; log:" >&2
    tail -40 "$RUN_DIR/operator.log" >&2
    exit 1
  fi
  sleep 1
done

if ! grep -q "test executor running" "$RUN_DIR/operator.log" 2>/dev/null; then
  echo "[e2e-standalone] operator did not become ready in 3 min; log:" >&2
  tail -40 "$RUN_DIR/operator.log" >&2
  exit 1
fi
echo "[e2e-standalone] operator ready; network.json at $HOLOHOMES_OPERATOR_NETWORK_JSON"

cd "$ROOT/e2e"
npx playwright test --project=standalone-live --output="$RUN_DIR/test-results" "$@"
