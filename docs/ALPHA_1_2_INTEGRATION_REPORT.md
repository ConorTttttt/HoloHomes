# Alpha 1.2 integration report

Branch `integration/alpha-1.2`, created on 2026-12-19 from `origin/integration/alpha-1.1` (`13e16a8`). It is not
merged into `integration/alpha-1.1` or `main`. `main`, `integration/alpha-1` and `integration/alpha-1.1` are
unchanged, and so are both feature branches. No release was published and no tag created.

Related: [STANDALONE_MEDIA_VERIFICATION.md](STANDALONE_MEDIA_VERIFICATION.md),
[GALLERY_MUTATION_ARCHITECTURE.md](GALLERY_MUTATION_ARCHITECTURE.md), [MEDIA_PROVIDER_GUIDE.md](MEDIA_PROVIDER_GUIDE.md),
[LAUNCHER_SERVICE_ARCHITECTURE.md](LAUNCHER_SERVICE_ARCHITECTURE.md) (section 8),
[STANDALONE_BOOKING_VERIFICATION.md](STANDALONE_BOOKING_VERIFICATION.md), [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md).

> **Stabilisation update (2026-12-20).** The network-reliability milestone on this branch resolved the
> standalone booking failure (post-restart delivery **8.6 s and 1.0 s** in two runs, was 85–90 s), added restart recovery, retries for
> writes that wait on a dependency, two-provider media failover and media status states. Details:
> [RESTART_RECOVERY.md](RESTART_RECOVERY.md), [MULTI_PROVIDER_AVAILABILITY.md](MULTI_PROVIDER_AVAILABILITY.md),
> [NETWORK_RELIABILITY.md](NETWORK_RELIABILITY.md), section 12 below. Sections 10 and 11 are rewritten for it;
> sections 3–6 keep the integration results and note where they changed.

> **Scope.** One Linux machine, loopback networking, HHT test credits, a trusted test executor, the
> developer-assisted standalone launcher. Both DNAs are **experimental**. Not a packaged desktop app, not a WAN
> test, not production readiness.

## 1. Branch history

| Branch | Head | Base | Action |
|---|---|---|---|
| `feat/shared-media-distribution` | `0eae208` | `13e16a8` (alpha-1.1 tip) | merged, no-ff: `210c07a`. Contains `feat/property-media` (`4be4e70`, merged there as `8217664`) |
| `feat/standalone-wallet-v2` | `5648890` | `13e16a8` | merged, no-ff: `6d155af` |

Commits on top of the merges:

| Commit | Change |
|---|---|
| `ff1d67b` | Optional media role connected to the standalone launcher (network.json `media` block, `planMediaInstall`, media-only provider hApp and `network-node.ts media-provider`, media-cell DNA check, `role_absent`/`incompatible` never reinstalled) |
| `c51ef37` | Browser acceptance suite: standalone booking with distributed photographs |
| `f6a8691` | Gallery reorder/recaption/removal without a DNA change (Option C, rentals coordinator only) |
| `610beba` | Launcher pages never load demo listings; media/payment concurrency suite; provider guide |
| `7b20c57` | Concurrency suite moved beside live-08 |
| `29e737e` | Media reads bounded at 30 s |
| `23e9a07` | Sweettest formatting; acceptance test fixes |
| `3b79962` | Shared photos: bounded background re-checks |
| `b5ab43f` | Concurrency suite with continuous media load and proven overlap |
| `6e50bb5` | Storage-scope notice in shared mode; stale mock media expectations |
| `d14a067` | Standalone booking suite: recorded check-in accepted; diagnostic override for the post-restart wait |
| `5cf1944` | Integration workflow: legacy-hApp step tolerates only "DNA hash differs"; live-08 uses the Pillow venv |

## 2. Conflicts and resolutions

**No textual conflicts.** The two feature branches changed disjoint files. The integration work was semantic:

| Issue | Resolution |
|---|---|
| The launcher installed `seedRoles: [rentals]` and checked only rentals/Unyt DNA hashes, so a combined hApp's media role would have joined an **unseeded, global** media network unnoticed | both roles receive the community seed (`HH_SEED_ROLES` / launcher install); the media cell's DNA hash is verified against `network.json` |
| Returning participants with an older bundle | kept exactly as installed: `role_absent` (rentals-only app) or `incompatible` (another media DNA) is reported, **never reinstalled** and no data replaced |
| Core readiness coupled to optional services | media is `required: false`; core, wallet and settlement readiness never depend on it |
| Saving a listing with photos threw on a rentals-only install | publish only when cross-agent retrieval is available; the listing is still saved |
| Standalone launcher pages rendered the mock demo seed (stock photographs) | empty, unpersisted placeholder adapter on launcher pages |
| Integration workflow from the media branch built a legacy hApp that cannot exist for an experimental DNA | the step tolerates only "DNA hash differs" and SYNC 6 reports itself skipped |

Both identities were preserved; rentals integrity validation was not changed (section 7).

## 3. Combined standalone booking (production bundle, no `?devnet`, no predefined identities)

`e2e/tests/standalone-live-media.spec.ts`, **passed in runs `media-accept-11` (11.4 min) and `media-accept-12` (11.3 min, final source): all 26 steps and B0–B3**.
Host and guest onboard through the production UI; both launchers install the combined bundle; an independent
provider joins; five real 3840×2160 photographs with sensitive EXIF go through the file picker; private
enquiry, escrowed GBP booking, private arrival information, check-in, check-out, exact settlement (host +150,
guest −155) and a restart of both launchers on the same data.

| Metric | run 11 | run 12 (final) |
|---|---|---|
| Provider ready | 8.9 s | 6.5 s |
| Photo processing (5 photographs, in the browser) | 9.4 s | 9.6 s |
| Publish + listing | 7.7 s | 5.5 s |
| Guest discovery / full gallery | 1.4 s / 1.0 s | 1.1 s / 1.0 s |
| Private message delivery | 1.0 s | 6.8 s |
| Authorise → FundsLocked | 10.0 s | 9.5 s |
| Both launchers restarted → wallet ready | 76.8 s | 24.9 s |

On the stabilisation source the suite passed three times, all 26 steps and B0–B3: sm-1 (8.2 min), sm-2
(8.5 min) and sm-3 (9.3 min, on the rebuilt production bundle). Both launchers restarted → wallet ready took
**60.5 s, 65.8 s and 64.0 s**, because each launcher now waits for its network warm-up (about 22 s)
before serving its page and the suite starts the guest's launcher only after the host's (section 11, blocker 4).

Runs 1–10 failed and each failure was fixed before run 11 (STANDALONE_MEDIA_VERIFICATION.md, section 5). None was
counted as a pass.

The wallet branch's own standalone suites on the integrated branch:

| Suite | Result |
|---|---|
| `standalone-live-onboarding.spec.ts` | failed once (post-restart "No currency data" within 25 s, run reg-2), passed on rerun (reg-3, 2.1 min) and on the stabilisation source (so-1 and so-2, 2.0 min each) |
| `standalone-live-booking.spec.ts` | failed at its 90 s post-restart message bound during integration (runs reg-2, reg-5, final-2; 90.0 s with the diagnostic wait, 85.0 s for the wallet branch's own app). **Passes since the stabilisation, bound unchanged: runs sb-2 (5.5 min) and sb-3 (5.2 min, production bundle rebuilt from the final source), post-restart delivery 8.6 s and 1.0 s, returning participant's wallet ready 2.5 s both times.** Cause and fix: RESTART_RECOVERY.md |

## 4. Browser photograph distribution

* Every displayed image on host and guest is a blob URL from **verified** bytes. Grid and fullscreen images on
  the guest are **sha256-identical** to the host's. No HTTP image request was made (map tiles excepted).
* No metadata marker (owner, serial number, make, model, `Exif\0\0`, `GPSInfo`) appears in any served byte.
* Provider DHT storage grew by 4.04 MB for five photographs (all variants), in both runs.

## 5. Offline-host measurements

| Case | Result |
|---|---|
| B1: host offline, brand-new guest, provider online | all 5 photographs, sha256-identical, **3.7 s** / **4.8 s** (runs 11 / 12) |
| B2: provider restarted on the same data, then a brand-new guest | provider cell ready 2.1–3.4 s; full gallery **58.3 s** (run 11) and **147.1 s** (run 12) after the restart |
| B3: every holder offline | "Finding this photo on the network… Attempt n of 7", then **"Photo unavailable"** with *Try again* after 150–180 s; no substitute image; booking still works |
| Provider restart probe (stage by stage) | guest knows the provider in ~13 s; the provider re-declares its storage arc only after **96–168 s**; first retrieval 107–160 s with the 30 s read bound (193 s without) |

On the stabilisation source (runs sm-1, sm-2 and sm-3), B2 took **59.1 s, 55.6 s and 61.6 s** from the provider's
restart to the guest's full gallery, and the gallery then loaded in 4.0–4.3 s. With a **second independent provider**, losing one provider
no longer makes photographs unavailable. A new guest got every photograph, verified, 11.9 s after starting
(median of 5 trials); reading took 0.09 s (MULTI_PROVIDER_AVAILABILITY.md).

## 6. Financial concurrency

`e2e/media-live/media-payment-concurrency.test.ts`, run mp-2: **3/3 pass**. Continuous media load (a publication
every 2 s; empty-cache re-fetch passes) with 106–176 media operations completed *inside* each financial step.

* Exact reconciliation in GBP and EUR (guest +70, host +140, fee receiver +5), one settlement and one receipt
  per receiver, no duplicate payment, no commit conflict, 0 media errors.
* Step latencies within the spread of two no-media baselines; peak cgroup memory 5.35 GB.

## 7. DNA identities and checksums

| Artefact | Value |
|---|---|
| Rentals DNA (experimental, **unchanged**) | `uhC0kc-yCQSH7wgR2RtWsxGERabwV7JdaLkahBGWzEVQkKY1Qh4cy` |
| Media DNA (experimental, unchanged from the media branch) | `uhC0kzpL3xNvACIRnO4Yj--jzOikhlKTdS2gnUTD9mR79XeDKoNjm` |
| Rentals-only hApp | `278cf9cafc3df2c25f7fb780432099d1e10bb604cd18ed4255628ae8359fa356` (alpha-1.1: `b7299fab…`; only the coordinator changed) |
| **Combined hApp** (rentals + media) | **`d8724576ae1eebcfa7cb2a072cde134fe2f36050b8547f82631b64edfc9ca753`** |
| Provider hApp (media only) | `c3c7019037d11d4d6d2b95f09a196f3ac6f62e84bf509a4edb110642a8471937` |

The checksums are recorded separately in `release/experimental/alpha-1.2-bundle-checksums.json`; neither DNA
identity file was changed. `release/dna-identity.json` (Alpha 1, `uhC0k18eo63w…`) is unchanged. Experimental
packaging restrictions are unchanged (`scripts/package-alpha.sh` refuses experimental builds).

Reproducibility: the Reproducible build workflow on `5cf1944` (run 50513702233) rebuilt all three hApps
byte-identically in two independent builds, the rustup build's wasm equals the Nix build's, and both DNA
identities match their `release/experimental/` files.

## 8. Gallery architecture

**Recommended: Option C now, Option A with the next approved rentals integrity change; Option B not
recommended** (GALLERY_MUTATION_ARCHITECTURE.md).

* Option C (implemented, no DNA change): `get_listing_gallery`, `replace_listing_gallery`, `remove_listing_photo`
  in the rentals coordinator. Ownership is enforced by the **existing integrity rules**, not by a caller's
  claim: only the listing's author can link a photograph to it, and only a reference's author can remove it.
  The coordinator also refuses archived listings, at most 30 photographs, at most one cover. Cover, order, caption, replacement and removal
  persist for every participant (2 Sweettests). Limits: not atomic, no stale-update protection, room
  categories stay on the host's device.
* Option A (needs a DNA-breaking change and **explicit approval**): a validated `ListingGallery` entry with
  `previous_gallery` and categories.
* Option B rejected: the media DNA cannot validate listing ownership in the rentals DNA.
* Removing a photograph removes the **reference**; the UI says so and never calls it deletion.

## 9. Provider requirements

* Holochain 0.7.1, the community's `network.json` with a `media` block, the verified media artefacts.
* Its **own** conductor and agent key; a media-only hApp; **no** rentals or Unyt cell, so no listings, bookings,
  messages, arrival information or financial authority. The escrow executor's key is never needed.
* Refuses to install unless the provider hApp checksum and media DNA identity match the network's, and the data
  directory is new or its own; verifies the seeded media DNA hash after install.
* Persistent data directory, a service manager, about 1–2 MB of storage per published photograph per full-arc
  holder, growing without reclamation.
* **No** guaranteed retention, **no** enforced replica count: a photograph is available only while a holder is
  online (MEDIA_PROVIDER_GUIDE.md).

## 10. Test results (stabilisation source)

**Unique tests.** Each test is counted once, in the configuration where it is meant to run. Checks inside one
suite are listed but not counted as tests. Skips are not passes.

Where: **CI** = Integration workflow run 50623201000 (dispatched with live, network and media enabled) at
`c4685ec`, all four jobs passed. The later commits change only the shared-media read cache in the UI and
documentation. They were checked locally after that change: UI unit, browser mock, live-08 (21/21),
the browser live projects and, on a production UI bundle rebuilt from the final source, the three standalone
suites (section 3). The multi-provider run mp-1 predates that change, but none of its 15 retrievals ever
consulted the negative cache (0 hits), so the change cannot have affected it. **Local** = this machine, on the stabilisation source unless noted.

| Suite | Tests | Passed | Failed | Skipped (configuration) | Skipped (compatibility) | Where |
|---|---|---|---|---|---|---|
| Rust unit: geo_utils 9, rentals (lib) 36, rentals_integrity 13, media_integrity 6 | 64 | 64 | 0 | 0 | 0 | CI |
| Sweettests: the 26 of Alpha 1.1, gallery 2, media 5 | 33 | 33 | 0 | 0 | 0 | CI |
| UI unit | 207 | 207 | 0 | 0 | 0 | local |
| Unyt unit | 105 | 105 | 0 | 0 | 0 | local |
| Standalone launcher unit | 17 | 17 | 0 | 0 | 0 | local |
| Live 01–12 incl. recovery | 62 | 61 | 0 | 0 | 1 (SYNC 6) | CI |
| Live 13–18 network | 32 | 32 | 0 | 0 | 0 | CI |
| Live 19 restart recovery (5 dual restarts; a measurement with pass/fail bounds) | 1 | 1 | 0 | 0 | 0 | local, run restart-warm2 |
| Shared media live-08 (21 checks) | 1 | 1 | 0 | 0 | 0 | CI |
| Multi-provider availability (5 trials, 50 checks) | 1 | 1 | 0 | 0 | 0 | local, run mp-1 |
| Media/payment concurrency | 3 | 3 | 0 | 0 | 0 | local, run mpc-2 |
| Browser mock | 27 | 27 | 0 | 0 | 0 | local, run mock-3 |
| Browser live specs (`live` and `live-manual` projects; live-04 runs only in `live-manual`) | 11 | 11 | 0 | 0 | 0 | local |
| Standalone media acceptance (26 steps + B0–B3) | 1 | 1 | 0 | 0 | 0 | local, runs sm-1 to sm-3 |
| Standalone onboarding | 1 | 1 | 0 | 0 | 0 | local, runs so-1, so-2 |
| Standalone booking | 1 | 1 | 0 | 0 | 0 | local, runs sb-2, sb-3 |
| **Total** | **567** | **566** | **0** | **0** | **1** | |

* **Correction to the earlier total.** The integration table added up to 567 "passed" (the column does sum to
  567, not 562), but that figure was not a count of unique tests. It counted the 21 live-08 checks as 21 tests,
  which overstates by 20. It also counted live-07 twice, once in each Playwright project, which overstates by 1.
  The ten "skips" in the browser projects were the other project's tests, so they were not skipped tests. At
  integration the unique count was **548 tests**: 546 passed, 1 failed (standalone booking) and 1 skipped
  (SYNC 6). Since then UI +7, Unyt +6, standalone +4, restart probe +1 and multi-provider +1 have been added,
  so the total is 567 unique tests (the same number as before, by coincidence).
* **Skipped (compatibility).** SYNC 6 needs a legacy coordinator of the same DNA, which an experimental DNA does
  not have; the workflow reports it in a notice. No test is skipped by configuration once each is counted in its
  own project.
* **Unverified** (not run, so not counted as passing): physical multi-machine and internet (WAN) networks; a
  packaged desktop launcher; hc-spin with the test-network settings (it does not take them, see
  NETWORK_RELIABILITY.md); executor restart time on the stabilisation source; interface-change recovery on a real
  network change (the browser `online` and `connection` events are covered only by code review, not by a test).
* **Failed runs kept as evidence.** sb-1 did not start (Playwright 1.66 wants a Chromium build that is not
  installed; rerun with the installed one: sb-2). mpc-1 failed 1 of 3 because of a regression in the new media
  negative cache, fixed before mpc-2 (MEDIA_BENCHMARKS.md). Neither counts as a pass.
* **Intermittent Sweettest failure on the final head.** The pull-request Integration run 50633906006 at
  `01407b0` failed `offline_delivery_restarts_and_cancellation_keep_history` (private_messaging.rs, unchanged
  since Alpha 1.1). After a conductor restart, `get_conversation_messages` failed with "get response channel
  dropped: likely response timeout". This is the restart behaviour of RESTART_RECOVERY.md: the Sweettest
  retries only the "home relay URL" error and does not wait for the warm-up. The same commit passed this test
  in the push run 50633902832, the dispatched run 50623201000 passed it at `c4685ec`, and rerunning the failed
  job passed. Counted as passed above, with this failure noted; the test was not changed.

### Integration validation history (before the stabilisation)

* **Network suites: earlier failures.** The final run passed 32/32; these were seen before it.
* **NET 7** (CI run 50513709681, first time seen): the host's view of the escrow history did not yet contain the refund the guest
  had just collected (`['locked']`). A read race in the test; the test now waits for the refund, bounded, with the
  same exact assertions. Local rerun of suite 13 after the fix: NET 7 passed (the refund was in the
  host's view after 16 ms), but **NET 6 failed** once: the guest's `create_review` was refused with
  `DepMissingFromDht` moments after the acceptance reached it. Only payment-path commits retry that error
  automatically (FINANCIAL_RECONCILIATION.md); other writes surface it to the caller. Code unchanged since
  Alpha 1.1; intermittent.
* **MSG 3** (delivery receipt after a host restart) failed in CI twice and locally in 2 of 4 runs with the
  alpha-1.2 hApp. It passed in 4 of 4 runs with the alpha-1.1 hApp (byte-identical rebuild, `b7299fab`), so it
  was investigated as a possible regression. **Cause: a test-harness defect.** The test's `arrives()` swallowed
  `sync_private_messages` errors and stopped polling once the message was readable. After a restart the
  host's first sync can fail with `get_links response channel dropped: likely response timeout` (one 60 s
  request to the stale address). The page read then already shows the message, so the `Delivered` receipt was
  never written. Every failure had the message arriving at 60.0 s; every fast arrival passed. The app polls
  sync on every refresh. The test now does the same for the host while waiting for the receipt, and
  reports tolerated sync errors. Three instrumented local runs and the final CI run: MSG 3 passed 4/4. In two
  of them the host's sync failed at the 60 s mark (in CI: "home relay URL is not known", then a get_links
  timeout), and the receipt still arrived 3.2 s and 0.4 s later. The difference in how often the 60 s
  timeout hit each hApp (5 of 9 alpha-1.2 runs, counting both CI failures, against 1 of 4) is not explained by any code path found (the
  gallery change adds only plain zome functions) and is within what these sample sizes allow. One
  instrumented run failed **MSG 8** once: the guest found the new listing by search, but `request_booking`
  could not fetch it for 30 s (propagation; intermittent).
