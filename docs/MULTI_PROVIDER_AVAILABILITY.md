# Multiple independent media providers (Alpha 1.2 stabilisation)

Can two independent media providers keep host photographs available when the host and one
provider are gone, and what does Holochain 0.7.1 actually guarantee about it?

## 1. Setup

`e2e/media-live/multi-provider.ts`, run under a 6 GB cap on one machine. Every node is its own
`holochain` process with its own data directory, keystore and agent, meeting only through a local
bootstrap/relay server.

| Node | hApp | Cells | Notes |
|---|---|---|---|
| Host | `holo_airbnb_media.happ` | rentals, media | publishes the photographs through the shipped client layer (`DistributedMediaStorage`) |
| Provider A, provider B | `holo_airbnb_media_provider.happ` | **media only** | own identity, conductor and storage; no rentals cell (no listings, bookings, messages or arrival information); no Unyt cell (no executor authority). Checked per trial. |
| Guests 1–3 | `holo_airbnb_media.happ` | rentals, media | each brand new, with an empty cache and empty arc, so bytes must come from someone else |

Each guest waits for its own transport address before reading, as the launcher does
(docs/RESTART_RECOVERY.md). Every variant read is verified chunk by chunk and as a whole against
the manifest's SHA-256.

## 2. Scenario (per trial, fresh network seed)

1. The host publishes the photographs.
2. Provider A holds every verified variant: its arc is full (so it reads only its own store) and
   every variant reads back verified.
3. Provider B likewise.
4. The host disconnects (clean stop).
5. An empty-cache guest retrieves every photograph.
6. Provider A disconnects **abruptly** (SIGKILL: a lost network, not a clean stop).
7. A second empty-cache guest retrieves every photograph through what remains (B).
8. Provider A restarts on its data directory; time until it declares its full arc again.
9. Provider B disconnects (clean stop).
10. A third empty-cache guest retrieves every photograph: only the restarted A holds them now.

## 3. Results

Run `mp-1`: 5 trials, 3 photographs each (all four variants verified on the providers, `card` and
`gallery` on the guests), **0 failed checks out of 50**. Peak memory of all conductors together:
1145 MB (media-only conductors are light). Median (min–max), seconds unless noted:

| Step | Measure | Result |
|---|---|---|
| 1 | publish 3 photographs | 1.9 (0.8–3.9) |
| 2 | provider A holds every verified variant (from its start) | 3.2 (1.2–9.3) |
| 3 | provider B holds every verified variant | 0.16 (0.15–2.2) |
| 5 | host offline: new guest, start → every photograph verified | 12.6 (11.6–15.3), of which reading 0.06 |
| 7 | **provider A lost (SIGKILL)**: new guest, start → every photograph verified through B | **11.9 (10.3–15.5)**, of which reading **0.09 (0.06–0.09)** |
| 8 | provider A restarts: start-up / own address / full arc after that | 4.3 / 3.0 / **0.0** (5 of 5) |
| 10 | only the restarted A online: new guest, start → every photograph verified | 10.9 (10.6–42.7), reading 0.09 in 4 trials, **31.1 in 1** |

What the numbers mean:

* **Retrieval itself is immediate** once the reader is online (0.06–0.09 s for six verified
  variants). A brand-new reader's time is its own start-up: conductor start, hApp installation
  and its transport address (10–16 s here).
* **A new full-arc participant becomes a holder** within seconds of joining: it receives the
  chunks by gossip from whichever holder is online, then reads them locally. That is why the
  guests' reads were so fast, and it means every participant that has been online with a holder
  is also a (non-committed) copy.
* **Failover under 10 s with another verified provider reachable: met for retrieval** (0.06–0.09
  s after the reader is online, 5 of 5); not met if a brand-new reader's start-up is counted
  (10.3–15.5 s).
* **The one slow case (trial 3, step 10):** the guest's first manifest read blocked for the full
  30 s media read bound (`MediaReadTimeoutError`), then the next read succeeded. Provider B had
  just stopped cleanly, and no tombstone is observed after a clean stop
  (docs/RESTART_RECOVERY.md, 3.3), so the request most likely went to B's dead address. The UI
  shows "Taking longer than expected" at 10 s and offers a retry; the negative cache (10 s) and
  the separate manifest lane keep such a stall from blocking other photographs' reads.
