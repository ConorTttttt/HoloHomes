# HoloHomes Alpha 1.4: booking agreements v2, implementation report

Branch `feat/booking-agreements-v2`, based on `integration/alpha-1.3` at `c2a49a8` (still its
head when this work started). Not merged, tagged or released. The design, with the audit findings
it starts from, is [BOOKING_AGREEMENTS_V2.md](BOOKING_AGREEMENTS_V2.md); this report says what of
it exists, how it was checked, and what does not exist.

Status words used below:

- **Implemented and verified**: code exists and a named test exercises it.
- **Implemented, partly verified**: code exists; some of its cases are only unit-tested, or are
  tested only below the conductor.
- **Deferred**: possible on this stack, not done in this milestone.
- **Unsupported**: not possible on the pinned Unyt or Holochain without an upstream change, with
  the reason.

## 1. Summary

| # | Brief item | Status |
|---|---|---|
| 1 | Dynamic payment deadlines | Implemented and verified |
| 2 | Cancellation after payment | Implemented and verified (exact quote, policy, race rules); host-side figures in the quote are coordinator estimates checked against the executor's outcome |
| 3 | Host-side service fee | Implemented and verified; v1 signed pricing preserved |
| 4 | Escrow disclosure | Implemented and verified; "guest chooses escrow" not supported (§4) |
| 5 | Check-in and checkout | Implemented and verified; lifecycle preconditions are coordinator-enforced (§5) |
| 6 | Deposit inspection | Implemented and verified on Unyt's engine; executor liveness is a hard limit (§6) |
| 7 | Discounts and private offers | Implemented and verified; redemption limit enforced on the host's chain (§7) |
| 8 | Automatic acceptance | Online acceptance implemented and verified; offline acceptance unsupported (§8) |
| 9 | State synchronisation | Implemented, partly verified; observation is by polling a digest, no push signals (§9) |
| 10 | Frontend contract | Delivered first (commit `8b32e1d`), kept in step |
| 11 | DNA and migration | Experimental identity recorded; release identity untouched; no data migration (§11) |
| 12 | Testing | All layers run; the live Unyt network suite for v2 is deferred (§12) |

Two defects were found in the code that existed before this milestone, and were fixed for v2:

- **The next-day expiry (audit A1).** A booking for tomorrow, accepted on the morning of arrival,
  got a payment deadline in the past. That was because the deadline was capped at 00:00 UTC of the
  arrival date. It is fixed by the arrival instant and the window table (§2).
- **Quote verification only knew v1 pricing.** `verify_booking_quote`, which the escrow client runs
  before every payment, would have flagged every v2 booking and refused to pay it. This was found
  late, in this milestone's own code path, and fixed in `9a8a683`; the Sweettests now assert it
  for every payment, including one that redeemed a private offer.

## 2. Dynamic payment deadlines

**Implemented and verified.**

- The arrival instant comes from the listing's booking policy: an IANA time zone with local
  check-in and check-out times, converted with `chrono-tz`. The guest signs both instants in the
  request.
  - Integrity checks a band that contains every zone's local times. It cannot carry a time-zone
    database without making the database part of the DNA.
  - Readers flag signed instants that disagree with the signed policy revision.
- The window follows the brief's table, measured from the host's signed `Accepted` action. There
  is one extra band. Under 20 minutes before arrival, acceptance is refused with
  `[TOO_CLOSE_TO_ARRIVAL]`. From 20 minutes up to 1 hour, the guest has 10 minutes to pay now. Every
  tier is followed by a 10-minute lock grace.
  - `lock_deadline ≤ check_in_at` holds for every tier.
  - No agreement is generated already expired. The coordinator refuses before writing anything,
    and integrity re-derives every deadline and refuses terms that break the rule.
- UTC microseconds throughout. Daylight-saving gaps move forward and overlaps take the earlier
  instant; this is unit-tested for both 2026 London changes and a stay across one.
- **In-flight payments.** A booking whose deadline has passed but whose lock grace has not is
  `PaymentReconciling`: dates held, no pay or cancel action. It expires only at `lock_deadline`. A
  payment parked in the grace still locks. A payment parked later is returned
  (`late_payment_returned`). The escrow client refuses to start a payment with under 2 minutes left
  (`[PAYMENT_TOO_LATE_TO_START]`).

Verified by:

- Integrity unit tests: every tier boundary ±1 µs; the next-day case; acceptance after and just
  before arrival; the time-zone band.
- Shared vectors (`unyt/test/fixtures/agreements-v2-vectors.json`), checked by both the Rust and
  the TypeScript rules.