* **Fixed during this validation** (all test or workflow defects, none in the product): the live project also ran
  the standalone specs (unanchored `testMatch`); the wallet branch's new diagnostics "Refresh wallet" button made
  `/Refresh wallet/i` ambiguous (live-04 failed; live-03's guarded nudge silently did nothing); the transient
  "Check-in noted" notice (live-01, live-03, both standalone suites); a single listing search on a
  multi-conductor network; the NET 7 read race. A failure in live-01 had cascaded into four later browser
  specs through the shared devnet; the rerun on the final source passed. All failing logs are kept.
* **Fixed during the stabilisation.** NET 6 and MSG 8 (above): writes that depend on a record that has not yet
  arrived now retry for a bounded time, and only for the errors that mean "not here yet", never for a
  timeout. MSG 8 now waits until the listing reaches the guest before it books (RESTART_RECOVERY.md, section 6).

## 11. Remaining release blockers

Resolved by the stabilisation and removed from this list: **restart reconnection**, which was blocker 2 (now
about 27 s, 5 of 5 trials under 60 s; the standalone booking suite passes within its unchanged bound).
**Single-provider warm-up** as the only path to photographs (now covered by a second provider, though see 5).
**Unretried dependency failures** (NET 6, MSG 8; bounded retry now).

1. **Experimental DNAs.** Both the rentals DNA (`uhC0kc-yCQS…`) and the media DNA (`uhC0kzpL…`) are experimental.
   A release needs a decided migration for Alpha 1 participants (a new network; nothing moves automatically) and
   release identities. Both are unchanged by the stabilisation.
2. **Restart warm-up is waited out, not removed.** After a conductor starts, requests are unreliable until it
   knows its own relay address and has declared its full arc, about 22 s on this machine. The clients now wait
   for that, bounded. The upstream cause (Holochain 0.7.1 / kitsune2 0.5.1) is not fixed, the MRE does not
   reproduce it on two nodes, and nothing was reported upstream (RESTART_RECOVERY.md). Code that does not
   wait for it still hits it: one Sweettest failed once this way (section 10).
3. **A short interruption can still take minutes.** In 1 of 5 trials of a 45 s freeze, a message sent during
   the freeze reached the returning participant only after 148 s, apparently by the next gossip round (target
   30 s; section 12.5). The other four took 3.4–5.6 s. The cause has not been traced.
4. **The launcher serves its page only after the warm-up.** A participant sees no page for about 22–30 s after
   starting the launcher; the media suite's sequential restart of both launchers took 60.5–65.8 s to wallet ready (sm-1 to sm-3).
   Serving a "connecting" page first is the follow-up.
5. **Stopping must be SIGINT.** Holochain stops cleanly only on SIGINT; on SIGTERM the conductor is killed and
   peers keep its old address until it expires, which caused 48–116 s stalls. The launcher, the tests and the
   provider unit (`KillMode=mixed`) now use SIGINT; a crash or power loss still leaves a stale address.
6. **No retention guarantee or replica count** for photographs. Availability is observed, not enforced: a
   photograph is available only while some holder is online, and no participant can tell how many hold it. A
   design (holding attestations and repair) needs a media DNA change (MULTI_PROVIDER_AVAILABILITY.md).
7. **Media read stall.** A read routed to a peer that has gone can still wait the full 30 s read bound (1 of 15
   failover retrievals in mp-1). The UI says "Taking longer than expected" and never blocks booking.
8. **Gallery integrity.** Option C works without a DNA change but is not atomic and has no stale-update
   protection or shared room categories; Option A needs an approved DNA-breaking change.
9. **No internet multi-machine run** of the integrated branch, and no packaged desktop launcher.
10. **Executor trust and recovery limits** (unchanged: one executor key per lock, no failover).

## 12. Stabilisation milestone (2026-12-20)

### 12.1 Restart: causes and result

The causes, measured stage by stage over 30 trials (RESTART_RECOVERY.md):

* Requests sent before the restarted conductor knows its own relay address are lost and wait out the 60 s
  request timeout.
* Until it declares its full arc (about 22 s after launch) further requests can be lost.
* Holochain shuts down cleanly only on SIGINT; the tests stopped it with SIGTERM.
* Peers keep the previous run's address. No tombstone was observed after either signal.

The fixes: stop with SIGINT; wait for the conductor's own fresh address; send overlapping readiness probes and
take the first answer; then wait, bounded, for the full arc. No integrity change, no participant identity
replaced and no database deleted.

| Measure (5 trials each) | Before | After |
|---|---|---|
| Last participant's start → two-way messaging (probe 19) | median 11.7–68.6 s, up to 77.9 s; 2–3 of 5 over 60 s | **26.5 s (26.2–27.3)**, 0 of 5 over 60 s |
| Standalone booking: post-restart message delivery | 85–90 s (failed its 90 s bound) | **8.6 s and 1.0 s** (passed, sb-2 and sb-3) |
| Standalone booking: returning participant's wallet ready | 62.6 s | 2.5 s |
| Conductors marked unresponsive during restarts | 4–5 | 0 |

### 12.2 Network settings

Refresh 15 s, republish 20 s, bootstrap poll 10 s and the 60 s request timeout now apply through
`startLocalConductor` to every Node-started conductor: the launcher, devnet, provider, operator and the live
tests. hc-spin and Sweettests do not take them (NETWORK_RELIABILITY.md, "where these settings apply"). A shorter
request timeout was not adopted: it would cut off slow but successful requests after a brief interruption.

### 12.3 Two media providers

Scenario: two independent providers, each with its own identity, conductor and storage and the media cell only.
The 10 steps ran 5 times (mp-1), with 50 of 50 checks passing. Every guest retrieval was verified chunk by chunk:

| Step | Result |
|---|---|
| Host offline | a new guest read every photograph 12.6 s after starting (reading 0.06 s) |
| Provider A lost | a new guest read every photograph via provider B 11.9 s after starting (reading 0.09 s) |
| Provider A restarted, B offline | A was a full-arc holder at once; a new guest read every photograph 10.9 s after starting. In 1 trial a read waited the 30 s bound |

### 12.4 Financial and privacy regression

All passed on the stabilisation source (section 10). The escrow lifecycle, settlement and recovery suites are
Live 01–12. Network booking, private arrival information and private messaging are Live 13–18. Exact
reconciliation under media load with no duplicate payment is the media/payment concurrency suite (mpc-2). The
standalone booking and media acceptance suites ran end to end. The providers hold no rentals or Unyt cell.

The new retries repeat a write only when the coordinator refused it before writing anything. A timeout, whose
outcome is unknown, is never repeated, so no financial operation can be sent twice. Validation is unchanged.

### 12.5 Against the targets

Stabilisation source, this machine. Test 18 (run recon-1) did 5 freezes of 45 s and 5 restarts, with an online
baseline before and after each (13 in all); peak cgroup memory was 5.1 GB. Probe 19 is run restart-warm2 and the
multi-provider scenario is run mp-1. Times are median (range).

| Target | Result | Met |
|---|---|---|
| Messaging under 3 s (both online) | readable 1.5 s (0.5–3.2), 12 of 13 under 3 s; Delivered shown to the sender 3.5 s (1.4–6.3) | readable: yes in 12 of 13 |
| Short interruption under 30 s (45 s freeze) | 3.5 s (3.4–5.6) in 4 of 5 trials; **152 s in 1** (f0, the first freeze: transport back in 0.25 s, but the message became readable only after 148 s, which fits a lost publish delivered by the 120 s gossip round; not traced) | **no** (4 of 5) |
| Restart under 60 s | test 18: receipt 26.1 s (9.6–35.5) from launch, 5 of 5; probe 19: 26.5 s (26.2–27.3) from the last participant's start to two-way messaging, 5 of 5 | yes |
| Provider failover under 10 s | after provider A is lost, reads through B take 0.09 s (0.07–0.11) once the guest is connected; a **new** guest's start to every photograph is 11.9 s (10.3–15.5), mostly its own start-up | for a connected participant: yes. For a participant starting at that moment: no (about 12 s) |
| Media feedback under 5 s | the photo states are time-based: "Loading" at once, "Retrieving from the network" at 2 s, "Taking longer than expected" at 10 s, "Temporarily unavailable" with Try again at 45 s or when attempts run out (unit-tested; seen in the B3 browser step) | yes |

Settings for every run: agent-info refresh 15 s, minimum republish 20 s, bootstrap poll 10 s, request timeout 60 s,
gossip at the Holochain default (120 s), every node at full arc.

### 12.6 Housekeeping

The control worktree `a12-control-a11` was removed with `git worktree remove` after it was checked. Disposable
conductor data from the Alpha 1.2 runs was removed and their reports, logs, JSON, screenshots and manifests were
kept. Free space on `/mnt/holochain` went from 314 GB to 335 GB before the stabilisation runs. Afterwards their
conductor and keystore databases (28 GB, disposable test identities created by these runs) were removed and
their outputs kept (122 MB under `hh-tmp/a12s`): free space went from 305 GB to 332 GB. The root disk had 34 GB
free throughout; every run kept its temporary work on `/mnt/holochain`. One gap: the operator `conductor-config` of run `standalone-reg-6` was removed together with its conductor
directory. Not touched: rehearsal directories, persistent networks, keystores, and other agents' worktrees and
test data.
