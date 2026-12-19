# Standalone Wallet Provisioning (Alpha 1.2 on Alpha 1.1 Experimental DNA)

This document specifies the standalone participant wallet provisioning architecture ported onto `integration/alpha-1.1` (`feat/standalone-wallet-v2`), dynamic trusted DNA identity resolution, shared network reconnection defaults, separated service diagnostics, and remaining Holochain Launcher dependencies.

> **Test credits only.** HHT-GBP, HHT-EUR, and HHT-USD are non-monetary mutual-credit test units on a private test network. Escrow settlement uses a trusted test executor (`holohomes-ops`).
> **Not a consumer desktop installer.** Running `standalone/server.ts` from a checkout is a **developer-assisted standalone launch**, distinct from a packaged desktop application, production financial readiness, or a general public network.

---

## 1. Verified Capabilities & Privilege Boundaries

Audit of the Alpha 1 codebase (`ui/src/unyt/session.ts`, `ui/src/features/wallet/`, `ui/src/features/onboarding/`, `ui/src/features/account/`, `unyt/devnet/network-node.ts`, `unyt/lib/conductor.ts`, `unyt/lib/network.ts`, `scripts/launch-happ.sh`):

| Operation | Where It Can Run | Reason |
| --- | --- | --- |
| Start/stop Holochain conductor & Lair keystore | Launcher / Node runtime (`standalone/server.ts`) | Requires local process spawning & keystore passphrase |
| `generateAgentPubKey`, `listApps`, `installApp`, `enableApp` | Launcher (`AdminWebsocket`) | Conductor administrative API must never be exposed to browser tabs |
| `authorizeSigningCredentials`, `issueAppAuthenticationToken` | Launcher (`AdminWebsocket`) | Scopes ephemeral zome-call tokens strictly to this participant's cells |
| Enforce canonical hApp sha256 & DNA identity before install | Launcher (`bridge-controller.ts`) + Client (`inviteParser.ts`) | Prevents joining pre-canonical or mismatched networks |
| Read `rentals` / `agent_linking` zome data | React app (`AppWebsocket` via `HolochainAdapter`) | Standard participant app interface |
| Call Unyt `init()`, `getCurrentGlobalDefinition()`, `initiateCreditCheck()`, `getLedger()`, `getMyCurrentAppliedCreditLimit()`, `getIncomingRaves()`, `getHistory()`, `createReceiptFromRave()` | React app or Launcher (`AppWebsocket` via `UnytClient`) | Standard Unyt `transactor` externs on participant's own cell |
| Parse `network.json` / `holohomes-invite:v1:` QR URIs & validate schema | React app (`inviteParser.ts`) & Launcher (`invite.ts`) | Public descriptor contains no secrets |

### Core Pairing & Identity Rules

1. **Same `AgentPubKey` across both cells**: A participant's HoloHomes app (`holohomes-<handle>`, role `rentals`) and Unyt app (`unyt-<handle>`, role `alliance`) MUST be installed under the exact same `AgentPubKey` in the participant's Lair keystore.
2. **Never copy executor or progenitor identities**: Provisioning explicitly rejects any key matching `network.executor` or `network.unyt.progenitor`, and blocks reserved handles (`holohomes-ops`, `admin`, `unyt-admin`, `operator`, `executor`, `system`, `ops`).
3. **Zero secrets in `localStorage`**: Private keys live in the conductor's Lair keystore. Ephemeral app auth tokens and cell signing credentials exist only in browser JS memory (`ui/src/unyt/session.ts`), fetched over a loopback-only, nonce-authenticated (`X-HH-Launcher-Nonce`), `Cache-Control: no-store` endpoint (`POST /__hh_launcher/session`).
4. **Dynamic trusted DNA identity (no hardcoded Alpha 1 DNA)**: Both `standalone/lib/bridge-controller.ts` and `ui/vite.config.ts` (`__HH_EXPECTED_DNA_IDENTITY__`) resolve the expected DNA identity through `scripts/dna-identity.mjs` (`release/experimental/ACTIVE` -> `release/experimental/private-messaging-dna-identity.json` on Alpha 1.1: `uhC0kc-yCQSH7wgR2RtWsxGERabwV7JdaLkahBGWzEVQkKY1Qh4cy`, honestly labeled `EXPERIMENTAL`). When a build manifest (`--manifest` or adjacent `holohomes-manifest.json`) exists, both `dna.hash` and `happ.sha256` are cross-verified before opening participant data.
5. **Shared Alpha 1.1 write serialisation & network defaults**: `ui/src/unyt/session.ts` attaches `sharedWriteLanes` to both devnet and standalone `HoloHomesClient` and `UnytClient`. `standalone/lib/bridge-controller.ts` calls `startLocalConductor()` from `unyt/lib/conductor.ts`, automatically inheriting Alpha 1.1's `NETWORK_DEFAULTS` (15 s agent-info refresh, 20 s republish interval, 10 s bootstrap poll, 60 s Holochain request timeout) with zero duplicated configuration logic.

