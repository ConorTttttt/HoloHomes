# Restart recovery (Alpha 1.2 stabilisation)

What happens between "a participant's conductor starts again" and "that participant can message,
book and pay again", measured stage by stage on the pinned stack (Holochain 0.7.1, kitsune2 0.5.1,
iroh transport 0.5.1), what was wrong, what changed, and what is still upstream behaviour.

All numbers come from this machine (one host, local bootstrap/relay server, loopback network).
Raw reports are kept under `/mnt/holochain/hh-tmp/a12s/` (see "Evidence").

## 1. The failure being fixed

The standalone booking suite failed its 90 s bound for the first private message after both
participants restarted (post-restart delivery measured 85–90 s; docs/STANDALONE_BOOKING_VERIFICATION.md).
The acceptance bound was **not** raised; the cause was found and removed.

## 2. How a restart was measured

`unyt/test/live/19-restart-recovery.test.ts` runs the standalone suite's order on three real
conductors (executor stays up; guest stops, host stops, host starts, guest starts) and records,
separately, every stage:

| Stage | Meaning |
|---|---|
| `ready` / `admin` / `appInterface` | conductor process start-up: databases and in-process keystore open, admin websocket, app interface attached |
| `apps` / `appSockets` | installed apps listed (app discovery), app websockets reconnected |
| `ownUrl` | the conductor's transport knows its own relay address (its agent info is re-signed with it) |
| `cells` | every cell answers a zome call (first network reads succeed) |
| `own_url_*`, `rediscovery_*` | each other node holds the new address (bootstrap registration and poll) |
| `full_arc_*` | the node declares its full storage arc again (an authority again) |
| `marks` | unresponsive marks a node sets on another's address (kitsune2 peer meta) |
| `sync_ok_*` | the first `sync_private_messages` without error (DHT query availability as the app sees it) |
| probes | a message every 5 s each way; time to arrival; the first delivery receipt |

`RESTART_TRIALS` (default 5) restarts are made per run; the report is `restart-report.json`.

## 3. Causes found (in the order they cost time)

### 3.1 Requests sent before the transport knows its own address are lost

For about 2 s after start-up the iroh transport has no relay address. Every outbound message in that
window fails its preflight ("Outbound connection attempted before relay address is known"). A
`get`/`get_links` *request* sent then was, on the three-node network, never answered and never
failed: the zome call blocked for the full **60 s request timeout**
(`get_links response channel dropped: likely response timeout`), although the peer was healthy.

Host log, trial 0 of the SIGINT run: 43 failed preflights between 10:40:25.6 and 10:40:27.4; relay
address received at 10:40:27.5; the first `get_links` failed at 10:41:27.557, 60 s after it was sent.
Each run without the fix had 2–4 such stalls in 10 restarts.

**Fix:** the first network reads wait until the conductor's own agent info carries a transport URL
signed since this start-up (`awaitOwnTransportUrl`, unyt/lib/conductor.ts; bounded at 15 s). The
peer store keeps the previous run's agent info, with the dead address and a full arc, so only an
info created after the process was spawned counts. The launcher waits for it when it starts its
conductor; the network status (`/__hh_launcher/network`) reports "Joining the network" until then,
with the same freshness rule.

### 3.2 Warm-up: a request lost shortly after the address is known

With 3.1 fixed, the guest still stalled 65–66 s in 2 of 5 restarts. In both, the request was
sent 1.1 s after the last failed preflight, and a gossip round started at the same moment also
timed out. The many short-lived connections opened and closed during the window in 3.1 are the
likely cause; the exact transport path was not isolated.

**Fix (mitigation):** a bounded warm-up, in two parts, at most 30 s in the launcher:

1. A cheap read (`get_escrow_services`) is started every 3 s without waiting for an earlier one,
   until any answers (`firstAnswer`, unyt/lib/conductor.ts). Abandoned probes are reads and finish
   on their own. In 7 of 10 node restarts a probe was still unanswered when a later one answered:
   the losses are real and the overlap rescues them.
2. Then until every local agent declares its **full arc** again in an agent info signed since this
   start (`awaitOwnFullArc`). A full-arc node is an authority and reads locally, so its reads stop
   depending on the lossy network path. This was needed: with part 1 alone the first message
   after a restart was still lost once in 5 trials (68 s).

The full arc came back 21.9–23.3 s after launch in all 10 node restarts of the final run. That
equals the connect timeout (3/8 × 60 s = 22.5 s, section 3.5). It is consistent with the first
gossip connection, opened while the address was unknown, hanging until that timeout, and with
requests sent over it being lost. This is a hypothesis the timings support, not a traced path.
Lowering the request timeout would shorten it, but it broke 45 s interruptions in earlier runs
(docs/NETWORK_RELIABILITY.md), so 60 s is kept.

