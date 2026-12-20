# Alpha 1.3 integration report: desktop integration and local user acceptance

**Status:** experimental. Draft PR #4 against `integration/alpha-1.2`. Not merged, not tagged, not
released.
**Branch:** `integration/alpha-1.3`.
**Date:** 2026-12-20.

Alpha 1.3 brings together two lines of work:

- the Alpha 1.2 runtime: `integration/alpha-1.2` at 139841c, with restart recovery, network
  stabilisation, private messaging and shared media;
- the Linux desktop application: `feat/desktop-application` at b867f8c, with Electron, the `.deb`,
  the OS keyring, the standalone wallet and desktop onboarding.

The goal is that one person can install HoloHomes and use it from beginning to end, as host and as
guest, on their own computer.

## 1. Identities (unchanged)

| Item | Value |
|---|---|
| Rentals DNA | `uhC0kc-yCQSH7wgR2RtWsxGERabwV7JdaLkahBGWzEVQkKY1Qh4cy` (`experimental-private-messaging-1`) |
| Media DNA | `uhC0kzpL3xNvACIRnO4Yj--jzOikhlKTdS2gnUTD9mR79XeDKoNjm` |
| Alpha 1 canonical DNA | `uhC0k18eo63w…`, untouched |
| Unyt | pinned `v1.0.0-dev.1`, sha256 `e8a28319…2dcd` |
| hApps | rentals `278cf9ca…`, rentals + media `d8724576…`, provider `c3c70190…` |

The canonical build of this branch, made with rustc 1.99.0 and path remapping, gives
`dist/SHA256SUMS` and `dist/MEDIA_SHA256SUMS` byte-identical to Alpha 1.2. Only the commit and
modified fields of `holohomes-manifest.json` differ.

## 2. Commits

| Commit | Change |
|---|---|
| e8178b0 | Merge of `feat/desktop-application`. There were no textual conflicts. The overlapping files (`unyt/lib/conductor.ts`, `standalone/lib/bridge-controller.ts`, `ui/src/App.tsx`) were reviewed by hand. |
| ea0b8b1 | Network health is available over IPC, so the desktop UI shows the network phase. The controller emits start-up milestones. |
| 078a4c3 | Startup screen driven by real runtime events (§4). |
| 0245e79 | `npm run demo:full/status/stop/resume/reset`; window labels; the packaging hygiene audit catches any home path; experimental menu name. |
| 7e1b078 | Onboarding: a preloaded invitation is offered even when it arrives after the wizard opened. This was a race found by the demo acceptance. |
| 04caa4c, 47ca22a | Packaged demo acceptance, which drives both real windows. |
| 9507fa6 | Desktop verifiers: repo-relative paths, never delete, keyring fallback checks. |
| 41fdd48 | Docs: `LOCAL_FULL_DEMO.md`, `DESKTOP_USER_TESTING.md`; shutdown is described as `SIGINT`. |

## 3. Runtime integration (Phase 2)

The desktop main process hosts `StandaloneBridgeController` in-process through
`DesktopLifecycleManager`, so it runs the Alpha 1.2 runtime code unchanged. The packaged
`resources/app/main.cjs` (commit 04caa4c02af6) contains each mechanism below; the last column shows
how it was exercised in the packaged app.

| Mechanism | Exercised in the packaged app by |
|---|---|
| Readiness gates (`awaitOwnTransportUrl`, `firstAnswer`, `awaitOwnFullArc`) | demo resume: the community and sync stages record their real durations |
| Network defaults (Alpha 1.1/1.2) | every demo run |
| `SIGINT` conductor stop (`conductorStopSignal`), with bounded `SIGKILL` | `demo:stop`: 16 conductor processes stopped in 0.7–1.3 s, none left behind |
| Propagation retries (`retryTransientCommit`, `holoHomesRetryPolicy`) | booking, escrow and messaging steps |
| Per-cell write serialisation (`WriteLanes`) | accept, pay and check-out while messages sync in the background |
| Media read bounds and variant cache | 3 real photographs through the independent provider; gallery within 2.0 s |
| Standalone wallet provisioning | both windows: 39–49 s from **Set up community & wallet** to an active credit line |
| Private messaging and private arrival information | steps 11 and 16 of the acceptance |

