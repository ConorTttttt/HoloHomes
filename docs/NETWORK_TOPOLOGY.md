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

The seed does not change the hApp. The **packed** hApp's DNA hash (`hc dna hash
dnas/rentals/workdir/rentals.dna`, `uhC0ki0TWdZc_MypS7Ob5O1_CwRfeUgmvq61rNI0fPedrXM1zgTjN` in Alpha 1)
is unchanged; every participant must run that same packed file. A participant that joins with a
different build is refused by `network-node.ts join`: it installs the hApps, compares both DNA
hashes with the network's, and stops before doing anything else if they differ.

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

- The same checkout of `integration/alpha-1`, with `npm ci` and `npm run fetch -w unyt` done.
- The **same packed hApp**. Build it once (`npm run build:happ`) and copy `workdir/holo_airbnb.happ`
  to every machine. Rebuilding the same commit with another compiler, or on another machine, gives
  another DNA hash ([KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md#data-model-and-build)). `unyt/vendor/unyt.happ` is
  fetched and sha256-checked, so it is identical everywhere.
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
npm ci && npm run fetch -w unyt && npm run build:happ
npm run net:operator -w unyt -- --public-url http://192.168.1.10:47300
# → [operator] network ready. Give participants unyt/.devnet/node-operator/network.json (no secrets).
```

Copy `unyt/.devnet/node-operator/network.json` to each participant machine, into the root of its
checkout, and `workdir/holo_airbnb.happ` into its `workdir/`. Paths given to `net:join` and
`net:operator` are relative to the directory the command is typed in. `network.json` contains the bootstrap URL, the
network seed, both DNA hashes, the Unyt network and escrow service hashes, and the executor's public
key. It contains no secrets.

On the **host** machine:

```bash
nix develop
npm ci && npm run fetch -w unyt          # do not rebuild the hApp: use the copied one
npm run net:join -w unyt -- --network network.json --name host --example-listing
# → joined … as uhCAk…; connection file for this machine's UI: unyt/.devnet/devnet.json
npm run dev -w ui                        # then http://localhost:5173/?devnet=host
```

On the **guest** machine, the same with `--name guest` and without `--example-listing`, then
`http://localhost:5173/?devnet=guest`.

Then follow the guest and host walkthrough in [ALPHA_1.md](ALPHA_1.md#guest-and-host-demonstration-escrow-devnet):
the guest searches near Oxford, requests, the host accepts with HHT escrow, the guest pays, the
operator's executor locks, and so on. Every step now crosses the network.

To restart a machine, stop it with Ctrl-C and run the same command again: it reuses its conductor,
keys and apps (`--data` chooses the directory; default `unyt/.devnet/node-<name>`).

### Rehearsing on one machine

The same commands work on one machine with separate data directories, connection files and UI
ports, which is a quick way to check a setup before involving other machines:

```bash
npm run net:operator -w unyt -- --listen 127.0.0.1:47300 --public-url http://127.0.0.1:47300
npm run net:join -w unyt -- --network unyt/.devnet/node-operator/network.json --name host \
  --data /tmp/hh-host --connection-file /tmp/hh-host/devnet.json --example-listing
npm run net:join -w unyt -- --network unyt/.devnet/node-operator/network.json --name guest \
  --data /tmp/hh-guest --connection-file unyt/.devnet/devnet.json
```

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
with the fix, passed in 224 s. No run on separate machines has been made yet.

### What each participant needs to know

| Who | Gives | Receives |
|---|---|---|
| Operator | `network.json`, the packed `holo_airbnb.happ` | Nothing |
| Host, guest | Nothing (their public keys reach the others over the network) | `network.json`, `holo_airbnb.happ` |

Connection files (`devnet.json`) hold that machine's zome-call signing keys and never leave it. The
dev server serves them to the local machine only.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `join` waits for the global definition | The participant cannot reach the bootstrap/relay URL, or the operator is not running. Check `curl <bootstrapUrl>/health` from the participant. |
| `join` refuses: DNA hashes differ | The participant rebuilt the hApp, or has another `unyt.happ`. Copy the operator's `workdir/holo_airbnb.happ`. |
| Operator works locally but peers never see it | `--public-url` is `127.0.0.1` or an address the peers cannot reach. |
| A booking shows "Synchronising" | Normal for a few seconds while records travel; an escrow acceptance stays Synchronising until its terms arrive and never turns into a booking without escrow. |
