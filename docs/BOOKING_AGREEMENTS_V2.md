# Booking agreements v2 (Alpha 1.4, experimental)

**Status:** experimental. Branch `feat/booking-agreements-v2`, based on `integration/alpha-1.3` at
c2a49a8. Not merged, not tagged, not released. Alpha 1.3 and its DNA identities are unchanged.

This document is the design and the rulebook. The implementation report, with what was verified,
is [ALPHA_1_4_BOOKING_AGREEMENTS_REPORT.md](ALPHA_1_4_BOOKING_AGREEMENTS_REPORT.md). The frontend
contract is `ui/src/contracts/bookingAgreementsV2.ts`, with fixtures in
`ui/src/contracts/fixtures/`.

## 0. Why a new DNA

Every rule that protects money in an escrow booking lives in a host-signed `PaymentTerms` entry,
and **integrity validation re-derives** those rules: the deadlines, the totals and the policy
amounts (`derive_terms` in `integrity/rentals/src/payment.rs`). Fixing the payment deadline,
moving the fee to the host, binding terms to a disclosed policy, adding a timed deposit release
and binding offers to a guest all change what validation accepts. That changes the integrity zome,
and so the DNA hash.

So v2 is a **separate experimental DNA**, `experimental-booking-agreements-v2-1`, recorded in
`release/experimental/booking-agreements-v2-dna-identity.json` (`ACTIVE` points to it on this
branch). The Alpha 1.3 DNA (`experimental-private-messaging-1`, `uhC0kc-yCQS…`) and the Alpha 1
canonical DNA are untouched. See §11 for migration.

## 1. Audit findings (before any change)

| # | Finding | Where |
|---|---|---|
| A1 | **Root cause of the next-day expiry.** `payment_deadline = min(accepted_at + 48 h, check_in)`, where `check_in` is **00:00 UTC of the arrival date**, not the arrival time. A request on 21 Dec for 22 Dec that the host accepts at 08:00 UTC on 22 Dec gets a deadline 8 hours in the past: the booking is Expired the moment it is accepted. Accepted at 23:30 UTC on 21 Dec, it has 30 minutes. Nothing refuses such an acceptance. | `derive_terms` (integrity), `create_terms` (coordinator) |
| A2 | The same instant is re-derived in validation, used by the coordinator's `derive_state` (`Unpaid && now > deadline → Expired`), by `authorisePayment` (refuses after it), by the Rhai script (`now > payment_deadline` → `expired`) and by the UI text. All five agree, so the defect is consistent everywhere: the bug is the rule, not one copy of it. | payment.rs, lifecycle.rs, escrow.ts:904, execution_code.rhai:172, EscrowPanel.tsx |
| A3 | **Payment versus expiry race.** The script decides expiry by the *executor's* run time. A guest who parks at deadline − 30 s is refunded as `expired` if the executor's pass runs at deadline + 10 s. The coordinator also shows Expired as soon as the deadline passes when the guest's `PaymentAuthorised` event has not propagated yet. | execution_code.rhai, payment.rs:770 |
| A4 | Listings have **no time zone and no arrival time**. Dates are UTC midnights naming the property's calendar date. | integrity `Listing`, ui/lib/dates.ts |
| A5 | **Fee.** The guest pays `accommodation + deposit + service_fee`. The fee is the escrow service's flat `service_fee` (5 units on the test network), paid to `EscrowService.fee_receiver` (the operator's agent). The Unyt network itself charges **nothing**: the network's `compute_transaction_fee` agreement has `unit_fees: []`. So the only fee is the HoloHomes application fee. | network.ts:84–116, PaymentTerms |
| A6 | **Disclosure.** The deposit is `nightly × deposit_nights` of the escrow service the host picks *at acceptance*. Whether escrow applies at all is decided at acceptance. A guest learns both only after the host answers, and `set_payment_terms` can add escrow to a booking accepted without it. | payment.rs `quote_for`, `set_payment_terms` |
| A7 | **Cancellation after lock** exists (escrow route, signed signal, executor pays by policy), but the fee is kept by HoloHomes on a late guest cancellation, and a cancel signal parked together with a checkout signal is resolved by branch order only. | execution_code.rhai |
| A8 | **Check-in/out** events are accepted from either party any time the booking is Confirmed, with no date check, and a checkout needs no check-in. The escrow settles on a guest checkout signal whenever it arrives, even before the stay. | payment.rs `record_booking_event`, rhai |
| A9 | **Deposit.** It is returned at the same moment the host is paid, so there is no inspection period. A damage claim is only possible through a dispute opened before settlement. | execution_code.rhai `settled` |
| A10 | **Discounts.** Only listing-level weekly/monthly and one public `special_offer`. No private offers, no redemption limits, no fixed amounts. | pricing.rs |
| A11 | **Acceptance** is manual only. The host's overlap check reads its own chain, which serialises acceptances. | booking.rs `respond` |
| A12 | **Arrival information** is delivered when the host's client asks, or when the guest's conductor asks the host's (`request_arrival_info`, unrestricted grant). Nothing triggers it when the lock lands. | arrival.rs |
| A13 | **Pinned Unyt capabilities** (verified 2026-12-14, `UNYT_RECOVERY_CAPABILITIES.md`): one authorised executor per lock; `executed_timestamp` is executor-attested; parked links are only unparked by that executor. Conservation is per unit, `paid + new_locked == parked + previously_locked`, so **a run may pay part of a lock and keep the rest locked**. That is the primitive a separately timed deposit release needs. No time-locked self-release by a participant is possible. | Unyt DNA, skill notes |