The desktop wraps the conductor in its own lifecycle (instance lock, OS keyring passphrase, bundled
`holochain 0.7.1`). `docs/DESKTOP_ARCHITECTURE.md` used to claim a `SIGTERM` stop. It now describes
the `SIGINT` stop the merged runtime actually uses (see `docs/RESTART_RECOVERY.md`).

## 4. Startup screen (Phase 3)

The window opens immediately. `ui/index.html` carries a static "Starting HoloHomes…" shell, and web
fonts no longer block the first paint. The startup screen shows seven stages, each driven by a real
event:

| Stage | Event | Status when it does not succeed |
|---|---|---|
| Starting HoloHomes | runtime resolved, Unyt bundle verified | `error` |
| Opening your identity | `detectInternal`: returning participant, or a community is still needed | `error` (incompatible) |
| Starting your local node | `startLocalConductor`, active then done | `error` if the conductor exits |
| Connecting to your community | `awaitOwnTransportUrl` (15 s bound) | `degraded` |
| Synchronising listings | `warmUpNetwork`: first answer, then full arc (30 s bound) | `degraded`: "Still synchronising… You can use HoloHomes meanwhile." |
| Connecting your wallet | `checkWalletNow()`: one read-only credit snapshot | `degraded`, wallet detail shown |
| Ready | lifecycle phase `ready` | — |

There are no percentages and no timers. On a first run, the node, community, sync and wallet stages
are `skipped` ("Starts when you join a community in the next step."), and onboarding follows as
before. Failure states offer **Retry startup**, **Restart local service**, **View diagnostics**,
**Retry OS keyring**, a session-only passphrase and, where safe, **Open HoloHomes anyway**. Five
unit tests in `desktop/test/startup-stages.test.ts` cover the order, the returning participant, an
unavailable wallet, the first run and failure.

Measured on the packaged app:

- A fresh launch is ready in 2.6 s, with the window after 1.1 s.
- A returning launch without a community is ready in 0.37 s.
- In the demo resumes, the host went from node start to ready in 22.6 s (run 5), and in 34.5 s in
  run 4. In run 4 the first network answer took 12 s and the full arc was not back within the 30 s
  window, so the screen honestly showed **Still synchronising** and then Ready.

## 5. Local full demo (Phase 4)

`npm run demo:full` starts an isolated community on 127.0.0.1. It is documented in
[LOCAL_FULL_DEMO.md](LOCAL_FULL_DEMO.md).

- **Components.** Each runs as a named systemd user service with `MemorySwapMax=0`:
  - an operator, which runs the bootstrap/relay server, the Unyt progenitor and the escrow executor
    (3 GiB);
  - an independent photo provider (2 GiB);
  - an optional sample host (2 GiB);
  - two windows of the **packaged** desktop app, "Demo host" and "Demo guest" (4 GiB each).
- **Identities and credit.** Each component has its own conductor, keystore, agent and storage.
  Each joining participant gets a real 5,000 HHT credit line per currency, marked everywhere as
  having no monetary value.
- **Authenticity.** There are no mocks and no `?devnet`.
- **Persistence.** Data persists across sessions; the operator port and the network seed are fixed
  in `holohomes-demo.json`.
- **Commands.**
  - `demo:status` shows the services, memory, participants, photo provider, disk and test dates.
  - `demo:stop` stops the guest, host, sample, media and operator, in that order. `KillMode=mixed`
    sends `SIGTERM` to the Node main process only, and Node then stops its conductor with `SIGINT`.
  - `demo:resume` restarts only what is stopped.
  - `demo:reset` requires the demo id to be typed (or `--confirm <id>`), refuses symbolic links and
    removes only the demo directory.

**Test dates.** No test clock was added. The integrity rules accept a review only after
check-out, and escrow deadlines are evaluated against real time; faking time would require
weakening those production rules. The demo prints concrete dates instead, and the guides explain
them:

- check in tomorrow;
- check out the day after;
- review from 00:00 UTC on the check-out date;
- host-only settlement from check-out + 1 day;
- free cancellation for check-ins about 3 weeks ahead.

## 6. Personal workflow acceptance (Phase 5)

`desktop/scripts/e2e-demo-acceptance.mjs` runs `npm run demo:full --sample-listings` exactly as a
person would, using the extracted `.deb`. It then attaches Playwright to both windows over a
loopback-only DevTools port, which is enabled for this test only. It drives:

- the 20 steps;
- `demo:stop`, then `demo:resume` with persistence checks;
- `demo:reset`.

