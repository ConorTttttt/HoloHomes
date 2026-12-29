# Network topology

How a HoloHomes Test network is put together, on one machine or several. For the automated
multi-conductor tests, see [MULTI_CONDUCTOR_TESTING.md](MULTI_CONDUCTOR_TESTING.md).

> **Test network only.** HHT-GBP, HHT-EUR and HHT-USD are test credits with no monetary value. The
> escrow executor is a trusted test service. See [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md).

## Roles

| Role | Runs | Holds | Notes |
|---|---|---|---|
| Bootstrap and relay | `kitsune2-bootstrap-srv` | No application data. Peers' signed contact records, in memory. | Peer discovery and the iroh relay. Peers that already know each other keep working while it is down (measured in suite 14). |
| Operator | One conductor: `unyt-admin` (the Unyt network's progenitor) and `holohomes-ops` (escrow executor and fee receiver), plus the executor loop | Its own source chains, its share of both DHTs, its keystore | Creates the Unyt network and its three HHT units, authors the escrow template and the three EscrowServices. The executor key is the only key that can lock, settle or refund. |
| Host | One conductor: `unyt-<name>`, `holohomes-<name>` | Its own chains, its DHT share, its keystore | Publishes listings, accepts and signs payment terms, collects payouts. |
| Guest | One conductor: `unyt-<name>`, `holohomes-<name>` | Its own chains, its DHT share, its keystore | Requests, pays into escrow, checks out, cancels, collects refunds and deposits, reviews. |

A participant's HoloHomes identity and its Unyt account are the **same agent key**, installed on that
participant's own conductor. No conductor holds another participant's keys or reads another's storage.

## Isolation

Two things keep a test network separate from every other one, including a developer's `npm run devnet`:

1. **Its own bootstrap server.** Conductors only find peers through the bootstrap server they are
   configured with (and through peers they found there).
2. **A network seed.** Both hApps are installed with the same per-network `network_seed`. It changes
   the DNA hash the cells run under, so cells of different networks cannot meet even through a shared
   bootstrap server. The Unyt DNA is also modified by its progenitor key, as in every Unyt network.

The seed does not change the hApp. The hApp's own DNA hash, its **DNA identity**
(`uhC0k18eo63w7zqkRpSijxb0LnP4RpjoHkssbhYhA3pvy0cAW8Ax4` since Alpha 1.1, `release/dna-identity.json`),
is the same on every network. Each network's cells run under that identity combined with the seed
(`network.json` → `holohomesDnaHash`).

Every participant runs the same canonical `holo_airbnb.happ` ([RELEASE_PROCESS.md](RELEASE_PROCESS.md)),
and the tools enforce it:

- **The operator** installs only a hApp whose sha256 matches its build manifest, and whose manifest's DNA
  is the canonical one. It records the hApp's sha256, version, DNA identity and build configuration in
  `network.json` (format 2).
- **A participant** is refused, before anything is installed, if its hApp's sha256 is not the one in
  `network.json`, or if `network.json` predates hApp identity (format 1). After installing, it is
  refused again if a cell DNA hash, HoloHomes or Unyt, differs from the network's, or if its
  conductor holds apps of another network.
- **Data directories are bound to their network.** The operator's `network.json` and each participant's
  `holohomes-node.json` name the network's seed and hApp. A directory of another network, another build,
  or from before canonical builds is refused **before its conductor starts**, and left untouched. A
  restart with another `--seed` is refused too. A new network always gets a new `--data` directory
  ([DNA_VERSIONING.md](DNA_VERSIONING.md)).

## Single machine: the automated topology

`unyt/lib/topology.ts` starts one bootstrap server and one conductor **process** per role, each with
its own data directory, lair keystore, agent keys and app installations:

```
                     kitsune2-bootstrap-srv (127.0.0.1:<port>, also the relay)
                     /                 |                    \
   holochain (executor)        holochain (host)        holochain (guest)       [holochain (guest-b)]
   data: <root>/executor       data: <root>/host       data: <root>/guest
   unyt-admin                  unyt-host               unyt-guest
   unyt-holohomes-ops          holohomes-host          holohomes-guest
   holohomes-holohomes-ops
        |
   node devnet/executor.ts --devnet <root>/executor/devnet.json   (the executor loop, its own process)
```

The test process holds each participant's websocket client, as each participant's UI would.

## Several machines

### Requirements on every machine

- The same checkout, at the release commit, with `npm ci` and `npm run fetch -w unyt` done.
- The **canonical hApp**: `holo_airbnb.happ`, `holohomes-manifest.json` and `SHA256SUMS` from
  `npm run build:canonical` (or the CI artefact), handed out as in [RELEASE_PROCESS.md](RELEASE_PROCESS.md).
  A canonical rebuild of the same commit gives the same bytes ([REPRODUCIBLE_BUILDS.md](REPRODUCIBLE_BUILDS.md)),
  but distribute and check the file anyway: the tools compare sha256, not intentions.
  `unyt/vendor/unyt.happ` is fetched and sha256-checked, so it is identical everywhere.
- Holochain **0.7.1** (`nix develop`, or `HOLOCHAIN_BIN` pointing at a 0.7.1 conductor) and
  `kitsune2-bootstrap-srv` on the operator.
- About 1.5 GB of free memory per conductor (see [MULTI_CONDUCTOR_TESTING.md](MULTI_CONDUCTOR_TESTING.md#memory)).

### Network requirements

- Every machine must reach the operator's bootstrap and relay port over **TCP** (default 47300).
  Open it in the operator's firewall for the test machines only.
- Direct peer-to-peer connections (iroh, UDP) are attempted and used when possible; when they are not
  possible, traffic goes through the relay. No other inbound port is needed on host or guest machines.
- The operator must advertise an address the **others** can reach (`--public-url`), not
  `127.0.0.1`: each conductor tells its peers to reach it through the relay URL it is configured with.
- On a LAN, plain HTTP is used (the conductor config allows a plain-text relay). Across the internet,
  run the bootstrap server with `--tls-cert`/`--tls-key` and use an `https://` URL.

### Procedure

On the **operator** machine (here `192.168.1.10`):

```bash
nix develop
npm ci && npm run fetch -w unyt
npm run build:canonical                  # or put the distributed files in dist/ and check them:
npm run verify:artefacts -- --happ dist/holo_airbnb.happ --manifest dist/holohomes-manifest.json --identity
npm run net:operator -w unyt -- --public-url http://192.168.1.10:47300 \
  --happ dist/holo_airbnb.happ --manifest dist/holohomes-manifest.json --data hh-network-alpha11
# → [operator] network ready. Give participants hh-network-alpha11/network.json (no secrets).
# →   network seed …; HoloHomes DNA uhC0k18eo63w… (on this network uhC0k…); Unyt DNA …
# →   HoloHomes hApp sha256 66ca3d8c…, version 0.1.0-alpha.1
```

Copy `network.json` to each participant machine, into the root of its checkout, with the distributed
`dist/` files. Paths given to `net:join` and `net:operator` are relative to the directory the command is
typed in. `network.json` contains:

- the bootstrap URL and the network seed;
- the hApp's sha256, version, DNA identity and build configuration;
- both cell DNA hashes;
- the Unyt network and the escrow service hashes;
- the executor's public key.

It contains no secrets.

On the **host** machine:

```bash
nix develop
npm ci && npm run fetch -w unyt          # use the distributed hApp (sha256 must equal network.json's)
npm run net:join -w unyt -- --network network.json --name host --happ dist/holo_airbnb.happ --example-listing
# → joined … as uhCAk…; connection file for this machine's UI: unyt/.devnet/devnet.json
npm run dev -w ui                        # then http://localhost:5173/?devnet=host
```

On the **guest** machine, the same with `--name guest` and without `--example-listing`, then
`http://localhost:5173/?devnet=guest`.

Then follow the guest and host walkthrough in [ALPHA_1.md](ALPHA_1.md#guest-and-host-demonstration-escrow-devnet):
the guest searches near Oxford, requests, the host accepts with HHT escrow, the guest pays, the
operator's executor locks, and so on. Every step now crosses the network.

To restart a machine, stop it with Ctrl-C and run the same command again: it reuses its conductor,
keys and apps (`--data` chooses the directory; default `unyt/.devnet/node-<name>`). A directory used
for an earlier network is refused, not reused: give a new network a new `--data`.

### Rehearsing on one machine

The same commands work on one machine with separate data directories, connection files and UI
ports, which is a quick way to check a setup before involving other machines:

```bash
npm run net:operator -w unyt -- --listen 127.0.0.1:47300 --public-url http://127.0.0.1:47300 \
  --happ dist/holo_airbnb.happ --manifest dist/holohomes-manifest.json --data rehearsal/operator
npm run net:join -w unyt -- --network rehearsal/operator/network.json --name host \
  --happ dist/holo_airbnb.happ --data rehearsal/host --connection-file rehearsal/host/devnet.json --example-listing
npm run net:join -w unyt -- --network rehearsal/operator/network.json --name guest \
  --happ dist/holo_airbnb.happ --data rehearsal/guest --connection-file unyt/.devnet/devnet.json
```

`bash unyt/devnet/rehearse-network.sh <new directory>` does all of this, then drives a booking and
tries each refusal below (see its header for options). Run it under a memory cap.

(Only one connection file is served to the UI at a time; point `--connection-file` at
`unyt/.devnet/devnet.json` for the participant whose UI you want to open.)

**Rehearsal result** (2026-12-16, one machine, Holochain 0.7.1, under a 6 GB cap). The procedure
was rehearsed with the commands above. Operator, host and guest ran as separate `network-node.ts`
processes with separate data directories and connection files. A script then drove a paid booking
through the participants' connection files only:

| Step | Result |
|---|---|
| Network ready (bootstrap server, Unyt network, three HHT units, escrow services) | 20 s after starting the operator |
| Host joined, with `--example-listing` | 15 s |
| Guest joined (waits for the global definition and the escrow services to arrive over the network) | 61 s |
| Guest finds the host's listing by radius search, requests two nights | 0.07 s, 0.06 s |
| Request reaches the host; host accepts with HHT-GBP escrow | 0.5 s |
| Signed itemised terms reach the guest (155 HHT-GBP) | 0.6 s |
| Guest pays; the operator's executor loop locks; the guest and host read `Confirmed`/`FundsLocked` | 7.4 s, then 0.06 s |
| Guest node stopped and started again with the same `--data` | rejoined in 64 s with the same agent key |
| A participant whose `network.json` names another HoloHomes DNA (joined through `npm run net:join` with relative paths) | refused; its relative `--data` resolved from the directory the command was typed in |

The first two rehearsals failed. The first was a mistake in the check script itself. The second
found defect 20 in the [integration report](INTEGRATION_REPORT.md#defects-and-findings): the host
accepted a request seconds after it arrived and was refused with `DepMissingFromDht`. The third,
with the fix, passed in 224 s.

**Rehearsal with the canonical hApp** (2026-12-17, `bash unyt/devnet/rehearse-network.sh`, DNA alpha-1.1,
a new network; the earlier rehearsal's data was kept):

| Step | Result |
|---|---|
| Distributed artefacts checked (`verify:artefacts --identity`) | hApp `66ca3d8c…`, DNA `uhC0k18eo63w…`, 4 zomes match |
| Network ready; `network.json` format 2 with hApp sha256, DNA identity, version, build configuration; no secrets | 25 s after the start |
| Host joined (`--happ`, `--example-listing`), guest joined | 29 s, 24 s after it |
| Guest finds the host's listing | 60 s after joining. Holochain republishes on a 60 s cycle, so this varies (0.07 s on 2026-12-16). |
| Request reaches the host; signed itemised terms (155 HHT-GBP) reach the guest | 0.5 s; 3.1 s |
| Guest pays; executor locks; guest, then host, read `Confirmed`/`FundsLocked` | 6.9 s, then 0.05 s |
| Guest restarted with the same `--data` | rejoined in 64 s, same agent key |

Each of these was refused with a clear message:

| Attempt | Refused by | Message |
|---|---|---|
| `network.json` without hApp identity (format 1) | join, before starting anything | "created before canonical builds" |
| a hApp from another build (rustc 1.95.0) | join, before starting anything; no data directory created | "HoloHomes hApp is not the network's: sha256 … the network runs …" |
| the same hApp as operator (no matching manifest) | operator, before starting anything | "has no matching build manifest" |
| a network description naming another cell DNA (relative paths, through `npm run net:join`) | join, after installing into the new directory | "installed apps do not match the network" |
| a copy of a participant directory from the 2026-12-16 network | join, before its conductor starts | "holds a conductor from before canonical builds"; the original unchanged (file listing hash) |
| a participant directory of this network with another network's description | join, before its conductor starts | "belongs to guest on another network or build"; unchanged |
| the operator restarted with another `--seed` | operator, before starting anything | "would be another network" |
| the operator pointed at the 2026-12-16 network's data | operator, before starting anything | "created before canonical builds"; unchanged |

Two earlier runs of this rehearsal on the same day each found a problem, both now fixed:

1. Copying an old participant directory was not a read-only test. Lair's configuration in the copy still named the
   original's keystore files, so the copy's keystore rewrote three transient files in the original: `pid_file`, the
   socket, and the SQLite `-shm` index. The key store and the databases were not changed. The script now points the copy
   at itself.
2. `join` with a different `--name` installed a new app into a directory that held another network's apps. Directories
   are now bound to their network by `holohomes-node.json` and checked before the conductor starts.

No run on separate machines has been made yet. The supervised test for three physical machines, with preflight and
diagnostics, is in [PHYSICAL_NETWORK_TEST.md](PHYSICAL_NETWORK_TEST.md).

### What each participant needs to know

| Who | Gives | Receives |
|---|---|---|
| Operator | `network.json`, the canonical `holo_airbnb.happ`, `holohomes-manifest.json`, `SHA256SUMS` | Nothing |
| Host, guest | Nothing (their public keys reach the others over the network) | `network.json`, `holo_airbnb.happ` (and the manifest and sums, to check it) |

Connection files (`devnet.json`) hold that machine's zome-call signing keys and never leave it. The
dev server serves them to the local machine only.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `join` waits for the global definition | The participant cannot reach the bootstrap/relay URL, or the operator is not running. Check `curl <bootstrapUrl>/health` from the participant. |
| `join` refuses: hApp is not the network's | The participant has another build. Use the distributed `holo_airbnb.happ` and check it with `npm run verify:artefacts`. |
| `join` refuses: installed apps do not match | The `network.json` is not the operator's current one, or the Unyt hApp differs (`npm run fetch -w unyt`). |
| `join` or `operator` refuses a data directory | It belongs to another network, another build, or predates canonical builds. It is left as it was: use a new `--data`. |
| Operator works locally but peers never see it | `--public-url` is `127.0.0.1` or an address the peers cannot reach. |
| A booking shows "Synchronising" | Normal for a few seconds while records travel; an escrow acceptance stays Synchronising until its terms arrive and never turns into a booking without escrow. |