## 2. Payment deadlines

### 2.1 The arrival instant

A v2 listing publishes a **booking policy** (§4) with an IANA time zone (`Europe/London`) and local
check-in and check-out times (`15:00`, `11:00`). When a guest requests, their coordinator converts
the calendar dates into exact instants with the time-zone database (`chrono-tz`):

- `check_in_at` = the check-in date at the check-in time, in the property's zone;
- `check_out_at` likewise.

The guest **signs** both in the `BookingRequest`. Validation cannot carry a time-zone database (a
government changing its clocks would make validation refuse correct bookings, and the database
version would become part of the DNA), so it checks a **band**: the instant must fall in
`[date 00:00 UTC − 14 h, date 00:00 UTC + 36 h)`, which contains every local time of that date in
every zone (UTC−12 to UTC+14). Every honest coordinator recomputes the exact instant from the
policy and flags a mismatch (`arrival_problems`). The host's terms must use the guest's signed
instants, so a host cannot shorten the guest's window.

Daylight saving: a local time that does not exist (spring forward) moves forward by the gap; an
ambiguous local time (fall back) takes the earlier instant. Both are unit-tested
(`arrival::tests`).

### 2.2 The window

`T = check_in_at − accepted_at`, where `accepted_at` is the timestamp of the host's signed
`Accepted` action.

| Time before arrival (`T`) | Payment window | Then a lock grace of |
|---|---|---|
| over 7 days | 24 h | 10 min |
| over 72 h, up to 7 days | 12 h | 10 min |
| over 24 h, up to 72 h | 4 h | 10 min |
| over 6 h, up to 24 h | 1 h | 10 min |
| over 1 h, up to 6 h | 30 min | 10 min |
| 20 min up to 1 h | **10 min: pay now** | 10 min |
| under 20 min | **acceptance refused** | — |

- `payment_deadline = accepted_at + window`. The guest's client starts a payment only while at
  least `PAYMENT_START_MARGIN` (2 min) remains, so a payment is never started that cannot finish.
- `lock_deadline = payment_deadline + 10 min`. The escrow locks any covering payment parked by
  then; only after it does the booking expire. This absorbs propagation and executor latency
  (finding A3).
