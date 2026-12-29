# Network reliability: reconnection and catch-up

Alpha 1.1. Measured with live test `18-reconnection` on three independent conductors (guest, host, executor),
Holochain 0.7.1 and kitsune2 0.5.1, one local bootstrap and relay server, on one machine. Raw reports:
`reconnection-report.json` per run (kept under the test-run directory, `reports/recon-*.json`).

## The question

The private messaging live test saw a message written while the recipient's node was away become readable anywhere
from 0.4 s to more than 300 s after the node came back. The targets for this milestone:

| Case | Target |
|---|---|
| Online delivery (both nodes up) | under 3 s |
| Normal reconnection (brief interruption) | under 30 s |
| Degraded reconnection (long interruption, restart) | under 60 s |

## What is measured

Each trial takes the guest's node away (frozen with SIGSTOP, or stopped and restarted), has the host write a
message meanwhile, brings the node back and times each stage from that moment:

| Stage | Meaning |
|---|---|
| `online_delivery` | Baseline: a message sent while both nodes are up becomes readable to the recipient |
| `transport` | First remote signal (the hash-only message hint) the returning node receives: a working connection |
| `peer_rediscovery` | Restart only: the host's conductor holds the restarted node's new transport address |
| `publish_after` | A message sent after the node returned becomes readable (publish to the returning node works) |
| `convergence` | The message sent while it was away is in the returning node's own store |
| `retrieval` | The returning node's sync reports that message as new |
| `receipt` | The sender sees that message Delivered: the recipient's receipt was published back |

Nothing is hidden by a timeout. Every stage is a measured duration, and a stage still incomplete after 15 minutes
fails the test with the measurements so far. The UI part (how the inbox shows this) is in
[PRIVATE_MESSAGING.md](PRIVATE_MESSAGING.md).

## Mechanisms (Holochain 0.7.1, kitsune2 0.5.1)

Read in the pinned sources, then confirmed by the measurements below.

1. **The returning node does not fetch what it missed.** In a small network every node stores everything (full arc),
   so the guest is itself an authority for the message's links. A `get_links` with the network strategy answers
   from an authority's own store and does not ask anyone else (`holochain_cascade`). What the node missed arrives
   only when someone publishes it again or gossips it.
2. **Republish.** An author re-sends ops that still lack validation receipts from a loop that first runs 60 s after
   the last commit and backs off to 5 minutes. An op is not re-sent within `min_publish_interval` (5 minutes by
   default) of its previous publish. This is behind the ~61 s seen after restarts.
3. **Gossip.** Each node starts a round with one peer every 120 s plus up to 10 s jitter (default).
4. **Unresponsive peers are quarantined.** When a transport connection to a peer drops with the peer gone, kitsune2
   marks that peer's address *unresponsive*. Publish, gossip and fetch then skip it. Holochain clears the mark only
   when it holds agent info for that address signed **after** the mark, checked every 10 s. Agent info lives 20
   minutes and by default a node re-signs its own only when it is within 5 minutes of expiry: about every 15
   minutes. So a node whose peers marked it unresponsive can stay excluded for **anywhere from seconds to about 15
   minutes** after it is back, depending on where it is in that cycle. This is the source of the very long and
   highly variable catch-ups (the 300 s+ case, and 801 s measured below).

   Whether a mark happens depends on whether a peer tried to talk to the absent node long enough for its
   connection to fail. A 45 s freeze under default settings left the connection up (nothing was marked). A 150 s
   freeze, or more frequent gossip, did mark it.
