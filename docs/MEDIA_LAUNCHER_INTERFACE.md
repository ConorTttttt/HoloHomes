# Media ↔ standalone launcher interface

HoloHomes media is **optional**: the app must run, and photographs must degrade honestly to "this device
only", when the media cell is absent. **Implemented in Alpha 1.2** (`integration/alpha-1.2`): the standalone
launcher (`standalone/lib/bridge-controller.ts`, `invite.ts`, `service-registry.ts`), the operator's
`network.json` `media` block (`unyt/lib/media-network.ts`) and the always-on provider mode
(docs/MEDIA_PROVIDER_GUIDE.md). Section 6 lists what was built.

## 1. Application and roles
* hApp bundle: `workdir-media/holo_airbnb_media.happ` (built by `npm run build:happ`, which also still builds
  the unchanged `workdir/holo_airbnb.happ`).
* Roles: `rentals` (unchanged DNA `uhC0kc-yCQSH7wgR2RtWsxGERabwV7JdaLkahBGWzEVQkKY1Qh4cy`) and `media`
  (DNA `uhC0kzpL3xNvACIRnO4Yj--jzOikhlKTdS2gnUTD9mR79XeDKoNjm`, **experimental**,
  `release/experimental/shared-media-dna-identity.json`, `provisioning: create`,
  `deferred: false`, `clone_limit: 0`).
* **Identity is separate.** The media DNA hash is recorded in `release/experimental/` style, never in
  `release/dna-identity.json`. The combined hApp checksum changes; the rentals DNA does not.
* Detection: the UI treats media as present iff `appInfo().cell_info` contains the `media` role. A launcher may
  therefore keep installing the rentals-only hApp and everything still works (photos stay local).

## 2. Network membership
* The media cell must use the **same network seed policy as rentals** (one seed per HoloHomes network, passed
  for both roles; `installApp({networkSeed, seedRoles:['media','rentals']})` in `unyt/lib/conductor.ts`).
  A participant on a different media seed cannot see others' photographs (silently empty, never an error).
* Same bootstrap/relay server as rentals. No extra ports.

## 3. Readiness and connection status
The UI needs two facts (implemented: the launcher's optional-service registry reports `media` with
`installed` / `ready` and a `mediaCondition`; section 6):
| Field | Meaning |
|---|---|
| `media.installed` | media role present in the installed app |
| `media.ready` | cell provisioned and a `audit_asset` / `has_chunks([])` round-trip succeeds |
Until `ready`, publishing is disabled with an honest message; reads fall back to cache.

## 4. Storage, lifecycle, optional dependencies
* Chunk data lives in the conductor's normal DHT store under its existing data directory; **no extra
  directory or service** is required for this milestone. Budget about 1–2 MB per published photograph per
  full-arc participant (see MEDIA_BENCHMARKS.md).
* No local media service/daemon. (A future HTTP provider or MoQ node would be a separate, optional process
  the launcher may start; its interface would be `MediaTransport`, configured out of band.)
* Participants who want to act as durable providers should run a conductor that stays online with the default
  full-arc setting (`targetArcFactor: 1`); a zero-arc node holds nothing.
* Browser cache: IndexedDB database `holohomes-media-cache`, default cap 64 MiB, LRU. Origin/profile changes
  start with an empty cache; content is refetched and re-verified.

## 5. Failure behaviour the launcher must preserve
* Missing media role → local-only mode; no crash, no empty gallery claims.
* Media network unreachable → cached photos show, others show "Photo unavailable" (never stock images).
* Media traffic uses `callZome` on the `media` role directly and does **not** go through the booking/escrow
  write lanes; the launcher should not serialise them together.

## 6. What Alpha 1.2 implements

* **Network advertisement.** `network-node.ts operator --media-dist dist` verifies the media artefacts
  (`scripts/media-release.mjs verify`) and writes `network.json` `media`:
  `{schema:1, roleName:'media', required:false, experimental:true, dnaIdentity, dnaHash, happSha256, providerHappSha256}`
  where `dnaHash` is the **seeded** media DNA of this network. An existing different `media` block is refused.
* **Install plan.** `planMediaInstall` (standalone/lib/invite.ts) decides per participant:
  `combined` (install `holo_airbnb_media.happ`, seeding `rentals` and `media`) or `rentals_only` with a reason:
  `not_advertised`, `malformed`, `no_local_bundle`, `identity_mismatch`, `bundle_mismatch`. The rentals
  `HAPP_MISMATCH` check is unchanged, and a media problem never blocks joining.
* **Existing installs are never replaced.** A participant already installed rentals-only keeps that app; the
  registry reports media `role_absent` (`installed:false`) instead of reinstalling.
* **States shown** (launcher status and UI `mediaRoleCondition`):
  | State | Meaning | UI |
  |---|---|---|
  | installed + available | role present, cell answers, peers known | publish enabled |
  | synchronising | role present, ≤ 1 known peer on the media DNA | "connecting"; reads retry |
  | unavailable | cell call fails | publish disabled; cached photos only |
  | role absent | network offers media, this app has no media role | photos stay on this device |
  | incompatible version | media cell DNA ≠ network `media.dnaHash` | publish disabled, explained |
  | remote photo unavailable | no holder online | "Photo unavailable" + retry, never a substitute |
* **Bounded retrieval retries** in `PhotoImg` for `hhmedia://` refs: 3, 6, 12, 24, 45, 60 s (7 attempts), then
  the unavailable state with a manual retry button.
* **Launcher flags**: `--media-happ <file>` (else `HOLOHOMES_MEDIA_HAPP`, else beside the rentals hApp or in
  `dist/`), `--no-media`.
