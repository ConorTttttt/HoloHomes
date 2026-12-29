# Launcher & Optional Service Architecture (`feat/standalone-wallet`)

This document defines HoloHomes' extensible, transport-agnostic architecture for launcher setup, participant onboarding, and optional application services (including future distributed media services investigated independently on `feat/shared-media-distribution`).

> **Scope & status.** This branch does **not** implement the distributed media storage layer and does **not** assume a single media architecture is permanently locked in.
> **Alpha 1.2 update.** On `integration/alpha-1.2` the launcher connects the optional shared-media role (section 8). The transport-agnostic model below is unchanged; the media DNA is one transport, not a lock-in.
> Reconciled read-only with Claude's `docs/MEDIA_LAUNCHER_INTERFACE.md` on `feat/shared-media-distribution` (commit `bb71de8`). See [Section 7](#7-reconciliation-with-docsmedia_launcher_interfacemd) for the exact interface alignment.

---

## 1. Separated Responsibilities

The launcher runtime (`standalone/lib/component-readiness.ts`) and frontend runtime (`ui/src/features/runtime/readinessAndDiagnostics.ts`) explicitly separate seven concerns so optional services can evolve, fail, or be replaced without rewriting onboarding or destabilising wallet settlement:

| # | Responsibility | Backend (`standalone/`) | Frontend (`ui/src/features/runtime/`) | Required for Settlement? |
| --- | --- | --- | --- | --- |
| 1 | **HoloHomes application connection** | `holohomes` (`HoloHomesAppConnectionStatus`) | `deriveHoloHomesConnection()` | Yes |
| 2 | **Participant identity** | `identity` (`ParticipantIdentityStatus`) | `deriveParticipantIdentity()` (keeps Flowsta separate from local keystore) | Yes (keystore key) |
| 3 | **Unyt wallet connection** | `wallet` (`UnytWalletConnectionStatus`) | `deriveUnytWalletConnection()` | Yes |
| 4 | **Optional media service connection** | `media` (`OptionalMediaServiceStatus`) | `deriveOptionalMediaConnection()` | **No** (`required: false`) |
| 5 | **Network membership** | `network` (`NetworkMembershipStatus`) | `deriveNetworkMembership()` | Yes |
| 6 | **Application readiness** | `readiness` (`ApplicationReadinessSummary`) | `deriveApplicationReadiness()` | Evaluates core vs optional independently |
| 7 | **Component diagnostics** | `diagnostics` (`ComponentDiagnosticEntry[]`) | `deriveComponentDiagnosticsSnapshot()` & `ConnectionDiagnosticsPanel.tsx` | Surfaces all components cleanly |

```mermaid
flowchart LR
  subgraph Launcher["Standalone Launcher / Host Shell"]
    BC["StandaloneBridgeController"]
    SR["OptionalServiceRegistry"]
    A1["NetworkDescriptorServiceAdapter"]
    A2["LocalServiceConfigAdapter"]
    A3["ConductorOptionalCellAdapter"]
    CR["buildLauncherArchitectureSnapshot"]
    SR --> A1
    SR --> A2
    SR --> A3
    BC --> SR
    BC --> CR
  end

  subgraph Browser["HoloHomes Web UI (Production)"]
    LB["window.__HH_LAUNCHER_BRIDGE__ / nonce HTTP"]
    WCS["WalletConnectionService"]
    FSR["ApplicationServiceRegistry"]
    CONN["OptionalServiceConnector (plug-in)"]
    DIAG["deriveComponentDiagnosticsSnapshot"]
    UI["ConnectionDiagnosticsPanel & OnboardingModal"]
    WCS --> LB
    WCS --> FSR
    FSR --> CONN
    WCS --> DIAG
    DIAG --> UI
  end

  LB <-->|"/__hh_launcher/* (loopback + nonce)"| BC
```

---

## 2. Transport-Agnostic Optional Service Model