5. **A restarted node gets a new transport address** (kitsune2_transport_iroh 0.5.1 does not keep its identity).
   Peers learn it from the bootstrap server, which HoloHomes test networks poll at least every 30 s
   (`coreBootstrap.backoffMaxMs`; Holochain's default backoff grows to 5 minutes). The new address carries no
   unresponsive mark.
6. **Remote signals are not affected** by the quarantine: the hash-only hint reached the returning node within 0.25–
   1.8 s in every trial, even while publishes to it were still being skipped.

## Supported settings

All are standard conductor or kitsune2 module configuration. HoloHomes test tooling exposes them as environment
variables (`unyt/lib/conductor.ts`, `NETWORK_DEFAULTS`); `default` restores Holochain's value. Gossip settings
must be the same on every node of a network.

| Setting | Config key | Variable |
|---|---|---|
| Bootstrap poll ceiling | `network.advanced.coreBootstrap.backoffMaxMs` | `HOLOHOMES_BOOTSTRAP_POLL_MAX_MS` (HoloHomes default 10000) |
| Republish interval | `tuning_params.min_publish_interval` | `HOLOHOMES_MIN_PUBLISH_INTERVAL_MS` (HoloHomes default 20000) |
| Request timeout | `network.request_timeout_s` | `HOLOHOMES_REQUEST_TIMEOUT_S` (Holochain default 60 kept) |
| Gossip initiation | `network.advanced.k2Gossip.initiateIntervalMs`, `initiateJitterMs` | `HOLOHOMES_GOSSIP_INITIATE_MS`, `HOLOHOMES_GOSSIP_JITTER_MS` |
| Agent info refresh | `network.advanced.coreSpace.reSignFreqMs`, `reSignExpireTimeMs` | `HOLOHOMES_AGENT_INFO_REFRESH_MS` (HoloHomes default 15000) |
| Zero-arc participant | `network.target_arc_factor: 0` | `HOLOHOMES_ZERO_ARC_NODES` |

`HOLOHOMES_AGENT_INFO_REFRESH_MS = R` sets `reSignExpireTimeMs = 20 min − R` and `reSignFreqMs = R / 4`, so each node
re-signs and republishes its agent info about every R. The cost is one bootstrap publish per agent per R.

## Measurements

Times are **median / worst** in seconds, for the receipt stage (the sender sees Delivered: every earlier stage is
complete by then). Restarts are timed from the conductor's launch, so a slow start-up counts. `n` is the number of
trials. Each row is one run of test 18 on the same machine; reports are `reports/recon-<run>.json`.

| Run | Settings | Online delivery | 45 s freeze | 150 s freeze | Restart (from launch) |
|---|---|---|---|---|---|
| default | Holochain defaults, bootstrap poll 30 s | 2.1 / 3.0 (9) | 3.4 / 4.3 (4) | | 66.3 / 67.8 (2) |
| gossip10 | gossip every 10 s | 2.9 / 3.2 (3) | **801 s** to publish, never converged in 900 s: failed | | |
| long | defaults | 3.2 / 3.2 (3) | | failed: baseline receipt (test defect, below) | |
| long-refresh30 | agent-info refresh 30 s | 1.7 / 3.2 (7) | | 100.4 / 156.0 (2) | 37.1 / 65.1 (2) |
| tuned-a | refresh 15 s, gossip 20 s, poll 10 s | 1.3 / 2.6 (9) | | 96.5 / 98.5 (3) | 65.2 / 68.0 (3) |
| candidate | refresh 15 s, poll 10 s | 1.3 / 2.9 (9) | | 95.9 / 100.1 (3) | 6.0 / 67.7 (3) |
| candidate2 | + republish interval 20 s | 1.5 / 2.4 (9) | | 27.9 / 46.6 (3) | 68.1 / 68.2 (3) |
| trace | as candidate2, transport logging | 0.6 / 3.4 (6) | | | 65.0 / 65.1 (3) |
| candidate3 | + request timeout 15 s | 0.8 / 3.2 (9) | | 26.2 / 29.9 (3) | 19.9 / 30.0 (3) |
| final-rt15 | as candidate3 | 3.3 / 4.0 (10) | 48.2 / **88.8** (4) | | 25.9 / 26.1 (3) |
| rt30 | request timeout 30 s | 1.5 / 3.7 (10) | 5.8 / **81.1** (4) | | 36.4 / 37.8 (3) |
| **rt60 (chosen)** | refresh 15 s, republish 20 s, poll 10 s, Holochain request timeout | 2.7 / 3.4 (9) | **3.9 / 6.6 (6)** | (candidate2) **27.9 / 46.6** | (candidate2, trace) **65–68** |

What each change did:

- **Agent-info refresh** shortens the unresponsive quarantine from up to ~15 minutes to tens of seconds. Without it a
  150 s outage did not recover within 15 minutes in the `long` run's design, and took 801 s in `gossip10`.
- **Republish interval 20 s** lets the author re-send what the returning node missed once the quarantine lifts,
  instead of waiting for gossip: 150 s outages went from ~96 s to 28 / 47 s.
- **Bootstrap poll 10 s** bounds how long peers take to learn a restarted node's new address (measured 0.0–1.3 s
  in these runs, against up to 30 s at the earlier cap).
- **Faster gossip did not help.** At 10 s it caused the quarantine (rounds to the frozen node timed out); at 20 s it
  made no measurable difference. Holochain's default is kept.
- **Request timeout** is the restart penalty. The transport trace shows a restarted node sending network requests
  in its first seconds, before it knows its relay address; they are lost, and each waits out the request timeout
  (`get response channel dropped: likely response timeout`, 60 s after the restart). Among them are the
  `must_get_valid_record` calls of the `validate` callback for incoming records, so what the node missed is held
  in validation for that long. Lowering the timeout to 15 s or 30 s cut the restart catch-up to 20–30 s or
  31–38 s, **but** its derived message and connect timeouts (half and three-eighths of it) made short outages break
  their connections: 2 of 4 and 1 of 4 45 s freezes became quarantines of 74–89 s, against 0 of 10 at 60 s. A
  brief interruption is far more common for a participant than a conductor restart, so the 60 s default is kept.

