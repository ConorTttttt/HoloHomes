# Multi-conductor testing

Live suites `13` and `14` run HoloHomes and Unyt with the guest, host and escrow executor on
**independent conductors**: separate processes, persistent storage, keystores, agent keys and app
installations. They test what live suites `01`–`12` cannot: on those every agent shares one
conductor, so a participant can read another's data immediately from shared local storage. Here
everything a participant reads has arrived over the network.

How a test network is put together, on one machine or several, is in
[NETWORK_TOPOLOGY.md](NETWORK_TOPOLOGY.md).

## What is independent

| | Each participant has its own | Shared |
|---|---|---|
| Process | `holochain` conductor process; the executor loop is a separate `node` process | — |
| Storage | data directory (`<root>/<node>/data`), restarted from disk in the restart tests | — |
| Identity | in-process lair keystore and agent key; the same key is the participant's HoloHomes and Unyt identity | — |
| Apps | `unyt-<name>` and `holohomes-<name>`, installed on its own conductor only | the packed hApps and their network seed |
| Network | its own peer store and DHT share | one private `kitsune2-bootstrap-srv` (bootstrap and relay) |

The test process holds one websocket client per participant, as each participant's UI would, and
reads each participant's view only through that participant's conductor. It never copies data
between conductors and never reads another conductor's storage.

The network is isolated from every other run and from `npm run devnet`. It has its own bootstrap
server on a random local port and its own random network seed, which changes the runtime DNA hashes
of both hApps. The packed DNA hash is unchanged.

## The harness

| File | What it does |
|---|---|
| `unyt/lib/conductor.ts` | Starts a conductor process (`LocalConductor`), with `stop` (SIGTERM), `crash` (SIGKILL), `pause`/`resume` (SIGSTOP/SIGCONT) and a restart on the same ports and data. `startBootstrap` runs the bootstrap/relay server. Conductors run with `MALLOC_ARENA_MAX=2`. |
| `unyt/lib/topology.ts` | `startTopology` starts the bootstrap server and the executor, host and guest conductors. It creates the Unyt network and its three HHT units on the executor's conductor and installs each participant in turn. Then it publishes the escrow services and waits until each participant has received the global definition and the services. `addNode` adds a participant on a new conductor; `stopNode`, `crashNode`, `startNode`, `pauseNode` and `resumeNode` inject faults. `observe` measures how long an observable condition takes to become true. `startExecutorProcess` runs `unyt/devnet/executor.ts` as its own process against the executor conductor. |
| `unyt/test/live/network.ts` | Test helpers: lifecycle watches that record every state a participant passes through, never-free and no-money-action assertions, calendar checks, and the JSON report. |
| `unyt/test/live/13-network-booking.test.ts` | The booking journey across conductors (NET 1–7). |
| `unyt/test/live/14-network-interruptions.test.ts` | Interruptions, restarts, competing guests and convergence (INT 1–10). |

### Waiting on observable state

The tests never sleep for a fixed time to let the network catch up. Every wait polls the state the
participant would see: a lifecycle, a payment view, a calendar, a ledger, the executor's log line,
or a Unyt query. It ends as soon as the condition holds and fails with the states seen if the
timeout passes. Timeouts are failure bounds of 60–420 s, not delays. Each wait's duration is
recorded as a propagation measurement.

Two waits depend on time itself, and both still end on observable state. A payment deadline is
reached when the lifecycle says `Expired`. A host checkout releases money only after the grace
period, and that is not exercised here.

### Fault injection

