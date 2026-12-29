# Shared media architecture (Alpha 1.2)

Decision and evidence: [CROSS_PROJECT_MEDIA_AUDIT.md](CROSS_PROJECT_MEDIA_AUDIT.md). Public property photographs
only; see [MEDIA_PRIVACY.md](MEDIA_PRIVACY.md).

## Responsibilities

| Layer | Owns | Does not own |
|---|---|---|
| `rentals` DNA (**unchanged**) | listing ownership, `ListingPhoto{storage_url, content_hash, caption, sort_order, is_cover}`, visibility, bookings | image bytes, availability |
| `media` DNA (new, experimental) | immutable verified chunks and `public-image/v1` manifests, content addressing, validation | listings, hosts, ordering, covers, bookings |
| Client (`ui/src/features/media/shared`) | variant selection, verification, bounded LRU cache, publish/resume, availability states, transports | storage-provider details inside React components |
| Providers | any participant (or always-on node) holding the media DHT shard | guarantees; none are promised |

A listing references a photograph with `storage_url = hhmedia://v1/<asset_id>` and keeps
`content_hash = SHA-256(fullscreen variant)` (the existing semantics). Existing `local://<hash>` entries remain
valid and are never rewritten; republishing is an explicit host action that appends a new reference to the same
`content_hash` (the client shows each photo once, preferring the network reference).

## `public-image/v1`
* **Chunk**: ≤ 192 KiB, `MediaChunk{sha256, bytes}`. Validation recomputes the SHA-256.
* **Variant**: `{name, mime_type, width, height, byte_length, sha256, chunks[]}`; names are
  thumbnail/card/gallery/fullscreen; each verified independently; ≤ 2 MiB, ≤ 4096 px, WebP/JPEG/PNG only.
* **Manifest**: `{version:1, kind:"public-image", asset_id, variants[]}`. `asset_id` = SHA-256 of
  `"hh-media/public-image/v1\n"` + `name:sha256:byte_length\n` per variant in fixed order. Validation recomputes it,
  so identity cannot be forged and never depends on storage providers, chunking or publication time.
* **Indexes**: links from `ExternalHash(sha256)` to the **entry hash** of the chunk/manifest. Validation checks
  the base equals the digest in the tag and the target content has that digest.
* Immutable: updates, deletes and link deletes are invalid. Shared test vector:
  `dnas/media/test-vectors/public-image-v1.json` (checked by Rust and TypeScript).

### Lesson recorded: relaxed ordering and link targets
Chunk writes use relaxed chain-top ordering so several can run alongside booking and escrow writes. A first
version linked to the *action* hash; under concurrency an action can be rebased, so some links pointed at
actions that no longer existed and those chunks were invisible to everyone, including the publisher (seen in
live runs; fixed by linking entry hashes, which are content-derived). Do not link to action hashes returned
from relaxed creates.

## Diagrams

```mermaid
sequenceDiagram
  participant H as Host UI
  participant S as DistributedMediaStorage
  participant M as media DNA (host conductor)
  participant N as Other participants
  H->>S: publish(contentHash) [explicit host action or listing save]
  S->>S: load sanitised variants, hash chunks, build manifest
  loop chunks (≤2 concurrent, background priority)
    S->>M: put_chunk (idempotent, verified)
    M-->>N: DHT publish/gossip
  end
  S->>M: publish_manifest (refused unless every chunk is retrievable)
  S-->>H: hhmedia://v1/asset_id + availability = replication-pending
```

```mermaid
sequenceDiagram
  participant G as Guest UI (PhotoImg)
  participant S as DistributedMediaStorage
  participant C as IndexedDB LRU cache
  participant M as media DNA
  G->>S: resolve(ref, 'card')
  S->>C: lookup asset:card (re-hash)
  alt hit
    C-->>G: verified bytes
  else miss
    S->>M: get_manifest → verify asset_id
    S->>M: get_chunk × n (verify each + whole variant)
    S->>C: store (evict LRU over cap)
    S-->>G: blob URL
  end
  Note over S,G: nothing unverified is shown; failure → "Photo unavailable"
```

```mermaid
flowchart LR
  host[Host conductor] -- publish --> dht[(media DHT)]
  dht --- provider[Always-on provider]
  dht --- guestA[Guest A cache]
  host -. offline .-> x(( ))
  guestB[New guest] -- get --> provider
```

```mermaid
flowchart TB
  HH[HoloHomes rentals DNA] -- hhmedia:// refs --> MD[media DNA public-image/v1]
  MC[Media Core: ciphertext contracts] -. future adapter / shared vectors .- MD
  HM[HoloMusic artwork] -. could adopt public-image/v1 .- MD
  HV[HoloVideo] -. posters/thumbs; video stays on HLS/MoQ .- MD
  MoQ[holochain-moq] -. provider↔provider transport via MediaTransport .- MD
```

## Where the pieces live
`dnas/media/` (zomes, vectors) · `workdir-media/happ.yaml` · `ui/src/features/media/shared/` ·
`e2e/media-live/` · the hApp is built by `npm run build:happ` alongside the unchanged rentals hApp.

## DNA identity (recorded separately)
| Item | Value |
|---|---|
| rentals DNA | `uhC0kc-yCQSH7wgR2RtWsxGERabwV7JdaLkahBGWzEVQkKY1Qh4cy` — **unchanged**; `rentals_integrity.wasm` sha256 `bd6032fd…` byte-identical |
| media DNA (experimental) | `uhC0kzpL3xNvACIRnO4Yj--jzOikhlKTdS2gnUTD9mR79XeDKoNjm` |
| media hApp | `workdir-media/holo_airbnb_media.happ` (checksum varies with coordinator builds; not an identity) |
Coordinator-only changes keep the DNA hash; integrity changes (as above) change it. Media references stay
valid across coordinator upgrades. An integrity upgrade starts a new media network seed: because `asset_id` and
chunk digests are content-derived, a migration is a re-publication of the same bytes under the same references.
The media DNA hash is a different experimental identity from the rentals approvals and must not be added to
`release/dna-identity.json`.