The launcher does this before it reports a returning participant's wallet as available; the test
topology does the same in its readiness check (`HOLOHOMES_WARMUP=0` turns it off for comparisons).

### 3.3 Stop signal

The holochain 0.7.1 binary shuts down gracefully only on **SIGINT** (`tokio::signal::ctrl_c`, bin
main.rs:144); SIGTERM ends it at once. Every HoloHomes stop path sent SIGTERM, including the e2e
helper, which signalled the launcher's whole process group and so the conductor directly.

| 5 restarts each | SIGTERM stop (old) | SIGINT stop (new) |
|---|---|---|
| Unresponsive marks on dead addresses | 5 | 0 |
| Host's cells answer after its start | 48–116 s, every trial | 3.7–67 s (the 67 s cases are 3.1) |

A tombstone for the old address was **not** observed at the peers within 2–3 s of either kind of
stop (probe check `old_url_retired_at_executor`, MRE `a_view_of_old_b_after_stop`). So the
improvement is not a tombstone; it is consistent with connections being closed cleanly instead of
timing out.

**Fix:** `conductorStopSignal()` defaults to SIGINT (`HOLOHOMES_CONDUCTOR_STOP_SIGNAL=SIGTERM`
restores the old behaviour for comparisons); stops wait up to 15 s before SIGKILL. The e2e helper
now signals only the launcher, which stops its conductor cleanly. A systemd unit must not send
SIGTERM to the conductor directly (docs/MEDIA_PROVIDER_GUIDE.md, "Stopping").

### 3.4 Empty arc after every join (upstream, not changed)

kitsune2 0.5.1 joins every local agent, restarts included, at an **empty** storage arc
(core_space.rs:511) and widens it only after a successful gossip round (storage_arc.rs). Until then
the node is no authority: peers do not publish to it, and its reads go to the network. Measured:
full arc again 3 ms–12 s after both participants were back (median under 1 s). It matters when no
other holder is reachable (media providers, docs/MULTI_PROVIDER_AVAILABILITY.md).

### 3.5 Other pinned behaviour (upstream, not changed)

* **New address on every start.** `IrohTransportConfig` has no secret-key option, so a restarted
  node always has a new URL. Peers learn it from the bootstrap server; the HoloHomes poll ceiling is
  10 s. Rediscovery measured 3–17 s.
* **Connect timeout is 3/8 of the request timeout** (22 s of 60 s;
  holochain_conductor_api `to_k2_config`). It cannot be set on its own.
* **Full-arc authorities read only locally** (holochain_cascade 0.7.1): a full-arc node that has not
  yet received a record answers "not found" without asking the network. This is the MSG 8 failure
  (section 5).

## 4. Before and after

Three-node restart probe, 5 trials per configuration, SIGINT or SIGTERM as noted. "Last start →
two-way messaging" is from the guest's (the last participant's) start until a message has arrived
in each direction. Memory is the peak of all conductors together.

| Configuration | Host cells answer after start | Guest cells answer after start | Last start → two-way messaging | Trials over 60 s | Marks | Peak memory |
|---|---|---|---|---|---|---|
| SIGTERM, no gate (baseline run `restart-1`) | med 68.2 s (3.1–160.1) | med 2.8 s (2.8–4.1) | med 11.7 s (9.4–69.3) | 2 | 4 | 3688 MB |
| SIGTERM, no gate (A/B run) | med 69.2 s (47.6–115.5) | med 4.2 s (2.8–65.2) | med 68.6 s (9.3–77.9) | 3 | 5 | 3933 MB |
| SIGINT, no gate | med 7.9 s (3.7–67.1) | med 7.4 s (3.7–66.7) | med 65.9 s (10.2–71.0) | 3 | 0 | 3925 MB |
| SIGINT + own-address gate | med 5.5 s (5.1–7.4) | med 7.5 s (5.0–66.3) | med 11.8 s (8.4–70.4) | 2 | 0 | 3873 MB |
| SIGINT + gate + overlapping probes | med 10.7 s (4.9–14.1) | med 7.7 s (5.1–11.0) | med 16.3 s (8.8–76.0) | 1 | 0 | 3857 MB |
| **SIGINT + gate + probes + full arc (final)** | **med 5.8 s (5.0–13.9)**, full arc 21.9–23.3 s | **med 6.3 s (5.0–10.8)**, full arc 22.1–22.9 s | **med 26.5 s (26.2–27.3)** | **0** | **0** | 3872 MB |

