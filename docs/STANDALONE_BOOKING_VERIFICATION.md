# Alpha 1.2 Standalone Booking & Wallet Verification Report

This report records the verification of the **Standalone Wallet port to Alpha 1.1 (`feat/standalone-wallet-v2`)**, based explicitly on `origin/integration/alpha-1.1` (`13e16a8`). The previous `feat/standalone-wallet` branch remains preserved and pushed separately at `ce6bd70`.

> **Honest Scope Statement**
> All live tests in this report ran through the **developer-assisted standalone Node launcher** (`standalone/server.ts`) serving the production React bundle (`ui/dist/`), on **one physical Linux machine over loopback** using **HHT test credits** and a **trusted test executor**. This verifies the end-to-end protocol and UI flow without `?devnet=`, Vite dev servers, or predefined keys — it is **not** a finished consumer desktop installer and is **not** production financial readiness.

---

## 1. Deployment & Readiness Distinctions

| Category | Current Status | Details |
|---|---|---|
| **Developer-assisted standalone launch** | **Verified** | Runs `standalone/server.ts` on Node 24 + Holochain `0.7.1` serving `ui/dist/` on `127.0.0.1` with a nonce-authenticated `/__hh_launcher/*` bridge. Requires developer toolchain and explicit CLI flags (`--data`, `--happ`, `--manifest`, `--ui-dist`). Not a consumer desktop installer. |
| **Packaged desktop application** | **Not yet shipped** | No Tauri/Electron wrapper, OS code signing, auto-updater, bundled Holochain/lair binaries, or OS keychain integration exist yet. |
| **Independent wallet provisioning** | **Verified (test network)** | Each participant creates a distinct Holochain agent identity and paired `holohomes-<handle>` + `unyt-<handle>` cells inside their own persistent `--data` directory and lair keystore. Zero predefined keys, zero shared signing keys, zero browser-stored secrets. |
| **Test-community membership** | **Verified (test network)** | Participants join via a schema-2 `network.json` invite (or `holohomes-invite:v1` URI) pointing to an operator-run `kitsune2-bootstrap-srv` + relay + test executor, and request authorised HHT mutual-credit test limits. |
| **Production financial readiness** | **Not ready** | Uses HHT test credits (`HHT-GBP`, `HHT-EUR`, `HHT-USD`) with no monetary value and a single trusted test executor (`holohomes-ops`). Production settlement requires real liquidity/currency rails, legal/compliance review, multi-executor/escrow governance, and external security audit. |

### Supported Launch Procedure (Developer-Assisted)

```bash
# Prerequisites: Node 24+, Holochain 0.7.1+, kitsune2-bootstrap-srv, built dist/ & ui/dist/
export HOLOCHAIN_BIN=/path/to/holochain-0.7.1/bin/holochain

# Build production UI and verify canonical/experimental DNA artefacts
npm run build -w ui
npm run verify:dna
npm run verify:artefacts -- --happ dist/holo_airbnb.happ --manifest dist/holohomes-manifest.json

# Start an isolated participant launcher (repeat with separate --data and --port per participant)
node standalone/server.ts \
  --data /mnt/holochain/hh-work/participant-maya \
  --port 48700 \
  --happ dist/holo_airbnb.happ \
  --manifest dist/holohomes-manifest.json \
  --ui-dist ui/dist
```

Open `http://127.0.0.1:48700` directly in a browser (no `?devnet=` query string and no Vite dev server).

---

## 2. DNA Identity & Manifest Verification

Hardcoded Alpha 1 DNA assumptions were removed across `standalone/` and `ui/`. Expected DNA identity is resolved dynamically via `scripts/dna-identity.mjs` (and injected at Vite build time as `__HH_EXPECTED_DNA_IDENTITY__`).

| Verification Check | Result | Recorded Value |
|---|---|---|
| Active experimental release descriptor | **Passed** | `release/experimental/private-messaging-dna-identity.json` (`experimental-private-messaging-1`, `EXPERIMENTAL`) |
| `npm run verify:dna` | **Passed** | `uhC0kc-yCQSH7wgR2RtWsxGERabwV7JdaLkahBGWzEVQkKY1Qh4cy` |
| `npm run verify:artefacts` (`dist/holo_airbnb.happ`) | **Passed** | hApp sha256 `b7299fabd40d9a1ae7355b453e0e36a91e9f3a3d7d0059e29c0a0b9f726ed7d4`; 4 zomes match `dist/holohomes-manifest.json` |
| Network-seed modifier verification | **Passed** | Observed in Run 12 (`operator.log`): base DNA `uhC0kc-yCQSH7wgR2RtWsxGERabwV7JdaLkahBGWzEVQkKY1Qh4cy` → seeded `uhC0kuq7ieq2F3k99ngyyPHO1cC5UubqbWZ_fTK3VEz0XBYy_Bozo` (seed `holohomes-test-mxtt1nxf`); Unyt DNA `uhC0kxs-zx6htKK4IH1dVQZR08HuBAKdESYz9xQ-7QkKE7c-faCyb` |
| Alpha 1 wrong-DNA invite refusal | **Passed** | `standalone-live-onboarding.spec.ts` refused Alpha 1 hash `uhC0k18eo63w7zqkRpSijxb0LnP4RpjoHkssbhYhA3pvy0cAW8Ax4` with plain-language incompatibility alert leaving existing identity/data untouched |
| Pre-canonical (schema 1) invite refusal | **Passed** | Refused with `invite-incompatible-alert`; zero automatic replacement of identity, installed apps, or keystore |
| Experimental DNA UI labeling | **Passed** | UI explicitly displays `Experimental DNA verified` / `experimental DNA: experimental-private-messaging-1` |