| Method | Signal | Simulates | What persists |
|---|---|---|---|
| Stop and restart a conductor | SIGTERM, then the same command | A participant closing the app or going offline | Everything committed |
| Crash a conductor | SIGKILL | A crash or power loss | Everything committed (Holochain's databases are transactional) |
| Freeze a conductor | SIGSTOP, then SIGCONT | A temporary disconnection: peers' requests to it time out; it resumes with its stale view and must catch up | Everything, including in-memory state |
| Stop the executor process | SIGTERM or SIGKILL of `executor.ts` | Executor service down or crashed between Unyt and HoloHomes writes | Its conductor's data; the loop keeps no state |
| Freeze the bootstrap server | SIGSTOP | Discovery and relay outage | Peers' existing connections |

**Limit:** a frozen conductor is a peer that has dropped off the network, not one that is still
active on the other side of a partition. Kitsune2's iroh transport has no relay-only mode, and
filtering traffic between local processes needs root. A true two-sided partition, where both sides
keep writing and then merge, is not automated. Holochain's model for that case (both sides' writes
are kept, and conflicts are resolved by the application's rules) is the same one that INT 9 tests
with competing acceptances.

### Restarts

A restarted conductor keeps its data, keys and apps, but it comes back under a **new network
identity**: kitsune2's iroh transport (0.5.1, in Holochain 0.7.1) creates a fresh endpoint key at
every start. Its peers still hold the old address. They learn the new one when the restarted
conductor contacts them, or at their next poll of the bootstrap server. The poll interval doubles
after every poll, from 5 s up to a maximum, which is **5 minutes** by default. Until a peer has the
new address, nothing it sends reaches the restarted conductor: its gossip rounds time out, and its
network reads wait out their 60 s timeout. Once the address is known, the records the conductor
missed arrive at their authors' next publish retry (Holochain retries after 60 s at first) or by
gossip.

| Restart | Holochain default (5 min poll), run 2 | Test network (30 s poll), runs 3 and 5 |
|---|---|---|
| Guest restarted while the host accepted (INT 1) | read the acceptance after 62 s | 62 s (run 3), 1.6 s (run 5): the acceptance arrives with the host's next publish retry or the first gossip round between them, whichever comes first |
| Host restarted after accepting (INT 2) | its acceptance reached the guest 5 s after restarting (outgoing works at once) | 3 s and 6 s; its Unyt cell received the lock 60 s after restarting |
| Executor restarted with a payment waiting (INT 3) | no answers for over 2 minutes; the startup pass did not finish within 120 s | locked 68 s after restarting (both runs) |
| Executor crashed during settlement (INT 4) | gossip timed out until 2.7 min after the restart; the next lock took 68 s instead of 5 s | recorded the crashed settlement 65 s after restarting (both runs), without running it again |
| All three stopped, then restarted one after another (INT 8) | everyone polls early again: the executor's first pass succeeded at once | the executor's and host's cells answered after 68 s each (with no peer reachable, their first network reads wait out the 60 s timeout), the guest's after 2.6 s; every booking and ledger read as before; the executor found nothing to redo. The next new request took 109 s to reach the host. |

No money was lost, duplicated or released early in either configuration. The executor simply acted
later: an executor restart delays locks, settlements and refunds until its peers find it again.

HoloHomes test networks (`lib/conductor.ts`, also used by `net:operator` and `net:join`) therefore
cap the poll interval (`coreBootstrap.backoffMaxMs`): at 30 s in Alpha 1, at 10 s since Alpha 1.1,
together with a 20 s republish interval and a 15 s agent-info refresh
([NETWORK_RELIABILITY.md](NETWORK_RELIABILITY.md) explains each and its measurements).
`HOLOHOMES_BOOTSTRAP_POLL_MAX_MS=default` (or `300000`) restores the Holochain default. Suite 14 bounds every wait
that needs a restarted conductor by the configured interval plus 5 minutes, so that it can also run
under the default. In Alpha 1 the complete suite passed only with the 30 s cap. Run 2 ran it under the
default with the earlier, shorter bounds, and it failed in INT 3 and INT 4 for that reason.

## Running

```bash
# once
nix develop                       # or HOLOCHAIN_BIN pointing at a 0.7.1 conductor
npm ci && npm run fetch -w unyt && npm run build:happ

# both suites (~3 min + ~16 min), one after the other
HC_TMP=/roomy/disk npm run test:network -w unyt

# one suite, capped, with the JSON report kept
cd unyt
systemd-run --user --scope -p MemoryMax=6G -p MemorySwapMax=0 \
  env HC_TMP=/roomy/disk HH_NET_REPORT_DIR=$PWD/.net-reports \
  node --test --test-concurrency=1 --test-timeout=3600000 test/live/13-network-booking.test.ts
```

| Variable | Meaning |
|---|---|
| `HOLOCHAIN_BIN` | The 0.7.1 conductor, if `holochain` on `PATH` is another version |
| `HC_TMP` | Where each run's conductors keep their data (a few hundred MB per run); kept after the run for inspection |
| `HH_NET_REPORT_DIR` | Also write `network-<suite>.json` here: every propagation measurement, the topology's own timings, and each process's peak memory |
| `MALLOC_ARENA_MAX` | Defaults to `2` for the harness's conductors; see Memory |
| `HOLOHOMES_BOOTSTRAP_POLL_MAX_MS` | Longest interval between a conductor's bootstrap polls (default 10000; `default` = Holochain's 300000); see Restarts |
| `HOLOHOMES_REQUEST_TIMEOUT_S` | `network.request_timeout_s` (default: Holochain's 60; see NETWORK_RELIABILITY.md for why it is not lowered) |
| `HOLOHOMES_MIN_PUBLISH_INTERVAL_MS` | `tuning_params.min_publish_interval` (default 20000; Holochain's is 300000) |
| `HOLOHOMES_AGENT_INFO_REFRESH_MS` | Agent-info re-sign interval via `coreSpace` (default 15000; Holochain re-signs about every 15 minutes) |
| `HOLOHOMES_GOSSIP_INITIATE_MS`, `HOLOHOMES_GOSSIP_JITTER_MS` | kitsune2 gossip initiation (unset: Holochain's 120 s + 10 s); the same on every node |
| `HOLOHOMES_ZERO_ARC_NODES` | Comma-separated node names that run with arc 0 |

Each run's directory holds every conductor's `conductor.log`, the bootstrap server's log and
`network-report.json`. CI runs both suites in the `network-unyt` job (scheduled, or by hand with
the `network` input) and uploads the reports and logs.

## Coverage

### The booking journey (suite 13)

| Requirement | Test | Checked on |
|---|---|---|
| Host publishes; guest discovers it on its own conductor | NET 2 | guest (search by radius) |
| Guest requests; host receives | NET 2 | host |
| Messages both ways | NET 2 | host, guest |
| Accept **without** escrow: the guest reads `AcceptedNoEscrow` at once (defect 11) | NET 5 | guest |
| Accept **with** escrow: the guest reads `AwaitingPayment` and never a free booking on the way | NET 3 | guest (every state seen) |
| Payment terms and the itemised quote propagate exactly; Rust and TypeScript price identically | NET 3 | guest, executor |
| A later listing price change leaves the agreed terms unchanged | NET 3 | guest, executor |
| Guest authorises; the executor **process** locks; both read `Confirmed` | NET 3 | executor log, guest, host |
| Calendar held on every conductor; availability search excludes the nights | NET 3 | executor, host, guest |
| Checkout, settlement, receipts collected by each receiver on its own conductor | NET 4 | host, guest, executor |
| Wallet balances equal the verified escrow record; per-unit conservation; other units untouched | NET 4 | all |
| Review only for an eligible stay, only by its guest, once; the review propagates | NET 4, NET 6 | guest, host, executor |
| Refund after a guest cancellation; dates released everywhere | NET 7 | all |
| Cancellation without escrow releases dates everywhere | NET 5 | all |

### Interruptions and eventual consistency (suite 14)

| Scenario | Test |
|---|---|
| Guest offline during acceptance (both kinds) | INT 1 |
| Host offline after accepting | INT 2 |
| Executor (conductor and process) offline before the lock | INT 3 |
| Executor crash during settlement, after Unyt ran it and before HoloHomes recorded it | INT 4 |
| Guest offline while the executor refunds its cancellation | INT 5 |
| Delayed propagation (guest frozen while the host accepts) | INT 6 |
| Temporary disconnection (host frozen while the guest pays and the executor locks); bootstrap server down | INT 7 |
| Every conductor restarted on its persisted data | INT 8 |
| Competing requests from two guests on two conductors; unpaid expiry; release and rebooking | INT 9 |
| Reconnection and reconciliation: every conductor agrees on every booking, calendar and balance | INT 10 |

### Invariants asserted throughout

- **An escrow booking is never free.** No reader sees `AcceptedNoEscrow`, a decided booking with
  escrow `NotApplicable`, or a pay action without escrow, at any point it is watched. Before the
  acceptance arrives, a reader can only see the undecided request.
- **No money action without money.** Pay, cancel-through-escrow, check-in, check-out and dispute are
  never offered for a booking whose terms have not arrived, or that expired, cancelled or
  completed.
- **No duplicate financial operations.** Each booking's verified Unyt history has each outcome once
  (`locked`, then `settled` or a refund). The executor's log shows no second execution after a crash
  or restart. Each payout is collected exactly once.
- **Value is preserved.** For each HHT unit, the sum of every participant's balance change equals
  what is still locked. Units a booking does not use never move.
- **Calendars agree with bookings** on every conductor: held while accepted, paying or confirmed,
  released after decline, cancellation, refund or expiry.
- **Agreed terms are immutable.** The terms, the quote and the listing revision read after a price
  change are the ones signed.
- **Exact amounts.** Every amount is compared as a decimal string or as integer micro-units.

A reader that has not received a record yet does not satisfy any assertion. A missing payment view
is never taken as "nothing owed", and a missing refund is never taken as a refund.

## Results

Measured on one development machine with Holochain 0.7.1 (all processes local, direct connections
through the loopback interface). Propagation on separate machines will differ.

### Suite 13: 7 of 7 passed (171 s)

Rerun after defect 20's fix (the client retries an acceptance refused while the request is still
propagating): 7 of 7 in 169 s.

| Propagation (time from the writer's call returning to the reader seeing it) | ms |
|---|---|
| Listing reaches the guest (radius search) | 3,200 |
| Request reaches the host | 3,100 |
| Message, each way | ~3,100 |
| Escrow acceptance reaches the guest (`Requested` → `AwaitingPayment`) | 2,775 |
| Itemised quote, after the acceptance | +17 |
| Terms reach the executor | 17 |
| Listing price change reaches the guest | 2,700 |
| Payment to `Confirmed`: guest / host (includes the executor's next pass) | 5,800 / 5,900 |
| Checkout reaches the host | 2,700 |
| `Completed`: guest / host | 3,200 / 5,600 |
| Receipt collection | 30–330 |
| No-escrow acceptance reaches the guest (defect 11: on one conductor before the fix, 602,300) | 1,100 |
| Cancellation reaches the host | 1,400 |
| Review reaches the host | 2,300 |
| Refund: `Cancelled` on guest / host; refund collected | 2,800 / 2,900; 1,950 |

### Suite 14

### Suite 14: 10 of 10 passed (run 5, 16 min)

Runs 1 to 4 found defects 12, 13 and 15 to 17
([INTEGRATION_REPORT.md](INTEGRATION_REPORT.md#defects-and-findings)). Run 5 passed every test with
the fixes and the 30 s bootstrap poll. Run 6, after defect 20's fix, passed all ten tests again, then
its teardown failed writing the report (defect 22, fixed). Every time below is from run 5.

| Test | What happened |
|---|---|
| INT 1, guest offline during acceptance | Both requests reached the host (0.2 s without escrow, 2.6 s with escrow). Both were accepted while the guest's conductor was stopped, and the escrow terms reached the executor in 3.0 s. The guest came back in 2.7 s. It then read the no-escrow acceptance in 1.6 s and the escrow acceptance (`AwaitingPayment`) in 1.6 s. States the guest saw: `Requested` → `AcceptedNoEscrow` without escrow, `AwaitingPayment` only with escrow. |
| INT 2, host offline after accepting | The host accepted and stopped at once. For 90 s the guest saw the request as undecided (`Requested`) and nothing else. The acceptance reached the guest 6.2 s after the host's conductor came back. The guest paid, recorded on the first attempt, and read `Confirmed` 5.8 s later. The host read `Confirmed` in 0.08 s. Its Unyt cell had the verified lock after 60 s. |
| INT 3, executor offline before the lock | The executor's process and conductor were stopped. The guest authorised payment, and the authorisation reached the host in 0.1 s. Guest and host both read `AuthorisationPending`, never `Confirmed`. The executor's conductor answered again 3.0 s after restarting, and its process restarted too. Guest and host read `Confirmed` 68 s later. The verified history has one lock. |
| INT 4, executor crash mid-settlement | The checkout reached the executor, which ran the settlement on Unyt in 0.17 s. The executor was then killed (SIGKILL) before HoloHomes recorded it. After restarting, the executor recorded the settlement 64.9 s later without running it again: the log shows no second execution. Guest and host read `Completed` at 65 s. Host, guest and executor each collected their payout once, and the balance changes match the verified record. |
| INT 5, guest offline during a refund | The guest cancelled and stopped. The cancellation reached the executor on Unyt in 1.3 s, and on HoloHomes in 0.7 s. The executor refunded, and the host read `Cancelled` in 1.5 s. On returning, the guest read the refunded cancellation in 1.5 s. It collected the refund once, 60 s later (the refund had to reach its own Unyt cell). The dates were released on every conductor. |
| INT 6, delayed propagation | The guest's conductor was frozen (SIGSTOP) while the host accepted with escrow, and the terms reached the executor in 2.2 s. On resuming, the guest read `AwaitingPayment` in 0.24 s. It never saw a free booking. |
| INT 7, temporary disconnection | The host's conductor was frozen for 12.8 s while the guest paid and the executor locked: the guest read `Confirmed` in 12.4 s. The host read `Confirmed` 3.3 s after it was thawed, and had the verified lock. With the bootstrap server frozen, a new listing still reached the guest in 3.6 s over existing connections. |
| INT 8, everything restarted | Executor, host and guest were stopped, then started on their persisted data. Their cells answered after 68 s, 68 s and 2.6 s. The first full read of every booking and ledger was identical to the snapshot taken before the stop (1.5 s). The executor's startup pass reported `{"idle":2,"skipped_closed":2}`: nothing to redo. |
| INT 9, competing guests | A second guest joined on a fourth conductor. Both guests requested overlapping nights, with check-ins about 3 minutes away. The first guest's request, sent just after the full restart, took 109 s to reach the host; the second guest's took 3.0 s. The host accepted both with escrow at the same moment: exactly one acceptance succeeded (the first guest's), and the other was refused for the overlap. A further attempt to accept the second request was refused while the nights were held, and that request stayed undecided. The acceptance reached the guest in 2.8 s, and the nights were held on all four conductors. Nobody paid. The booking read `Expired` on the guest, host and executor conductors 0.2–0.4 s after its payment deadline (the check-in) had passed. Paying it then was refused. The nights were released on all four conductors, and a new request from the second guest was accepted. |
| INT 10, convergence | Each of the nine bookings from INT 1 to INT 9 read the same on the host and executor conductors, and on the guest's for its own bookings (the second guest's conductor had been stopped). Every calendar matched its booking on all three conductors. Every escrow's history was verified, with each outcome once. Every payout was collected. Per unit, the participants' balance changes sum to minus what is still locked: 310 HHT-GBP, in the two confirmed bookings (INT 2 and INT 6). |

Final states in INT 10 (lifecycle / payment):

| Booking | State |
|---|---|
| INT 1 without escrow | `AcceptedNoEscrow` |
| INT 1 with escrow | `AwaitingPayment` / `Unpaid` |
| INT 2 | `Confirmed` / `FundsLocked` |
| INT 3 (settled in INT 4) | `Completed` / `Settled` |
| INT 5 | `Cancelled` / `Refunded` |
| INT 6 (paid in INT 7) | `Confirmed` / `FundsLocked` |
| INT 9, first guest | `Expired` / `Unpaid` |
| INT 9, second guest's first request | `Requested` (its acceptance was refused; dates free) |
| INT 9, replacement | `AwaitingPayment` / `Unpaid` |

With four conductors running (INT 9), the conductors used 2,570 MB together. Peak RSS over the
run: executor 1,371 MB, second guest 1,303 MB, host 1,255 MB, guest 1,162 MB, bootstrap server
13 MB, test process 124 MB (3,741 MB in all). The service's cgroup peaked at 4,921 MB under a 6 GB
cap.

### Startup

Starting the topology (bootstrap server, three conductors, the Unyt network, two participants and the
escrow services) takes 65–118 s. Most of it is compiling the WebAssembly the first time on each
conductor, and the participants are installed one after another (see Memory). Escrow services took
2.7 s to reach a newly joined participant in most runs and up to 60 s in one: a publish that missed a
peer still joining is delivered by the next gossip round.

## Memory

| Process | Peak RSS (MB) |
|---|---|
| Executor conductor (Unyt progenitor, executor, fee receiver) | 1,426 |
| Guest conductor | 1,219 |
| Host conductor | 1,110 |
| Bootstrap server | 12 |
| Test process (Node) | 119 |
| **Sum of peaks** | **3,832** |
| Scope's peak (cgroup `memory.peak`, includes page cache) | 5,017 |

Suite 13, sampled every second. Without `MALLOC_ARENA_MAX=2` each conductor peaked at about
2.0 GB, and three conductors installing at once exceeded a 5 GB cap. The harness now sets the
variable and installs participants one after another. On a shared workstation:

- run one live suite at a time, under a 6 GB cap
  (`systemd-run --user --scope -p MemoryMax=6G -p MemorySwapMax=0 …`);
- give `HC_TMP` a disk with a few GB free; every run keeps its conductors' data;
- for the multi-machine procedure, allow about 1.5 GB per conductor.

## What this does not show

- **Separate machines.** All conductors ran on one machine. The procedure for several machines is
  in [NETWORK_TOPOLOGY.md](NETWORK_TOPOLOGY.md), and `network-node.ts` implements it, but no run on
  separate machines, NAT or real latency is part of these results.
- **A two-sided partition** (see Fault injection).
- **Long offline periods.** A participant offline for hours or days was not tested, nor a payment
  deadline passing while the guest is offline.
- **Scale.** Three to four conductors and tens of bookings.
- **A guest withdrawing while the host accepts.** Both writes are valid, and the earliest by
  timestamp decides ([KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md#distributed-consistency)). The order
  in which two conductors' writes land cannot be forced, so this race is not reproduced
  deterministically.