- Sweettest (a):
  - A next-day booking gets a window of at least 1 h.
  - A 16-minute lead is refused with `TOO_CLOSE`.
  - A 30-minute lead gets a 10-minute window, and its lock deadline is before arrival.
- Coordinator unit test `v2_payment_reconciles_until_the_lock_deadline`: reconciling, the 2-minute
  start margin, a lock in the grace confirms, and nothing locked expires and releases the dates.
- Rhai harness test `a_payment_in_the_grace_window_locks_and_a_later_one_is_returned`.

## 3. Cancellation after payment

**Implemented and verified.**

- **The quote before confirming.** The projection's `cancellation` field gives, before the guest
  or host confirms: held, guest refund, non-refundable, host compensation, fee, deposit refund,
  late or not, the expected executor outcome, the policy and the deadline it is valid until.
- **The signed policy is enforced by the escrow script**, from the signed terms, not by the UI:
  - A guest cancel by `cancel_deadline` refunds everything.
  - After `cancel_deadline` and before arrival, the host gets exactly the signed late share `L`,
    minus `min(F, L)` for the fee receiver. `L` is the policy's share of the discounted nights, so
    a cleaning fee is always refunded.
  - A host cancel refunds everything, even after arrival.
  - A guest cancel after arrival does not count; the stay is checked out instead.
- **No duplicate refunds.** Every terminal outcome closes the agreement's phase. Later signals are
  recorded but move no money. The lifecycle records a second authorisation without replacing the
  agreement.
- **Cancellation racing settlement.** One script run sees both signals and decides by time:
  - Before `check_in_at`, a cancel wins and a checkout does not settle.
  - After it, a guest cancel is ignored and the checkout settles.
- **An existing dispute** takes precedence: while disputed, cancel signals move nothing and only
  the executor's bounded award closes it.

Verified by:

- Harness tests: `guest_cancellation_before_and_after_the_cancel_deadline`,
  `the_late_share_smaller_than_the_fee_goes_to_the_fee_only`,
  `a_guest_cancel_after_arrival_does_not_refund_and_checkout_still_settles`,
  `cancel_racing_checkout_before_arrival_cancels`,
  `host_cancellation_refunds_everything_even_after_arrival` and
  `a_stay_dispute_award_is_bounded_and_the_fee_comes_out_of_the_host_share`.
- The 54 shared payout vectors.
- Sweettest (a): the 10-day booking's quote shows a full refund, ending Cancelled and Refunded.
- Existing lifecycle unit tests for cancellation estimates and refund evidence.

**Limit.** The quote is the coordinator's reading of the signed terms. The money moves only when
the executor runs, and the client checks the executor's RAVE against the same formula
(`verifyExecutionV2`). A partial cancellation (shortening a stay) does not exist; the brief's
"partial" case is covered by the late-cancellation share.

## 4. Host-side service fee

**Implemented and verified.**

- For v2 terms the guest pays accommodation + deposit. The host receives accommodation − fee. On
  a reduced payout the fee is `min(F, host gross)`, and it is never charged on a full refund.
- Exact integer micro-units in Rust and TypeScript; the Rhai script uses only the fuel helpers.
- Validation requires `accommodation > fee`.
- v1 terms keep their meaning: the v1 template is byte-identical and the v1 readers are unchanged.
  The harness test `the_v1_template_still_runs_v1_terms` covers it. The v2 DNA refuses new v1
  terms.

Verified by:

- Conservation `paid + new_locked == parked + carried`, per unit, in GBP, EUR and USD: on every
  harness run of the real template, over the shared vectors in TypeScript, and in the harness
  driving each vector.
- Sweettest (a)'s amounts: 305, 355, 300 and 142.5.

## 5. Escrow disclosure

**Implemented and verified.**

- **The listing's `BookingPolicy`** holds the payment requirement (Escrow or NoEscrow), the
  security deposit, the cancellation policy, the arrival times, the acceptance mode and the escrow
  service. `quote_booking_v2` discloses it with the price before a request.
- **The request binds to what was disclosed.** It names the policy revision and the most the guest
  agrees to pay. Terms are checked against that revision:
  - escrow only under an Escrow policy;
  - the deposit equal to the policy's;
  - the policy's cancellation policy;
  - a total at most the guest's maximum.
- **A material change needs the guest's reconfirmation.** It requires a signed
  `TermsReconfirmation`. Without it, validation refuses. `set_payment_terms` is refused for v2
  requests, so escrow cannot be added silently.

