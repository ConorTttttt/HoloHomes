# Media provider guide (Alpha 1.2, experimental)

A **media provider** is an always-on Holochain conductor that runs only the HoloHomes public-media DNA.
It keeps published property photographs retrievable while hosts are offline. It is optional: a
HoloHomes network works without one, and photographs then depend on someone who holds them being
online.

## What a provider is, and what it is not

| | Media provider |
|---|---|
| Bundle | `holo_airbnb_media_provider.happ`: a single `media` role (the media DNA `uhC0kzpL3xNvACIRnO4Yj--jzOikhlKTdS2gnUTD9mR79XeDKoNjm`). |
| Holds | Content-addressed photograph chunks and manifests published by hosts: public, sanitised variants only (EXIF/GPS/camera/owner metadata is stripped in the host's browser before publication). |
| Does **not** hold | Listings, bookings, payments, private messages, private property details or arrival information: it has **no rentals cell**, so it cannot receive or decrypt any of them. |
| Financial authority | **None.** It has its own agent key, generated on its own conductor. It never needs the escrow executor's key or the Unyt progenitor's key, and holds no Unyt cell. |
| Network | The same bootstrap/relay server and network seed as the community (`network.json`). |

## Running an independent provider

Prerequisites: Holochain 0.7.1 (`HOLOCHAIN_BIN`), the community's `network.json`, and the build
directory with the verified media artefacts (`npm run build:canonical` writes them into `dist/`;
check them with `node scripts/media-release.mjs verify --dist dist`).

```bash
HOLOCHAIN_BIN=~/unyt-tools/holochain-0.7.1/bin/holochain \
node unyt/devnet/network-node.ts media-provider \
  --network network.json --media-dist dist \
  --data /srv/holohomes/media-provider --name community-1
```

It refuses to install anything unless:

* `network.json` has a `media` block (the operator started the network with `--media-dist`);
* the local provider hApp's sha256 and media DNA identity are the network's;
* the data directory is new, or belongs to a provider of this same network (`holohomes-media-provider.json`).

After installing, it checks that its media cell's DNA hash (identity + network seed) equals the
network's `media.dnaHash`.

**Restarting** with the same `--data` reuses the conductor, key and replicated data (persistent
storage). Run it under a service manager, for example:

```ini
[Service]
ExecStart=/usr/bin/node /opt/holohomes/unyt/devnet/network-node.ts media-provider --network /etc/holohomes/network.json --media-dist /opt/holohomes/dist --data /srv/holohomes/media-provider
Environment=HOLOCHAIN_BIN=/opt/holochain-0.7.1/bin/holochain
Restart=on-failure
MemoryMax=2G
# Signal only node, which stops its conductor cleanly (SIGINT); see "Stopping".
KillMode=mixed
TimeoutStopSec=30
```

### Stopping

Stop the provider by signalling the `network-node.ts` process (SIGINT or SIGTERM), not the
`holochain` process. It stops its conductor with SIGINT, the only signal on which Holochain 0.7.1
shuts down cleanly, and waits up to 15 s. A conductor killed with SIGTERM or SIGKILL leaves its
peers holding a dead address, and they spend connect (22 s) and request (60 s) timeouts on it
(docs/RESTART_RECOVERY.md, "Stop signal"). systemd's default `KillMode=control-group` sends SIGTERM to
every process in the unit at once, the conductor included; `KillMode=mixed` signals only the main
process and kills the rest only after `TimeoutStopSec`.

### After a restart

A restarted provider joins under a **new address** and at an **empty storage arc**: until a gossip
round with another holder widens its arc again it is not asked for photographs. With a second
provider online it was an authority again as soon as its address was known (about 3 s after
start, 5 of 5); with a single provider and nobody else online, 96–168 s were measured earlier
(docs/MULTI_PROVIDER_AVAILABILITY.md). `ready` in the status file does not yet report the arc.

## Readiness and storage reporting

Every 30 s (`HH_MEDIA_PROVIDER_STATUS_MS`) the provider logs, and writes
`<data>/media-provider-status.json`:

```json
{
  "schema": 1,
  "appId": "media-provider-community-1",
  "agent": "uhCAk…",
  "dnaHash": "uhC0k…",
  "cellReady": true,
  "knownPeers": 4,
  "storage": { "dhtBytes": 14100000, "dhtBytesOnDisk": 15200000, "authoredBytes": 0, "cacheBytes": 0 },
  "ready": true,
  "limitations": ["…"]
}
```

* `cellReady`: the media cell answers a zome call.
* `knownPeers`: agents this conductor knows on the media DNA (itself included).
* `ready`: `cellReady` and at least one other peer known.
* `storage`: the conductor's own storage report for the media DNA (`AdminWebsocket.storageInfo`).

## The operator as a provider (optional)

`network-node.ts operator --media-dist dist` advertises shared media in `network.json`. To derive the
seeded media DNA hash, the operator installs a media-only app (`media-provider-operator`) under a
**new agent key**: never the executor's (`holohomes-ops`) or the progenitor's. That app is
**disabled** unless the operator also passes `--media-provider`, in which case the operator's machine
also serves photographs. Media hosting therefore stays separate from escrow execution even on one
machine. Running a separate provider machine (above) keeps them fully separate.

## Storage and availability limitations (honest)

* **No guaranteed retention, no enforced replica count.** A provider holds what its conductor has
  replicated under its storage arc (full arc by default on these test networks). Holochain 0.7.1 offers
  no way for HoloHomes to require *N* copies; nothing here claims to.
* **Availability needs a holder online.** A photograph is retrievable while at least one peer holding
  it (provider, host, or another participant that fetched it) is online. With every holder offline the
  UI shows "Photo unavailable" with a retry button, never a substitute image.
* **Storage grows; nothing is reclaimed.** About 1–2 MB per published photograph (all variants) per
  full-arc holder (docs/MEDIA_BENCHMARKS.md). When a host removes a photograph from a listing, its
  chunks are **not** deleted from the media DNA or from providers
  (docs/GALLERY_MUTATION_ARCHITECTURE.md).
* **Cold start after a restart** takes time to be found again unless another holder is online; see
  "After a restart" above and docs/STANDALONE_MEDIA_VERIFICATION.md ("Provider restart delay").
* **Run two providers.** With two independent providers, losing one abruptly did not interrupt
  retrieval for new participants in 5 of 5 trials (docs/MULTI_PROVIDER_AVAILABILITY.md). It is still
  not a guarantee: nothing enforces that either keeps its copy.
* **Public content.** Providers serve to anyone on the network. Only publish what may be public; the
  browser pipeline strips metadata, but the image itself is public.
* **Experimental DNA.** The media DNA is experimental (`release/experimental/shared-media-dna-identity.json`)
  and is not part of an Alpha release identity.
