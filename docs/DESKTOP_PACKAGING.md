# HoloHomes Desktop Packaging, Licensing & Update Strategy (`desktop/scripts/package-linux.sh`)

This document covers how HoloHomes Desktop is assembled into local Linux x86_64 artefacts, why `.deb` and portable `.tar.gz` were chosen over AppImage, the dependency redistribution audit, and requirements for Windows and macOS.

> **Not published.** No public GitHub release, APT repository, or binary upload has been performed. Generated installers are ignored by `.gitignore` (`desktop/dist-packages/`).

---

## 1. Experimental Identity Guardrail

`desktop/scripts/package-linux.sh` mirrors `scripts/package-alpha.sh`:
- When `release/experimental/ACTIVE` exists, the script **refuses** to build a canonical release package.
- Building a local experimental test artefact requires passing `--experimental-local`, which stamps:
  - Package version: `0.1.0-alpha.3-experimental`
  - Debian version: `0.1.0~alpha.3+experimental`
  - `resources/holohomes/app-meta.json`: `"experimental": true`
- Every packaged hApp (`holo_airbnb.happ` and optional `holo_airbnb_media.happ`) is SHA-256 verified against `holohomes-manifest.json`, `media-manifest.json`, and its trusted DNA identity file before staging.

---

## 2. Linux Packaging Format Evaluation

| Format | Pros | Cons | Alpha 1.3 Status |
| --- | --- | --- | --- |
| **Debian package (`.deb`)** | Native Ubuntu/Debian installation, declares exact library dependencies, installs desktop launcher entry, multi-res icons, root-owned SUID `chrome-sandbox` (`4755`), reproducible via `fakeroot dpkg-deb --root-owner-group -Zxz` | Debian/Ubuntu family only | **Built & verified** |
| **Portable `.tar.gz`** | Zero root/apt install required, runs directly from extracted directory, useful for isolated testing; wrapper falls back to `--no-sandbox` when `chrome-sandbox` is not root-owned SUID | Does not auto-register desktop menu icon or verify apt deps | **Built & verified** |
| **AppImage** | Single-file distribution across distros | Host uses `libfuse3-4` (Ubuntu 26.04) rather than legacy `libfuse2`; `appimagetool` is not installed; larger self-mount overhead and AppArmor userns friction | **Deferred** (document & revisit when `appimagetool` / static FUSE3 runtime is available) |
| **Flatpak / Snap** | Strong sandboxing | Sandboxing complicates child `holochain` process networking, XDG paths, and keyring access without custom portals | Deferred |

---

## 3. Reproducing the Local Linux Build

```bash
# 1. Build frontend & desktop main process
npm run build -w ui
npm --prefix desktop run build

# 2. Package local experimental artefacts (verifies hApp checksums & runs hygiene audit)
bash desktop/scripts/package-linux.sh \
  --experimental-local \
  --happ-dir /path/to/verified/dist
```

Outputs under `desktop/dist-packages/`:
- `holohomes-desktop_0.1.0~alpha.3+experimental_amd64.deb` (`126,551,144` bytes / ~121 MB, xz-compressed; SHA-256 `52a4bc8c126d1609df5fdf0f1effa957d6896a12bd8b4a2d8ac61fd54ce90fa5`) + `.sha256`
- `holohomes-desktop-0.1.0-alpha.3-experimental-linux-x64.tar.gz` (`171,026,774` bytes / ~164 MB, gzip-compressed; SHA-256 `757010c1ed8501f8c50d1f2cba44ca1ebc130a37ecaa732235ce56c965ebe18e`) + `.sha256`
- `holohomes-desktop-0.1.0-alpha.3-experimental-linux-x64/` (unpacked runnable folder, `400 MB`: `holochain 0.7.1` = `106 MB`, `bundles/` = `5.5 MB`, `ui/dist/` = `8.9 MB`)

