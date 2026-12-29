# HoloHomes Desktop Architecture (`feat/desktop-application`)

This document describes the architecture, framework selection, process boundaries, lifecycle management, and future update design of the HoloHomes Alpha 1.3 desktop application (`desktop/`).

---

## 1. Framework Selection & Evidence

Four options were evaluated against the verified Alpha 1.2 codebase (`ddf5ec7`), this Linux host's installed toolchains, and the reference repositories under `/mnt/holochain/`:

| Criterion | **Electron 45.2.3 (Selected)** | Tauri 2 (`runtime-tauri`) | Legacy Holochain Launcher | `kangaroo-electron` |
| --- | --- | --- | --- | --- |
| **Holochain 0.7.1 compatibility** | Runs unmodified `holochain 0.7.1` child binary via existing `unyt/lib/conductor.ts` | Official `tauri-plugin-holochain` links conductor in-process (Rust compile required) | Legacy multi-app launcher deprecated for 0.7 distribution | Template wrapper, still needs custom launcher & Unyt wiring |
| **Reuse of Alpha 1.2 launcher (`standalone/`)** | **100% direct in-process reuse** (`StandaloneBridgeController`, `OptionalServiceRegistry`, `participant-store`, `invite.ts`) | Requires Rust rewrite or shipping a separate Node.js sidecar | Would need custom preload adapter & external Node | Needs porting `standalone/` into template |
| **React production build (`ui/dist`)** | Direct reuse on loopback-only `127.0.0.1:0` static origin | Direct reuse | Direct reuse | Direct reuse |
| **Frontend bridge contract** | `ui/src/features/wallet/launcherBridge.ts` already prefers `window.__HH_LAUNCHER_BRIDGE__` before HTTP fallback | Requires custom Tauri IPC shim | Requires launcher preload | Requires custom IPC shim |
| **Host build readiness (no global installs)** | **Ready**: `electron-v45.2.3-linux-x64.zip` cached at `/mnt/holochain/electron-cache`, `dpkg-deb` + `fakeroot` installed | **Blocked**: `pkg-config` confirmed `webkit2gtk-4.1`, `gtk+-3.0`, and `libsecret-1` `-dev` headers are absent | N/A | Extra template setup |
| **No separate Node.js for users** | Yes (Node embedded in Electron main process) | Yes | No | Yes |
| **OS credential storage** | Built-in `electron.safeStorage` (Linux `gnome_libsecret` / `kwallet*`, macOS Keychain, Windows DPAPI) | Needs extra Rust keyring crate | Custom | Custom |
| **Linux / Windows / macOS support** | Yes (all 3 platforms supported by Electron) | Yes (plus mobile, heavier native toolchain per OS) | Deprecated | Yes |
| **App size (shell overhead)** | Larger (~124 MB zipped Electron runtime) | Smaller (~10–20 MB shell, plus conductor) | Large | Large |
| **Idle UI RAM (excluding conductor)** | Higher (~180–280 MB across main/renderer/GPU) | Lower (~60–90 MB WebKit) | High | High |
| **Maintainability & risk** | Low — minimal additive hooks to Alpha 1.2; zero rewrite | High — Rust port + conductor compile pressure on 30 GiB host | High (deprecated) | Medium |
| **Licence** | MIT (Electron), BSD/MIT/LGPL (Chromium) | MIT / Apache-2.0 | CAL-1.0 | MIT |
| **Future auto-update path** | Signed update feeds (`electron-updater` / OS packages) | Tauri signed updater | External | Manual |

### Reference Repository Findings