**Final run: demo-e2e-5, PASSED.**

| Step | Result | Measurement |
|---|---|---|
| `demo:full`: operator, executor, media, sample host, two windows | ✓ | 77 s |
| First-run startup screens reach Ready | ✓ | stages skipped as designed; keyring `gnome_libsecret` |
| 1–3. Identities, join, balances | ✓ | provisioning 41 s (host), 48 s (guest); 0 HHT, 5,000 credit |
| 4–6. Property, 3 real photos, confirmed location | ✓ | photo processing 4.6 s; publish 3.7 s |
| 7. Pricing and offers (weekly discount changed to 15%) | ✓ | |
| Private arrival information saved | ✓ | |
| 8. Hide and show again, followed by guest search | ✓ | hidden 1.8 s; shown again 1.7 s |
| 9–10. Discovery, photos, approximate location only; private details absent | ✓ | discovery 2.1 s; gallery 2.0 s |
| 11. Private enquiry and reply | ✓ | delivery 8.1 s |
| 12–13. Request (205 HHT-GBP quote) and accept with escrow | ✓ | |
| 14–15. Full payment authorised, escrow locked | ✓ | 15.1 s |
| 16. Arrival guide: exact address and door code | ✓ | |
| 17–19. Arrived, check-out, settled, host payout collected | ✓ | settled 9.1 s; payout 9.3 s; host +150, guest −155, EUR untouched |
| 20. Review rule shown before the check-out date | ✓ | the review itself needs the real date (§5) |
| `demo:stop` | ✓ | 1.3 s; no conductor left |
| `demo:resume`: every stage to Ready | ✓ | 20.7 s |
| Persistence: keys, balances, listing, settled trip, messages, photos | ✓ | photos 3.7 s after resume |
| `demo:reset --confirm <id>` | ✓ | only that directory removed |

Earlier attempts and what they found:

| Run | Result | Cause | Fix |
|---|---|---|---|
| 1 | preflight refused | `systemd-run` resolved `node` to /usr/bin v22 | absolute Node 24 path |
| 2 | failed | **real UI race**: a preloaded invitation that arrived after the wizard opened was never offered | 7e1b078 |
| 3 | failed | test assumed there was no weekly offer; the wizard publishes default offers | test fixed |
| 4 | failed after resume | test opened the booking thread instead of the enquiry | test fixed |

Cancellation, refunds, disputes, offline participants and restarts are described for manual
testing in [DESKTOP_USER_TESTING.md](DESKTOP_USER_TESTING.md). Their automated coverage is the Unyt
live suites and the standalone booking suite (§8). Dispute resolution is an operator action
(`npm run executor -w unyt -- --devnet <demo>/operator/devnet.json --resolve …`). It is covered by
the Unyt suites but was **not** exercised through the demo.

## 7. Packaging (Phase 6)

```text
desktop/dist-packages/holohomes-desktop_0.1.0~alpha.3+experimental_amd64.deb
  sha256 cdd59f7a5ae6025ec642ab34a5ad14f33780c3875c8d7ee72015a5c4f48e6989  (121 MiB)
desktop/dist-packages/holohomes-desktop-0.1.0-alpha.3-experimental-linux-x64.tar.gz
  sha256 4699a7635a5f80ae49b9e9ac9fcd01039da1111bdd1ee9040bc9ec490cbcee26  (164 MiB)
```

Built from 04caa4c with `npm run desktop:package` (`--experimental-local --happ-dir dist`). Later
commits change only tests and docs. Install with:

```bash
sudo apt install ./holohomes-desktop_0.1.0~alpha.3+experimental_amd64.deb
```

`desktop/scripts/verify-clean-desktop.mjs` extracts the `.deb` outside the repository and runs it
with `PATH=/usr/bin:/bin`, a clean HOME and XDG directories, and a loopback mirror of the pinned
Unyt release. **PASSED** (verify-clean-1):