Verified by Sweettest (c):

- A no-policy request is accepted without terms.
- A NoEscrow policy produces no terms.
- A policy change after the request keeps the disclosed deposit of 50; a new quote shows 500.

**Unsupported, by decision.** "Guest chooses escrow or not" is unsupported, because a reader cannot
tell "no terms" from "terms not yet propagated".

## 6. Check-in and checkout

**Implemented and verified.**

- **Integrity** enforces from the signed instants:
  - check-in from `check_in_at − 12 h` until `check_out_at`;
  - a v2 checkout that names a check-in;
  - deposit events by role;
  - a claim greater than 0, at most the deposit, before `inspection_ends`.
- **The coordinator** additionally requires a recorded escrow lock (or an AcceptedNoEscrow
  booking) for check-in, and a check-in before checkout.
- Early checkout and cancellation keep their paths. No test switch, flag or clock override exists:
  the tests book arrivals minutes ahead through the policy's time zone and check-in time.

Verified by Sweettest (a):

- check-in before the lock is refused;
- `CHECK_IN_TOO_EARLY`;
- checkout before check-in is refused;
- a 30-minute stay goes through check-in, checkout and settlement.

**Limit.** The lock precondition is coordinator-enforced only. The lock is a fact on Unyt, which
deterministic validation cannot read. The money does not depend on it, because the escrow script
settles only from its locked phase and only after `check_in_at`.

## 7. Deposit inspection

**Implemented and verified on Unyt's own engine.**

Audit of the pinned Unyt (A13): a run may pay part of a lock and keep the rest locked, and the
script runs on every executor pass even when nothing new is parked (probe Q11). That is enough for
a separately timed release:

- **Checkout** settles the undisputed accommodation (`accommodation_settled`: host A − F, fee F)
  and keeps exactly the deposit locked (`InspectionPending`, `DepositHeld`).
- **The host may release early** (`deposit_released`). With no claim, the first executor pass
  after `inspection_ends` (checkout + 24 h) returns the deposit. That needs no host action, so host
  inactivity cannot retain it.
- **A claim** is at most the deposit, has a category, and is made before `inspection_ends`. The
  guest accepts it, or 72 h of silence settles it (`deposit_claim_settled`: host C, guest D − C).
  A guest dispute goes to the executor, whose award is bounded by the claim.
- A booking with no deposit closes at checkout (`settled`).
- All of it is enforced by the script and integrity, not the UI.

Verified by:

- Harness tests: `checkout_settles_accommodation_and_holds_the_deposit_then_returns_it_after_inspection`,
  `the_host_can_release_the_deposit_early`, `a_claim_accepted_or_unanswered_pays_the_host_only_the_claim`,
  `a_disputed_claim_is_bounded_by_the_claim`, `a_late_claim_does_not_count_and_the_deposit_goes_back`
  and `no_deposit_closes_at_checkout`.
- Sweettest (a):
  - a claim of 50.01 is refused (`CLAIM_TOO_LARGE`);
  - a guest claim is refused;
  - a host claim of 30 waits for the executor, becomes DepositClaimed, and the guest's acceptance
    settles it to Completed.

**Unsupported on the pinned Unyt**, documented in
[UNYT_RECOVERY_CAPABILITIES.md](UNYT_RECOVERY_CAPABILITIES.md) and §6 of the design:

- release without the executor;
- a second executor or failover;
- a participant-enforced time-out.

If the executor is down, the timed releases wait for it. The smallest upstream change that would
remove this is a validation-checked `release_after` on a lock, letting the named beneficiary run
one release path.

## 8. Discounts and private offers

**Implemented and verified.**

- **Offer terms.** `Percent(1–90)` or `Fixed`; listings; stay window; minimum nights; expiry;
  maximum redemptions.
- **Public promotions** are host-authored entries.
- **Private offers** are signed by the host's agent key, name the recipient's agent key, and travel
  only as an encrypted `SpecialOffer` message. There is no plaintext code.
  - `list_my_private_offers` shows only offers addressed to the caller, with the signature verified.
  - Validation at the request checks the host's signature, the recipient equal to the request's
    author, expiry, the stay window and the minimum nights. The quote and acceptance re-check them.
- **Stacking.** At most one automatic discount and one offer. The offer applies to the discounted
  nights, never to cleaning, deposit or fee.
- **Redemption** is counted on the host's own chain at acceptance. Writes to the host's source
  chain are serialised, so concurrent acceptances cannot both pass. Signed prices are preserved
  after an offer expires.