### Against the targets (chosen settings)

| Target | Result | Met |
|---|---|---|
| Online delivery under 3 s | median 0.6–3.3 s across runs; worst 2.4–4.0 s. Stabilisation source: 1.5 s median, 3.2 s worst, 12 of 13 under 3 s | median yes; worst not always (up to 4.0 s, on a loaded machine) |
| Normal reconnection under 30 s (45 s interruption) | 3.0–6.6 s, 6 of 6. **Stabilisation source (run recon-1):** 3.4–5.6 s in 4 of 5, **152 s in 1** (transport back at once; the message was readable only after 148 s, consistent with a lost publish recovered by the 120 s gossip round; not traced) | **no** on the stabilisation run (4 of 5) |
| Degraded reconnection under 60 s (150 s interruption) | 22.6–46.6 s, 3 of 3 | yes |
| Degraded reconnection under 60 s (conductor restart) | before: 65–68 s from launch in 6 of 6 trials with these settings. **Alpha 1.2 stabilisation:** 26.2–27.3 s from the last participant's start to two-way messaging, 5 of 5 (RESTART_RECOVERY.md) | **yes** (was no) |

Representative times: a message to an online participant is readable in about 1.5–2.5 s and shows Delivered to
the sender about 1 s later; after a short drop-out the participant is caught up within 4 s; after a long one
within 30–50 s; after restarting their conductor, about 27 s (was about a minute; RESTART_RECOVERY.md).

### Test defect found and fixed

The `long` run failed in an online baseline: the message was readable after 148 ms but its receipt never arrived.
The baseline stopped calling `sync_private_messages`, which is what writes receipts, once the message was
readable; in that trial the guest's one sync had run just before the message arrived. The app syncs in the
background, so this was the test, not the product. The baseline now keeps syncing while it waits for the receipt,
as the interruption trials already did.

## Remaining limits

- **Restart catch-up was about 65 s; it is now about 27 s** (docs/RESTART_RECOVERY.md). The causes were a
  conductor stopped with SIGTERM instead of SIGINT, and requests lost while a restarted node's transport is
  settling. HoloHomes now stops conductors cleanly, holds the first reads until the node's own address is
  known, overlaps warm-up probes and waits (bounded) for the node's full arc. The remaining ~22 s full-arc wait
  is upstream: a transport that kept its identity across restarts, or holochain_p2p failing early requests
  fast instead of losing them, would remove it.
- **The quarantine still exists**; the refresh only shortens it. Its trigger is a failed connection, so a node on a
  flaky link can be skipped for up to about 50 s at a time.
- **One machine, one relay.** These are loopback measurements. On the internet every stage adds relay round trips;
  the mechanisms are the same.
- **Zero-arc participants were not measured.** A zero-arc node holds no DHT data and asks the network on every read,
  which would remove the dependence on publish and gossip for what it reads, at the cost of every read depending on a
  reachable authority. `HOLOHOMES_ZERO_ARC_NODES` exists for that experiment.
- **Where these settings apply.** Every conductor HoloHomes starts from Node writes its configuration through
  one function (`startLocalConductor`, unyt/lib/conductor.ts): the standalone launcher, the devnet and operator
  (`unyt/devnet/network-node.ts`), media providers, and every live and e2e test. They all carry the settings above
  (checked in the launcher's and the provider's `conductor-config.yaml`; an earlier statement here that the
  launcher used Holochain's defaults was out of date). Two paths do not: **hc-spin** (`npm run network`, a
  development launcher with its own sandbox configuration and no hook for these keys) and the **Sweettests**,
  which run on Holochain's in-process test network and wait with `await_consistency`, so network tuning does
  not apply to them.

## Accurate UI states

The inbox does not claim more than the node knows:

- **"Checked for new messages at HH:MM"** shows the last completed sync, with **Check now** (bounded: one sync in
  flight; background syncs are coalesced in the write lane).
- When the last check is older than 60 s, or a check is running, the inbox says it is **catching up** instead of
  implying it is complete.
- A message the author has published shows **Sent · delivered when the host (or guest) is next online** until the
  recipient's own receipt arrives. A DHT publication is never shown as delivered.
- The escrow panel and the wallet show a released payout that has not arrived as **released, arriving**, never as
  part of the balance ([FINANCIAL_RECONCILIATION.md](FINANCIAL_RECONCILIATION.md)).