### Deployment Distinctions

| Category | Status in `feat/standalone-wallet-v2` |
| --- | --- |
| **Developer-assisted standalone launch** | Supported (`node standalone/server.ts` + `dist/holo_airbnb.happ` + `ui/dist/`) |
| **Packaged desktop application** | Not yet shipped — requires official Holochain Launcher / Electron / Tauri host implementing `window.__HH_LAUNCHER_BRIDGE__` |
| **Independent wallet provisioning** | Supported per participant via isolated `--data` directory, keystore, and paired `holohomes-*` + `unyt-*` cells |
| **Test-community membership** | Supported via schema-2 `network.json` or `holohomes-invite:v1:` QR URI validation |
| **Production financial readiness** | Not ready — HHT test credits only, trusted `holohomes-ops` test executor, experimental DNA |

---

## 2. Supported Runtime Environments

| Runtime Environment | Wallet Provisioning | Live Unyt Ledger | How Detected |
| --- | --- | --- | --- |
| **HoloHomes Standalone Launcher** (`standalone/server.ts` serving `ui/dist/`) | Supported | Supported (paired local conductor) | `<meta name="hh-launcher-nonce">` or `window.__HH_LAUNCHER_BRIDGE__` |
| **External Holochain Launcher with bridge** (`window.__HH_LAUNCHER_BRIDGE__`) | Supported via bridge contract | Supported | `window.__HH_LAUNCHER_BRIDGE__` |
| **Standard `hc-spin` / Holochain Launcher without Unyt bridge** | Not available (honest `NoWallet`) | Only if Unyt cell injected | `window.__HC_LAUNCHER_ENV__` without bridge |
| **Local Test Devnet** (`npm run devnet -w unyt` + `npm run dev -w ui` + `?devnet=<agent>`) | Pre-provisioned by devnet | Supported (dev builds only) | `import.meta.env.DEV && ?devnet=` |
| **Plain Browser Preview** (`npm run dev -w ui` or static `ui/dist/` without launcher) | Not available (honest `NoWallet`) | Optional `?walletScenario=` mock preview only | No launcher env, no devnet |

Production builds (`ui/dist/`) contain **zero** `?devnet=` bootstrap code, **zero** `@holohomes-devnet` endpoints, and **zero** `DevEscrowPanel` references.

---

## 3. Architecture & File Layout

```text
standalone/
├── package.json
├── tsconfig.json
├── server.ts                        # Loopback HTTP server serving ui/dist + /__hh_launcher/*
├── lib/
│   ├── invite.ts                    # Schema-2 network.json & holohomes-invite:v1: URI validation
│   ├── participant-store.ts         # holohomes-node.json (net:join compatible) & non-secret profile
│   └── bridge-controller.ts         # Conductor lifecycle, cell detection, pairing, credit check
└── test/
    └── standalone.test.ts           # Unit tests for invite parsing, validation, store & security

ui/src/features/wallet/
├── walletConnectionTypes.ts         # 11-state union, StandaloneLauncherBridge, diagnostics types
├── inviteParser.ts                  # Browser-safe invite/URI parser + BarcodeDetector QR helper
├── launcherBridge.ts                # Detects window.__HH_LAUNCHER_BRIDGE__ or nonce HTTP bridge
├── walletConnectionService.ts       # Typed connection controller & diagnostics derivation
├── useWalletConnection.ts           # React hook binding connection state to App & WalletPage
├── ConnectionDiagnosticsPanel.tsx   # User-friendly status & recovery actions
└── TestCreditOnboardingCard.tsx     # HHT-GBP / HHT-EUR / HHT-USD credit capacity & pending UI
```

---

## 4. Typed Wallet Connection State Machine

`WalletConnectionService` (`ui/src/features/wallet/walletConnectionService.ts`) models these states:

- `NoWallet`: No launcher bridge or Unyt cell is available in the current session.
- `DetectingWallet`: Checking for an existing conductor/wallet or devnet session.
- `WalletAvailable`: Existing compatible `holohomes-<handle>` + `unyt-<handle>` cells detected; ready to issue a runtime session without re-installing.
- `NetworkRequired`: Standalone launcher is running on a fresh data directory and awaits a community invitation (`network.json` or QR invite).
- `Provisioning`: Launcher is starting the conductor, generating/reusing one `AgentPubKey`, installing both hApps, verifying DNA hashes, running `unyt.init()`, waiting for `GlobalDefinition`, and running `initiateCreditCheck()`.
- `Connecting`: Activating ephemeral in-memory `AppWebsocket` session and verifying live Unyt ledger connectivity.
- `Connected`: Live HoloHomes + Unyt session verified and active.
- `Synchronising`: Cells are installed and running, while community `EscrowService` records or DHT gossip are still converging (never misreported as failed or double-counted).
- `Disconnected`: Conductor or WebSocket connectivity was lost; persisted identity is retained and never silently replaced.
- `IncompatibleNetwork`: Invitation or existing data directory failed canonical DNA (`uhC0k18eo63w7zqkRpSijxb0LnP4RpjoHkssbhYhA3pvy0cAW8Ax4`), hApp sha256, or schema-2 checks.
- `SetupFailed`: Provisioning failed (e.g., invalid input or unreachable bootstrap); retryable without creating duplicate installations.

### Duplicate Prevention & Directory Binding

- `StandaloneBridgeController` checks `<dataDir>/holohomes-node.json` (same schema as `npm run net:join -w unyt`) **before** starting the conductor: directories bound to another `networkSeed`, another `happSha256`, another handle, or pre-canonical builds are refused untouched.
- `provision()` checks `admin.listApps({})` first and `WalletConnectionService.provisionAndConnect()` checks `bridge.getStatus()` before provisioning, so repeated calls reuse the existing paired cells and never duplicate installations.

---

## 5. Identity Persistence & Restart Behaviour

- On restart of `standalone/server.ts` against the same `--data` directory:
  1. `StandaloneBridgeController.initialize()` detects `holohomes-node.json`, `network.json`, and `conductor/`, verifies canonical DNA & hApp checksums, starts the persisted conductor, and verifies both cells share the same `AgentPubKey`.
  2. `ui/src/main.tsx` calls `restorePersistedStandaloneSession()` **before** mounting React, immediately restoring `window.__HC_LAUNCHER_ENV__` and the in-memory Unyt session with zero URL parameters.
  3. Because a restarted Holochain conductor changes its kitsune2 transport identity and peers can take 5–60s to re-discover it (`docs/NETWORK_TOPOLOGY.md`), `ui/src/unyt/session.ts` races `hh.getEscrowServices()` (10s) and—once `unyt.whoami()` confirms the local Unyt cell is live—falls back to the persisted `network.json` escrow service metadata so the participant's Travel Wallet and balances load immediately.

---

## 6. Authorised HHT Test Credit Allocation

Unyt uses **mutual-credit issuance** rather than central token minting (`unyt/lib/network.ts`):

- The network operator publishes `__system_credit_limit_computation` in the `GlobalDefinition` with a fixed per-unit limit (default `5000` in `net:operator`, `1000` in `devnet`) across `HHT-GBP` (`0`), `HHT-EUR` (`1`), and `HHT-USD` (`2`).
- During provisioning—or on demand via `TestCreditOnboardingCard`—the participant's Unyt cell calls `unyt.initiateCreditCheck()` and queries `unyt.getMyCurrentAppliedCreditLimit()` + `unyt.getLedger()`.
- No privileged funding keys exist in the UI or standalone launcher. If `GlobalDefinition` gossip or operator approval has not completed yet, the UI displays a clear **Pending approval / activation** state (`creditStatus = 'pending_approval'`).
- `TestCreditOnboardingCard` clearly separates **Available balance**, **Mutual-credit capacity**, and **Escrowed funds** per currency.

---

## 7. Remaining Holochain Launcher Dependencies

To bring standalone provisioning directly into an official Holochain Launcher / Electron / Tauri shell without running `standalone/server.ts`, the launcher host must implement `StandaloneLauncherBridge` (`ui/src/features/wallet/walletConnectionTypes.ts`) and expose it on `window.__HH_LAUNCHER_BRIDGE__`:

```ts
export interface StandaloneLauncherBridge {
  getStatus(): Promise<LauncherStatusSnapshot>;
  setIdentity(input: { handle: string; displayName?: string }): Promise<LauncherStatusSnapshot>;
  validateInvite(rawInvite: string): Promise<InviteValidationReport>;
  provision(input: { rawInvite: string; handle?: string; displayName?: string }): Promise<LauncherStatusSnapshot>;
  issueRuntimeSession(): Promise<StandaloneRuntimeSession>;
  runCreditCheck(): Promise<CreditCheckOutcome>;
  reconnect(): Promise<LauncherStatusSnapshot>;
  // Optional service discovery methods (see docs/LAUNCHER_SERVICE_ARCHITECTURE.md)
  listServices?(): Promise<ServiceStatusRecord[]>;
  refreshServices?(): Promise<ServiceStatusRecord[]>;
  connectService?(serviceId: string): Promise<ServiceConnectionDescriptor>;
}
```

See [docs/LAUNCHER_SERVICE_ARCHITECTURE.md](LAUNCHER_SERVICE_ARCHITECTURE.md) for the separated 7-component architecture and transport-agnostic optional service discovery (`--services-config`, `<dataDir>/services.json`, optional `network.json` `services`, and `/__hh_launcher/services*`).

Required launcher host capabilities behind that bridge:
1. Bundle or fetch the pinned `unyt.happ` alongside `holo_airbnb.happ` (Holochain `>= 0.7.1`).
2. Allow installing `unyt-<handle>` with `roleProperties.alliance.progenitor_pubkey` and both hApps with `networkSeed` under the **same** `AgentPubKey`.
3. Configure the conductor's bootstrap/relay URLs from the validated `network.json` descriptor (per-community isolation).
4. Keep `AdminWebsocket` inside the launcher's privileged backend; pass only scoped app auth tokens & in-memory cell credentials via `issueRuntimeSession()` (or sign zome calls via Electron/Tauri IPC).

---

## 8. Known Limitations

- **Single community per `--data` directory**: Switching to a different test community requires a separate `--data` directory (enforced by `holohomes-node.json`).
- **QR camera/image scanning**: `decodeQrFromImageFile()` relies on browser `BarcodeDetector`; browsers without `BarcodeDetector` fall back gracefully to uploading `network.json` or pasting `holohomes-invite:v1:...` URIs.
- **No direct fiat/production currency**: HHT credits remain non-monetary test units (`docs/KNOWN_LIMITATIONS.md`).
- **Full booking settlement flow in standalone E2E**: The live standalone E2E suite verifies onboarding, live Unyt ledger & credit limits, restart persistence, disconnect/reconnect, and identity isolation; full multi-party stay payment/settlement remains covered by `scripts/e2e.sh live` and `unyt/test/live/13-network-booking.test.ts` + `14-network-interruptions.test.ts`.

---

## 9. Testing Instructions

Always ensure Node `>= 24` is on `PATH` and Holochain `0.7.1` is resolved (`HOLOCHAIN_BIN` or `.tools/holochain-0.7.1`).

### Unit Tests & Production Build (No Conductor)

```bash
npm run test -w ui
npm --prefix standalone test
./node_modules/.bin/tsc -p standalone/tsconfig.json
npm run test:unit -w unyt && npm run typecheck -w unyt
npm run build -w ui
```

### Mocked Browser E2E Suite (Simulated Browser Preview, No Conductor)

```bash
npm ci --prefix e2e
bash scripts/e2e.sh mock
```

Covers `mock-wallet.spec.ts` and `mock-standalone-onboarding.spec.ts` (6-step wizard, invite/URI validation, incompatible network rejection, interrupted setup resume across reload, mobile `390×844` layout, honest `NoWallet` diagnostics).

### Live Standalone Wallet E2E Suite (Real Operator + Standalone Launcher + Production `ui/dist/`)

```bash
npm run build -w ui
bash scripts/e2e-standalone.sh
```

Starts a real `net:operator` (`dist/holo_airbnb.happ`), launches `standalone/server.ts` serving `ui/dist/`, and verifies live onboarding, real Unyt ledger credit limits, `localStorage` security, server/conductor restart persistence, WebSocket disconnect/reconnect, and second-participant identity isolation.

### Manual Standalone Run

Terminal 1 (Operator):
```bash
npm run net:operator -w unyt -- --listen 127.0.0.1:47300 --public-url http://127.0.0.1:47300 \
  --happ dist/holo_airbnb.happ --manifest dist/holohomes-manifest.json
```

Terminal 2 (Participant):
```bash
npm run build -w ui
node standalone/server.ts --data ./my-participant-data --port 48700 --happ dist/holo_airbnb.happ
# Optional: --services-config ./services.json (or set HOLOHOMES_SERVICES_CONFIG)
# Open http://127.0.0.1:48700/ (no URL parameters needed)
```