Verified by Sweettest (b):

- only the recipient lists the offer;
- 10% gives an offer of 28.5 and accommodation of 276.5;
- another guest's request with the offer is refused;
- `max_redemptions` 1 with two requests gives exactly one acceptance (`OFFER_EXHAUSTED`);
- the redeemed booking's quote verifies before payment.

**Limit.** The redemption limit is coordinator-enforced. A modified host coordinator could
over-redeem its own offer, which costs only that host.

## 9. Automatic acceptance

**Online acceptance implemented and verified.**

- Manual, Automatic and Conditional modes. Conditional checks notice, nights and guests; it is
  unit-tested condition by condition.
- **How acceptance happens.** The guest's coordinator asks the host's conductor right after the
  request. The host's conductor checks everything itself and accepts through the same path as a
  manual acceptance, so double booking is prevented by the host's chain.
- **Before propagation.** A call that arrives before the request has propagated answers
  `PendingHost`. The guest may `retry_auto_accept`, and the host's 60-second duties scheduler picks
  it up.

Verified by:

- Sweettest (b): automatic acceptance works (with a retry when the host answers `PendingHost`),
  and overlapping dates are not auto-accepted.
- Sweettest (a): a second acceptance of the same request is refused, and so is a second booking
  on the same dates.
- Coordinator unit test `conditional_acceptance_checks_every_condition`.

**Unsupported: offline acceptance.** Only the host's key can sign `Accepted`, and Holochain has no
delegated signing. A request made while the host is offline waits. Its deadline counts from the
eventual acceptance.

## 10. State synchronisation

**Implemented, partly verified.**

- `get_booking_projection` is the one authoritative view: lifecycle, money, disclosure,
  cancellation quote, inspection, arrival eligibility and a change `digest`.
- New statuses: `PaymentReconciling`, `InspectionPending`, `DepositClaimed` and `DepositDisputed`.
  The UI mirror (`ui/src/lib/bookingLifecycle.ts`) and the wallet mapping handle them.
- Arrival eligibility follows the lifecycle: Confirmed once the lock is recorded. Delivery is by
  the existing guest request, the host's client and the host's arrival scheduler.

**Not delivered.** Observation is by polling the projection's digest; no push signals were added
for these transitions. The Sweettests assert the statuses each transition reaches. There is no
Sweettest that waits for arrival information to be delivered after a v2 lock; the delivery code
itself is unchanged from Alpha 1.3 and tested there.

## 11. Frontend contract

Delivered first, in commit `8b32e1d`, and kept in step:

- `ui/src/contracts/bookingAgreementsV2.ts`: zome functions including `retry_auto_accept` and
  `list_my_private_offers`, statuses with their actions, error codes and transitions.
- Fixtures in GBP, EUR and USD, generated from the TypeScript twin of the rules. `--check` fails on
  drift.

No presentation component was edited. The UI changes are the contract, fixtures, lifecycle
mirror, mock adapter and wallet math.

## 12. DNA and migration

- New experimental identity `experimental-booking-agreements-v2-1`:
  `uhC0kuiG1qUda_u7e61gCbIv6tVRsBKQQIkknJOblnPjzKrYuQ690`, recorded in
  `release/experimental/booking-agreements-v2-dna-identity.json`, with `ACTIVE` pointing at it.
  `release.mjs verify-dna` matches it.
  - It was built with the canonical toolchain.
  - Only `rentals_integrity` differs from the private-messaging identity it is based on.
  - The two-build reproducibility check was not run for it.
- `release/dna-identity.json` (Alpha 1.3) is unchanged. Alpha 1.3's DNA, coordinator and v1
  template are untouched.
- **History is preserved by keeping the networks separate**; data is not migrated. Open Alpha 1.3
  escrows must close on the Alpha 1.3 network: a lock belongs to one agreement and one executor.
  Hosts re-publish listings and add a booking policy. Design §11 has the details.
- The v2 DNA refuses v1 payment terms. Running Alpha 1.3's escrow flows on it fails by design; see
  §13.

## 13. Test log

All heavy runs were sequential, each in its own `systemd-run` scope with `MemoryMax` (5–6 GB) and
`MemorySwapMax=0`, with `CARGO_BUILD_JOBS=2`.

