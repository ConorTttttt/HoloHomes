# Alpha operator guide

For the person who runs a supervised HoloHomes Alpha 1 test network: the **operator**. The operator's machine runs:
- the bootstrap and relay server that participants connect through;
- the Unyt network;
- the **escrow executor**, the trusted test service that locks, settles and refunds bookings.

Hosts and guests follow [ALPHA_TESTER_GUIDE.md](ALPHA_TESTER_GUIDE.md). The supervised test itself is in
[PHYSICAL_NETWORK_TEST.md](PHYSICAL_NETWORK_TEST.md), with a printable [ALPHA_TEST_CHECKLIST.md](ALPHA_TEST_CHECKLIST.md).

> **Test network only.**
> - HHT-GBP, HHT-EUR and HHT-USD are **test credits with no monetary value**. Nothing on this network can be
>   exchanged for money.
> - You are the **trusted executor**. Escrowed bookings depend on your machine's executor key. While the executor is
>   stopped, payments, settlements and refunds wait for it. No one else can take over: the pinned Unyt release has no
>   executor failover ([UNYT_RECOVERY_CAPABILITIES.md](UNYT_RECOVERY_CAPABILITIES.md)).
> - The network is **supervised**: you know every participant, and you give each of them the network description
>   yourself.

## What you need