| Check | Result |
|---|---|
| Fresh install, first launch | ready in 2.6 s; window after 1.1 s; mode `packaged` |
| Runtime | bundled `holochain 0.7.1` (source `bundled`); no developer tool among the 6 app processes; 910 MB RSS idle |
| Network identity | rentals and media DNA hashes equal `dist/`; marked experimental; Unyt verified; auto-updates off |
| OS keyring | `gnome_libsecret`; passphrase stored only encrypted |
| Returning participant | ready in 0.37 s; Unyt not downloaded again; keyring decrypt |
| `basic_text` keyring | refused, with an explanation |
| Manual passphrase fallback | a 5-character passphrase is rejected; a session passphrase unlocks (`unlocked_session`) and appears nowhere on disk |
| Diagnostics | schema `holohomes-desktop-diagnostics/1`; 7 fields redacted; no home path, user name or repo path |
| Clean shutdown | 124 ms and 576 ms; instance lock released |
| No bundled credentials | packaging hygiene audit: no `unyt.happ`, source maps, keys or home paths in the package |
| Packaged app running real conductors | the demo acceptance above uses the extracted `.deb` with `PATH=/usr/local/bin:/usr/bin:/bin` |

Both packaged verifiers now take their inputs as arguments and refuse to reuse a directory. Before,
they hardcoded other worktrees and deleted fixed directories under `/mnt/holochain/hh-tmp`.

## 8. Regression (Phase 7)

