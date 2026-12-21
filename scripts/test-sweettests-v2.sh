#!/usr/bin/env bash
# Runs the rentals Sweettests against the experimental booking-agreements-v2 DNA, one test per
# process, sequentially, each inside a memory-capped systemd user scope.
#
# Preserves the 8 Alpha 1.3 v1-escrow tests untouched behind the `legacy-alpha-1-3-tests` Cargo
# feature (run those against the frozen Alpha 1.3 DNA on `integration/alpha-1.3`).
#
# Logs go to $HH_TEST_LOG_DIR (default /mnt/holochain/hh-tmp/alpha-1.4/sweettests).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
LOGS="${HH_TEST_LOG_DIR:-/mnt/holochain/hh-tmp/alpha-1.4/sweettests}"
mkdir -p "$LOGS/tmp"
CAP="${HH_TEST_MEMORY_MAX:-5G}"
TARGET_DIR="${CARGO_TARGET_DIR:-/mnt/holochain/cargo-target}"

declare -a SUITES=(
  "availability"
  "bookings"
  "gallery"
  "geo_search"
  "identity"
  "v2_features"
  "private_locations"
  "private_messaging"
  "agreements_v2"
  "agreements_v2_compat"
)

if [ "$#" -gt 0 ]; then
  SUITES=("$@")
fi

passed=0
failed=0
for suite in "${SUITES[@]}"; do
  echo "=== suite: $suite ==="
  list_out="$(CARGO_TARGET_DIR="$TARGET_DIR" cargo test -p rentals --test "$suite" -- --list)"
  mapfile -t tests < <(printf '%s\n' "$list_out" | awk -F': test$' '/: test$/ { print $1 }')
  if [ "${#tests[@]}" -eq 0 ]; then
    echo "  (no active v2 tests in $suite)"
    continue
  fi
  for t in "${tests[@]}"; do
    unit="hh-a14-st-${suite//_/-}-${t//_/-}"
    # Truncate unit name if very long for systemd
    unit="${unit:0:80}"
    log="$LOGS/${suite}__${t}.log"
    echo "  -- $suite::$t"
    if systemd-run --user --scope --unit="$unit" -p MemoryMax="$CAP" -p MemorySwapMax=0 -q \
        env TMPDIR="$LOGS/tmp" CARGO_TARGET_DIR="$TARGET_DIR" CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}" RUST_LOG=error \
        timeout 900 cargo test -p rentals --test "$suite" "$t" -- --exact --test-threads=1 >"$log" 2>&1; then
      grep -E "^test result" "$log" | tail -1
      passed=$((passed + 1))
    else
      echo "  FAIL: $suite::$t (see $log)"
      grep -E "panicked|^test result" -A4 "$log" | head -20 || true
      failed=$((failed + 1))
    fi
  done
done

echo "=== Sweettest summary: passed=$passed failed=$failed ==="
[ "$failed" -eq 0 ]