In the final configuration the first message each way arrived 4.1–4.4 s after both participants were
ready, the first delivery receipt 6.2–7.5 s, with no send or sync errors in any trial. The cost is
the fixed ~22 s full-arc wait at start-up, against 60 s stalls before.

Individual trials are in the JSON reports. Target: participant restart recovery under 60 s: met in
5 of 5 trials of the final configuration (26.2–27.3 s).

### Standalone suites (production UI, real launchers)

| Metric | Before | After (runs `sb-2`, `sm-1`) |
|---|---|---|
| Booking suite: first message after both launchers restarted | 65.2–90.0 s (**failed** the 90 s bound) | **8.6 s / 1.0 s** (passed, sb-2 / sb-3) |
| Booking suite: returning wallet ready after reloading the page | 62.6 s | 2.5 s |
| Booking suite: stop both launchers, start both | 7.8 s | 45.3 s |
| Media suite: both launchers restarted → wallet ready | 24.9 s / 76.8 s (runs 12 / 11) | 60.5 s / 65.8 s / 64.0 s (sm-1 / sm-2 / sm-3) |

**The trade-off.** The launcher runs the warm-up inside its start-up, before it serves the page.
So the page opens later (about 22–30 s after the launcher starts) but then works at once, instead
of opening in seconds and stalling for a minute on its first reads. Both suites start the host's
launcher and wait for it before starting the guest's, so their restart figures contain **two**
warm-ups back to back; a participant restarting on their own machine waits for one. Serving the
page first, with "Joining the network" while the warm-up runs, would give feedback during those
seconds; it changes the launcher's start-up order and was not done in this milestone.

## 5. Connection phases

The launcher derives one phase from facts it can check (`standalone/lib/network-health.ts`); the
diagnostics panel shows it as "Distributed network":

| Phase | Label shown | Facts |
|---|---|---|
| `offline` | Offline: the local HoloHomes node is not running | no conductor process |
| `process_running` | Starting: the local node is running, its cells are not ready yet | process running, cells not ready |
| `cell_ready` | Local node ready; connecting this page | cells answer; page websocket not connected |
| `joining` | Joining the network (registering with the relay) | no transport address signed since this start |
| `discovering_peers` | Looking for other participants | address known, no other peer known |
| `synchronising` | Synchronising with the network: new records may take a moment to appear | peers known, own arc not full yet |
| `degraded` | Connected, but some participants are not reachable right now | full arc, some known peers marked unresponsive |
| `operational` | Connected to the network | full arc, peers known, none unresponsive |

A connected websocket alone is never "ready". Checks are single-flight and reused for 3 s; the page
polls every 5 s, backs off to 30 s on errors, and pauses while hidden. When the browser reports it
is online again or the network interface changes, the page reconciles at once (single-flight).

## 6. Writes that depend on a record still arriving

A write refused because the record it builds on has not reached this conductor yet (a listing just
found, a request or acceptance still propagating) is refused by the coordinator before anything is
written; a zome call that returns an error commits nothing. Such writes are now retried for up to
30 s by both clients (UI `Api.call`, Node `HoloHomesClient.call`; `holoHomesRetryPolicy`), and
`DepMissingFromDht` likewise. Reads are not retried for missing records (a poll must not wait on a
record that is simply not there). Transport timeouts are never retried: their outcome is unknown.
After the bound the original, specific error is shown. This addresses NET 6 (`create_review`
refused with `DepMissingFromDht`) and the client side of MSG 8; MSG 8 itself waited on the wrong
node (the stranger's) before the guest's request and now waits for the guest's own node.

## 7. Minimal reproduction (not submitted)

`e2e/mre/restart-first-get.ts`: two conductors, the media DNA only. B restarts and fires one
`get_chunk` per second without waiting for the previous one. Result (5 trials ungated, 5 with the
gate): **no stall reproduced** — requests before the address is known fail at once with
"Connection attempted before home relay URL is known", and every later get answered within 0.7 s.
So the lost-request behaviour in 3.1/3.2 needs more than one peer and one app: it appears on the
three-node network with two apps per node and pending publishes. The MRE stays as a control. No
upstream issue has been filed (needs approval); the three-node probe is the reproducer to attach.

## 8. Evidence

| Run | Directory under `/mnt/holochain/hh-tmp/a12s/` |
|---|---|
| Baseline (SIGTERM) | `restart-1/` |
| A/B: SIGINT, SIGTERM | `restart-sigint/`, `restart-sigterm/` (`run-ab.sh`) |
| Gate | `restart-gated/` |
| Gate + overlapping probes | `restart-warm/` |
| Final (gate + probes + full arc) | `restart-warm2/` |
| MRE | `mre-ungated/`, `mre-gated/` |
