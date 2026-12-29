#!/usr/bin/env bash
# Resolves a Holochain conductor binary >= 0.7.1 without modifying the global installation.
# Order:
#   1. $HOLOCHAIN_BIN (if set and >= 0.7.1)
#   2. <repo>/.tools/holochain-0.7.1/bin/holochain
#   3. $HOME/unyt-tools/holochain-0.7.1/bin/holochain
#   4. $HOME/holochain-0.7.1/bin/holochain
#   5. holochain on PATH (only if >= 0.7.1)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

is_compatible() {
  local bin="$1"
  [ -n "$bin" ] || return 1
  if [ ! -x "$bin" ] && ! command -v "$bin" >/dev/null 2>&1; then
    return 1
  fi
  local ver
  ver="$("$bin" --version 2>/dev/null || true)"
  if [[ "$ver" =~ holochain[[:space:]]+0\.7\.([0-9]+) ]]; then
    local patch="${BASH_REMATCH[1]}"
    if [ "$patch" -ge 1 ]; then
      return 0
    fi
  fi
  return 1
}

if [ -n "${HOLOCHAIN_BIN:-}" ]; then
  if is_compatible "$HOLOCHAIN_BIN"; then
    printf '%s\n' "$HOLOCHAIN_BIN"
    exit 0
  fi
  echo "HOLOCHAIN_BIN='$HOLOCHAIN_BIN' is missing or older than holochain 0.7.1" >&2
  exit 1
fi

candidates=(
  "$REPO_ROOT/.tools/holochain-0.7.1/bin/holochain"
  "$HOME/unyt-tools/holochain-0.7.1/bin/holochain"
  "$HOME/holochain-0.7.1/bin/holochain"
)

if command -v holochain >/dev/null 2>&1; then
  candidates+=("$(command -v holochain)")
fi

for candidate in "${candidates[@]}"; do
  if is_compatible "$candidate"; then
    printf '%s\n' "$candidate"
    exit 0
  fi
done

echo "No compatible holochain (>= 0.7.1) binary found." >&2
echo "Run: bash scripts/install-holochain-0.7.1.sh" >&2
exit 1