- Every window plus grace is at most `T`, so `lock_deadline ≤ check_in_at` always. **No agreement
  is ever generated already expired:** validation refuses terms whose `payment_deadline` is not
  after `accepted_at + 10 min`, and the coordinator refuses an acceptance with
  `T < 20 min` before writing anything: "Too close to arrival: there is not enough time for the guest
  to pay before check-in."
- Boundaries are inclusive at the upper end (exactly 7 days → 12 h; exactly 24 h → 1 h; exactly
  1 h → 10 min; exactly 20 min → 10 min). Unit tests cover each boundary ±1 µs.
- All arithmetic is in UTC microseconds. Time zones only enter through `check_in_at`.

### 2.3 Late payments, in-flight payments, propagation

| Situation | Result |
|---|---|
| Payment parked before `payment_deadline`, executor runs before `lock_deadline` | locked |
| Payment parked in the grace period (bypassing the client) | locked, if the executor runs before `lock_deadline` |
| Executor runs after `lock_deadline` with a parked payment | returned in full, `expired` |
| A payment parked after the booking expired or closed | returned, `late_payment_returned` |
| `PaymentAuthorised` not yet visible after `payment_deadline` | **PaymentReconciling**: dates held, no actions, until `lock_deadline` |
| Nothing parked, `lock_deadline` passed | Expired, dates released |

The executor's pass already runs every open agreement each time (finding A13 aside), so an
in-flight payment is reconciled whenever the executor is up before `lock_deadline`. If the executor
is down through the whole grace, the payment is returned when it comes back. This is the existing
executor-trust limitation.

## 3. Host-side service fee

For v2 terms (`terms_version = 2`):

| | v1 (Alpha 1.3, preserved) | v2 |
|---|---|---|
| Guest pays (`total`) | accommodation + deposit + fee | **accommodation + deposit** |
| Host receives on settlement | accommodation | **accommodation − fee** (`host_payout`) |
| Fee receiver | fee | fee |
| Guest gets back on settlement | deposit (at settlement) | deposit (after inspection, §6) |

- `accommodation` is the discounted nights plus cleaning fee, as in `hh-pricing-v2`.
- The fee is the escrow service's flat `service_fee`; validation requires
  `accommodation > service_fee` so `host_payout` is positive.
- On a payout the host earns less than the full accommodation (late cancellation, dispute award),
  the fee is `min(service_fee, host gross)`. It is never charged on a full refund.
- All arithmetic is integer micro-units; the Rhai script uses only `add_fuel`/`sub_fuel` and
  comparisons.
- v1 terms keep their meaning forever: the v1 template is byte-identical, `escrowTerms` builds a v1
  agreement exactly as before, and the v1 readers in `escrow.ts` are unchanged.

Every payout, per outcome, with `F` = service fee, `A` = accommodation, `D` = deposit,
`L` = the policy's late share of the discounted nights:

| Outcome | Host | Fee receiver | Guest |
|---|---|---|---|
| `locked` | — | — | excess over `A + D` returned |
| `expired`, `cancelled_before_confirmation`, `late_payment_returned` | 0 | 0 | everything parked |
| `host_cancelled_full_refund` | 0 | 0 | `A + D` |
| `guest_cancelled_full_refund` (by `cancel_deadline`) | 0 | 0 | `A + D` |
| `guest_cancelled_late` (after `cancel_deadline`, before `check_in_at`) | `L − min(F, L)` | `min(F, L)` | `A + D − L` |
| `accommodation_settled` (checkout) | `A − F` | `F` | 0 (deposit stays locked) |
| `deposit_released` (host releases, or inspection ends unclaimed) | 0 | 0 | `D` |
| `deposit_claim_settled` (guest accepts, or does not answer in 72 h) | claim `C` | 0 | `D − C` |
| `deposit_dispute_resolved` (executor award `W ≤ C`) | `W` | 0 | `D − W` |
| `dispute_resolved` (stay dispute; award `W ≤ A + D`) | `W − min(F, W)` | `min(F, W)` | `A + D − W` |

