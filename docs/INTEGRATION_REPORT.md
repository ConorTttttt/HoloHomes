# Alpha 1 integration report

Branch `integration/alpha-1`, built on 2026-12-14 from `a497ed2`. Not merged into `main`.

## Inventory

### Repositories and worktrees

| Location | What it is | Branch | State at integration |
|---|---|---|---|
| `/home/sf/HoloAirBNB` | The original prototype repo (`tannerconor55/HoloHomes`): vanilla TS UI with Leaflet. Not the HoloHomes hApp. | `main`, `feature/photos-price-maplibre-redesign` | Uncommitted UI edits, backups and images. Not touched. |
| `holohomes/` | The HoloHomes repo (`conortttttt/holohomes`), main worktree | `feat/escrow-recovery` | Uncommitted escrow-recovery work (16 modified, 8 new files). A devnet, executor and Vite run from it. Not touched. |
| `holohomes-wallet/` | Worktree of the HoloHomes repo, used by Antigravity | `feat/wallet-onboarding` | Uncommitted wallet, onboarding, e2e and toolchain work, actively edited. Not touched. |
| `holohomes-integration/` | This worktree | `integration/alpha-1` | Created from `a497ed2`. |
| `holohomes-aistudio-export/` | An exported AI Studio prototype, not a git repo | — | Not used. |

### Branches (HoloHomes repo)

History is linear. Every feature branch is an ancestor of, or equal to, `a497ed2`:

```
54ff31d  main, origin/main             Polish listing search cards
ee2e84b  feat/react-ui (= origin)      React + MapLibre frontend, v1 HolochainAdapter, hc-spin startup
40cf509                                v2 listing schema, messaging, review gating, cancellation, date blocks
99a99ae  feat/v2-zomes (= origin)      Unyt escrow payments, one HHT unit per currency
a497ed2  feat/unified-booking-lifecycle, feat/escrow-recovery, feat/wallet-onboarding
                                       Unify the booking lifecycle across coordinator and UI
```

No stashes. The remote has `main`, `feat/react-ui` and `feat/v2-zomes` only.

## What was integrated

| Source | How | Commits on `integration/alpha-1` |
|---|---|---|
| `feat/react-ui`, `feat/v2-zomes`, `feat/unified-booking-lifecycle` | Already contained in `a497ed2` (the base). No merge needed. | — |
| `feat/escrow-recovery` (uncommitted in `holohomes/`) | Copied as a diff and new files, unchanged, after review | `032a702` |
| `feat/wallet-onboarding` (uncommitted, active) | **Not integrated**: uncommitted work in another agent's active worktree | — |

The `feat/escrow-recovery` branch ref still points at `a497ed2`, because its work was never committed there and that
worktree was left untouched.

### Escrow recovery milestone review

The recovery work was reviewed against its milestone before integration:

| Item | Finding |
|---|---|
| Recovery capability investigation | Complete. A live probe and source review establish a 14-row capability matrix for the pinned Unyt (`UNYT_RECOVERY_CAPABILITIES.md`, `npm run probe -w unyt`). |
| Executor reconciliation | Complete. `runExecutorPass` reconciles verified RAVEs before any run; stateless across restarts. |
| Restart handling | Complete. Live TESTs 14 (guest and host restart) and 15 (conductor process killed and restarted). |
| Interrupted payment recovery | Complete. Orphaned parked payments are found by the executor and backfilled by the guest (`resumeAuthorisation`); never parked twice. |
| Duplicate execution prevention | Complete. Unyt consumes each input once; HoloHomes events are idempotent per RAVE. TESTs 7 and 8. |
| Recipient receipt handling | Complete. Receivers collect their own payouts once (`completeReceipts`). TEST 6. |
| Legacy agreement compatibility | Complete. No new template; profile `v1 original_executor_only`; integrity untouched. TEST 12. |
| Recovery status presentation | Complete. Derived `RecoveryStatus`, notices and only money-neutral actions in `EscrowPanel`. |
| Live tests | Present (`09`, TESTs 1–16). See [test results](#test-results). |
| Secondary executor, participant timeout | Correctly **not** built: unsupported by the pinned Unyt, documented with the upstream changes needed. No shared keys were introduced. |

## Integration defects found and fixed

| # | Defect | Fix | Commit |
|---|---|---|---|
| 1 | `npm run build:happ` failed whenever `CARGO_TARGET_DIR` was set: `dna.yaml` names `./target`. Broke CI caching and small-disk machines. | `scripts/build-happ.sh` stages the zome wasm into `./target`. Manifest and DNA hash unchanged. | `554d450` |
| 2 | `nix develop` provided **holochain 0.7.0** (Holonix lock pinned `holochain-0.7.0`), which cannot run the hdk 0.7.1 DNAs or Unyt. This was the environment's conductor incompatibility. | `flake.nix` overrides Holonix's `holochain` input to `holochain-0.7.1`; verified holochain, hc and lair 0.7.1 from the flake. | `cdc3d40` |
| 3 | `cargo fmt --check` failed, and running `cargo fmt` on the whole workspace **changes the DNA hash** (it reformats the integrity zomes and the geo and attestation crates compiled into them, moving panic locations in the wasm). | Formatting applied to coordinator crates only; CI checks only those. DNA hash verified unchanged (`uhC0ki0TWdZc…`). | `f5364c2` |
| 4 | Escrow verification checked only the host's share. A RAVE paying the fee receiver the deposit and the guest the fee balanced and passed. | `verifyExecution` checks the fee (once, only on settled, late cancellation and dispute resolution) and the dispute bound; `verifyTransactions` checks the guest's share. | `3a1bed3` |
| 5 | The same RAVE read twice was counted twice in the escrow accounting (doubling a payout or lock). | De-duplicated by transaction id. | `3a1bed3` |
| 6 | The UI computed the late-cancellation refund independently of the coordinator's policy estimate. | `EscrowPanel` shows the coordinator's `CancellationEstimate`; the old formula is a fallback only. | `3a1bed3` |
| 7 | `PaymentStatus` was defined twice (UI and Unyt client); status and outcome lists were unchecked mirrors of the Rust enums and the Rhai script. | One definition, derived from runtime lists; contract tests read `payment.rs`, `lifecycle.rs` and the Rhai script. | `3a1bed3` |
| 8 | Preferences, saved stays and trip lists were stored under one browser key, so devnet identities (and anyone switching identity) saw each other's. | Stored per agent key, with a one-time migration of the old key. | `1916080` |
| 9 | Float addition of amounts in the dev panel's dispute hint. | Exact `addAmounts`. | `3a1bed3` |
| 10 | `sweep.timestamp` (a cargo-sweep marker) was tracked; README and docs used machine-specific paths, the old HoloAirBNB name, a wrong Flowsta `appName` and stale UI labels and "not done" items. | Untracked, cleaned and rewritten. | `554d450`, `d6bc050`, docs commit |

### Found and not fixed

| # | Defect | Evidence | Impact |
|---|---|---|---|
| 11 | On a real conductor, a guest whose booking was accepted **without** escrow sees "Synchronising" instead of "Accepted" until the 10-minute grace period (`TERMS_SYNC_GRACE_MICROS`) runs out. `terms_in_accept_commit` (`booking.rs`) keeps answering `Unknown` for the guest: the guest's `get_agent_activity` query on the host never shows the action after the acceptance in time. The Sweettest equivalent (`cancellations_route_by_payment_state`, case H) passes, so the difference lies in how agent activity is answered on a networked conductor. Reproduced on two fresh stacks. | Live `10`, JOURNEY 4b, kept as a `todo` so it reports on every run | Ordinary (non-escrow) bookings only. The guest is offered no payment action meanwhile, dates are held, and the host and calendar are correct (JOURNEY 4 passes strictly). Code predates this integration; left unchanged because the fix belongs in the coordinator's terms resolution and needs its own review. |

## Domain model audit

| Concept | Authoritative definition | Mirrors and how they are kept in step |
|---|---|---|
| Booking lifecycle status | `LifecycleStatus` in `lifecycle.rs` | `ui/src/lib/bookingLifecycle.ts` `LIFECYCLE_STATUSES`; contract test checks names and order, and every lifecycle field, action, deadline and review field |
| Booking status (escrow) | `BookingStatus` in `payment.rs` | `BOOKING_STATUSES` in `unyt/lib/escrow.ts`; contract test |
| Payment status | `PaymentStatus` in `payment.rs` | `PAYMENT_STATUSES` in `unyt/lib/escrow.ts`, re-exported by the UI (was duplicated); contract test |
| Escrow outcome | The Rhai script | `ESCROW_OUTCOMES`; contract test also checks the coordinator handles each outcome |
| Recovery status | `RecoveryStatus` in `unyt/lib/recovery.ts` | Derived, never stored; single definition |
| Currency and unit | `ESCROW_CURRENCIES` (integrity) and `HHT_UNITS` (Unyt network setup) | Financial fixture checks GBP→HHT-GBP/0, EUR→HHT-EUR/1, USD→HHT-USD/2 on both sides |
| Amounts | Integrity `parse_amount`/`format_amount` (i128 micro-units); TS `toMicros`/`fromMicros` (bigint) | Shared amount vectors in the fixture. TS also accepts negatives (Rust does not); values crossing the boundary are always non-negative. |
| Quote and policy | `quote_for`, `derive_terms`, `ESCROW_POLICIES` | Rust tests read the shared fixture |
| Settlement outcomes | The Rhai script | `guestShareOfLock`, `FEE_OUTCOMES` and `verifyExecution` check every RAVE; fixture tests in Rust and TS |
| Cancellation eligibility and estimate | `derive_lifecycle` / `escrow_cancellation_estimate` | UI uses the estimate (fallback only for old coordinators); fixture test |
| Review eligibility | `review_eligibility` in `lifecycle.rs` | UI reads `lifecycle.review`; no UI re-derivation |
| Timestamps | Holochain `Timestamp` (µs since epoch) | UI and Unyt client use µs numbers throughout (`nowMicros`, `US_PER_DAY`); RAVE timestamps are read with `Number()` |
| Agent identity | Agent public key (same key for HoloHomes and Unyt) | UI preferences and notifications scoped per key |

The display price breakdown on the listing page (`calculateDetailedStayPricing`) is an **estimate** for listings
without escrow (nightly rules, discounts, a 2% network fee, a cleaning fee) and is computed in floating point. It is
not used for escrow: the escrow quote, terms and payment come from the coordinator in exact amounts. Aligning the two
presentations is listed under [outstanding work](#outstanding-work).

## Financial consistency

| Requirement | How it is enforced or checked |
|---|---|
| Displayed quote = authorised terms | Terms are written from the same `quote_for` in the accept commit; live `10` journey 1 compares every field |
| Payment in the selected currency | One escrow service per unit; the coordinator refuses a mismatched service; the script refuses a payment in another unit (live `07`); verification flags other units |
| Wallet activity = verified outcomes | Live `05` and `10` compare ledger deltas with the verified accounting |
| Locked balances not double counted | Accounting from verified RAVEs, de-duplicated; a lock is carried, never re-added (fixture tests) |
| Pending receipts are not credits | Live `10` asserts no credit before collection; recovery status `ReceiptPending` |
| Refunds in the original currency | Fixture and live `07`, `09` TEST 13 |
| Deposit rules | Returned on settlement only; dispute awards bounded (fixture, live `05`) |
| Host compensation per policy | Fixture outcomes; `verifyExecution` |
| Service fee exactly once | `FEE_OUTCOMES` check, fixture, live `10` |
| Retries do not duplicate distribution | Live `03`, `09` TESTs 7 and 8; idempotent events |
| Recovery preserves entitlements | Reconciliation records only; live `09` TEST 5 compares ledgers |

## Test results

All runs on 2026-12-14 on `integration/alpha-1`, Linux x86_64, holochain 0.7.1 from the flake. Each heavy suite ran
in its own process under a memory cap (`systemd-run --user --scope -p MemoryMax=…`), because an uncapped run alongside
an editor exhausted a 30 GB machine.

| Check | Command | Result |
|---|---|---|
| Install | `npm ci` | pass |
| UI type check | `npx -w ui tsc --noEmit` | pass |
| Unyt client type check | `npm run typecheck -w unyt` | pass (31 files) |
| UI unit tests | `npm test -w ui` | **55 / 55** pass |
| Unyt unit, fixture and contract tests | `npm run test:unit -w unyt` | **64 / 64** pass |
| UI production build | `npm run build -w ui` | pass; bundle contains no devnet or developer-panel code |
| Rust format (coordinator crates) | `cargo fmt -p rentals -p agent_linking --check` | pass |
| Rust unit tests | `cargo test -p rentals --lib`, `-p geo_utils`, `-p identity_attestation` | **28 / 28** pass (rentals 20, including 3 shared-fixture tests; geo_utils 8; identity_attestation 0) |
| hApp build | `npm run build:happ` | pass; DNA hash `uhC0ki0TWdZc_MypS7Ob5O1_CwRfeUgmvq61rNI0fPedrXM1zgTjN`, unchanged from `a497ed2` |
| Sweettests | `cargo test -p rentals --tests` | **17 / 17** pass (availability 3, bookings 2, geo_search 1, identity 1, lifecycle 4, v2_features 6). Run per file; `v2_features` per test, under a 6 GB cap |
| Toolchain | `nix develop -c holochain --version` (and `hc`, `lair-keystore`) | 0.7.1 |
| CI workflows | YAML parse of `ci.yml`, `integration.yml` | pass; **not yet run on GitHub** (nothing pushed) |

### Not verified

- The GitHub Actions workflows have not run (nothing was pushed). The cachix cache name and the job timings are
  untested.
- The hc-spin (`npm start`) and devnet UI journeys were not clicked through in a browser in this integration; the UI is
  covered by unit tests and the production build only. A successful build is not evidence that live payment works:
  that evidence is the live suites below.
- `cargo test --workspace` was not run as one command (memory); every crate and test file in it was run separately.

## Live financial verification

Live suites run against real Holochain 0.7.1 conductors with the Unyt sandbox, the HoloHomes escrow template and a
running executor (`npm run test:live -w unyt`, here one file per process, 5 GB cap; `09` with 6 GB):

| Suite | Tests | Result |
|---|---|---|
| `01` happy path (GBP: pay, lock, settle, collect) | 1 | pass |
| `02` cancellations (decline, guest and host cancellation, refunds) | 5 | pass |
| `03` failures and duplicates (retries, double execution) | 5 | pass |
| `04` authorisation and concurrency (tampered agreements, wrong signers) | 3 | pass |
| `05` dispute, recovery and reconciliation | 5 | pass |
| `06` price oracle (demo HoloFuel price) | 2 | pass |
| `07` currencies (HHT-GBP/EUR/USD, wrong-unit payment refused) | 4 | pass |
| `08` lifecycle | 2 | pass |
| `09` recovery (TESTs 1–16, including a real conductor restart and whole-file conservation) | 16 | pass (≈ 4.6 min) |
| `10` Alpha 1 journeys | 4 + 1 todo | 4 pass; JOURNEY 4b is the known defect 11 (todo, fails as expected) |
| **Total** | **47 + 1 todo** | **47 pass, 0 fail** |

What this establishes: for each currency, the amount the guest authorises equals the quoted terms; the executor's
outcomes match the template; ledger movements equal the verified accounting; value is conserved across every booking
(`09` TEST 16, `10` JOURNEY 1); pending receipts are not counted as credits; retries and restarts do not pay twice.
All amounts are HHT test credits on a local devnet; nothing here involves real money.

### Scenario coverage

| # | Scenario | Where |
|---|---|---|
| 1 | Successful stay | live `01`, `10` J1 (EUR) |
| 2 | Unpaid expiry | live `10` J2 |
| 3 | Guest cancellation | live `02` |
| 4 | Host cancellation | live `02`, `10` J4 |
| 5 | Overlap and concurrency | live `04`, `10` J2 |
| 6 | Dispute | live `05`, Sweettest `disputes_and_currencies` |
| 7 | Executor outage | live `09` |
| 8 | Wallet reconciliation | live `05`, `09`, `10` J1 |
| 9 | Identity isolation | live `10` J3, UI `identityIsolation.test.ts` |
| 10 | Legacy bookings | live `09` TEST 12, `10` J4 (no escrow) |
| 11 | Restart | live `09` TESTs 14 and 15 |
| 12 | Currencies | live `07`, `10` J1, fixture tests |

## Outstanding work

### Uncommitted feature work (not integrated)

`feat/wallet-onboarding` in `holohomes-wallet/` (Antigravity, in progress, not committed):

- `ui/src/features/{wallet,account,onboarding,payment}`: Travel Wallet, wallet activity, account dashboard,
  onboarding, payment breakdown components;
- `e2e/` Playwright suite (mock and live), `scripts/demo.mjs`;
- `scripts/install-holochain-0.7.1.sh`, `scripts/resolve-holochain.sh` and a `HOLOCHAIN_BIN` resolver in
  `unyt/lib/conductor.ts` (non-Nix conductor discovery);
- `UnytClient.getHistory` paging change in `unyt/lib/transactor.ts`;
- docs `DEMO_GUIDE.md`, `LIVE_WALLET_VERIFICATION.md`, `WALLET_UI.md`.

When it is committed, expect to merge these files by hand, because both sides changed them: `.gitignore`,
`package.json`, `ui/src/App.tsx`, `ui/src/unyt/EscrowPanel.tsx` and `unyt/lib/conductor.ts`. That worktree is based on
`a497ed2` and does not yet have the recovery changes. Points to keep when merging:

- `conductor.ts`: keep the recovery suite's restart support and add the resolver; inside `nix develop` the default
  (`holochain` on PATH) is already 0.7.1;
- `EscrowPanel.tsx`: keep the recovery notices and the coordinator's cancellation estimate;
- the wallet must read balances and activity through `accountEscrow`/`verifiedHistory` and the ledgers, and must not
  show pending receipts as credits (the conservation tests here define the expected numbers).

### Other follow-ups

- Fix defect 11 (guest view of a booking accepted without escrow on real conductors), then drop the `todo` from live
  `10` JOURNEY 4b.
- Commit the recovery work onto `feat/escrow-recovery` (or retire that branch in favour of this one), and remove the two
  stray empty files `devnet` and `node` in `holohomes/`.
- Align the listing-page price estimate with the escrow quote for escrow-enabled listings, in exact arithmetic.
- Concurrent acceptance from two devices with the same host key is not testable on one conductor and is not supported.
