# Alpha 1 integration report

Branch `integration/alpha-1`, built on 2026-12-14 from `a497ed2`. Not merged into `main`. Later passes: the
[stabilisation milestone](#stabilisation-milestone), the [pricing milestone](#pricing-milestone-hh-pricing-v2) and the
[multi-conductor milestone](#multi-conductor-milestone).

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

### Found during integration, fixed in stabilisation

Defect 11 was found in the first milestone and fixed in the second; see [Stabilisation](#stabilisation-milestone).

| # | Defect | Evidence | Impact |
|---|---|---|---|
| 11 | On a real conductor, a guest whose booking was accepted **without** escrow sees "Synchronising" instead of "Accepted" until the 10-minute grace period (`TERMS_SYNC_GRACE_MICROS`) runs out. `terms_in_accept_commit` (`booking.rs`) keeps answering `Unknown` for the guest: the guest's `get_agent_activity` query on the host never shows the action after the acceptance in time. The Sweettest equivalent (`cancellations_route_by_payment_state`, case H) passes, so the difference lies in how agent activity is answered on a networked conductor. Reproduced on two fresh stacks. | Live `10`, JOURNEY 4b (was a `todo`) | Ordinary (non-escrow) bookings only. The guest is offered no payment action meanwhile, dates are held, and the host and calendar are correct (JOURNEY 4 passes strictly). **Fixed** in `a88a71d` (acceptance tags); JOURNEY 4b is a normal test again. |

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

The listing page's price breakdown (`calculateDetailedStayPricing`) is a labelled **estimate** (nightly rules,
discounts, a 2% network fee, a cleaning fee). Since the stabilisation milestone it is computed in exact micro-units
and, for escrow listings, shown next to the coordinator's escrow quote, which is what the guest pays; see
[Exact pricing](#exact-pricing).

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

These are the first milestone's results, kept for the record. The current results are under
[Stabilisation test results](#stabilisation-test-results).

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
| UI production build | `npm run build -w ui` | pass; the bundle has no devnet bootstrap or developer panel (one inert read of `session.devnet` in `EscrowPanel` remains, unused in production) |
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

First milestone; the current live results are under [Stabilisation test results](#stabilisation-test-results).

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

## Stabilisation milestone

Second pass on `integration/alpha-1`: booking synchronisation, exact pricing and the wallet dependency. Commits
`a88a71d`, `2134de5`, `e0fcb6b`, `2c32041` and the documentation commit that follows them. The DNA hash is unchanged
(`uhC0ki0TWdZc_MypS7Ob5O1_CwRfeUgmvq61rNI0fPedrXM1zgTjN`); every change is in the coordinator, the Unyt client, the UI or
the tests.

### Defect 11: guest sees "Synchronising" for ten minutes

**Reproduced** on real conductors (live `10` JOURNEY 4b, plus a probe): after the host accepted without escrow, the
guest's view stayed `Synchronising` / escrow `Unknown` and flipped to `AcceptedNoEscrow` at **602.3 s**, i.e. only when
the ten-minute grace period (`TERMS_SYNC_GRACE_MICROS`) ran out.

**Root cause.** To decide that an untagged acceptance carries no payment terms, the coordinator asked for the host's
agent activity (`get_agent_activity` with `GetStrategy::Network`) and needed to see the host's chain past the accept
commit. In Holochain 0.7.1 that call returns an empty status (`ChainStatus::Empty`, no `highest_observed`) when no
remote peer answers (`NoPeersForLocation`), and does not fall back to the local store even when this node is itself an
authority. The live stack and the devnet run every agent on one conductor, so no remote peer ever answers; the
Sweettests use one conductor per agent, which is why they passed. The probe showed the network read returning `Empty`
while a local read of the same chain showed the accept commit and the action after it.

**Fix: the acceptance says what it is, in a record the host already signs.** The host's
`BookingRequestToResponse` link, committed in the same commit as the response, now carries the tag
`hh.accept.v1:no-escrow` or `hh.accept.v1:escrow`. Link tags are not validated by the integrity zome, so the DNA hash
is unchanged and older peers ignore the tag. The guest's view classifies the acceptance
(`lifecycle::escrow_applicability`, pure and unit-tested):

| Case | Evidence | Result |
|---|---|---|
| A: explicit non-escrow acceptance | Host-authored link tagged `no-escrow` | `AcceptedNoEscrow` on the first read |
| B: escrow acceptance whose terms have not arrived | Tagged `escrow` | Stays `Synchronising`; **never** becomes not-applicable or an unpaid confirmed booking, whatever the elapsed time; payment and cancellation wait for the signed terms |
| C: incomplete or unavailable (untagged legacy acceptance, conflicting tags, response not yet visible) | No tag, or tags that disagree | The previous rules: terms in the accept commit, or the ten-minute grace plus positive evidence that the host's chain moved past the accept commit. A local-store read is now used when the network read is empty, but only a positive find counts. Conflicting tags never resolve to no-escrow |

Missing payment terms are never taken as proof that escrow was not required: only the host's signed `no-escrow` tag
(case A), or, for legacy records, the old grace-plus-chain-evidence rule, does that. Tags not authored by the
response's author are ignored. The timeout was not shortened.

**Timings** (guest's first read after the host's accept, live `11`, one conductor):

| Situation | Before | After |
|---|---|---|
| Accepted without escrow | 602.3 s | 20 ms |
| Accepted with escrow (guest sees `AwaitingPayment`) | (terms in accept commit) | 19 ms |
| Guest app disabled during acceptance, then reconnected | — | 22 ms |
| Host app disabled after acceptance (no-escrow / escrow) | — | 26 ms / 46 ms |
| Legacy (untagged) host, after its next commit | 602 s | 32 ms |
| First read after a conductor restart | — | 28 ms |

**Compatibility.** Records written before the fix have no tag and follow case C. `scripts/build-legacy-happ.sh` builds
the hApp from `55fc01b` (the last coordinator without tags) and checks that its DNA hash matches. Live `11` SYNC 6
installs it for the host next to a current guest: the guest stays `Synchronising` with no payment or cancel actions
(`cancel_booking` is refused), resolves as soon as the legacy host commits again, and reads a legacy escrow acceptance
from its terms.

### Exact pricing

Audit of every path that produces a price:

| Path | Before | Now |
|---|---|---|
| Coordinator escrow quote (`quote_for`) | Exact micro-units, but the nightly price went through a separate whole-unit helper | `quote_amounts`, checked integer arithmetic in micro-units; one function for the quote and the signed terms |
| Unyt client | Decimal strings, own helpers in `transactor.ts` | `unyt/lib/amounts.ts` and `unyt/lib/pricing.ts`, BigInt micro-units, the same rules as the coordinator |
| Listing-page estimate (`calculateDetailedStayPricing`, `getNightlyDayQuote`) | Floating point; `Math.round` of nightly prices and of the night count; fees and discounts in floats; the network fee rounded to whole units (7 instead of 6.52) | BigInt micro-units; nights floored (at least 1); each adjustment rounded once, half-up, to the cent; listed prices never rounded; exact strings alongside display numbers |
| Escrow quote in the UI | Never shown before the request | `EscrowQuoteSummary` shows the coordinator's quote on the listing page for escrow listings; a change of dates or guests discards the old quote and ignores late answers |
| Payment | Paid the signed terms | Unchanged: pays the signed terms. If they differ from the quote the guest saw when requesting, a `price-changed` notice shows the new breakdown before Pay, and the confirmation mentions it. Signed terms are never recalculated |

Contract (in [PRICING.md](PRICING.md)): amounts are micro-units (6 decimals), `priceMicros = round(price × 10⁶)` as in
the Rust `nightly_micros`; escrow quote = nightly × nights + nightly × deposit nights + service fee. The listing-page
breakdown is labelled an estimate. Escrow charges the nightly price only (no cleaning fee, weekend rates or
discounts); the page says so. Whether escrow should apply those rules is a product decision, not made here.

Shared fixture `unyt/test/fixtures/pricing-scenarios.json` (15 escrow quotes including 4 refused inputs, 11 listing
estimates; expected values computed independently with Python `Decimal`) is checked by the Rust (`pricing_fixture_tests`),
Unyt (`test/unit/pricing.test.ts`) and UI (`pricingContract.test.ts`) tests. It covers one night, several nights, a
long stay, discounts, deposits, service fees, fractional percentages, large amounts, six-decimal precision, invalid
ranges, boundaries, a DST change, and GBP/EUR/USD; every case checks that the total equals its parts. The demo
HoloFuel price disclaimer is unchanged.

### Other fix

- `ui/vite.config.ts` served `devnet.json` (which contains devnet signing keys) to any host because `server.host` is
  `true`; it now answers loopback requests only (403 otherwise). Checked: loopback 200, LAN address 403.

### Wallet integration

`feat/wallet-onboarding` is still at `a497ed2`, with its work uncommitted in `holohomes-wallet/` (22 entries). There
were no new commits to integrate, so nothing was merged and that worktree was not touched. The wallet work remains a
dependency; see [Uncommitted feature work](#uncommitted-feature-work-not-integrated).

### Browser check

Headless Chrome against an isolated devnet and Vite (ports separate from the developer's): the listing page showed the
escrow quote (3 nights, 245 HHT-EUR), replaced it after a date change (5 nights, 365 HHT-EUR) and labelled the
estimate; a guest requested, the host clicked "Accept with HHT escrow", and the guest's trip showed "Pay 185 HHT-EUR"
with no price-changed notice and no page errors. The `price-changed` path itself is covered by unit tests only.

### Stabilisation test results

All runs on 2026-12-14 after the last code commit (`2c32041`), same machine and toolchain, each heavy run in its own
memory-capped process, one at a time (Sweettests 6 GB per test; live suites 5 GB, `09` 6 GB).

| Check | Result |
|---|---|
| UI type check, Unyt type check | pass |
| UI unit tests (`npm test -w ui`) | **63 / 63** (was 55; new pricing contract, quote memory and formatting tests) |
| Unyt unit, fixture and contract tests | **68 / 68** (was 64; new shared pricing fixture tests) |
| Rust unit tests (`--lib -p rentals -p geo_utils -p identity_attestation -p agent_linking`) | **37 / 37** (rentals 29: 20 old, 6 applicability, 2 acceptance-tag, 1 pricing fixture; geo_utils 8) |
| Sweettests (`-p rentals --tests`, one test per process) | **17 / 17** |
| Rust format (`cargo fmt -p rentals -p agent_linking --check`) | pass |
| UI production build | pass |
| hApp build | pass; `rentals.dna` hash `uhC0ki0TWdZc_MypS7Ob5O1_CwRfeUgmvq61rNI0fPedrXM1zgTjN`, unchanged |
| Legacy hApp (`scripts/build-legacy-happ.sh`, from `55fc01b`) | built; same DNA hash |
| Browser check (headless Chrome, isolated devnet) | pass, see above |
| GitHub workflows | **not run** (nothing pushed) |

| Live suite | Tests | Result |
|---|---|---|
| `01`–`08` | 1, 5, 5, 3, 5, 2, 4, 2 | all pass |
| `09` recovery | 16 | pass (≈ 4.6 min) |
| `10` Alpha 1 journeys | 5 | pass; JOURNEY 4b is a normal test (no todo), and JOURNEY 4 now requires the guest to see exactly `AcceptedNoEscrow` |
| `11` booking synchronisation (SYNC 1–7) | 7 | pass |
| **Total** | **55** | **55 pass, 0 fail, 0 todo, 0 skipped** |

No test was skipped or marked todo, and no existing expectation was weakened. The one changed assertion (the UI
network fee 7 → 6.52) corrects a rounding to whole units that the old float code did.

## Pricing milestone (`hh-pricing-v2`)

Commits `86c9953`, `d9f6af7`, `fa0391c` (another session, 2026-12-15) and `9bd5cb8` (its live suite, committed in
the multi-conductor milestone). Escrow now prices a stay with the listing's own rules: weekend and custom day rates,
the single best weekly, monthly or promotional discount, and a cleaning fee charged once, plus the deposit and the
escrow service's fee. Rust (`price_stay`) and TypeScript (`priceStay`) implement the same integer rules and are pinned
by 30 itemised fixture cases from an independent Python `Decimal` oracle. The itemised quote and its listing revision
travel in the tag of the host's terms link, written in the acceptance commit. The integrity zome and the DNA hash are
unchanged. The product question left open by the stabilisation milestone (should escrow charge cleaning fees,
weekend rates and discounts?) was settled this way.

State found at the start of the multi-conductor milestone:

| Item | State | Action |
|---|---|---|
| Coordinator pricing, agreement building, stale-payment refusal, UI itemisation | Committed | — |
| Live suite `12` (pricing against real Unyt agreements) | Written and passing (6/6), **not committed** | Committed as `9bd5cb8` |
| Documentation | **Not updated**: `PRICING.md` and `KNOWN_LIMITATIONS.md` still said escrow charges the nightly price only | Rewritten: [PRICING.md](PRICING.md) (rules, worked example, cancellation matrix, immutable terms), `UNYT_INTEGRATION.md`, `KNOWN_LIMITATIONS.md`, `ALPHA_1.md` |
| Browser check of the price-changed notice | Not done | Still open (covered by unit tests) |

## Multi-conductor milestone

Third pass on `integration/alpha-1` (2026-12-16): run the guest, host and escrow executor on independent conductors
and test the booking, payment and recovery flows across a real network. This milestone changed no zome code. The DNA
hash is unchanged (`uhC0ki0TWdZc_MypS7Ob5O1_CwRfeUgmvq61rNI0fPedrXM1zgTjN`) when built with the reference compiler;
another compiler gives another hash (see [Clean installation](#clean-installation)).

### Starting state

| Location | Branch | State |
|---|---|---|
| `holohomes-integration/` | `integration/alpha-1` at `fa0391c` | Pricing milestone committed; suite `12` uncommitted |
| `holohomes/` | `feat/escrow-recovery` at `a497ed2` | Recovery work still uncommitted; byte-identical to what `032a702` integrated. Not touched. |
| `holohomes-wallet/` | `feat/wallet-onboarding` at `a497ed2` | Antigravity's worktree: 22 uncommitted entries, unchanged since 2026-12-14 16:12, **no commits**. Not touched. |

No branch had new commits to integrate. The wallet work is still uncommitted in another agent's worktree, so it is
**not integrated**; [Uncommitted feature work](#uncommitted-feature-work-not-integrated) still applies.

### What was built

| Commit | Change |
|---|---|
| `5760374` | Test conductors: their own bootstrap/relay server (`kitsune2-bootstrap-srv`), `crash` (SIGKILL), `pause`/`resume` (SIGSTOP/SIGCONT), restart on the same ports and data, `MALLOC_ARENA_MAX=2`, per-role network seeds |
| `c6384fc` | `unyt/lib/topology.ts`: one conductor process per participant, isolated network, propagation measurement, memory sampling, executor loop as its own process; `executor.ts` takes `--devnet <file>` and stops cleanly on SIGTERM |
| `259aec9` | Live suite `13`: the booking journey across conductors (NET 1–7) |
| `da213fd` | Defect 12: participant records that wait on a dependency still propagating are retried (`retryTransientCommit`); a payment that is parked but not recorded raises `PaymentNotRecordedError` |
| `c8e6126` | Defect 13: test conductors poll the bootstrap server at least every 30 s (`HOLOHOMES_BOOTSTRAP_POLL_MAX_MS`); a failed executor start kills its process; closing a conductor is idempotent and bounded |
| `8850db2` | Live suite `14`: interruptions, restarts, competing guests and convergence (INT 1–10); `test:live` runs `01`–`12`, `test:network` runs `13` and `14` |
| `9772e1d` | CI: a `network-unyt` job runs suites 13 and 14 and uploads the propagation and memory report; the live job runs `01`–`08` and `10`–`12` |
| `1b95fef` | Defect 20: the UI's HoloHomes calls and `acceptWithEscrow` retry a write refused only because a record is still propagating |
| `d16de41` | `unyt/devnet/network-node.ts`: `net:operator` and `net:join` for participants on separate machines, with [NETWORK_TOPOLOGY.md](NETWORK_TOPOLOGY.md) and its one-machine rehearsal (defect 21) |
| `85ddd95` | Defect 22: the network suites always stop their conductors, even when the report cannot be written |
| Last commit | Documentation: [MULTI_CONDUCTOR_TESTING.md](MULTI_CONDUCTOR_TESTING.md), this report, and the pricing, limitation, recovery and Alpha 1 updates |

### Results

[MULTI_CONDUCTOR_TESTING.md](MULTI_CONDUCTOR_TESTING.md#results) has every measurement.

| Suite | Tests | Result |
|---|---|---|
| `13` booking journey across conductors | 7 | **7 pass** (171 s; again in 169 s after defect 20's fix) |
| `14` interruptions and convergence | 10 | **10 pass** (run 5, 962 s; all ten again in run 6, after defect 20's fix) |
| `net:operator` / `net:join` rehearsal (three nodes, paid escrow booking, restart, wrong hApp refused) | 1 script | **pass** (third run, 224 s; see [NETWORK_TOPOLOGY.md](NETWORK_TOPOLOGY.md#rehearsing-on-one-machine)) |

Suite 14 needed five runs to pass. Runs 1 to 4 found defects 12, 13 and 15 to 17 (below), and each was fixed without
loosening an assertion. Run 5 passed all ten tests. In it:

- A guest, host or executor that was offline caught up on its return. Nothing was paid, locked, settled or refunded
  twice. No reader ever saw an escrow booking as free, or a money action on a booking without terms.
- A crash between Unyt executing a settlement and HoloHomes recording it was recorded on restart, 65 s later, without a
  second execution.
- Two guests on separate conductors competed for the same nights: exactly one acceptance succeeded. Unpaid, it expired
  on every conductor, and the nights went to the other guest.
- After everything, the guest, host and executor conductors agreed on all nine bookings and their calendars. Every
  escrow verified, every payout was collected once, and each unit's balance changes summed to minus what is still
  locked.
- A restarted executor took 65–68 s to act again (defect 13, with the 30 s poll cap). Catch-up after a guest restart
  took between 1.6 s and 62 s across runs.

### Defects and findings

Running the participants on separate conductors found two product defects (12 and 20) and a network configuration
problem (13) that one shared conductor had hidden. None lost or duplicated money. Defect 11's fix holds across conductors: the guest read the no-escrow acceptance
after 1.1 s, against 602 s before the fix on one conductor.

| # | Found | Kind | Resolution |
|---|---|---|---|
| 12 | **The guest's payment failed after its money was parked.** Suite 14, INT 2: the guest paid seconds after the host's conductor came back online. Holochain refused the `PaymentAuthorised` record with `DepMissingFromDht` ("may be retried"): validating it needs the host's terms, which the guest could read but not yet fetch as validated. The spend was already parked on Unyt, so `authorisePayment` threw after the money had moved, and the payment view kept no agreement reference. The executor still found the parked payment and locked it (INT 2 ended Confirmed/FundsLocked on every conductor). | Product (Unyt client) | `retryTransientCommit` retries exactly this error, for up to 60 s with back-off. If recording still fails, `PaymentNotRecordedError` says the money is in escrow, must not be paid again, and that "Resume payment" records it. `resumeAuthorisation` and the HoloHomes mirrors of checkout, cancel and dispute signals retry the same way. Unit tests: `transient-commit.test.ts`. |
| 13 | **A restarted executor was unreachable for minutes.** A restarted conductor comes back under a new network identity (kitsune2's iroh transport does not keep it), and its peers learn the new address at their next bootstrap poll. That poll backs off to 5 minutes by default. In run 2 the executor received nothing for over 2 minutes after each restart, so locks, settlements and refunds waited. With the 30 s cap it locked 68 s after a restart (runs 3 and 5). | Network configuration (Holochain 0.7.1 defaults) | Test networks (the harness, `net:operator`, `net:join`) cap the poll at 30 s (`coreBootstrap.backoffMaxMs`, `HOLOHOMES_BOOTSTRAP_POLL_MAX_MS`). Waits that need a restarted node are bounded by the poll interval plus 5 minutes. See [MULTI_CONDUCTOR_TESTING.md](MULTI_CONDUCTOR_TESTING.md#restarts). |
| 14 | Three conductors installing at once exceeded a 5 GB cap (about 2 GB each); the kernel killed the run | Test harness | Participants are installed one after another, and conductors run with `MALLOC_ARENA_MAX=2` (about 1.1–1.4 GB each) |
| 15 | A failed executor start left that executor running, so two loops could act on one key; stopping a conductor twice hung the topology's shutdown | Test harness | A failed start kills its process; closing a conductor's admin socket is idempotent and bounded |
| 16 | The convergence check skipped any booking with no agreement reference, so a locked booking whose authorisation was never recorded (defect 12) dropped out of the accounts. The conservation check caught it. | Test weakness | A booking without an agreement must be unpaid. An orphaned payment is recorded by the returning guest (`resumeAuthorisation`), as its booking screen offers, and then accounted. |
| 17 | Assumptions carried over from single-conductor runs: "never free" asserted before the acceptance arrived; Unyt outcomes read as soon as the HoloHomes lifecycle said Confirmed (the two DHTs sync separately); the executor's ledger read while its conductor was stopped; `AcceptedNoEscrow` expected for a past stay (correctly `Completed`) | Test assumptions | Corrected; every invariant still applies once the information it needs has arrived |
| 18 | The executor's log did not distinguish running an agreement from recording it | Observability | `executor: <booking> agreement executed` is logged before `→ <outcome> recorded`, so a test can prove nothing ran twice |
| 19 | `PRICING.md` and `KNOWN_LIMITATIONS.md` described the pre-`hh-pricing-v2` rules | Documentation | Rewritten |
| 20 | **A host who accepted a request seconds after it arrived could be refused.** Found by the network-node rehearsal: the host read the guest's request and accepted at once. Holochain refused the acceptance with `DepMissingFromDht`, because the request was not yet validated on the host's conductor. In the UI the host would have seen a raw error, though nothing had been written and the same acceptance succeeds moments later. The live suites' helpers retried acceptances, which hid it. | Product (UI and client) | The UI's HoloHomes calls (`ui/src/api.ts`) and `acceptWithEscrow` retry exactly this error for up to 30 s. Such a call wrote nothing, and neither coordinator acts before its commit (signals come from `post_commit`), so a retry cannot duplicate anything. Unit tests in `ui/src/api.test.ts` and `transient-commit.test.ts`. |
| 21 | `net:join` and `net:operator` resolved relative paths from `unyt/`, not from where the command was typed, so the documented commands pointed at the wrong files | Tooling | Paths given on the command line resolve from npm's `INIT_CWD`; the rehearsal joins through npm with relative paths |
| 22 | When writing the JSON report failed (run 6: the report directory did not exist), the suites' teardown threw before stopping the network, leaving three conductors and the bootstrap server running inside the test's service | Test harness | The report directory is created, and the network is stopped in a `finally`, whatever fails before it |

Behaviour observed and documented as limitations, not defects:

- **Acceptance written just before going offline.** A host who closes the app straight after accepting may not have
  published the acceptance yet. The guest sees the request as undecided until the host returns (INT 2: not visible
  within 90 s; 5–6 s after the host's conductor came back). Nothing wrong is shown in between.
- **Catch-up after a restart** takes until peers learn the new address (defect 13), then publish retries or gossip.
- **Requests for past dates** are accepted (a past no-escrow stay is at once reviewable).
- **A guest withdrawing while the host accepts**: the earliest timestamp decides, and the race cannot be made
  deterministic in a test.

See [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md#distributed-consistency) and its
[guarantee table](KNOWN_LIMITATIONS.md#which-component-guarantees-what).

### Memory

Peak RSS in suite 13: executor conductor 1,426 MB, guest 1,219 MB, host 1,110 MB, bootstrap server 12 MB, test
process 119 MB; 3,832 MB in all (5,017 MB for the scope, page cache included).

In suite 14 four conductors ran together (a second guest joined for INT 9): 2,570 MB in all at that point. Peak RSS
over the run was 1,371 MB for the executor, 1,303 MB for the second guest, 1,255 MB for the host and 1,162 MB for the
guest, 3,741 MB in all. The cgroup peaked at 4,921 MB under its 6 GB cap.

Every heavy run in this milestone ran alone under a 6 GB cap with swap off (`systemd-run --user -p MemoryMax=6G -p
MemorySwapMax=0`), and builds used `CARGO_BUILD_JOBS=2`. Long runs used a named transient service (`--unit=<name>`), so
that each could be stopped by its own name and outlived the editor session.

### Clean installation

A fresh clone of `integration/alpha-1` at `d16de41`, in a new directory on another disk, following the README:

| Step | Result |
|---|---|
| `nix develop` | holochain 0.7.1, `hc` 0.7.1, Node 24.18.0, npm 11.16.0, rustc 1.95.0, `kitsune2-bootstrap-srv` present |
| `npm ci` | 216 packages in 3 s. npm 11 left three install scripts unapproved (`bufferutil`, two `esbuild` versions); nothing below needed them |
| `npm run fetch -w unyt` | Unyt hApp and alliance DNA fetched and sha256-verified; smart agreement library at its pinned commit |
| UI and Unyt type checks | pass |
| UI unit tests, Unyt unit tests | **72 / 72**, **83 / 83** |
| UI production build | pass (0.4 s); the dev-only devnet loader is not in the bundle |
| `npm run build:happ` in `nix develop` (rustc 1.95.0), own `CARGO_TARGET_DIR`, 6 GB cap, 2 jobs | pass in 48 s; DNA hash **`uhC0khTWwmkzSsWrGJVmS_ufeVJCKtMOeI8l6sVQ-G_9asVNErvxt`**, not the Alpha 1 hash |
| `npm run build:happ` with rustc 1.99.0 (rustup stable, as the development machine builds), own `CARGO_TARGET_DIR` | pass in 40 s; DNA hash **`uhC0ki0TWdZc_MypS7Ob5O1_CwRfeUgmvq61rNI0fPedrXM1zgTjN`**, identical to Alpha 1 |

The code reproduces the Alpha 1 DNA hash, but only with the compiler the reference was built with. The Nix shell's older
rustc emits different wasm for every zome. The wasm also embeds absolute paths of the build machine, so another user's
build is expected to differ even with rustc 1.99.0. CI builds in `nix develop`, so its hApp has the second hash. Its
tests are still consistent, because they all use the hApp CI built. Alpha 1 testers must therefore receive the built
`holo_airbnb.happ`; building it themselves would put them on another network. Making the hash reproducible anywhere
(pinning rustc in `flake.nix`, remapping paths) changes the DNA hash once, and is left as a release decision
([KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md#data-model-and-build)).

### Regression

All runs on 2026-12-16, on the code of `d16de41` (`85ddd95` changes only the network suites' teardown, checked by
a further suite 13 run: 7 / 7), on the development machine, one heavy job at a time,
each in its own memory-capped service (6 GB, swap off). No Rust or integrity code changed in this milestone, so the
DNA hash of the reference build is unchanged.

| Check | Result |
|---|---|
| UI and Unyt type checks | pass |
| UI unit tests | **72 / 72** (was 70; 2 new `Api` retry tests) |
| Unyt unit, fixture and contract tests | **83 / 83** (was 77; 6 new transient-commit tests) |
| Rust format (`cargo fmt -p rentals -p agent_linking --check`) | pass |
| Rust unit tests (`--lib -p rentals -p geo_utils -p identity_attestation -p agent_linking`) | **42 / 42** (rentals 34, geo_utils 8) |
| Sweettests (`-p rentals --tests`) | **18 / 18** (availability 3, bookings 2, geo_search 1, identity 1, pricing 1, lifecycle 4, v2_features 6) |
| Live `13`, `14` (independent conductors) | **7 / 7**, **10 / 10**. In suite 14's run 6, all ten tests passed and then the teardown failed on a report directory missing from the launch environment (defect 22, fixed). |
| Live `01`–`08`, `10`–`12` (one conductor) | **45 / 45** (8.3 min; 0 skipped, 0 todo) |
| Live `09` recovery | **16 / 16** (4.5 min) |

The Sweettest files ran whole except `lifecycle` and `v2_features`, which ran one test per process. Run as one
process, `lifecycle`'s four tests exceeded the 6 GB cap, and the kernel stopped that run. No test was skipped or
marked todo. The corrections to suite 14 during the milestone (defects 16 and 17) made checks stricter, or made them
wait until the information they need had arrived. None removed an assertion.

### Alpha 1 readiness

**Verdict: ready for a supervised Alpha 1 on a HoloHomes Test network, on these conditions.**

What is now shown:

- Guest, host and executor on independent conductors complete every booking and escrow flow: discovery, request,
  messages, both kinds of acceptance, itemised terms, payment, lock, checkout, settlement, receipts, cancellation,
  refund and review. Each participant reads only what reached its own conductor over the network (suites `13` and
  `14`).
- Offline, crashed, frozen and restarted participants converge. Nothing was paid, locked, settled or refunded twice.
  Value was conserved per unit. An escrow booking never read as free, and no money action was offered without terms.
- The per-machine tooling (`net:operator`, `net:join`) works end to end on one machine.

Conditions:

1. **Distribute one built hApp.** Testers must not build it themselves (see Clean installation). Build the release hApp
   once, record its DNA hash, and give every participant that file.
2. **Run the multi-machine procedure once on real machines** before inviting testers. It has been rehearsed on one
   machine only: NAT, relays and real latency are untested.
3. **Run test nodes with `net:operator` and `net:join`.** They cap the bootstrap poll at 30 s. A conductor started
   with Holochain's defaults can take several minutes to be found again after a restart. Even with the cap, a
   restarted executor acts after about 65–70 s, and a returning participant catches up within about a minute.
4. **Tell testers what is not there:** no Travel Wallet or onboarding UI (uncommitted in another worktree), test
   credits only, and a single trusted executor key with no failover on the pinned Unyt.
5. **Run the GitHub workflows** (including the new `network-unyt` job) once the branch is pushed. Nothing has been
   pushed, so none of them has run on GitHub's runners.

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

- Commit the recovery work onto `feat/escrow-recovery` (or retire that branch in favour of this one), and remove the two
  stray empty files `devnet` and `node` in `holohomes/`.
- Run the GitHub workflows once the branch is pushed. The live job needs full git history for the legacy hApp, and
  the `network-unyt` job (suites `13` and `14`) has not yet run on GitHub's runners.
- Run the multi-machine procedure ([NETWORK_TOPOLOGY.md](NETWORK_TOPOLOGY.md)) on separate machines; it has been
  rehearsed on one machine only.
- Browser check of the price-changed notice (covered by unit tests).
- Concurrent acceptance from two devices with the same host key is not testable on one conductor and is not supported.