Conservation holds in every row: what is paid plus what stays locked equals what was parked plus
what was locked before. `unyt/test/unit/financial-conservation-v2.test.ts` checks every row in
GBP, EUR and USD with the fixture amounts.

## 4. Listing booking policy and escrow disclosure

A new host-authored entry, `BookingPolicy`, one per listing (updates are new revisions, linked
from the listing):

| Field | Meaning |
|---|---|
| `time_zone`, `check_in_minutes`, `check_out_minutes` | the arrival and departure instants (§2.1) |
| `payment` | `Escrow` (paid through the Unyt escrow) or `NoEscrow` (arranged directly, HoloHomes moves no money) |
| `security_deposit` | exact amount in the listing's currency, `"0"` for none |
| `cancellation_policy` | `Flexible` / `Moderate` / `Strict` (the `ESCROW_POLICIES` table) |
| `acceptance` | `Manual`, `Automatic` or `Conditional` (§8) |
| `conditions` | notice period, min/max nights, max guests (used by `Conditional`) |
| `escrow_service` | the escrow service automatic acceptance uses |
| `inspection_hours` | 24 (fixed in v2) |

**Disclosure.** `quote_booking_v2` returns the policy with the price, so the guest sees escrow,
deposit, cancellation policy, payment window rules and arrival time before requesting. The request
**names the policy revision** it was made under and the **most the guest agrees to pay**
(`max_guest_total`).

**No silent changes.** Validation of v2 `PaymentTerms` checks the terms against the policy revision
the guest's request names:
- escrow terms need a policy with `payment = Escrow`;
- `deposit` must equal that revision's `security_deposit`;
- `policy` must be that revision's cancellation policy;
- `total` must not exceed the guest's `max_guest_total`.

If the host changed the policy since, the old revision still binds this request. To change a
material term for a request (more deposit, escrow where none was disclosed, a stricter policy, a
higher price), the host sends a proposal in the booking's encrypted conversation and the guest signs
a `TermsReconfirmation` naming the new revision and the new maximum total. Terms may then cite it.
Without the guest's signature, validation refuses.

