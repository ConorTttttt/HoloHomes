#!/usr/bin/env bash
# Runs the Playwright browser suites against a throwaway stack.
#
#   bash scripts/e2e.sh mock [playwright args…]   # UI only: no conductor
#   bash scripts/e2e.sh live [playwright args…]   # devnet (conductor, executor, oracle) + UI
#   bash scripts/e2e.sh live-manual [args…]       # the same without the automatic executor: the
#                                                 # specs run executor passes themselves (live-04)
#
# Everything a run creates goes under HOLOHOMES_E2E_DIR (default: a new directory under
# ${TMPDIR:-/tmp}): the devnet's conductor data and devnet.json, screenshots and the logs. A
# developer's own devnet (unyt/.devnet) and its ports are never touched. The devnet runs the
# canonical hApp (dist/holo_airbnb.happ) unless HH_HAPP says otherwise. Only the processes this
# script started are stopped, by their process group.
#
# Needs Node >= 24, holochain >= 0.7.1 (HOLOCHAIN_BIN or scripts/resolve-holochain.sh), the Unyt
# release (npm run fetch -w unyt) and the e2e dependencies (npm ci --prefix e2e). Heavy: run it
# under a memory cap, one at a time (README.md, Tests).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODE="${1:?usage: scripts/e2e.sh mock|live|live-manual [playwright args…]}"
shift
DEMO_FLAGS=()
case "$MODE" in
  mock) PROJECT=mock ;;
  live) PROJECT=live; export HOLOHOMES_E2E_EXECUTOR=auto ;;
  live-manual) PROJECT=live; export HOLOHOMES_E2E_EXECUTOR=manual; DEMO_FLAGS=(--no-executor) ;;
  *) echo "unknown mode: $MODE" >&2; exit 2 ;;
esac

RUN_DIR="${HOLOHOMES_E2E_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/holohomes-e2e.XXXXXX")}"
mkdir -p "$RUN_DIR"
RUN_DIR="$(cd "$RUN_DIR" && pwd)"
if [ -e "$RUN_DIR/devnet" ]; then
  echo "$RUN_DIR/devnet already exists; give each run a new HOLOHOMES_E2E_DIR" >&2
  exit 2
fi
export HOLOHOMES_DEVNET_DIR="$RUN_DIR/devnet"
export HOLOHOMES_SCREENSHOTS_DIR="${HOLOHOMES_SCREENSHOTS_DIR:-$RUN_DIR/screenshots}"
export HOLOHOMES_DEVNET_ADMIN_PORT="${HOLOHOMES_DEVNET_ADMIN_PORT:-47401}"
export HOLOHOMES_DEVNET_APP_PORT="${HOLOHOMES_DEVNET_APP_PORT:-47402}"
export UI_PORT="${UI_PORT:-5175}"
export HOLOHOMES_UI_URL="http://localhost:$UI_PORT"
if [ -z "${HH_HAPP:-}" ] && [ -f "$ROOT/dist/holo_airbnb.happ" ]; then export HH_HAPP="$ROOT/dist/holo_airbnb.happ"; fi
mkdir -p "$HOLOHOMES_SCREENSHOTS_DIR"
echo "[e2e] run directory: $RUN_DIR"
echo "[e2e] hApp: ${HH_HAPP:-$ROOT/workdir/holo_airbnb.happ}"

STACK_PID=""
stop_stack() {
  if [ -n "$STACK_PID" ] && kill -0 "$STACK_PID" 2>/dev/null; then
    # The stack runs in its own process group (setsid); demo.mjs stops its own children on SIGTERM.
    kill -TERM -- "-$STACK_PID" 2>/dev/null || true
    for _ in $(seq 1 30); do kill -0 "$STACK_PID" 2>/dev/null || break; sleep 1; done
    kill -KILL -- "-$STACK_PID" 2>/dev/null || true
  fi
}
trap stop_stack EXIT

if [ "$PROJECT" = live ]; then
  echo "[e2e] executor: $HOLOHOMES_E2E_EXECUTOR"
  setsid node "$ROOT/scripts/demo.mjs" "${DEMO_FLAGS[@]}" >"$RUN_DIR/stack.log" 2>&1 &
  STACK_PID=$!
  ready="HoloHomes + Live Unyt Devnet Demo Ready"
else
  setsid npm --prefix "$ROOT/ui" run dev -- --port "$UI_PORT" --strictPort >"$RUN_DIR/stack.log" 2>&1 &
  STACK_PID=$!
  ready="Local:"
fi
for _ in $(seq 1 240); do
  grep -q "$ready" "$RUN_DIR/stack.log" 2>/dev/null && break
  if ! kill -0 "$STACK_PID" 2>/dev/null; then echo "[e2e] the stack exited; see $RUN_DIR/stack.log" >&2; tail -30 "$RUN_DIR/stack.log" >&2; exit 1; fi
  sleep 1
done
grep -q "$ready" "$RUN_DIR/stack.log" || { echo "[e2e] the stack did not become ready in 4 min" >&2; exit 1; }
echo "[e2e] stack ready at $HOLOHOMES_UI_URL"

cd "$ROOT/e2e"
npx playwright test --project="$PROJECT" --output="$RUN_DIR/test-results" "$@"