* **A restarted provider was an authority again at once** (full arc 0 ms after its address was
  known, 5 of 5) when another holder (B) was online to gossip with. Compare the ~22 s on the
  three-node participant network (docs/RESTART_RECOVERY.md, 3.2): the gossip round itself is fast,
  the delay there comes from the lossy start-up connections.
* **Not tested here:** both providers restarting with nobody else online (the earlier single
  provider measurements, docs/STANDALONE_MEDIA_VERIFICATION.md section 3, saw 96–168 s before it was
  served again), zero-arc readers (which would depend on a reachable provider for every read), and
  more than one machine.

## 4. What Holochain 0.7.1 guarantees, and what it does not

**Observed replication.** On these networks every node runs at full arc (`target_arc_factor: 1`),
so every node that has gossiped with a holder eventually holds every published chunk. Steps 2–3
observe exactly that: each provider held every verified variant.

**Not enforceable.** Nothing lets HoloHomes require that *N* nodes hold a chunk, or that a given
provider keeps one:

* Holochain publishes an op to the authorities for its location and relies on gossip after that.
  There is no replication-factor setting a DNA or a conductor can require, and no receipt-based
  "stored by N peers" check that HoloHomes can make a precondition of anything.
  (Validation receipts exist, but they prove validation by some authority, not retention.)
* A provider's arc is its own choice (its conductor's configuration). A provider can shrink it,
  wipe its data, or simply stop.
* After a restart, kitsune2 0.5.1 joins at an **empty** arc and widens it only after a successful
  gossip round (docs/RESTART_RECOVERY.md, 3.4). Until then the restarted provider is not asked for
  anything, even though its disk still holds every chunk. If no other holder is online to gossip
  with, it can stay unannounced indefinitely.

**Not durable by guarantee.** Retention lasts as long as some holder keeps its data and comes back
online. Nothing in the DHT notices when the last copy disappears.

So the honest claim is: *a photograph is retrievable while at least one node that holds it is
online and announces its arc.* Two always-on providers make that likely; they do not make it
guaranteed. The UI never claims more ("Photo temporarily unavailable", with retry, when no holder
answers; never a substitute image).

## 5. What reliable replication would need (proposal, not implemented)

No mandatory central storage service is introduced. If HoloHomes wants an enforceable minimum
replica count, the requirement is:

> Before a listing shows a photograph as "available", at least *k* independent providers have
> each attested, with a signature, that they hold every chunk of it; and the network notices,
> and repairs, when fewer than *k* attestations are current.

A design within the existing architecture:

1. **Provider attestations** (media DNA, new entry type): `HoldingAttestation { asset_id,
   manifest_hash, provider, expires_at }`, signed by the provider's agent, linked from the asset.
   Validation checks the author is a registered provider of this network. A provider writes one
   only after a local verified read of every chunk (as step 2 does), and renews it before
   `expires_at` (a heartbeat; an expired attestation means "no longer known to hold").
2. **Provider registry**: the operator publishes the network's provider list (agent keys), as it
   publishes the escrow services, so attestations are only accepted from known providers.
3. **Availability state from attestations**: the host's publish flow reports "1 of *k* providers
   hold this photo" and the listing editor shows it. A `get` cannot be addressed to a chosen
   holder (holochain_p2p picks the authority), so a reader that wants an attested provider would
   ask it directly: a `call_remote` to a `serve_chunk` function on the provider's media cell
   (unrestricted capability), falling back to the plain DHT `get`.
4. **Repair**: a provider periodically lists assets with fewer than *k* current attestations and
   fetches and attests them itself, bounded by its storage budget.
5. **Retention commitment** is off-chain: what a provider promises (and for how long) is an
   operational agreement, not something the DHT can enforce.

This is an integrity change to the media DNA (new entry and link types, validation), so it is out
of scope for this milestone. It needs an approved DNA change and a new experimental identity.

## 6. Evidence

Reports: `/mnt/holochain/hh-tmp/a12s/mp-1/multi-provider.json` (per trial: every step's timing,
every read attempt and how long it blocked, the guests' storage counters, memory peak).
