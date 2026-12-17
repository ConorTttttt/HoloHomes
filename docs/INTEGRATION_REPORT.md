# Alpha 1 integration report

Branch `integration/alpha-1`, built on 2026-12-14 from `a497ed2`. Not merged into `main`. Later passes: the
[stabilisation milestone](#stabilisation-milestone), the [pricing milestone](#pricing-milestone-hh-pricing-v2), the
[multi-conductor milestone](#multi-conductor-milestone) and the
[reproducible build milestone](#reproducible-build-milestone-canonical-dna-alpha-11).

## Inventory

### Repositories and worktrees

The folders on the development machine at the time (names relative to its workspace):


| Location | What it is | Branch | State at integration |
|---|---|---|---|
| the parent folder | The original prototype (a separate repository): vanilla TS UI with Leaflet. Not the HoloHomes hApp. | `main`, a feature branch | Uncommitted UI edits, backups and images. Not touched. |
| `holohomes/` | The HoloHomes repo (`conortttttt/holohomes`), main worktree | `feat/escrow-recovery` | Uncommitted escrow-recovery work (16 modified, 8 new files). A devnet, executor and Vite run from it. Not touched. |
| `holohomes-wallet/` | Worktree of the HoloHomes repo, used by Antigravity | `feat/wallet-onboarding` | Uncommitted wallet, onboarding, e2e and toolchain work, actively edited. Not touched. |
| `holohomes-integration/` | This worktree | `integration/alpha-1` | Created from `a497ed2`. |
| an exported prototype | Not a git repository | — | Not used. |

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
| `feat/wallet-onboarding` (uncommitted, active) | **Not integrated** at the time: uncommitted work in another agent's active worktree. Merged later at `28cfc69`; see the wallet integration milestone | `a41db86` |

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
dependency; see [Uncommitted feature work](#wallet-work).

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
**not integrated**; [Uncommitted feature work](#wallet-work) still applies.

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

## Reproducible build milestone (canonical DNA, alpha-1.1)

Fourth pass on `integration/alpha-1` (2026-12-17). Goal: make the build reproducible, so that any builder gets the
same hApp, and fix the DNA identity once (the owner authorised the one-time hash change). No zome source changed.
Details: [REPRODUCIBLE_BUILDS.md](REPRODUCIBLE_BUILDS.md), [DNA_VERSIONING.md](DNA_VERSIONING.md),
[RELEASE_PROCESS.md](RELEASE_PROCESS.md).

### Commits

| Commit | Change |
|---|---|
| `b4a28cb` | rustc 1.99.0 pinned: a separate rust-overlay input in `flake.nix`, put ahead of holonix's 1.95.0 on PATH; `rust-toolchain.toml` for rustup. Holonix's inputs (conductor, hc, lair) are unchanged. |
| `b8f453e` | `scripts/canonical-env.sh` (flags through `CARGO_ENCODED_RUSTFLAGS`; `--remap-path-prefix` for the checkout, `CARGO_HOME`, sysroot/rust-src and target directory; environment and cargo-config checks; `--locked`); `build:canonical`, `verify:dna`, `verify:artefacts`, `verify:reproducible`; manifest, build info and SHA256SUMS in `dist/` |
| `04d30fd` | Fixes found by the container build: the target check under `pipefail`, `CARGO_PROFILE_*` clearing without `compgen`, a clean refusal for an unreadable hApp |
| `39abd94` | `release/dna-identity.json`: the canonical DNA and its history |
| `d162dd8` | The legacy (`55fc01b`) coordinator hApp is built with the canonical flags, keyed by DNA hash |
| `e17164d` | `net:operator`/`net:join` bound to the canonical hApp; data directories bound to their network; `rehearse-network.sh` |
| `e25cf10` | `HH_HAPP` for the test harness; hApp sha256 in network reports |
| `3046d55` | CI: canonical build, DNA identity check, artefact upload, cross-runner comparison; the new `Reproducible build` workflow |

### Toolchain and DNA

| | |
|---|---|
| Compiler | rustc 1.99.0 (`b940084d7` 2026-09-28), cargo 1.99.0, LLVM 23.1.1, `wasm32-unknown-unknown`, rust-lld |
| Packing and conductor | hc and holochain 0.7.1 |
| Build configuration | `hh-canonical-1-b0b52d7c6854` |
| Previous DNA (Alpha 1 reference, rustc 1.99.0, unremapped) | `uhC0ki0TWdZc_MypS7Ob5O1_CwRfeUgmvq61rNI0fPedrXM1zgTjN` |
| Previous Nix DNA (rustc 1.95.0, unremapped) | `uhC0khTWwmkzSsWrGJVmS_ufeVJCKtMOeI8l6sVQ-G_9asVNErvxt` |
| **New canonical DNA** | **`uhC0k18eo63w7zqkRpSijxb0LnP4RpjoHkssbhYhA3pvy0cAW8Ax4`** |
| `rentals_integrity.wasm` | `1b75bc189680e5641d9cd063de6af86b9066a5a789e0c40df0a6a21b6e764d28` (3,129,170 bytes) |
| `agent_linking_integrity.wasm` | `084e4508996e628af1b154ed5b6d1ff1e22589c91a54035f8cc539689d888bc1` (2,280,336 bytes) |
| `rentals.wasm` (coordinator) | `f55436171a23315d35f2b0c4919c0ff96678b83dea9396d7a6dc3ce5c7a5d200` (6,116,337 bytes) |
| `agent_linking.wasm` (coordinator) | `e9d6905e81f610b222a460b649e23eb077d2a030ae2fa40771dda3efa1756c4a` (3,907,207 bytes) |
| `rentals.dna` (packed DNA) | `4c5fe9eeddb08a7c490fe4584495063e6f09a5a169217b57cc43fa1e11dd6b1c` |
| `holo_airbnb.happ` (packed hApp) | `66ca3d8cf44d57f4d4ae543aa3149b9350bfa3c089db400db1c325ea5e77c184` |
| Source | zome source as at `ac8cd0f` (unchanged in this milestone); artefacts built from `b8f453e` and later |

The DNA hash is the DNA's identity; the hApp sha256 covers the whole package, coordinators included. Both are recorded
and both are checked.

### Sources of nondeterminism found

1. **Compiler.** Holonix's rustc 1.95.0 and rustup's 1.99.0 generate different code. Even with identical flags, 1.95 differs in
   the type, function, global, export, element, code, data and name sections. No flag can reconcile them.
2. **Cargo registry paths.** 46–57 `/home/<user>/.cargo/registry/src/…` strings per zome, from panic and `#[track_caller]`
   locations in dependencies.
3. **Standard-library paths.** 10–15 `/home/<user>/.rustup/toolchains/stable-…/rust/library/…` per zome. With rust-src
   installed, rustc points std locations at the local copy. Without it they stay `/rustc/<commit>/…`, so they
   differed between rustup (rust-src installed) and Nix (no rust-src).
4. **Potential sources, not present today but now covered:**
   - checkout path (workspace members are passed to rustc as relative paths);
   - target directory (no generated source reaches the wasm);
   - `RUSTFLAGS` and other environment overrides;
   - cargo configuration files;
   - a stale `Cargo.lock`.
5. **Not sources:**
   - packing: gzip mtime 0, bare file names in the manifests, and repacking is identical;
   - parallel codegen;
   - crate symbol hashes, which do not depend on the remap flags.

Remapping changed only path strings, their addresses in the code, and some LLVM-internal `.llvm.<hash>` symbol
suffixes. Types, imports, exports and the function list are identical to the Alpha 1 reference.

### Independent builds

| Build | Where | Result |
|---|---|---|
| A | this worktree, `nix develop`, own target directory | reference |
| B | `git archive` export at another path, `nix develop`, own target and temp directories | **byte-identical** to A (all 7 artefacts, and its manifest identical to C's) |
| C | export at a path with a space in it, own target and temp, **fresh `CARGO_HOME`** (dependencies downloaded afresh) | **byte-identical** |
| D | Docker `rust:1.99.0-slim-trixie`: Debian, rustup in `/usr/local/rustup`, user root, `HOME=/root`, own `CARGO_HOME`, no Nix | 4 wasm **byte-identical**; packed on the host: `.dna` and `.happ` **byte-identical** |
| E, F | `npm run verify:reproducible` of `beec445`: two more exports at other paths, **4 build jobs** instead of 2 | **byte-identical**, and the DNA identity matches |
| Legacy | `55fc01b` source with the canonical flags | same DNA hash (`uhC0k18eo63w…`): legacy compatibility holds |
| Negative | rustc 1.95.0, same flags | DNA `uhC0kqKrjXD8…`; `verify:dna` says "BUILD DRIFT, compiler 1.95.0"; `verify:artefacts` refuses it, and a hApp with one changed byte |

So the **wasm**, the **packed DNA** and the **packed hApp** are each reproducible byte for byte across the builds above.
All of them ran on **one physical machine**. Separate GitHub runners (`Reproducible build` workflow) will be the first
check on other hardware. It has not run, because nothing has been pushed. Cross-machine reproducibility is therefore not yet claimed.

### Network compatibility

`rehearse-network.sh` ran on 2026-12-17 on a new network for the new DNA, using the canonical artefacts:

- an operator, a host and a guest, each on its own conductor;
- a paid escrow booking, ending Confirmed/FundsLocked on both sides;
- a guest restart that kept its key;
- nine refusals, each with a clear message (table in [NETWORK_TOPOLOGY.md](NETWORK_TOPOLOGY.md#rehearsing-on-one-machine)):
  another build's hApp, a hApp without a manifest, an old-format `network.json`, a mismatched cell DNA, earlier
  networks' operator and participant directories, another network's description for an existing directory, and a
  restart with another seed.

The earlier networks' data (on the development machine's scratch disk) was kept. File listings were compared before and after.

Two problems found by earlier runs of this rehearsal, both fixed in `e17164d`:

| # | Finding | Fix |
|---|---|---|
| 23 | `join` with a different `--name` on another network's data directory installed a new app beside the old network's apps, instead of refusing | each participant directory records its network (`holohomes-node.json`) and is checked before its conductor starts; directories from before canonical builds are refused unopened; every app in the conductor is checked after install |
| 24 | My test copied an old participant directory to test refusal "read-only". Lair's configuration in the copy still named the original's files, so the copy's keystore **rewrote three transient files in the original 2026-12-16 rehearsal data** (`ks/pid_file`, `ks/socket`, `ks/store_file-shm`). The key store (`store_file`, `store_file-wal`) and the conductor databases were not changed. | the rehearsal now points a copy's keystore at the copy; the tools refuse such directories before starting them; recorded in KNOWN_LIMITATIONS |

### Regression

All runs on 2026-12-17 on the canonical build: the live and network suites installed `dist/holo_airbnb.happ`
(sha256 `66ca3d8c…`, recorded in each network report). Run in `nix develop` (rustc 1.99.0, holochain 0.7.1), one
heavy job at a time, each in its own memory-capped service (6 GB, swap off, `CARGO_BUILD_JOBS=2`).

| Check | Result |
|---|---|
| UI and Unyt type checks; UI production build | pass |
| UI unit tests | **72 / 72** |
| Unyt unit, fixture and contract tests | **83 / 83** |
| Rust format (`cargo fmt -p rentals -p agent_linking --check`) | pass |
| Rust unit tests | **42 / 42** (rentals 34, geo_utils 8) |
| Sweettests (one file per process; `lifecycle` and `v2_features` one test per process) | **18 / 18** in 17 min (availability 3, bookings 2, geo_search 1, identity 1, pricing 1, lifecycle 4, v2_features 6) |
| Live `01`–`08`, `10`–`12` (one conductor): escrow, cancellations, failures and duplicates, authorisation, disputes, oracle, currencies, lifecycle, alpha journeys, booking sync **including the legacy `55fc01b` coordinator**, pricing | **45 / 45** (8.8 min; 0 skipped, 0 todo) |
| Live `09` recovery (executor outages, restarts, duplicate prevention) | **16 / 16** (4.7 min; peak 4.5 GB) |
| Live `13` (independent conductors: booking journey, defect 11 across conductors) | **7 / 7**; conductors 3.6 GB together, service 4.8 GB |
| Live `14` (interruptions: offline, crash, freeze, restart, competition, convergence) | **10 / 10**; conductors 3.7 GB together, service 5.95 GB. 310 GBP still locked at the end, conserved, as before. |
| **Total** | **293 / 293**, of which **78 live** |

No test was changed, skipped or weakened for the new build. The legacy-compatibility suite (`11`) still runs a
technically valid configuration. The older coordinator is rebuilt with the canonical flags, so its integrity wasm is
byte-identical and it shares the network: SYNC 6 passed. The difference from the Alpha 1 DNA is documented in
DNA_VERSIONING.md.

### Readiness

Earlier condition 1 ("distribute one built hApp; testers must not build it themselves") is now met by
reproducibility plus checksums: `npm run build:canonical` reproduces the hApp, `verify:artefacts` checks a copy,
and the network tools refuse any other build. The remaining Alpha 1 release blockers:

1. **Push the branch and run the workflows** (owner's authorisation): `CI`, `Integration` with the live and network
   suites, and `Reproducible build`. That run is the cross-runner reproducibility evidence.
2. **Run the multi-machine procedure on real machines once**, with the canonical artefacts.
3. **Tell testers what is not there:**
   - the Travel Wallet works with devnet or `net:join` agents only; there is no standalone wallet provisioning;
   - HHT test credits only;
   - a single trusted executor key, with no failover on the pinned Unyt;
   - a new network for alpha-1.1, with nothing migrated from alpha-1.
4. Coordinator-only updates cannot yet be rolled onto a running test network with the tools. Plan a new network per
   update, or accept that limitation for the supervised test.

## Wallet integration milestone

Antigravity pushed `feat/wallet-onboarding` at `28cfc69`, five commits on `a497ed2`. The baseline `2186c9f` was pushed
first, and the wallet branch was then merged with a merge commit so its history stays intact. The DNA did not change.

### Commits

| Commit | Change |
| --- | --- |
| `a41db86` | Merge `28cfc69`, with the overlapping files resolved by hand (below) |
| `c1a356d` | One receipt path for the wallet, the escrow panel and recovery; wallet balances come from the Unyt record |
| `cdf96b6` | Payment breakdowns follow `hh-pricing-v2`; the listing page has one escrow quote |
| `e143037` | The browser suites run on this branch, against a throwaway devnet (`scripts/e2e.sh`) |
| `a6b3816` | New live browser tests: revised price, repeated collection, reconnection, mobile, pending refund |
| `f1eb1cb` | Live recovery TEST 6b: racing and repeated receipts for one payout credit it once |
| `955c629` | CI: create TMPDIR before the Nix installer; no spaces in the Nix checkout path |

### Conflicts and how they were resolved

Neither side's whole file was taken anywhere.

- **`.gitignore`**: kept this branch's anchored `/unyt/.devnet/`, `/unyt/vendor/` and sweep entries. Added the
  wallet's `.tools/`, Playwright output and `.env*` entries.
- **`package.json`**: kept the canonical `build:*`/`verify:*` scripts and the version. Added the wallet's
  `test:e2e:*` and `demo` scripts. `demo` now runs the canonical hApp through `HH_HAPP`.
- **`unyt/lib/conductor.ts`**: kept the restart, crash, pause and bootstrap support that the recovery suites need.
  Added the wallet's `resolveHolochainBin`. `HOLOCHAIN_BIN` still wins, and inside `nix develop` the default is 0.7.1.
- **`unyt/lib/transactor.ts`**: took the wallet's `get_history` fix (`{ high_boundary, per_page }`).
- **`ui/src/App.tsx`**: the wallet, account and onboarding pages were added next to the existing ones. The devnet-only
  executor panel is still loaded only in dev builds with a devnet session (`main.tsx`).
- **`ui/src/unyt/EscrowPanel.tsx`**: kept the recovery notices, the coordinator's cancellation estimate, the explicit
  confirmation dialog and the price-changed acknowledgement. Added the wallet's mutation notifications and
  last-checked time. The wallet's version could leave the balance as `null`, which shows "…" forever; a missing unit
  now reads as 0, as before.
- **`ui/src/pages/ListingDetail.tsx`**: the listing page fetched the quote twice, once per branch. It now has one
  `useEscrowQuote`, which feeds both the breakdown and the price-changed memory.

### Financial reconciliation

Each row below was a defect or a duplicate on the wallet branch:

| Problem | Fix |
| --- | --- |
| The wallet counted a settled escrow as still held while the booking showed "Synchronising", so the money was counted twice | Wallet balances use the verified Unyt record (the latest RAVE's `locked`). An executed escrow with nothing locked counts as settled. |
| An uncollected payout showed as completed in wallet activity | Transactions whose payout is still waiting for a receipt are marked `pending` |
| The payment breakdown divided the total by the number of nights, which is wrong with weekend rates, cleaning fees and discounts | `itemiseStay` lists the signed `PriceBreakdown` (nights, cleaning, subtotal, discount, fee, deposit). Nothing is divided. |
| Three receipt routines (wallet, escrow panel, recovery) decided "already collected" from error text | One primitive, `collectIncoming` in `unyt/lib/escrow.ts`. It allows one collection in flight per payout per client and re-reads `getIncomingRaves` instead of parsing errors. |
| Two amount parsers (`paymentMath` and `amounts.ts`) | `paymentMath` wraps `amounts.ts`, so all arithmetic is integer micro-units |
| The ledger balance and spending capacity were mixed together | The ledger balance and the credit limit are fetched separately. Spending capacity is the balance plus the credit limit. Held amounts are shown separately and are not subtracted again, because the payment has already left the ledger balance. |

The signed terms remain authoritative. The guest pays the agreed quote recorded at acceptance. If the host changed
pricing after the request, the guest sees the price-changed notice and must acknowledge it before paying.

Unyt itself refuses a second receipt for a payout. Live TEST 6b checks this with three racing receipt calls and one
repeated call: one receipt was written, the repeat was refused, and the payout was credited once. The browser
version is in `live-03`: two host tabs press Collect together, one collects and the other reports "1 payment was already collected".

### Development wallet and standalone wallet provisioning

The wallet UI is complete for a **development wallet**. It works with agents whose conductor already runs the Unyt
cell: the devnet launcher's agents, or a tester's own conductor after `net:join`, which installs Unyt and writes the
connection file a Vite dev build reads. A standard install of the HoloHomes hApp has no Unyt cell and no way to
create one. In that case the wallet reports that no wallet is connected; it does not show preview figures.
**Standalone wallet provisioning** (installing and keying Unyt for an ordinary user) is not in Alpha 1. See
[WALLET_UI.md §5](WALLET_UI.md).

### Browser results

Each run used its own throwaway devnet (`scripts/e2e.sh`, ports 47401/47402/5175). The developer's devnet in
`unyt/.devnet` was left untouched.

| Suite | Tests | Result |
| --- | ---: | --- |
| mock (no wallet, labelled preview) | 2 | pass |
| live-01: 19-step wallet booking | 1 | pass |
| live-02: scenarios B–M | 4 | pass |
| live-03: revised price; collection, reconnection, identity, mobile | 2 | pass |
| live-04: pending refund with the executor stopped | 1 | pass |

`live-03` runs the whole price-change journey:
1. The guest requests 3 nights at 60/night with a 10 cleaning fee (255).
2. The host changes the price to 70/night with a 30 cleaning fee before accepting.
3. The guest's trip shows the price-changed notice with the new total (315).
4. The guest acknowledges the notice.
5. The guest authorises exactly 315.
6. The wallet's held amount and the escrow both show 315.

After settlement, the same test checks:
- two host tabs press Collect together: one collects, the other finds it already collected, and the host is credited once;
- dropping the conductor connection shows "disconnected", and the wallet recovers when it returns;
- the guest and host sessions show different balances;
- at 390 px there is no horizontal overflow.

`live-04` stops the executor after the guest cancels. The refund appears as pending, with nothing held and nothing
credited. It is collected once when the executor runs.

### Production build

`npm run build -w ui` output contains no devnet passphrase, connection file, `DevEscrowPanel`, executor pass or
signing-credential setter. `capSecret` appears only inside `@holochain/client`. The `?walletScenario=` preview is
in the bundle but works only without a launcher or devnet session, and it is labelled as a preview.

### Canonical build

`npm run build:canonical` at `f1eb1cb` (rustc 1.99.0) reproduced DNA `uhC0k18eo63w7zqkRpSijxb0LnP4RpjoHkssbhYhA3pvy0cAW8Ax4`.
The hApp (`66ca3d8c…`), `rentals.dna` and all four wasm files are byte-identical to the `2186c9f` build. Only
`holohomes-manifest.json` differs, because it records the source commit. No DNA input changed since `2186c9f`.

### GitHub Actions

On `955c629`:
- **CI**: passed.
- **Reproducible build**: passed on two Nix runners (ubuntu-24.04 and ubuntu-22.04, the latter at a different
  checkout path) and on a rustup runner whose checkout path contains spaces. The compare job found identical
  artefacts and the expected DNA identity.
- **Integration**: passed. The push run covers hApp packing and the Sweettests. The live Unyt and multi-conductor
  jobs run only nightly or on demand, so they were dispatched by hand (run `50070764831`): all three jobs passed.

Both earlier failures on `2186c9f` were workflow bugs, not product bugs. `mktemp` ran before the TMPDIR it uses was
created. The Nix devShell's `$out` path broke `rust-lld` when the checkout path contained spaces.

### Regression on the integrated branch

All runs on 2026-12-17 on the canonical hApp (`dist/holo_airbnb.happ`), one heavy job at a time in a 6 GB service
with swap off. Counts are unique tests on the integrated branch, not the sum of the two branches.

| Check | Result |
|---|---|
| UI and Unyt type checks; UI production build | pass |
| UI unit tests | **94 / 94** (72 before, plus 17 wallet tests from the branch and 5 new) |
| Unyt unit, fixture and contract tests | **89 / 89** (83 before, plus 6 new) |
| Rust format (`cargo fmt -p rentals -p agent_linking --check`) | pass |
| Rust unit tests | **42 / 42** |
| Sweettests | **18 / 18** |
| Live `01`–`08`, `10`–`12` | **45 / 45** |
| Live `09` recovery | **17 / 17** (16 before, plus TEST 6b) |
| Live `13` (independent conductors) | **7 / 7** |
| Live `14` (interruptions) | **10 / 10** |
| Browser: mock | **2 / 2** |
| Browser: live `01`–`03` on one devnet | **7 / 7** |
| Browser: live `04` (manual executor) | **1 / 1** |
| **Total** | **332 / 332**, of which 79 live Unyt and 10 browser |

The first full pass did not come out clean. It turned up one product defect and three test races, all fixed and rerun:

- **Defect: a checkout could fail with "source chain head has moved".** A guest whose first booking had just
  settled checked out of a second one. The escrow panel was collecting the first booking's refund on the same Unyt
  cell, and the checkout's parked signal was refused. Holochain wrote nothing, but the guest saw the raw error and
  the checkout was lost (browser J&K). Parked signals and parked payments now retry on a moved chain head
  (`isRetryableUnytWrite`). The default transient check is unchanged.
- **NET 5**: the host's acceptance can be refused with a retryable `DepMissingFromDht` just after the request
  arrives. It now uses `retryTransientCommit`, as the escrow acceptance already did.
- **INT 9**: the fourth conductor joins moments before it requests, and could not yet see the listing. The test now
  waits until both guests can read the listing before it starts the expiry clock.
- **live-03, repeated collection**: a second tab refreshes itself when bookings change, so collecting from it after
  the first tab is not deterministic. Both tabs now press Collect together. Exactly one writes the receipt, the
  other reports the payout as already collected, and the host is credited once.

Playwright now keeps a trace and screenshots for failed tests.

### Remaining blockers

1. **Standalone wallet provisioning** is not in Alpha 1. Testers need the devnet or `net:join`.
2. **The multi-machine procedure** has still been rehearsed on one machine only.
3. **One trusted executor key**, with no failover on the pinned Unyt.
4. **Review and merge of the draft PR** into `main`, and any release tag, need the owner.

## Release candidate milestone (supervised alpha)

No application features changed in this milestone. It added tools for testers and operators, documentation, and a
distribution package for a supervised test across separate machines.

### Tools

- `npm run preflight -w unyt`: read-only checks before a node starts. It checks the runtime, package checksums,
  the manifest, the canonical DNA, the Unyt release, storage, memory, ports, bootstrap reachability, the clock and
  who owns the data directory.
- `npm run diagnose -w unyt`: a report for the supervisor. It covers versions, the DNA, connection and sync state,
  booking lifecycle states, wallet state and grouped conductor warnings. It contains no keys, tokens, message text,
  titles or addresses.
- `scripts/package-alpha.sh`: the distribution package, built from a canonical build and re-checked before packing.
  It refuses private files and personal paths. The tarball is reproducible: packaging the same build twice gives
  the same bytes.
- The manifest's `supportedConductor` now states the runtime HoloHomes needs (Holochain 0.7.1). It used to record
  the conductor on the build machine's PATH.

### Unyt redistribution

`unyt.happ` is built from unyt-app, which is licensed FSL-1.1-ALv2. unyt-sandbox is Apache-2.0 and the smart
agreement library is MIT. The package does not bundle Unyt. It records the release tag, the file digests and the
library commit. Each machine fetches Unyt with `npm run fetch -w unyt`, which refuses files with a different sha256.

### Documentation

- The README is now an overview for first-time readers. The technical sections moved to
  [ARCHITECTURE.md](ARCHITECTURE.md).
- New guides: [ALPHA_TESTER_GUIDE.md](ALPHA_TESTER_GUIDE.md), [ALPHA_OPERATOR_GUIDE.md](ALPHA_OPERATOR_GUIDE.md),
  [PHYSICAL_NETWORK_TEST.md](PHYSICAL_NETWORK_TEST.md), [ALPHA_TEST_CHECKLIST.md](ALPHA_TEST_CHECKLIST.md),
  [TROUBLESHOOTING.md](TROUBLESHOOTING.md) and draft release notes,
  [releases/v0.1.0-alpha.1.md](releases/v0.1.0-alpha.1.md).
- Personal and machine-specific paths were removed from the public documents.

### Results

- The release-candidate build reproduces the canonical DNA `uhC0k18eo63w7zqkRpSijxb0LnP4RpjoHkssbhYhA3pvy0cAW8Ax4`
  and hApp sha256 `66ca3d8cf44d57f4d4ae543aa3149b9350bfa3c089db400db1c325ea5e77c184`.
- The three-node rehearsal on one machine passed: all preflights ready, payment locked, diagnostics correct and
  free of private data ([PHYSICAL_NETWORK_TEST.md](PHYSICAL_NETWORK_TEST.md#rehearsal-on-one-machine)).
- UI 94/94 and Unyt unit 89/89 tests pass; the type check is clean.
- **The physical test across separate machines has not run yet.**

### Remaining blockers for a public release

1. The physical test on three machines (scenarios 1 and 2a).
2. The repository has no licence file.
3. Unyt is not bundled (see above); each machine fetches it.
4. One trusted executor key, with no failover on the pinned Unyt.
5. No standalone wallet provisioning; testers use `net:join`.
6. Merging the draft PR and tagging a release are the owner's decisions.

## Outstanding work

### Wallet work

`feat/wallet-onboarding` (`28cfc69`) is merged into this branch; see the
[wallet integration milestone](#wallet-integration-milestone). The
`holohomes-wallet/` worktree was read but not changed.

### Other follow-ups

- Commit the recovery work onto `feat/escrow-recovery` (or retire that branch in favour of this one), and remove the two
  stray empty files `devnet` and `node` in `holohomes/`.
- Automate coordinator-only updates on a running test network (accept several hApp checksums with one DNA identity).
- Decide whether to tag the alpha-1.1 release commit (needs authorisation).
- Run the physical test ([PHYSICAL_NETWORK_TEST.md](PHYSICAL_NETWORK_TEST.md)) on separate machines; it has been
  rehearsed on one machine only.
- Concurrent acceptance from two devices with the same host key is not testable on one conductor and is not supported.