**Optional escrow.** Audit A6 found one existing optional arrangement: accepting without escrow and
adding terms later (`set_payment_terms`). It cannot be enforced safely (a reader cannot tell "no
terms" from "terms not seen yet"), so for v2 requests `set_payment_terms` is refused; a `NoEscrow`
listing is accepted with `respond_to_booking`, and an `Escrow` listing only with escrow. "Guest
chooses" is **not supported** in v2.

## 5. Check-in and checkout

For v2 terms, enforced by validation of `BookingEvent` (author-attested action time):

| Event | Rule |
|---|---|
| `CheckedIn` | guest or host; from `check_in_at − 12 h` until `check_out_at` |
| `CheckedOutV2 { checked_in }` | guest or host; names a valid `CheckedIn` of the same booking; at or after it. The legacy `CheckedOut` is refused for v2 terms |
| `DepositReleased`, `DepositClaimed { amount, category }` | host only; after checkout, before `inspection_ends`; claim `0 < amount ≤ deposit` |
| `DepositClaimAccepted` | guest only, after a claim |

The coordinator additionally requires the lifecycle to be Confirmed or CheckedIn (escrow locked, or
an AcceptedNoEscrow booking). The escrow script applies the same rules to the money: a checkout
signal only settles once `now ≥ check_in_at`; a guest cancel signal only counts before
`check_in_at`.

**Early checkout** (leaving before `check_out_at`) is a checkout like any other: the accommodation
settles in full (the policy does not refund unused nights), and inspection starts at once.
**Cancellation** stays available until `check_in_at`.

**Deterministic tests without weakening rules.** The stay-date rules are pure functions with `now`
injected (`booking_rules::tests`, Rhai fixtures run through Unyt's own `rave_engine` in
`unyt/rhai-harness`). The Sweettests and live tests use real time with bookings whose
`check_in_at` is minutes ahead, which the policy's time zone and check-in time make possible
without any test switch. No DNA property, flag or clock override exists.

## 6. Security deposit inspection

**Supported by the pinned Unyt** (A13): one run pays the host and fee receiver and keeps exactly
the deposit locked. A later run releases it. All timing is the executor-attested
`executed_timestamp`, as for every existing deadline.

```
locked ──checkout──► inspection ──host release / inspection_ends passes──► closed (deposit_released)
                        │
                        └─host claim C ≤ D, before inspection_ends──► deposit_claimed
                                 │  guest accepts / 72 h silence ──► closed (deposit_claim_settled)
                                 └─ guest disputes ──► deposit_disputed ──executor award W ≤ C──► closed
```

- `inspection_ends = check_out_at + 24 h` (fixed in the terms; an early checkout gets a longer
  inspection, never a shorter one). `claim_response_until = inspection_ends + 72 h`.
- The undisputed accommodation is settled at checkout, before and separately from the deposit.
- **Host inactivity cannot retain the deposit:** the first executor pass after `inspection_ends`
  with no claim returns it. That needs no host action.
- **Guest inactivity** after a claim: after `claim_response_until`, the claim settles as made. The
  claim is bounded by the deposit and the guest is notified (§9) with 72 h to dispute.
- **Disputes** of a claim go to the executor (the HoloHomes test arbitrator), who can award
  0 to `C` only. The script refuses anything else.
- **What is not possible** on the pinned Unyt: release without the executor (participants cannot
  run a lock-holding agreement); a second executor; a participant-enforced time-out. If the
  executor is down, the deposit waits for it. That is the existing trust limitation (§13). The
  smallest upstream change that would remove it is a template-declared, validation-checked
  `release_after` on a lock that lets the named beneficiary run one release path.

## 7. Discounts and private offers

**Offer terms** (`OfferTerms`): `Percent(1–90)` or `Fixed(amount)`; listings; stay window; minimum
nights; expiry; maximum redemptions.

- **Public promotions** are published `Promotion` entries (host-authored).
- **Private offers** are never published until redeemed. The host's coordinator signs
  `OfferTerms` naming the recipient agent with the host's agent key and sends it through the
  booking's (or a new) encrypted conversation as a `SpecialOffer` message. There is no code: the
  offer is bound to the guest's **agent key** (the identity Holochain verifies on every action).
  Only that agent can redeem it, because validation requires `recipient == request author` and
  checks the host's signature.
- **Validation at request** (integrity, `BookingRequest`): the offer is for this listing, signed by
  its host, not expired at the request's action time, within its stay window and minimum nights.
- **Quoting and acceptance:** `price_stay_v2` applies the automatic `hh-pricing-v2` discount, then
  the offer, on the discounted accommodation: percent rounded half-up to the cent, fixed capped so
  the accommodation stays above the fee. Never on cleaning, deposit or fee. **Stacking rule: at
  most one automatic discount and one offer.** The offer and its amount are in the signed quote
  tag.
- **Redemption** is counted at acceptance from the **host's own chain** (every escrow acceptance is
  a host action, and source-chain writes are serialised). Concurrent acceptances race on the chain
  head and the loser re-checks. A modified host coordinator could over-redeem its own offer, which
  costs only that host.
- **Signed accepted prices are preserved:** an offer that expires after acceptance changes nothing.
  `verify_booking_quote` recomputes with the offer as of the request.

## 8. Automatic acceptance

| Mode | Behaviour |
|---|---|
| `Manual` | as before |
| `Automatic` | any request that the calendar, the policy's max guests and the deadline rule allow |
| `Conditional` | also needs notice ≥ `min_notice_minutes`, nights in `[min_nights, max_nights]`, guests ≤ `max_guests`. Otherwise the request waits for the host |

