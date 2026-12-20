# HoloHomes Desktop Installation Guide (Alpha 1.3 Experimental)

> **Experimental local test build.** This build runs the Alpha 1.2 experimental rentals DNA (`uhC0kc-yCQSH7wgR2RtWsxGERabwV7JdaLkahBGWzEVQkKY1Qh4cy`) and optional shared-media DNA (`uhC0kzpL3xNvACIRnO4Yj--jzOikhlKTdS2gnUTD9mR79XeDKoNjm`). Test communities use **HHT test credits with no monetary value** and a trusted test escrow executor. No public release has been published.

---

## 1. What Participants Do **Not** Need

An ordinary participant operating the packaged Linux desktop app does **not** need:
- Git, Rust, Cargo, or Nix
- A separately installed Node.js runtime
- A terminal or Vite dev server
- Manual Holochain conductor configuration or admin ports
- Developer URL parameters (`?devnet=...`)

---

## 2. Linux x86_64 Requirements

### Runtime System Libraries
The `.deb` declares these standard desktop libraries (present on standard Ubuntu/Debian GNOME/KDE desktops):
- `libgtk-3-0t64` (or `libgtk-3-0`)
- `libnss3`
- `libasound2t64` (or `libasound2`)
- `libsecret-1-0`
- `libgbm1`
- `libxss1`
- Recommended for automatic passphrase storage: `gnome-keyring` (or `kwalletd5` / `kwallet6`)

### Hardware & Network
- Linux x86_64 desktop session (Wayland or X11)
- RAM: 4 GB free recommended (Electron UI shell + managed Holochain conductor)
- Disk: ~1.5 GB for installed app + verified Unyt download + participant database & photo cache
- Internet access once on first run to fetch the pinned `unyt.happ` (`v1.0.0-dev.1`, ~5.3 MB) from GitHub Releases and verify its SHA-256 digest (or a pre-configured `HOLOHOMES_UNYT_DOWNLOAD_URL` local mirror on airgapped test LANs)

---

## 3. Installing & Launching on Linux

### Option A: Debian Package (`.deb`)
```bash
sudo apt install ./holohomes-desktop_0.1.0~alpha.3+experimental_amd64.deb
```
Launch **HoloHomes** from your desktop application menu, or run:
```bash
holohomes-desktop
```
The package installs:
- `/opt/holohomes-desktop/` (application, Electron runtime, UI bundle, verified hApps, Holochain `0.7.1`, icons, licences)
- `/usr/bin/holohomes-desktop` (launcher wrapper)
- `/usr/share/applications/holohomes-desktop.desktop` (desktop menu entry)
- `/usr/share/icons/hicolor/*/apps/holohomes-desktop.{png,svg}` (multi-resolution icons)

### Option B: Portable Archive (`.tar.gz`)
```bash
tar -xzf holohomes-desktop-0.1.0-alpha.3-experimental-linux-x64.tar.gz
./holohomes-desktop-0.1.0-alpha.3-experimental-linux-x64/holohomes-desktop
```
On Ubuntu 24.04/26.04 systems where extracted unprivileged `chrome-sandbox` is not root-owned SUID, the wrapper script detects this and automatically passes `--no-sandbox`.

### Isolated Test Profiles (Running Host & Guest Side by Side)
Two windows cannot share the same participant data directory. To run deliberate isolated test profiles concurrently:
```bash
holohomes-desktop --profile host-test
holohomes-desktop --profile guest-test
```
Optional launch flags:
- `--profile <name>`: isolates data, keystore, config, cache, logs, and single-instance lock under `profiles/<name>/`
- `--data-dir <abs-path>`: places all 4 XDG roots under a custom absolute directory
- `--invite <path/to/network.json>`: preloads a community invitation for Step 3
- `--no-media`: disables the optional combined media bundle for testing rentals-only mode
- `--unyt-url <url>`: overrides the Unyt download mirror (HTTPS or loopback HTTP only; **strictly SHA-256 verified**)

---

## 4. Persistent Data Locations (Linux XDG)

For the default profile:

| Category | Directory | Clearable? |
| --- | --- | --- |
| Participant data & conductor DB | `~/.local/share/holohomes/participant/` | No (identity, listings, bookings, messages) |
| Local signing keystore | `~/.local/share/holohomes/keystore/` | No (keys) |
| Verified bundles (Unyt) | `~/.local/share/holohomes/bundles/` | No (re-fetched if missing) |
| Config & OS credential metadata | `~/.config/holohomes/` | No |
| Cached property photos | `~/.cache/holohomes/media/` | **Yes** (via **Settings → Clear media cache**) |
| Temporary downloads | `~/.cache/holohomes/downloads/` | Staging only |
| Diagnostic logs | `~/.local/state/holohomes/logs/` | Local troubleshooting |

Clearing the media cache removes only temporary local photo copies. Participant identity, bookings, messages, and financial records are never deleted automatically.

---

## 5. First-Run Setup Journey

1. **Welcome** — Explains HoloHomes peer-to-peer stays and test-network scope.
2. **Prepare application** — Verifies bundled Holochain `0.7.1`, downloads & SHA-256-verifies `unyt.happ` (`v1.0.0-dev.1`), and unlocks OS credential storage (`gnome_libsecret` / KWallet).
3. **Identity** — Creates your local handle/display name (and explains optional Flowsta Vault verification and current device-loss limitations).
4. **Join a community** — Use **Choose invitation file…** (native file picker), drag-and-drop `network.json`, paste JSON/QR code, or scan a QR image. Review community name, DNA verification status, currencies, and test-network warnings before joining.
5. **Wallet** — Provisions paired HoloHomes + Unyt cells (with optional `media` role when advertised and matching) under one shared agent key, checks actual HHT credit limits and balances.
6. **Ready** — Open Explore, Hosting, or Travel Wallet. Closing and reopening HoloHomes restores the exact same identity, community, balances, bookings, and messages.

---

## 6. Windows & macOS Requirements (Not Yet Built)

This milestone targets **Linux x86_64** first. Future builds require:
- **Windows x64:** Windows build host or Wine cross-packaging, Electron Windows binary, `holochain.exe` (`0.7.1+`), DPAPI verification (`safeStorage`), NSIS/MSIX installer, Authenticode code signing (SmartScreen).
- **macOS (arm64 / x64):** macOS build host, Electron macOS bundle, `holochain` macOS binary (`0.7.1+`), Keychain verification (`safeStorage`), `.dmg` packaging, Apple Developer ID signing & notarisation.
