# Distributed media: behaviour and guarantees

## What was demonstrated (live-08, real conductors)
Four+ independent `holochain` 0.7.1 OS processes, each with its own data directory, keystore and agent, meeting
only via a local bootstrap server; the shipped client code publishing and retrieving over real app websockets.
Result: **21/21 checks passed** (run `media-live-9`). Host published; guest A (empty cache, no local copy)
retrieved and verified every hash; host and guest A were stopped; a brand-new participant with an empty cache
retrieved all five photographs from the surviving provider; the provider was restarted (same data directory)
and a fresh participant retrieved again; with every provider offline the photo was reported unavailable; after
the provider came back it worked. See MEDIA_BENCHMARKS.md for timings.

## Guarantees
* **Integrity (strong):** every chunk and variant is SHA-256 verified against an `asset_id`-authenticated
  manifest, in the zome (validation) and again in the client; tampered chunks/manifests/caches are rejected
  (unit-tested, including a corrupted cache entry and a poisoned provider chunk).
* **Idempotence:** identical bytes are written once (chunk dedup across photos and hosts).
* **Honest availability:** `available-remotely` is reported only when a participant other than the publisher can
  verify the full variant set. A local write or the publisher's own audit yields `replication-pending`.

## Non-guarantees
* **No durability guarantee.** Bytes persist only while participants holding the media DHT shard keep them.
  If every holder is offline the photo is unavailable. A host who wants durability should run (or ask someone
  to run) an always-on conductor; there is no hosted fallback.
* **Removal is not deletion.** The DHT is append-only; removing a listing reference stops *this app* showing
  it but copies remain on participants who hold them.
* **Join/restart latency.** After a provider restarts, a participant that joined meanwhile retrieves its first
  photo only once the provider re-declares its storage arc: 96–168 s measured. Peer discovery takes about 13 s
  and is not the bottleneck (docs/STANDALONE_MEDIA_VERIFICATION.md, section 3). Reads are bounded at 30 s
  so a read stuck on an offline peer cannot hide the provider's return. The UI shows "Photo unavailable"
  with *Try again* and re-checks quietly every 60 s.

## Offline behaviour
Browsed photographs are served from the verified IndexedDB cache (default 64 MiB, LRU, configurable). With the
network down, cached variants display; uncached ones show the unavailable state; nothing is substituted.
The host's own source photographs live in the separate local store and are never evicted by the cache.

## Photo operations on the real backend
`ListingPhoto` entries are append-only in the approved rentals DNA (no update/delete externs). Therefore:

| Operation | Real backend | Mock backend |
|---|---|---|
| Add photograph (published to network) | supported | supported |
| Republish a local-only photo (explicit host click) | supported (appends a network reference; client shows it once) | supported |
| Edit caption, reorder, change cover, remove, replace | **not possible without a rentals DNA change**; the UI keeps its existing "immutable photo" notice | supported |
| Edit photos on hidden listings, preview unpublished | add: supported; previews use local store | supported |
| Recover interrupted upload | republish is idempotent: already-written chunks are skipped | same |

The smallest extension (a `replace_listing_photos` coordinator extern plus update/delete validation in
`ListingPhoto`) changes the integrity zome and therefore the rentals DNA hash. It is documented as the
recommended next DNA upgrade and was **not** made here (the brief said to avoid changing rentals unless
necessary; every media-availability goal is met without it).

## Limits (configurable in `limits.ts` / zome constants)
10 photos per listing; per variant 2 MiB, 4096 px; 192 KiB chunks; ≤ 2 concurrent transfers (background priority);
64 MiB browse cache. Input limits remain the existing 25 MiB / 12k px / 64 MP.