- **`ConorTttttt/Holochain_Video`** (`/mnt/holochain/hv-pr10-live-review`): Uses Electron `45.2.3` with a secure loopback-only static HTTP origin (`127.0.0.1:0`), `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, `webSecurity: true`, and strict path-traversal checks. HoloHomes Desktop adopts this exact pattern in `desktop/src/main/static-server.ts` and `desktop/src/main/main.ts`.
- **`ConorTttttt/holochain-music`** (`/mnt/holochain/holochain-music-win/packaging/build-deb.sh`): Uses reproducible `fakeroot dpkg-deb --root-owner-group -Zxz` assembly with fixed timestamps/owners, `/usr/share/applications/*.desktop`, scalable SVG icons, and an explicit package hygiene/checksum step. HoloHomes Desktop adopts this packaging pattern in `desktop/scripts/package-linux.sh`.
- **`ConorTttttt/holochain-moq`**: Keeps peer identity/control plane separated from optional media transport planes. HoloHomes Desktop preserves Alpha 1.2's optional service registry and `holohomes-media-role` isolation (`required: false`).

### Decision & Future Re-evaluation

Electron `45.2.3` is selected for Alpha 1.3 because it delivers a working, secure, zero-rewrite installable desktop application reusing the exact Alpha 1.2 launcher, credential store, and packaging tools already verified on this host. Tauri 2 remains a viable future optimisation target once Linux `-dev` build dependencies are available and the core desktop UX, signing, and update contracts are finalised; the `window.__HH_LAUNCHER_BRIDGE__` / `window.__HH_DESKTOP__` interfaces are transport-agnostic so the React UI will not need rewriting.

---

## 2. Process & Security Architecture

```mermaid
flowchart LR
  subgraph Renderer["Renderer Process (sandboxed, contextIsolation: true)"]
    UI["HoloHomes React UI (ui/dist on 127.0.0.1:0)"]
    LB["launcherBridge.ts -> window.__HH_LAUNCHER_BRIDGE__"]
    DB["desktopBridge.ts -> window.__HH_DESKTOP__"]
    UI --> LB
    UI --> DB
  end

  subgraph Preload["preload.cjs (contextBridge)"]
    IPC["Typed ipcRenderer.invoke / event bridge"]
  end

  subgraph Main["Electron Main Process (Trusted Native Layer)"]
    LM["DesktopLifecycleManager"]
    CS["DesktopCredentialStore (electron.safeStorage)"]
    DM["UnytDependencyManager (SHA-256 verified)"]
    BC["StandaloneBridgeController (in-process)"]
    LOCK["InstanceLock (O_CREAT|O_EXCL)"]
    DIAG["Privacy Diagnostic Redactor"]
    SS["StaticUiServer (127.0.0.1:0, NO /__hh_launcher/*)"]
    LM --> CS
    LM --> DM
    LM --> BC
    LM --> LOCK
    LM --> DIAG
  end

  subgraph Runtime["Managed Child Process"]
    HC["holochain 0.7.1 (--piped stdin passphrase)"]
  end

  LB <--> IPC
  DB <--> IPC
  IPC <--> Main
  BC -->|"AdminWebsocket (internal only)"| HC
  UI -->|"AppWebsocket (ephemeral app token)"| HC
```

### Key Security Boundaries
1. **No HTTP launcher bridge:** `static-server.ts` explicitly returns `404` for `/__hh_launcher/*`. Privileged provisioning calls cross strictly over Electron IPC.
2. **No admin port exposure:** `AdminWebsocket` stays inside the Electron main process. The renderer receives only per-session app credentials through `issueRuntimeSession()`.
3. **No hardcoded dev passphrase in desktop mode:** `DesktopCredentialStore` strictly rejects Electron's `basic_text` fallback and pipes the OS-keyring-protected CSPRNG passphrase to `holochain --piped` over `stdin` only.
4. **No arbitrary command execution from invitations:** Community invitation files are read as pure UTF-8 text (capped at 256 KB) and validated strictly through `standalone/lib/invite.ts`.
5. **Single-instance isolation:** Both Electron's `app.requestSingleInstanceLock()` (scoped per profile `userData`) and an atomic `O_CREAT|O_EXCL` lockfile (`holohomes-desktop.lock`) prevent two conductors from competing for the same data directory.
6. **Owned-process shutdown only:** Closing the app stops only the conductor child PID spawned by that instance (`SIGINT`, the only signal on which holochain 0.7.1 shuts down cleanly, with a 15 s bounded wait, then `SIGKILL` on that PID only; see `docs/RESTART_RECOVERY.md`. Alpha 1.3 replaced the earlier `SIGTERM` stop, which left peers' unresponsive marks and stalled reads for 48–116 s after a restart). Broad `pkill`/`killall` commands are never used.

---

## 3. Minimal Changes to Shared Alpha 1.2 Modules

To preserve Claude's parallel network reliability work and keep zero changes to Rust zomes, Unyt templates, `NETWORK_DEFAULTS`, gossip, timeouts, or retry logic, only small additive options were added:

- **`unyt/lib/conductor.ts`** (`StartOptions`): optional `holochainBin`, `conductorDataDir`, `keystoreDir`, `keystorePassphrase` (defaults to `'devnet-passphrase'` only for legacy devnet/test callers), and `onExit`.
- **`standalone/lib/bridge-controller.ts`** (`BridgeControllerOptions`): optional `unytHappPath`, `allowDeferredUnyt`, `dnaIdentityPath`, `mediaIdentityPath`, `holochainBin`, `keystoreDir`, `conductorDataDir`, `conductorLogFile`, `getKeystorePassphrase`, and `onConductorExit`. Intentional `stop()` nulls `this.conductor` before stopping so clean shutdown never triggers an unexpected-exit alert.
- **`ui/src/adapters/index.ts`**: `standaloneLauncherPage()` recognises `window.__HH_LAUNCHER_BRIDGE__` so desktop mode never flashes mock demo listings before connecting.

---

## 4. Application Update & Compatibility Architecture

HoloHomes distinguishes six independently versioned layers (surfaced read-only in **Account → Desktop application & storage**):

| Layer | Identifier | Update Rule |
| --- | --- | --- |
| **Desktop shell** | `desktop/package.json` version + Electron version | Safe to upgrade in place; preserves XDG participant/keystore data |
| **Frontend UI** | `ui/dist` build bundled with shell | Coupled to shell release; never fetches unverified remote JS |
| **Coordinator zomes** | `holo_airbnb.happ` SHA-256 | Updates bundle checksum without altering DNA hash; no silent reinstall |
| **Integrity DNA (rentals)** | `rentals-dna-identity.json` (`uhC0kc-yCQSH…` experimental) | Breaking change = new network. Never auto-migrated |
| **Optional media DNA** | `media-dna-identity.json` (`uhC0kzpL3xNv…` experimental) | Optional (`required: false`); incompatible version is disabled without touching user data |
| **Unyt wallet component** | Pinned tag + SHA-256 (`v1.0.0-dev.1`, `e8a28319…`) | Downloaded & verified separately; never silently replaced |

Unsigned automatic updates are **disabled** (`autoUpdatesEnabled: false`). A future release channel should use signed OS packages/update manifests with explicit participant confirmation before crossing any DNA boundary.

---

## 5. Optional Media Service Boundary

The desktop shell reuses Alpha 1.2's `OptionalServiceRegistry` and `holohomes-media-role` discovery:
- Reports honest states: `available`, `synchronising`, `temporarily unavailable`, `role_absent`, `incompatible`, or `not_configured`.
- Core marketplace, messaging, booking, and wallet settlement never block on optional media.
- Ordinary desktop participants are never silently enrolled as always-on media storage providers or escrow executors.
