# Media replication

## Roles
| Role | Meaning here |
|---|---|
| Original publisher | the host's conductor that wrote the chunks and manifest |
| Storage provider | any conductor with a (default full) arc on the media DNA that stays online |
| Independent replica | a provider that obtained the data by DHT publish/gossip, not from the publisher's disk |
| Temporary cache | browser IndexedDB of verified variants (LRU, evictable) |
| Permanent retained copy | the host's source photographs in the local store; **not** the cache |

Holochain places each entry on the authorities whose arc covers its address; on a small network every full-arc
node is an authority for everything. "Replication" therefore happens automatically on publish/gossip; there is no
separate upload-to-provider step, and an acknowledged `put_chunk` means *committed on the publisher*, not
*retained elsewhere*.

## How replication is verified
* `audit_asset(asset_id)` reports per-variant chunk counts retrievable from the caller's vantage.
* The client marks `available-remotely` only from an audit/read by a non-publisher.
* The live suite proves retention differently and strictly: stop the publisher and the first guest, start a
  brand-new participant, and require verified bytes from the remaining provider; then restart that provider.
  Ordering was "settle 30 s, then stop"; the 30 s was a conservative fixed wait (measured propagation to a
  second node was ≤ 5 s in isolation).

## Repair
Missing/corrupt data is handled on read: a poisoned or corrupt chunk fails verification and another source is
tried; a corrupt cache entry is dropped and refetched; republishing writes only the chunks that are absent.
There is **no background repair or replica-count enforcement** (Music S3's audit/repair concepts were reviewed
but need an operated-node model; not built).

## Unsupported
Replica-count guarantees, storage receipts, proof of retention, quotas per provider, paid or incentivised
hosting. Required dependency for durable availability: at least one always-on participant. Hybrid with an
HTTP/MoQ provider is possible through `MediaTransport` and untested.