| | Operator machine |
|---|---|
| OS | Linux x86_64 with [Nix](https://nixos.org/download): the tested platform. macOS and Linux arm64 with Nix should work but are untested; on Windows, WSL2 is untested. |
| Memory | 8 GB RAM; the operator's conductor and executor use about 1.5–2 GB |
| Disk | 20 GB free for the first `nix develop` (toolchain download), then about 2 GB for the network's data |
| Network | A fixed address on the test LAN (or a public address). TCP port 47300 reachable from the test machines. |
| Clock | Time synchronisation on (NTP). Payment deadlines are checked against record timestamps. |
| Software | git, Nix (provides Holochain 0.7.1, Node 24 and the bootstrap server) |

Internet access is needed once during setup (Nix, npm, the Unyt release on GitHub). The test network itself needs
only the LAN. A network started with `net:operator` has no pricing oracle, so no machine contacts a price service.

## What you distribute

| File | From | To |
|---|---|---|
| `holohomes-0.1.0-alpha.1.tar.gz` and its `.sha256` | the supervisor who built it ([RELEASE_PROCESS.md](RELEASE_PROCESS.md)) | every machine |
| `network.json` | written by your node when the network starts | host and guest |
| the hApp sha256 and the DNA identity | the package's `README.txt` | everyone, a second way (for example in the invitation), so a swapped file is noticed |

`network.json` is public: bootstrap URL, network seed, DNA hashes, hApp checksum, escrow services, the executor's
public key. It holds **no keys or secrets**.

Never send anyone the contents of your data directory, or any `devnet.json`. Those connection files hold your
machine's zome-call signing keys; for you, that includes the executor's.

## 1. Prepare the machine (once)

```bash
git clone https://github.com/ConorTttttt/HoloHomes.git holohomes
cd holohomes
git checkout <release commit>             # the "Source commit" in the package README.txt
nix develop                               # Holochain 0.7.1, Node 24, kitsune2-bootstrap-srv
npm ci
npm run fetch -w unyt                     # the pinned Unyt release, sha256-checked

# The package, in the checkout:
sha256sum -c holohomes-0.1.0-alpha.1.tar.gz.sha256
tar -xzf holohomes-0.1.0-alpha.1.tar.gz
(cd holohomes-0.1.0-alpha.1 && sha256sum -c SHA256SUMS)
```

Every later command runs in the checkout, inside `nix develop`, with:

```bash
A=holohomes-0.1.0-alpha.1/artefacts
```

Use a checkout made for the test. The network tools write their connection file to `unyt/.devnet/` in the checkout,
which a developer's own devnet also uses.

## 2. Preflight

```bash
npm run preflight -w unyt -- --role operator --happ $A/holo_airbnb.happ --data hh-alpha1-operator
```

Every line must read `PASS`; fix any `FAIL` first ([TROUBLESHOOTING.md](TROUBLESHOOTING.md#preflight)). Preflight
checks:
- Node and Holochain versions, and the bootstrap server;
- the package against its `SHA256SUMS`, the build manifest and the canonical DNA;
- that the checkout is the release commit;
- the Unyt release;
- free storage and memory;
- that port 47300 is free;
- that `hh-alpha1-operator` is new, or is this network's.

It changes nothing.

## 3. Start the network

Open TCP 47300 in the firewall for the test machines only. Then, with your LAN address in place of `192.168.1.10`:

```bash
npm run net:operator -w unyt -- --public-url http://192.168.1.10:47300 \
  --happ $A/holo_airbnb.happ --manifest $A/holohomes-manifest.json \
  --data hh-alpha1-operator --no-executor
```

`--public-url` must be an address the other machines can reach, never `127.0.0.1`. After about 25 s:

```
[operator] network ready. Give participants …/hh-alpha1-operator/network.json (no secrets).
[operator]   network seed holohomes-test-…; HoloHomes DNA uhC0k18eo63w… (on this network uhC0k…); Unyt DNA …
[operator]   HoloHomes hApp sha256 66ca3d8c…, version 0.1.0-alpha.1
```

Check that the DNA is `uhC0k18eo63w7zqkRpSijxb0LnP4RpjoHkssbhYhA3pvy0cAW8Ax4`, then send
`hh-alpha1-operator/network.json` to the host and the guest.

**Start the executor** in a second terminal (inside `nix develop`, in the checkout):

```bash
npm run executor -w unyt -- --devnet "$PWD/hh-alpha1-operator/devnet.json"
```

Running the executor as its own process (`--no-executor` above) lets you stop and restart it without stopping the
network. The cancellation scenario uses this. Without `--no-executor`, `net:operator` runs the executor itself.

Leave both terminals running for the whole test. Ctrl-C stops them; running the same commands again restarts them
with the same keys, data and network.

## 4. During the test

```bash
# What the executor sees and what it is waiting for (changes no booking or payment):
npm run recovery:status -w unyt -- --devnet "$PWD/hh-alpha1-operator/devnet.json"

# A diagnostic report of this node (reads only; writes holohomes-diagnostics-operator-<time>.json):
npm run diagnose -w unyt -- --name operator --data hh-alpha1-operator
```

The executor prints one line for each agreement it runs (`executed locked`, `executed settled`,
`executed guest_cancelled_full_refund`…). It retries transient failures by itself. Stopping and restarting it is
safe: it works out from the records what has already happened before running anything
([EXECUTOR_RUNBOOK.md](EXECUTOR_RUNBOOK.md)).

Optionally, open the operator's own view in a browser. Point the UI at your connection file, then open
`http://localhost:5173/?devnet=holohomes-ops`:

```bash
HOLOHOMES_DEVNET_DIR="$PWD/hh-alpha1-operator" npm run dev -w ui
```

Disputes are resolved there.

## 5. Collecting reports

Ask participants for their diagnostic report ([ALPHA_TESTER_GUIDE.md](ALPHA_TESTER_GUIDE.md#reporting-a-problem))
when something goes wrong. The reports have no keys, credentials, messages or network addresses, and shorten agent
keys and hashes to 8 characters, enough to match reports from different machines. Record each problem in the
checklist with the time, the step and the participant.

## 6. After the test

- **Keep** `hh-alpha1-operator/network.json`, the package, and the reports. With the source commit they are enough to
  reproduce what ran.
- **The network can be restarted** with the same commands for as long as you keep `hh-alpha1-operator/`. It holds
  the executor's keys: if it is lost, bookings still held in escrow cannot be settled or refunded.
- **A new network** (another build, another test) always gets a new `--data` directory. Tools refuse a directory of
  another network or build and leave it untouched ([DNA_VERSIONING.md](DNA_VERSIONING.md)). A future DNA change
  needs a new network: nothing on this one carries over.
- When the test is over and nothing is held in escrow (`recovery:status` lists nothing outstanding), you may delete
  `hh-alpha1-operator/`.

## Reference

| Command | Purpose |
|---|---|
| `npm run preflight -w unyt -- --role operator …` | Check this machine before starting (read-only) |
| `npm run net:operator -w unyt -- …` | Start or restart the network (bootstrap server, Unyt network, escrow services) |
| `npm run executor -w unyt -- --devnet "$PWD/<data>/devnet.json"` | Run the escrow executor |
| `npm run recovery:status -w unyt -- --devnet "$PWD/<data>/devnet.json"` | What the executor sees, and what is outstanding (changes no booking or payment) |
| `npm run diagnose -w unyt -- --name operator --data <data>` | Diagnostic report |

Network layout and the isolation rules: [NETWORK_TOPOLOGY.md](NETWORK_TOPOLOGY.md). Problems:
[TROUBLESHOOTING.md](TROUBLESHOOTING.md).