| Suite | Where | Result |
|---|---|---|
| UI unit | local | 207/207 |
| Desktop unit + typecheck | local | 29/29; clean |
| Unyt unit + typecheck | local | 105/105; clean |
| Standalone unit | local | 17/17 |
| UI `tsc` | local | clean |
| Canonical build / reproducibility | local, plus the Reproducible workflow | identical to Alpha 1.2 (§1); workflow: see PR #4 |
| Standalone live booking (20 steps, EUR cancel/refund, restart persistence, reconnection), 3 fresh runs | local | **3/3 passed** (5.1, 5.0, 5.4 min) |
| Standalone live onboarding (fresh, restart, disconnect) | local | **passed** (1.9 min) |
| Standalone live media (5 photos, independent provider, host offline, provider restart, all providers offline) | local | **passed** (10.2 min); see B2 below |
| Rust unit + Sweettests, canonical hApp packing, DNA identities | Integration workflow (PR #4 and dispatch 50659802979, 404aa7e) | **108/108** |
| Live Unyt 01–12 | Integration dispatch 50659802979 | **44 passed, 1 skipped** (the same compatibility skip as Alpha 1.2) |
| Recovery suite | same | **17/17** |
| Network 13–18 (booking journey, interruptions, private arrival, private messaging, financial reconciliation and concurrency, reconnection) | same | **32/32** |
| live-08 shared media (independent host, guest and provider conductors) | same | **all 21 checks passed** |
| CI, Reproducible build | push and PR workflows | **passed** |
| Browser mock (production UI, mock adapters) | local, `scripts/e2e.sh mock` | **27/27** |
| Browser live (real conductors, automatic executor) | local, `scripts/e2e.sh live` | **10/10**; live-04 is reported as skipped because it runs only under live-manual |
| Browser live, manual executor | local, `scripts/e2e.sh live-manual` | **2/2** after a test fix. The first run failed live-04 because the test read the wallet once right after "Payment sent", before the ledger included the transfer; the screenshot shows the payment applied. The test now polls fresh wallet reads; the original passed on a rerun, then 2/2 with the fix. |
| Restart probe 19 (5 dual restarts) | local | **passed**, 0 failures: own address 3 s, full arc 3 s (median; worst 5 s), peers rediscover 4 s, first messages 4.1 s, first host probe received 6.4 s (worst 7.6 s) |
| Reconnection test 18 with peer meta probe (6 freezes, 1 restart) | local | **passed**; receipts 3.4–27.7 s, one slow freeze at 119 s (§9) |
| Packaged desktop acceptance | local | PASSED (§6, §7) |

Timeouts were not raised anywhere in this milestone.

### Measurements

Fresh and returning identities in the standalone booking suite (three runs):

| Measurement | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| Settlement through an executor interruption | 11.2 s | 12.0 s | 12.4 s |
| Restart of both participants to working | 45.2 s | 25.2 s | 47.4 s |
| Returning participant's wallet ready | 2.6 s | 2.2 s | 2.8 s |
| WebSocket disconnect and reconnect | 1.0 s | 2.6 s | 1.0 s |
| Message delivery after a restart | 1.3 s | 5.3 s | 5.3 s |
| Offline participant's messages caught up | 24.6 s | 29.8 s | 24.5 s |

The restart of both participants splits into two groups: about 25 s when the first network answer
comes quickly, and about 45 s when it does not (the warm-up in `RESTART_RECOVERY.md`).

Packaged demo (§6): authorise to lock 15.1 s; check-out to settled 9.1 s; host payout 9.3 s;
`demo:resume` 20.7 s; photographs after a resume 3.7 s.

Photograph retrieval in the media suite:

| Case | Time |
|---|---|
| Independent provider ready | 8.7 s |
| Processing five photographs (metadata removed) | 11.3 s |
| Guest discovery | 1.1 s |
| Guest gallery | 1.0 s |
| New guest with the host offline (B1) | 1.0 s |
| All providers offline: honest unavailable state (B3) | after 45 s |
| New guest after a **provider restart** (B2) | **150 s** |

**About B2.** In Alpha 1.2 this case took 1.0–1.1 s in five runs and 90 s in one (media-accept-12),
so the slow path is intermittent and predates this milestone. The runtime code it uses is unchanged
in Alpha 1.3: the media path, the provider and `network-node.ts` were not modified, and the only
library changes are optional parameters with the old defaults. In this run, both the restarted
provider and the new guest repeatedly failed to reach one long-running peer, very likely the
operator's conductor (`iroh connect timed out`, failed gossip rounds), from 17:47:19 to 17:48:45.
The gallery completed at 17:49:11. This is the same transport behaviour as §9.

## 9. The intermittent 152-second interruption recovery

In Alpha 1.2's network suite (test 18, run recon-1), one of five freezes took 152 s to recover. In
that freeze (f0), the guest was `SIGSTOP`ped for 45 s; the other four freezes took 3–5 s. The
timeline after the resume, from the WARN-level conductor logs:

| Time | Event |
|---|---|
| 0 s (12:58:48) | Guest resumes. Its relay connection reports `Broken pipe`, and the transport hint reaches the guest in 0.25 s (signals do not check peer marks). |
| 0–141 s | Every gossip round the guest starts with the host times out (×11). The host and executor time out the rounds they accepted with the guest. The executor's dependency fetches fail about 20 times (`app_validation_workflow: error fetching dependencies`, 12:59:51–13:00:45). |
| 141 s (13:01:09) | Both sides log `Session id mismatch`, `Accept message from wrong peer` and `Unsolicited Accept`: the stale gossip sessions are torn down. |
| 141–152 s | Publishing to the guest resumes (`publish_after` 141 s); convergence follows at 148 s and the receipt at 152 s. |

Reading the kitsune2 0.5.1 and holochain_p2p 0.7.1 source:

- Outgoing publishing skips peer URLs marked unresponsive in the peer meta store.
- A URL is marked after a failed connect or send, or a disconnect.
- A mark is removed (by the prune task, every 10 s) only when a newer agent info for that URL
  arrives, or when it expires with the agent info.

**New probe.** Setting `RECON_PEER_META=1` makes test 18 sample, every 2 s, the peer meta that
the host's and executor's conductors hold for the guest's address (admin `peerMetaInfo`). This only
observes; no timeout or setting changes. Run recon-meta-1 on this branch, with 6 freezes of 45 s
and 1 restart, all with the Alpha 1.2 network defaults:

| Trial | Publish after resume | Convergence | Receipt | Peer meta for the guest at the host and executor |
|---|---|---|---|---|
| f0 | 24.4 s | 27.4 s | 27.7 s | `root:unresponsive` set at both about 5 s after resume, cleared 18 s later; publishing resumed straight after |
| f1 | 3.3 s | 3.3 s | 3.4 s | executor: `root:unresponsive` (short) |
| f2 | 4.2 s | 4.2 s | 7.5 s | executor: `root:unresponsive` (short) |
| f3 | 3.4 s | 0.4 s | 3.8 s | `gossip:peer_timeouts`, `gossip:peer_behavior_errors` |
| **f4** | **118.9 s** | 5.4 s | **119.0 s** | no `unresponsive` mark seen; executor `gossip:peer_terminated` at 53 s after resume |
| f5 | 4.3 s | 1.6 s | 4.5 s | — |
| r0 (restart) | 3.3 s | 0.1 s | 4.8 s; **27.2 s from launch** | the old address marked `unresponsive`, as expected |

**Assessment.**

1. **The quarantine described in `NETWORK_RELIABILITY.md` happens, but briefly** (f0, f1, f2): a
   node marks the returning guest's address unresponsive and skips publishing to it until a fresh
   agent info clears the mark. With Alpha 1.2's 15 s agent-info refresh, the mark lasted 18 s at
   most.
2. **The slow case is different** (f4 here; f0 in recon-1). Data written while the guest was away
   converged by gossip in 5 s. Messages the host published *after* the resume took about 2 minutes
   to arrive, despite the 20 s republish interval and with no unresponsive mark visible. Together
   with recon-1's `Session id mismatch` / `Unsolicited Accept` at 141 s, this points to a half-open
   transport connection to the resumed node. Publishes and fetches sent over it are lost until the
   connection is replaced, after which the next gossip round (kitsune2's initiation interval is
   120 s) delivers them. This is a hypothesis about the iroh/kitsune2 connection lifecycle and needs
   transport-level tracing. It is not an application defect. A shorter gossip interval is not the
   fix: `gossip10` in `NETWORK_RELIABILITY.md` failed outright.
3. **Frequency.** 1 of 6 freezes here, and 1 of 5 in Alpha 1.2. A **laptop suspend** is the same
   situation for a desktop participant.

**Mitigation, recommended for Alpha 1.4.** After a system resume (Electron `powerMonitor` `resume`)
following a suspend longer than about 30 s, the desktop restarts its local service: a clean `SIGINT`
stop and start. A restart replaces every connection and measured **27 s from launch to receipt**
(r0), against up to 119–152 s, and the startup screen already reports it honestly. Also worth
raising upstream with the f4 evidence, once a transport trace confirms it.

## 10. Remaining defects and limitations

1. **Review needs real time.** The review can only be written from the check-out date (an integrity
   rule). There is no test clock, by design (§5).
2. **Recovery after a long freeze, suspend or peer restart** can take up to about 150 s (§9 and
   B2 in §8): connections between a long-running node and one that was frozen or restarted
   sometimes fail for minutes on the iroh transport. It is intermittent, predates Alpha 1.3, and
   this build has no mitigation for it.
3. **Synchronisation after a restart.** For about 20–30 s after a restart, lists may be incomplete
   ("Still synchronising"). Requests made in that window can wait up to the 60 s request timeout
   (`RESTART_RECOVERY.md`).
4. **One escrow executor key per lock** (pinned Unyt): no executor failover and no participant
   timeout. If the operator is down, payments wait.
5. **Disputes** are resolved by an operator command; there is no resolution UI.
6. **An orphaned conductor** can remain if the Electron process is killed with `SIGKILL` (no
   shutdown hook runs). Stop it by its PID before relaunching. This was not tested in this milestone.
7. **Noisy IPC error during startup.** "HoloHomes local service is not ready yet" is logged while
   the renderer polls status before the controller exists. It is harmless but noisy.
8. **Requirements.** The demo needs Node 24, `systemd --user`, a graphical session, about 6 GiB of
   free memory and the repository, for the network tools. The installed app alone needs none of
   these, but it needs a community invitation from an operator.
9. **Linux x64 only.** The app is not code-signed, and auto-updates are disabled.
10. **Electron memory.** The Electron shell uses about 0.9 GB idle. A host window with its
    conductor uses about 2.1 GB.

## 11. Recommendation for external testers

**Ready for personal and assisted testing; not yet for unassisted external testers.**

- **Ready now: the owner, and a few assisted testers (2–5) on prepared Linux machines.** They follow
  [DESKTOP_USER_TESTING.md](DESKTOP_USER_TESTING.md) with the local demo. The whole host and guest
  journey works in the packaged app (§6). Restarts keep all data. The money is clearly test credit
  everywhere. The startup screen and the recovery actions explain what is happening.
- **Before unassisted external testers**, especially on separate computers over the internet:
  1. Restart the local service after a system resume (§9). A laptop suspend otherwise risks
     multi-minute stalls that a tester would read as data loss.
  2. Give testers a hosted, always-on test community and invitation, instead of `demo:full`, which
     needs the repository, Node 24 and a build.
  3. Run the packaged app across real networks (NAT, relays) and on a second distribution. All
     measurements here are on one machine over loopback.
  4. Add a dispute view for the operator, or document that disputes are out of scope for the test.
  5. Sign the package and publish its checksum somewhere testers can verify it.
- **Do not**, in any case, promote this build beyond experimental, merge it into `main`, or present
  the HHT test credits as having value.
