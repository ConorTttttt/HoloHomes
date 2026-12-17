#!/usr/bin/env bash
# Wrapper invoked by `hc-spin` via ELECTRON_BINARY so Chromium actually receives
# software-WebGL flags (Electron does not read ELECTRON_EXTRA_LAUNCH_ARGS).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REAL_ELECTRON="${HOLOHOMES_REAL_ELECTRON:-}"

if [ -z "$REAL_ELECTRON" ]; then
  SEARCH_DIR="$SCRIPT_DIR"
  for _ in 1 2 3 4 5 6; do
    if [ -x "$SEARCH_DIR/node_modules/.bin/electron" ]; then
      REAL_ELECTRON="$SEARCH_DIR/node_modules/.bin/electron"
      break
    fi
    PARENT="$(dirname "$SEARCH_DIR")"
    [ "$PARENT" = "$SEARCH_DIR" ] && break
    SEARCH_DIR="$PARENT"
  done
fi

if [ -z "$REAL_ELECTRON" ]; then
  REAL_ELECTRON="$(command -v electron || true)"
fi

if [ -z "$REAL_ELECTRON" ]; then
  echo "electron-wrapper.sh: could not locate electron binary" >&2
  exit 1
fi

exec "$REAL_ELECTRON" "$SCRIPT_DIR/electron-bootstrap.cjs" "$@"
