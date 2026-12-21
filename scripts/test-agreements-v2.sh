#!/usr/bin/env bash
# Runs the booking agreements v2 Sweettests (dnas/rentals/zomes/coordinator/rentals/tests/agreements_v2.rs)
# one test per process, sequentially, each under a memory cap. Each test starts 3-4 in-process
# conductors. Run back to back in one process, the third test has been seen to stall under a
# 5 GB cap, so every test gets a fresh process.
#
# Usage: scripts/test-agreements-v2.sh [test name ...] (default: all three).
# Needs the packed DNA (npm run build:happ). Logs go to $HH_TEST_LOG_DIR (default /mnt/holochain/hh-tmp/agreements-v2).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
LOGS="${HH_TEST_LOG_DIR:-/mnt/holochain/hh-tmp/agreements-v2}"
mkdir -p "$LOGS/tmp"
CAP="${HH_TEST_MEMORY_MAX:-5G}"
TESTS=(
  v2_escrow_lifecycle_deadlines_double_booking_and_inspection
  v2_private_offers_and_automatic_acceptance
  v2_disclosure_no_escrow_and_no_silent_requirements
)
if [ "$#" -gt 0 ]; then TESTS=("$@"); fi
fail=0
for t in "${TESTS[@]}"; do
  unit="hh-agreements-v2-$t"
  echo "== $t"
  if systemd-run --user --scope --unit="${unit//_/-}" -p MemoryMax="$CAP" -p MemorySwapMax=0 -q \
      env TMPDIR="$LOGS/tmp" CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}" RUST_LOG=error \
      timeout 900 cargo test -p rentals --test agreements_v2 "$t" -- --exact --test-threads=1 >"$LOGS/$t.log" 2>&1; then
    grep -E "^test result" "$LOGS/$t.log" | tail -1
  else
    fail=1
    grep -E "panicked|^test result" -A4 "$LOGS/$t.log" | head -20 || true
  fi
done
exit $fail