Optional services use the `ServiceTransport` union (`standalone/lib/invite.ts`, `ui/src/features/runtime/serviceTypes.ts`), accommodating any combination of architectures under investigation (HoloMusic, HoloVideo, Holochain Media Core, Holochain MoQ, or independent providers):

| Transport `kind` | When Used | Health / Discovery Behaviour |
| --- | --- | --- |
| `holochain_cell` | Additional Holochain app/role on the participant's conductor | Checks app presence, provisioned role, optional `dnaHash`, and `sameAgentKey` alignment. Issues scoped ephemeral credentials via `buildAppCredentialPayload` only when requested. |
| `native_service` | Local or remote native daemon / sidecar (`http`, `https`, `ws`, `wss`, `moq`, `quic`, `ipc`, `unix`) | Validates URL syntax. For `http:`/`https:`, probes `healthPath` (default `/health`, 2 s timeout). Non-HTTP protocols are marked `available` and probed lazily by their client connector. |
| `external_provider` | One or more independent external provider endpoints | Validates configured endpoint URLs (`available` if all valid, `degraded` if partial, `unavailable` if none). |
| `hybrid` | Combination of `holochain_cell`, `native_service`, and/or `external_provider` | Evaluates each sub-transport independently (`available` if all healthy, `degraded` if at least one healthy, `unavailable` if none). |
| `none` | Explicitly disabled / unconfigured | Honest `not_configured` state; treated as healthy for overall readiness. |

No media storage logic, `media_blobs` DNA assumptions, MoQ port defaults, or provider upload/download implementations are hard-coded into the launcher or onboarding wizard.

---

## 3. Discovery & Registration Mechanisms

`OptionalServiceRegistry` runs adapters in isolated `try/catch` blocks so a failing adapter never breaks discovery of other services or core startup. When multiple sources declare the same `serviceId`, precedence is:

1. `runtime_registration` (programmatic registration via `controller.registerService()` or `registry.registerService()`)
2. `local_config` (`<dataDir>/services.json` or explicit `--services-config <path>` / `HOLOHOMES_SERVICES_CONFIG`)
3. `conductor_discovery` (provisioned non-core optional cells found on the participant's conductor)
4. `network_descriptor` (optional `services` map in schema-2 `network.json`)

### Optional `network.json` Descriptor Field (Backward-Compatible)

Existing schema-2 `network.json` files without `services` remain 100% valid. Communities may optionally advertise services:

```json
{
  "schema": 2,
  "name": "HoloHomes Test",
  "services": {
    "shared-media": {
      "capability": "media",
      "displayName": "Community Media Service",
      "required": false,
      "transport": {
        "kind": "native_service",
        "endpoint": "http://127.0.0.1:48900",
        "protocol": "http",
        "healthPath": "/health",
        "localOnly": true
      }
    }
  }
}
```

### Local Override File (`<dataDir>/services.json` or `--services-config`)

```json
{
  "schema": 1,
  "services": [
    {
      "serviceId": "shared-media",
      "capability": "media",
      "displayName": "Local Media Sidecar",
      "required": false,
      "transport": {
        "kind": "hybrid",
        "transports": [
          { "kind": "holochain_cell", "appId": "holomedia-maya", "roleName": "media", "sameAgentKey": true },
          { "kind": "external_provider", "endpoints": ["https://media-provider.example"], "protocol": "https" }
        ]
      }
    }
  ]
}
```

`holohomes-node.json` (`NodeMarker`) is untouched and remains compatible with `npm run net:join -w unyt`.

---

## 4. Supported Launcher & Frontend Integration Interfaces

### Loopback HTTP Bridge Endpoints (`standalone/server.ts`)

All endpoints enforce loopback-only access (`127.0.0.1` / `::1`), `sec-fetch-site` same-origin checks, `X-HH-Launcher-Nonce`, and `Cache-Control: no-store`:

- `GET /__hh_launcher/services` — returns `ServiceStatusRecord[]` for all discovered optional services.
- `POST /__hh_launcher/services/refresh` — re-runs discovery and health checks without blocking core status.
- `POST /__hh_launcher/services/connect` — body `{ "serviceId": "..." }` — returns a `ServiceConnectionDescriptor`, attaching ephemeral `holochainApp` credentials strictly in memory for `holochain_cell` (or hybrid) targets and `endpoints` for native/provider targets.

### Host Bridge Contract (`window.__HH_LAUNCHER_BRIDGE__`)

`StandaloneLauncherBridge` (`ui/src/features/wallet/walletConnectionTypes.ts`) adds three **optional** methods for backward compatibility with existing launcher hosts:

```ts
listServices?(): Promise<ServiceStatusRecord[]>;
refreshServices?(): Promise<ServiceStatusRecord[]>;
connectService?(serviceId: string): Promise<ServiceConnectionDescriptor>;
```

### Frontend Plug-In Connector (`ApplicationServiceRegistry`)

Future media clients plug in without modifying the 6-step onboarding wizard by registering an `OptionalServiceConnector` on `walletConnection.serviceRegistry`:

```ts
const dispose = walletConnection.serviceRegistry.registerConnector({
  capability: 'media',
  supports: transport => transport.kind === 'holochain_cell' || transport.kind === 'native_service',
  async connect(descriptor, ctx) {
    // For holochain_cell, ctx.authoriseHolochainApp has already authorised ephemeral in-memory creds.
    // For native_service / external_provider, read descriptor.endpoints.
    return {
      serviceId: descriptor.serviceId,
      capability: descriptor.capability,
      client: myMediaClient,
      transport: descriptor.transport,
      disconnect: () => myMediaClient.close(),
    };
  },
});
```

---

## 5. Non-Blocking Readiness & Security Invariants

1. **Optional services never block settlement.** When core HoloHomes and Unyt cells are healthy and `creditStatus === 'active'`, an unavailable or degraded optional service (`required: false`) yields:
   - `readiness.overall === 'ready_with_degraded_optional_services'`
   - `readiness.coreAppReady === true`
   - `readiness.walletReady === true`
   - `readiness.settlementReady === true`
   - `readiness.optionalServicesReady === false`
   - `readiness.degradedOptionalServices` containing the affected `serviceId`s.
2. **Core DNA protection.** `findForeignApps()` only rejects unexpected `holohomes-*` or `unyt-*` apps with mismatched core DNA hashes; optional service hApps (e.g., `holomedia-*` or `media-*`) are never flagged as foreign core apps.
3. **Privilege & credential isolation.** `AdminWebsocket` stays strictly inside the launcher backend. Optional Holochain cell credentials are issued per-service inside `try/catch`, authorised in browser JS memory via `authoriseRuntimeAppPayload()`, and never written to `localStorage` or `participant-profile.json`.
4. **Honest unconfigured state.** When no media service is configured, diagnostics display `Not configured (optional)` rather than faking a connection or treating it as an error.

---

## 6. Resource-Intensive Testing Coordination

Both `feat/standalone-wallet` and `feat/shared-media-distribution` share the same physical development machine. Before launching heavy jobs (`scripts/e2e-standalone.sh`, multi-conductor Unyt suites, `cargo build`, or live Playwright runs):

1. Check for active competing processes:
   ```bash
   ps aux | grep -E "holochain|cargo|playwright|lair|rustc" | grep -v grep || true
   ```
2. Run at most one live conductor / Playwright suite at a time; run lightweight unit tests and TypeScript checks freely without contention.
3. Always use distinct temporary run directories (`HOLOHOMES_STANDALONE_E2E_DIR`) and non-conflicting ports (`HOLOHOMES_OPERATOR_PORT`, `HOLOHOMES_STANDALONE_PORT`).

---

## 7. Reconciliation with `docs/MEDIA_LAUNCHER_INTERFACE.md`

Reviewed read-only from `feat/shared-media-distribution` (commit `bb71de8`):

| Interface Item | Claude's Contract (`MEDIA_LAUNCHER_INTERFACE.md`) | Launcher Architecture Status (`feat/standalone-wallet-v2`) |
| --- | --- | --- |
| **hApp bundle & roles** | Optional `workdir-media/holo_airbnb_media.happ` adds `media` role alongside unchanged `rentals` (`uhC0kc-yCQS…`). Rentals-only hApp continues to work. | **Aligned.** Launcher does not require `media` and keeps `rentals` DNA identity separate. No media DNA hash is hardcoded. |
| **Role detection** | Present iff `appInfo().cell_info` contains `media` role. | **Aligned.** `ConductorOptionalCellAdapter` auto-discovers any provisioned `media` role on `holohomes-*` apps as `holohomes-media-role` (`required: false`, `sameAgentKey: true`). |
| **Network membership** | Same `networkSeed` policy & same bootstrap/relay as `rentals`; no extra ports. | **Aligned.** `OptionalServiceRegistry` reuses the participant's existing conductor; no extra ports or daemons required. |
| **Readiness flags** | Suggests `media.installed` (role present) and `media.ready` (cell provisioned + round-trip succeeds). | **Aligned.** `OptionalMediaServiceStatus` and `ConnectionDiagnosticsSnapshot` expose `mediaInstalled` / `mediaReady` (`installed`, `ready`). |
| **Write-lane isolation** | Media `callZome` goes directly to `media` role and must **not** share booking/escrow write lanes. | **Aligned.** `sharedWriteLanes` in `ui/src/unyt/session.ts` applies strictly to `HoloHomesClient` (`rentals`) and `UnytClient` (`alliance`). |
| **Failure behaviour** | Missing role -> local-only mode; unreachable -> cached photos or "Photo unavailable". Never blocks core stays or wallet settlement. | **Aligned.** Optional media degradation/unavailability yields `ready_with_degraded_optional_services` with `coreAppReady: true`, `walletReady: true`, `settlementReady: true`. |
| **Future transports** | Future HTTP provider or MoQ node would be a separate optional process behind `MediaTransport`. | **Aligned.** `ServiceTransport` already supports `holochain_cell`, `native_service`, `external_provider`, `hybrid`, and `none`. |

---

## 8. Alpha 1.2: the shared-media role in the standalone launcher

Integrated in `ff1d67b` (`standalone/lib/bridge-controller.ts`, `standalone/lib/invite.ts`,
`unyt/lib/media-network.ts`).

| Concern | Behaviour |
|---|---|
| Advertising | `network.json` may carry an optional `media` block (operator started with `--media-dist`): media DNA identity, the network's seeded media DNA hash, combined and provider hApp checksums, `required: false`, `experimental: true`. Networks without it are unchanged. |
| Bundle choice | `planMediaInstall` installs the combined bundle (`holo_airbnb_media.happ`: rentals + media) **only** for a verified, matching offer; otherwise the rentals-only bundle. Both roles receive the community seed. After install the media cell's DNA hash is checked against the network's. |
| Returning participants | Kept exactly as installed. A missing media role is reported as `role_absent` and a different media DNA as `incompatible`; neither is reinstalled, and participant data is never replaced. |
| States | `available`, `synchronising` (installed, no other media peer known yet), `role_absent`, `incompatible`, `not_configured`. Core, wallet and settlement readiness never depend on media. |
| Write lanes | The media cell has its own source chain; launcher diagnostics report `writeLaneIsolated: true`. |
| Providers | `network-node.ts media-provider` runs a media-only hApp (`holo_airbnb_media_provider.happ`) with its own key and no rentals or Unyt cell: no listings, bookings, messages or financial authority (docs/MEDIA_PROVIDER_GUIDE.md). |
| Launcher pages | Standalone launcher pages use an empty, unpersisted placeholder adapter until the participant's session connects, so no demo listings or stock photographs appear. |

Verified in docs/STANDALONE_MEDIA_VERIFICATION.md (production bundle, no `?devnet` shortcuts).

