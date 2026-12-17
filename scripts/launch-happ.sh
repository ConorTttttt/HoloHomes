#!/usr/bin/env bash
# Wraps `hc-spin` to avoid two environment-specific Electron crashes seen in dev:
#
# 1. If ELECTRON_RUN_AS_NODE is set (common when this shell descends from another
#    Electron app, e.g. VS Code's integrated terminal), hc-spin's spawned `electron`
#    binary runs as plain Node instead of launching a GUI, and crashes trying to read
#    `electron.app.isPackaged` on the resulting non-Electron `electron` module.
# 2. On some Wayland sessions, Electron's GPU process segfaults outright (VA-API /
#    Vulkan-vs-wayland-ozone driver issues). Falling back to XWayland with software
#    GL rendering avoids it, at the cost of a little rendering performance — a fine
#    trade for a dev UI. This is scoped to Wayland sessions only, so a native X11
#    desktop (or a Wayland one that doesn't hit this) is left untouched.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

case "${TMPDIR:-}" in
  ""|/tmp|/tmp/*)
    export TMPDIR="$HOME/.hc-tmp"
    ;;
esac
mkdir -p "$TMPDIR"

unset ELECTRON_RUN_AS_NODE

if [ "${XDG_SESSION_TYPE:-}" = "wayland" ]; then
  unset WAYLAND_DISPLAY XDG_SESSION_TYPE
  export LIBGL_ALWAYS_SOFTWARE=1
fi

# Some Linux GPU/VA-API combinations cause Electron/Chromium to
# blocklist WebGL2 or crash its GPU process. HoloHomes uses MapLibre,
# so force Chromium onto the software ANGLE renderer via ELECTRON_BINARY,
# because hc-spin spawns Electron directly and does not forward ELECTRON_EXTRA_LAUNCH_ARGS.
if [ -z "${ELECTRON_BINARY:-}" ]; then
  export ELECTRON_BINARY="$SCRIPT_DIR/electron-wrapper.sh"
fi

# The DNA is built with hdk 0.7.1 / hdi 0.8.1 (to share a conductor with the Unyt hApp), which a
# 0.7.0 conductor cannot run. Point HOLOCHAIN_BIN at a holochain >= 0.7.1 if the one on PATH is older.
if [ -n "${HOLOCHAIN_BIN:-}" ]; then
  exec hc-spin --holochain-path "$HOLOCHAIN_BIN" "$@"
fi
exec hc-spin "$@"