### Mandatory Hygiene Audit (Build Gate)
Before creating any archive, `package-linux.sh` fails if it finds:
- `unyt.happ` (excluded for licence compliance — fetched on first run)
- `devnet.json`, `network.json`, `*.sqlite*`, `lair*`, `*.key`, `*.pem`
- Sourcemaps (`*.map`)
- Personal home directory paths (`/home/<user>/`, `/Users/...`, the builder's `$HOME` and the repository path) in `resources/app`, `app-meta.json`, or `ui/dist`

---

## 4. Dependency Distribution & Licensing Audit

| Component | Version | Licence | Bundled? | Notes & Owner Decisions Needed |
| --- | --- | --- | --- | --- |
| **HoloHomes (app & UI)** | `0.1.0-alpha.3-experimental` | *Owner decision required* (no project licence selected by agent) | Yes | Repo contains no selected root LICENSE; owner must decide before any public release |
| **Electron** | `45.2.3` | MIT (Chromium BSD/MIT/LGPL) | Yes | `LICENSES/ELECTRON-LICENSE.txt` and `LICENSES.chromium.html` included |
| **Holochain conductor** | `0.7.1` | CAL-1.0 (Cryptographic Autonomy License) | Yes (local test build) | Notice included (`HOLOCHAIN-CAL-1.0-NOTICE.txt`). Confirm CAL-1.0 source-offer & user-data portability compliance before public redistribution |
| **Lair keystore** | `0.7.1` (in-process inside Holochain) | Apache-2.0 / MIT | Embedded in `holochain` | No separate binary needed |
| **Unyt (`unyt.happ`)** | `v1.0.0-dev.1` | **FSL-1.1-ALv2** | **No** | Excluded just like Alpha 1. Fetched on first run by `UnytDependencyManager` and strictly checked against pinned SHA-256 `e8a283195718bbad94d746ab31cf9a67d452f593ebb67bd8697c36d9aaf72dcd` |
| **Smart Agreement Library** | `b1b5b60` | MIT | No (operator-side only) | Only network operators publish system templates |
| **Third-party media deps** | `maplibre-gl`, `h3-js`, `lucide-react`, `@noble/curves`, etc. | BSD-3 / Apache-2.0 / ISC / MIT | Bundled in `ui/dist` | Standard permissive JS licences |

> **Redistribution blocker:** Confirm HoloHomes' own project licence, CAL-1.0 notice obligations for bundling `holochain`, and whether FSL-1.1-ALv2 allows future optional bundling of `unyt.happ` (or continue verified first-run download permanently).

---

## 5. Windows & macOS Packaging Requirements

- **Windows x64:** Windows build host (or CI runner), Electron `win32-x64`, `holochain.exe` 0.7.1+, NSIS or MSIX installer (`electron-builder`), Authenticode code signing certificate, live DPAPI verification (`safeStorage`).
- **macOS (arm64 / x64):** macOS CI runner, Electron `darwin-arm64`/`x64`, `holochain` 0.7.1+ macOS binaries, `.dmg` / `.zip`, Apple Developer ID signing + notarisation, Keychain verification (`safeStorage`).

---

## 6. Future Update Strategy

Updates are explicitly separated by layer (no silent DNA migration, no unsigned auto-update execution):
1. **Desktop shell + frontend** (`holohomes-desktop` `.deb`/`.dmg`/NSIS): upgrade in place while preserving XDG user data.
2. **Coordinator-only hApp updates:** new `holo_airbnb.happ` SHA-256 with unchanged DNA identity; require explicit user confirmation and never delete source chains.
3. **Integrity DNA changes (rentals or media):** treated as a new community network identity. No automatic migration of Alpha 1 / Alpha 1.2 participants.
4. **Unyt compatibility updates:** bump pinned `tag` + `sha256` together in `desktop/src/main/dependency-manager.ts` and `unyt/devnet/fetch-unyt.sh` and re-run live settlement tests.
