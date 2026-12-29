#!/usr/bin/env bash
# Ensures a project-local Holochain 0.7.1 conductor binary exists at
# <repo>/.tools/holochain-0.7.1/bin/holochain without modifying global ~/.cargo/bin/holochain.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
TARGET_ROOT="$REPO_ROOT/.tools/holochain-0.7.1"
TARGET_BIN="$TARGET_ROOT/bin/holochain"

is_071() {
  local bin="$1"
  [ -x "$bin" ] || return 1
  local ver
  ver="$("$bin" --version 2>/dev/null || true)"
  [[ "$ver" =~ holochain[[:space:]]+0\.7\.([0-9]+) ]] && [ "${BASH_REMATCH[1]}" -ge 1 ]
}

if is_071 "$TARGET_BIN"; then
  echo "Project-local conductor already installed: $TARGET_BIN ($("$TARGET_BIN" --version))"
  exit 0
fi

# Check existing host locations first before compiling from source
for existing in \
  "${HOLOCHAIN_BIN:-}" \
  "$HOME/unyt-tools/holochain-0.7.1/bin/holochain" \
  "$HOME/holochain-0.7.1/bin/holochain"
do
  if [ -n "$existing" ] && is_071 "$existing"; then
    mkdir -p "$TARGET_ROOT/bin"
    cp -p "$existing" "$TARGET_BIN"
    echo "Copied existing compatible conductor from $existing -> $TARGET_BIN ($("$TARGET_BIN" --version))"
    exit 0
  fi
done

mkdir -p "$TARGET_ROOT"
echo "Installing holochain 0.7.1 into $TARGET_ROOT (global ~/.cargo/bin/holochain is untouched)..."
cargo install holochain --version =0.7.1 --locked --root "$TARGET_ROOT"
"$TARGET_BIN" --version