---

## 3. Alpha 1.1 Feature Preservation & Conflict Resolution

All Alpha 1.1 capabilities were preserved during integration into `feat/standalone-wallet-v2`:

- **Private property locations & encrypted arrival information**: Public listings expose coarse H3 areas only; exact address, postcode, and access codes are encrypted for confirmed eligible guests and revealed on demand.
- **Private messaging**: Uses `send_private_message`, `get_conversation_messages`, `sync_private_messages`, and `clearConversationStore()`. Zero deprecated plaintext messaging APIs (`send_message`, `get_messages_for_booking`, `setAllMessages`, `allMessages`) exist in `ui/src/App.tsx`.
- **Property visibility & host dashboard**: Host visibility lifecycle, listing wizard, and completeness panels preserved.
- **Exact signed pricing & financial reconciliation**: Preserves `releasedNotArrived` state, independent RAVE verification, incoming payout collection, and exact micro-unit decimal arithmetic.
- **Per-cell write serialisation**: `ui/src/unyt/session.ts` applies `sharedWriteLanes` on both devnet and standalone `HoloHomesClient` + `UnytClient`.
- **Identity-scoped state**: Switching or reconnecting resets decrypted conversations and identity-scoped state.
- **Post-reconnect bug discovered & fixed during Alpha 1.2 verification**:
  - `standalone/lib/bridge-controller.ts`: Returning-participant startup previously awaited `refreshCreditSnapshot()` synchronously before `server.listen()`, which could block past 120 s on a cold-start DHT read (`get_my_current_applied_credit_limit`). Now scheduled asynchronously after startup with a bounded 15 s timeout and clean cancellation in `stop()`.
  - `ui/src/App.tsx`: A WebSocket disconnect during an in-flight `pollLiveActivity()` could leave `pollInFlightRef.current = true` across adapter replacement, stalling `Messages` on `Synchronising conversations…`. Replaced with generation-tracked `pollInFlightGenRef`, reset on adapter/identity change, plus an immediate `Messages` fetch when `conversationsLoaded === false`.

---

## 4. Complete 20-Step Live Standalone Booking Journey

Verified by `e2e/tests/standalone-live-booking.spec.ts` (Run 12, run dir `/mnt/holochain/hh-work/e2e-standalone-v2-booking-12`, **1 passed in 6.5m**) using two independent `standalone/server.ts` processes (`participant-host-clara` and `participant-guest-liam`) serving the production `ui/dist/` bundle:

1. Operator established the isolated test community (`holohomes-test-mxtt1nxf`) with `kitsune2-bootstrap-srv`, relay, and `holohomes-ops` executor.
2. Host (`host-clara` / Clara) completed 6-step standalone onboarding with her own persistent keystore and distinct `uhCAk…` key.
3. Guest (`guest-liam` / Liam) completed 6-step standalone onboarding with his own persistent keystore and distinct `uhCAk…` key (`hostKey !== guestKey`).
4. Host created **Canal Row Standalone Townhouse** (50 GBP/night, 0 cleaning fee, 0% weekend surcharge) and saved encrypted arrival info (`18 Fictional Regent Canal Row, NW1 8XX`, door code `STANDALONE-9421`, release window `720` h = `MAX_RELEASE_HOURS`).
5. Guest discovered the listing publicly; verified street name, postcode, and door code do **not** appear in public page text.
6. Guest sent an encrypted private enquiry (`Hi Clara, is early bag drop possible…`).
7. Host received the enquiry in `Messages` and replied privately (`Hi Liam, yes — bag drop from 11:00 works cleanly.`).
8. Guest requested a 3-night GBP stay (`150` nights + `50` deposit + `5` fee = **`205 HHT-GBP`** authoritative quote).
9. Host accepted using Unyt escrow.
10. Guest reviewed the authoritative quotation breakdown in `Trips -> Upcoming`.
11. Guest authorised payment (`205 HHT-GBP`).
12. Executor locked test funds (`operator.log`: `executed locked`, `locked recorded` after 1 transient `DepMissingFromDht` retry).
13. Booking confirmed on both Guest and Host views (`Confirmed: your payment is locked`).
14. Guest opened the live arrival guide (zero `mock-arrival-badge`), decrypted `Fictional Regent Canal Row` / `NW1 8XX`, clicked reveal, and confirmed `STANDALONE-9421`.
15. Guest checked in and checked out (`Stay complete` under `Trips -> Past`) and immediately sent a concurrent private message (`Checked out — thanks Clara!`) alongside settlement.
16. Executor settled the agreement (`operator.log`: `executed settled`, `settled recorded`, `collected 1 fee payout(s)`).
17. Host collected her payout → **`150 HHT-GBP`**.
18. Guest collected the deposit return → **`-155 HHT-GBP`**.
19. Both wallets reconciled idempotently on refresh (no duplicate credits/debits) and USD remained isolated at **`0 HHT-USD`**.
20. Both standalone launchers stopped and restarted on the exact same `--data` directories:
    - Both retained their exact `AgentPubKey`s (`hostKey`, `guestKey`).
    - Returning Guest wallet restored **`-155 HHT-GBP`**.
    - Guest survived a controlled WebSocket drop and reconnected cleanly via `Reconnect` (`diagnostics-reconnect-btn`).
    - Guest retained past booking history and decrypted encrypted arrival code `STANDALONE-9421`.
    - Both sides retained the persisted GBP Enquiry conversation (`replyText`) and delivered a live post-restart message.
    - Guest shut down completely while Host remained online and sent an offline message; Guest restarted and caught up with the offline message.
    - Guest `localStorage` contained zero `privateKey`, `signingKey`, `capSecret`, or `APP_INTERFACE_TOKEN` values.

### Separate Cancellation & Refund Scenario (EUR)

Within the same live standalone run:
- Host created **Canal Row EUR Refund Studio** (60 EUR/night, 0 cleaning, 0% weekend surcharge).
- Guest requested a 2-night stay (**`185 HHT-EUR`**) and authorised payment; executor locked funds (`executed locked`, `locked recorded` after 1 transient `must_get_valid_record` retry).
- Executor process group (`HOLOHOMES_OPERATOR_PID`) was paused with `SIGSTOP` for 5 seconds while Guest cancelled for full refund, then resumed with `SIGCONT`.
- Executor recovered and executed `guest_cancelled_full_refund`; Guest collected refund → **`0 HHT-EUR`**, Host remained **`0 HHT-EUR`**.
- GBP balances remained completely isolated (`-155 HHT-GBP` guest / `150 HHT-GBP` host).

---

## 5. Network Reconnection & Catch-Up Measurements

Shared Alpha 1.1 test-network settings (`unyt/lib/conductor.ts`, `NETWORK_DEFAULTS`) are inherited directly by `standalone/lib/bridge-controller.ts` via `startLocalConductor()`:
- `HOLOHOMES_AGENT_INFO_REFRESH_MS`: `15000` (15 s)
- `HOLOHOMES_MIN_PUBLISH_INTERVAL_MS`: `20000` (20 s)
- `HOLOHOMES_BOOTSTRAP_POLL_MAX_MS`: `10000` (10 s)
- `HOLOHOMES_REQUEST_TIMEOUT_S`: `default` (Holochain 60 s kept)

Raw measurements recorded in `/mnt/holochain/hh-work/e2e-standalone-v2-booking-12/reconnection-metrics.json` (`2026-12-19T02:35:55.565Z`):

| Measurement | Observed Value | Notes |
|---|---|---|
| `executorInterruptionSettlementMs` | **13,014 ms** (13.0 s) | Includes controlled 5.0 s `SIGSTOP`/`SIGCONT` executor pause through cancel → refund collection |
| `dualParticipantRestartStartupMs` | **7,824 ms** (7.8 s) | Stop Host + start both Host & Guest standalone launchers/conductors on persisted `--data` dirs |
| `returningParticipantWalletReadyMs` | **62,631 ms** (62.6 s) | Reload returning Guest UI → `Wallet connected` + `-155 HHT-GBP` (bounded by Holochain 60 s cold-start `request_timeout_s`) |
| `wsDisconnectReconnectMs` | **915 ms** (0.9 s) | From clicking `Reconnect` after unblocking WebSocket proxy → `Wallet connected` |
| `postRestartMessageDeliveryMs` | **65,163 ms** (65.2 s) | First live message sent after dual restart becoming readable on Guest (consistent with `docs/NETWORK_RELIABILITY.md` 65–68 s restart bound) |
| `offlineMessageCatchUpMs` | **8,914 ms** (8.9 s) | Message written while Guest was shut down (Host online) arriving after Guest launcher restarted |
| `operatorExecutorHealthy` | `true` | Executor remained healthy and processed both settlements cleanly |

