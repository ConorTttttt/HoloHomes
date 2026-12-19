# Alpha 1.2 integration report

Branch `integration/alpha-1.2`, created on 2026-12-19 from `origin/integration/alpha-1.1` (`13e16a8`). It is not
merged into `integration/alpha-1.1` or `main`. `main`, `integration/alpha-1` and `integration/alpha-1.1` are
unchanged, and so are both feature branches. No release was published and no tag created.

Related: [STANDALONE_MEDIA_VERIFICATION.md](STANDALONE_MEDIA_VERIFICATION.md),
[GALLERY_MUTATION_ARCHITECTURE.md](GALLERY_MUTATION_ARCHITECTURE.md), [MEDIA_PROVIDER_GUIDE.md](MEDIA_PROVIDER_GUIDE.md),
[LAUNCHER_SERVICE_ARCHITECTURE.md](LAUNCHER_SERVICE_ARCHITECTURE.md) (section 8),
[STANDALONE_BOOKING_VERIFICATION.md](STANDALONE_BOOKING_VERIFICATION.md), [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md).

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

Runs 1–10 failed and each failure was fixed before run 11 (STANDALONE_MEDIA_VERIFICATION.md, section 5). None was
counted as a pass.

The wallet branch's own standalone suites on the integrated branch:

| Suite | Result |
|---|---|
| `standalone-live-onboarding.spec.ts` | failed once (post-restart "No currency data" within 25 s, run reg-2), passed on rerun (reg-3, 2.1 min): **intermittent** |
| `standalone-live-booking.spec.ts` | **fails at its 90 s post-restart message bound** (runs reg-5, final-2; reg-2 also). With the diagnostic wait (`HH_POST_RESTART_MSG_TIMEOUT_MS=300000`, run reg-6) every step passes and delivery took **90.0 s**. Control: the wallet branch's own app (`5648890`) with the same test harness, on the same machine the same day, took **85.0 s** (its report: 65.2 s). Not an integration regression; it is release blocker 2 |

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

## 10. Test results (final source)

Counts are unique tests. Skips are not passes.

Where: **CI** = the final Integration workflow run 50531654898 (dispatched with live, network and media enabled)
at `ee76839`, all jobs passed. An earlier dispatched run (50513709681 at `5cf1944`) failed NET 7 and MSG 3,
both fixed (below). **Local** = this machine on the final source unless a commit is given.

| Suite | Passed | Failed | Skipped | Where |
|---|---|---|---|---|
| Rust unit: geo_utils 9, rentals (lib) 36, rentals_integrity 13, **media_integrity 6** | 64 | 0 | 0 | CI |
| Sweettests: the 26 of Alpha 1.1, **gallery 2**, **media 5** | 33 | 0 | 0 | CI |
| UI unit | 200 | 0 | 0 | local |
| Unyt unit | 99 | 0 | 0 | local |
| Standalone launcher unit | 13 | 0 | 0 | local |
| Live 01–12 incl. recovery | 61 | 0 | 1 (SYNC 6) | CI |
| Live 13–18 network (booking, interruptions, private arrival, messaging, reconciliation, reconnection) | 32 | 0 | 0 | CI; see below |
| Shared media live-08 (checks in one suite) | 21 | 0 | 0 | CI |
| Media/payment concurrency | 3 | 0 | 0 | local, run mp-2 at `b5ab43f` |
| Browser mock | 27 | 0 | 0 | local, `6e50bb5` |
| Browser live | 10 | 0 | 1 (live-04, manual-executor only) | local |
| Browser live-manual | 2 | 0 | 9 (live-only specs) | local |
| Standalone media acceptance (26 steps + B0–B3) | 1 | 0 | 0 | local (runs 11 and 12) |
| Standalone onboarding | 1 | 0 | 0 | local (one earlier failure, see section 3) |
| Standalone booking | 0 | 1 | 0 | local (90 s post-restart bound, see section 3) |
| **Total** | **567** | **1** | **11** | |

* **Against the Alpha 1.1 baseline (477):** the same suites now count 515 passing tests (Rust unit 58, Sweettests
  26, UI unit 200, Unyt unit 99, Live 01–12 61, network 32, browser mock 27, live 10, live-manual 2): every
  baseline test passes. The one failure is the wallet branch's standalone booking suite (section 3). Every new
  suite is listed separately above.
* **Skips are not passes.** SYNC 6 needs a legacy coordinator of the same DNA, which an experimental DNA does not
  have; the workflow now says so in a notice. live-04 runs only in live-manual (where it passed), and the nine
  live-only specs only in live.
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
* **Unverified:** physical (multi-machine, internet) networks; a packaged desktop launcher.

## 11. Remaining release blockers

1. **Experimental DNAs.** Both the rentals DNA (`uhC0kc-yCQS…`) and the media DNA (`uhC0kzpL…`) are experimental.
   A release needs a decided migration for Alpha 1 participants (a new network; nothing moves automatically) and
   release identities.
2. **Restart reconnection.** After a conductor restart, the first message or read can wait one or more 60 s
   network request timeouts on the stale address: post-restart message delivery 85–90 s on this machine
   (target 60 s) for both the wallet branch and the integrated branch; the standalone booking suite fails at its
   90 s bound. The launcher and hc-spin still do not carry the test-network settings.
3. **Intermittent propagation failures on multi-conductor networks** (section 10): a write that depends on a
   record that has only just arrived can be refused with `DepMissingFromDht` (NET 6), and a record found by
   search may not yet be fetchable (MSG 8). Outside the payment path these are not retried automatically;
   the person has to try again.
4. **Provider restart warm-up.** A restarted media provider serves again only after re-declaring its storage arc
   (96–168 s measured, Holochain 0.7.1 / kitsune2); new participants see "Photo unavailable" until then.
5. **No retention guarantee or replica count** for photographs; durability depends on always-on providers that
   someone chooses to run.
6. **Gallery integrity.** Option C works without a DNA change but is not atomic and has no stale-update
   protection or shared room categories; Option A needs an approved DNA-breaking change.
7. **No internet multi-machine run** of the integrated branch, and no packaged desktop launcher.
8. **Executor trust and recovery limits** (unchanged: one executor key per lock, no failover).