**Online host-authorised acceptance.** The host authorises it by publishing the policy, and the
host's own conductor does the accepting:
1. `request_booking_v2` writes the request, then asks the host's conductor through
   `auto_accept_request` (unrestricted grant, checks everything itself and is idempotent).
2. The host's client also calls `process_host_duties` on every poll, which handles any pending
   request the call missed.
3. The acceptance is written with the same `respond`/`create_terms` path as a manual one: the
   overlap check on the host's chain, the deadline rule, the redemption count. Double booking is
   prevented by the host's chain serialising acceptances.

**Offline (honest limitations).** Nobody can accept on behalf of an offline host: only the host's
key can sign the `Accepted` response, and Holochain has no delegated signing. A request made while
the host is offline stays Requested until the host's conductor runs again; the deadline is computed
from that moment, and a request that has become too close to arrival is left for the host to decline.
The guest sees "Automatic acceptance: the host's device is offline".

## 9. One lifecycle projection

`get_booking_projection(request_hash)` returns the single authoritative view the frontend reads:
the lifecycle (status, payment status, deadlines and actions for the viewer), the money
breakdown (`MoneyBreakdownV2`), the policy disclosure, the cancellation quote, the inspection
state, the arrival eligibility with its release time, and a `digest`: a hash of everything
above, so an adapter can poll and react only to changes. The new statuses: `PaymentReconciling`,
`InspectionPending`, `DepositClaimed`, `DepositDisputed`. Each state, action, monetary field,
error and transition is listed in the frontend contract.

Arrival information: when the lifecycle becomes Confirmed (lock recorded), the guest's client calls
`request_arrival_info` on the host, as before; `process_host_duties` also delivers every due
release. The release time is still `check_in − release_hours`; the projection shows it.

## 10. Frontend contract

`ui/src/contracts/bookingAgreementsV2.ts`: the types, every status with its actions, every error
code, the transition table. `ui/src/contracts/fixtures/*.json`: one projection per status, for each
viewer, in GBP, EUR and USD, generated from the same Rust structs (a unit test round-trips them).

## 11. DNA and migration

- New experimental DNA `experimental-booking-agreements-v2-1`. Alpha 1.3's DNAs are not touched.
- A separate network. Records of Alpha 1.3 (listings, requests, terms, events) stay on the Alpha
  1.3 network and keep their meaning there: Alpha 1.3's coordinator and the v1 escrow template are
  unchanged.
- **Open escrows are not migrated.** A lock belongs to one Unyt agreement and one executor; close
  each Alpha 1.3 booking (settle, cancel or expire) on the Alpha 1.3 network before its
  participants move.
- Hosts re-publish listings on the v2 network and add a booking policy. Listings without a policy
  can still be booked, without escrow, the way Alpha 1.3 books without escrow.
- `PaymentTerms` keeps a `terms_version`; readers in this repository handle 1 and 2. Validation on
  the v2 DNA accepts only new terms at version 2.

## 12. Tests

See the report for the run log. Layers: Rust unit (rules, deadlines, fee, offers, lifecycle),
Rhai harness (the v2 template under Unyt's own `rave_engine`, with injected time), TypeScript unit
(escrow v2 terms, conservation in all three currencies), Sweettest (`tests/agreements_v2.rs`), and
the Unyt live suite 20 (v2 agreement on a real Unyt network).

## 13. Known limitations

- The executor is trusted for timing (`executed_timestamp`), for arbitration awards (bounded by the
  script) and for liveness. If it is down, deadlines and releases wait for it.
- Private-offer redemption limits and one-review-per-booking are coordinator-enforced.
- The host's `Accepted` timestamp is host-attested; a host that backdates it shortens the guest's
  window (bounded by the chain's monotonic time).
- Automatic acceptance needs the host's conductor online.