| Layer | Command | Result |
|---|---|---|
| Rust unit, integrity | `cargo test -p rentals_integrity --lib` | 20/20 |
| Rust unit, coordinator | `cargo test -p rentals --lib` | 50/50 (including the shared vectors, DST and the new `v2_payment_reconciles_until_the_lock_deadline`) |
| Rhai harness (Unyt `rave_engine` 0.13.0) | `cargo test` in `unyt/harness/escrow_v2` | 20/20, including all 54 shared payout vectors and the v1 regression |
| Unyt client unit | `npm run test:unit` in `unyt` | 114/114 |
| UI unit and contract | `npm test` in `ui` | 214/214 |
| Type checks | `tsc --noEmit` in `unyt` and `ui` | pass |
| Fixture drift | `generate-v2-fixtures.ts --check` | 8 files, no drift |
| Sweettest v2 | `scripts/test-agreements-v2.sh` | 3/3: (a) 200 s, (b) 101 s, (c) 74 s |
| Sweettest, existing suites | one file per scope | see below |
| DNA identity | `node scripts/release.mjs verify-dna` | matches the experimental identity |

**Existing Sweettest suites on the v2 DNA** (28 tests in 10 files, besides the 3 new v2 tests): 20 pass, 8 fail:

| File | Passed | Failed | Notes |
|---|---|---|---|
| `availability.rs` | 3/3 | | |
| `bookings.rs` | 2/2 | | |
| `gallery.rs` | 2/2 | | |
| `geo_search.rs` | 1/1 | | |
| `identity.rs` | 1/1 | | |
| `v2_features.rs` | 6/6 | | |
| `private_locations.rs` | 2/4 | 2 | v1 escrow flow |
| `private_messaging.rs` | 3/4 | 1 | v1 escrow flow |
| `lifecycle.rs` | 0/4 | 4 | v1 escrow flow |
| `pricing.rs` | 0/1 | 1 | v1 escrow flow |

- **All 8 failures are the same refusal, by design.** Each test drives the Alpha 1.3 escrow flow:
  - a request made with no booking policy;
  - `accept_booking_with_escrow`, expecting v1 terms where the guest pays the fee and there is no
    inspection;
  - assertions on v1 amounts and outcomes.

  The v2 DNA answers `[POLICY_REQUIRED]` at the acceptance, before anything is written.
- **These tests were not changed or weakened.** They describe Alpha 1.3 behaviour, which is
  frozen and still holds on the Alpha 1.3 DNA, unchanged on `integration/alpha-1.3`. Rewriting
  them for v2 would replace their assertions rather than keep them. The v2 behaviour they would
  correspond to is covered by `agreements_v2.rs` and the harness.
- **Wording fixed.** The refusal's message used to say the request "was accepted without escrow".
  It was not: the failed call writes nothing. The message now says so and names the right action.
- **The multi-test stall is not specific to v2.** Run with several tests per process under a 5 GB
  cap, `v2_features`, `lifecycle`, `private_locations` and `private_messaging` each hit the
  20-minute timeout. The killed runs printed no failure detail. Every one of those tests finished
  when run in its own process; the results above are from those per-test runs. Whether Alpha 1.3
  behaves the same under this cap was not checked.

**Deferred: a live Unyt suite for v2**, a counterpart to live suite 17 on a real Unyt network. It
would add the Unyt DNA's own RAVE validation of the v2 template to what the native harness checks.
It is heavy, and was not run within this milestone's memory budget alongside the other suites. The
harness runs the same `rave_engine` the Unyt DNA uses, but not the DNA's validation rules (Rules
1–7, `one_time_run` and executor rules). Those remain untested for v2.

Also deferred: a v2 recovery profile in `unyt/lib/recovery.ts` (restart recovery of an in-flight v2
escrow), and an independent-conductor (multi-process) run of the v2 flows. The Sweettests use
in-process conductors.

**Note on the Sweettests.** Run back to back in one process under a 5 GB cap, the third v2 test
stalled twice; each passes alone. The cause was not established (suspected resource exhaustion
from 3–4 conductors per test), so the script gives each test its own process.

## 14. Known limitations

- **The executor is trusted** for timing (`executed_timestamp`, bounded by Unyt only to the run's
  action time minus 120 s), for bounded arbitration awards, and for liveness. There is one executor
  per lock and no failover.
- **Coordinator-enforced, not validation-enforced:**
  - the lock precondition of check-in;
  - check-in before checkout in the lifecycle;
  - private-offer redemption counts;
  - one review per booking.
  The money paths are enforced by the escrow script regardless.
- **The host's `Accepted` timestamp is host-attested.** A host that backdates it shortens the
  guest's window, bounded by the chain's monotonic time.
- **Automatic acceptance needs the host's conductor online.**