> **Caveat:** These are single-run measurements on one Linux host over loopback (`127.0.0.1`) with one local bootstrap/relay server. They are **not** latency guarantees for WAN/internet deployments, NAT traversal, mobile sleep, or multi-relay topologies.

---

## 6. Optional Media Service Integration Readiness

Reconciled read-only against Claude's `docs/MEDIA_LAUNCHER_INTERFACE.md` (`b4cb7f1` on `feat/shared-media-distribution`) without modifying Claude's branch or external media repositories:

- `OptionalServiceRegistry` (`standalone/lib/service-registry.ts`) keeps 7 separated readiness/diagnostics responsibilities (`holohomes`, `identity`, `wallet`, `media`, `network`, `readiness`, `diagnostics`).
- `ConductorOptionalCellAdapter` auto-discovers any provisioned `media` role on `holohomes-*` apps (`holohomes-media-role`, `required: false`, `sameAgentKey: true`) with **no hardcoded experimental media DNA hash**.
- Exposes `installed` / `ready` (`mediaInstalled`, `mediaReady`) flags on `OptionalMediaServiceStatus` and `ConnectionDiagnosticsSnapshot`.
- Media calls remain isolated from booking/escrow `sharedWriteLanes`.
- Confirmed in live onboarding and booking tests: unconfigured/unavailable media (`Not configured (optional)`) never blocks identity setup, wallet provisioning, booking management, private messaging, payment reconciliation, or existing reservations.

---

## 7. Regression Test Inventory vs Alpha 1.1 Baseline

| Suite | Alpha 1.1 Baseline | `feat/standalone-wallet-v2` | Status |
|---|---|---|---|
| Standalone unit tests (`standalone/test/*.test.ts`) | — (new) | **8 / 8** | Passed |
| Standalone typecheck (`tsc -p standalone/tsconfig.json --noEmit`) | — (new) | Clean (exit 0) | Passed |
| UI unit tests (`npm run test -w ui`) | 165 | **175 / 175** (+10 standalone/runtime) | Passed |
| Unyt unit tests (`npm run test:unit -w unyt`) | 99 | **99 / 99** | Passed |
| Unyt typecheck (`npm run typecheck -w unyt`) | Clean | Clean (exit 0) | Passed |
| Production UI build (`npm run build -w ui`) | Clean | Clean + 0 `DevEscrowPanel`/`@holohomes-devnet`/`?devnet` refs | Passed |
| Mock Playwright suite (`bash scripts/e2e.sh mock`) | 24 | **26 / 26** (+2 standalone onboarding) | Passed |
| Live standalone onboarding (`standalone-live-onboarding.spec.ts`) | — (new) | **1 / 1** (2.0m) | Passed |
| Live 20-step standalone booking (`standalone-live-booking.spec.ts`) | — (new) | **1 / 1** (6.5m) | Passed |

### Unverified / Skipped Cases (Explicitly Reported)

- **Packaged desktop app installers** (`.AppImage`, `.dmg`, `.msi`) — not implemented yet.
- **Multi-machine WAN / NAT / relay-hop reconnection** — only single-machine loopback measured.
- **Live optional media cell end-to-end tests** — deferred to Claude's `feat/shared-media-distribution` branch; launcher discovery is unit-tested against mocked `AppInfo`.
- **Zero-arc (`target_arc_factor: 0`) standalone participants** — not exercised in this milestone.
- **Real fiat / non-test Unyt production liquidity & multi-executor governance** — out of scope for Alpha 1.2.
- **Automated `live-01`..`live-07` hc-spin/devnet suite re-run** — preserved intact on the branch base (`13e16a8`) and covered by shared unit/mock suites plus the full standalone live 20-step booking & refund test; not duplicated here to respect shared-machine conductor budget.

---

## 8. Remaining Dependencies for an Installable Consumer Desktop App

1. **Desktop shell & packaging**: Tauri/Electron wrapper bundling signed Holochain `0.7.1+`, `lair-keystore`, and `ui/dist/` with OS-specific installers and auto-update channel.
2. **OS keychain & encrypted recovery**: Replace the test-only `devnet-passphrase` piped into lair with OS-protected keyring storage plus user-controlled encrypted backup/recovery flow.
3. **Production community & release manifests**: Signed canonical release manifests (replacing experimental `experimental-private-messaging-1` descriptor), hosted HTTPS/WSS bootstrap & relay infrastructure with persistent peer identity (upstream kitsune2 improvement for faster restarts).
4. **Media cell / service packaging**: Final selection and bundling decision once `feat/shared-media-distribution` concludes.
5. **Production financial & compliance readiness**: Multi-executor/federated escrow operations, dispute resolution SLAs, real payment rails, and independent security/cryptography audit.
