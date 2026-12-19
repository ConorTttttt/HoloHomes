# Media ↔ standalone launcher interface

For the `feat/standalone-wallet-v2` work. HoloHomes media is **optional**: the app must run, and photographs
must degrade honestly to "this device only", when the media cell is absent. Nothing here is hard-coded into
shared onboarding code; this is the contract to implement when coordinating.

## 1. Application and roles
* hApp bundle: `workdir-media/holo_airbnb_media.happ` (built by `npm run build:happ`, which also still builds
  the unchanged `workdir/holo_airbnb.happ`).
* Roles: `rentals` (unchanged DNA `uhC0kc-yCQSH7wgR2RtWsxGERabwV7JdaLkahBGWzEVQkKY1Qh4cy`) and `media`
  (DNA `uhC0k1uUey-acaKhoQyZz7J2_rZLsxsaYgExKpEfOrkpDxEiXmWLp`, **experimental**, `provisioning: create`,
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
The UI needs two facts; the launcher should expose them to the page (suggested names, not yet implemented):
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
