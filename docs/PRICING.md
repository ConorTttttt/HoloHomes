# Pricing in HoloHomes (Alpha 1)

Escrow bookings are priced by one set of rules, **`hh-pricing-v2`**, implemented twice and pinned to
the same numbers: the coordinator's `price_stay` (`dnas/rentals/zomes/coordinator/rentals/src/pricing.rs`)
and its TypeScript twin `priceStay` (`unyt/lib/pricing.ts`). What a guest is quoted, what the host
signs, what the Unyt agreement locks and what settlement pays are the same itemised amounts.

| | Escrow price (authoritative) | Listing estimate |
|---|---|---|
| What it is | What the guest authorises when a host accepts with escrow | A guide to a stay's cost for any listing |
| Computed by | The coordinator: `quote_booking_payment`, and the same `price_stay` when the host signs the terms (`accept_booking_with_escrow`) | The UI (`calculateDetailedStayPricing`), using `priceStay` for the stay lines |
| Includes | Nights at their rates, the one best discount, the cleaning fee, the refundable deposit, the escrow service fee | The same stay lines, plus an illustrative 2% HoloHomes network fee that nobody pays in Alpha 1 |
| Authoritative for payment | Yes: the signed `PaymentTerms`, with the itemised quote recorded beside them | No, never |

## The rules (`hh-pricing-v2`)

All money is integer **micro-units** (6 decimals, the HHT unit precision), carried as decimal strings
across every boundary. No floating point is used for any amount that is paid.

1. **Listed prices are read once.** A listing's prices are `f64` in the integrity schema. Each becomes
   micro-units with one rule on both sides, `round(price × 10⁶)`, and is never rounded again. Prices
   above 10⁹ units are refused (exact in i128 and in a JavaScript number).
2. **Nights** are whole days from check-in to check-out, rounded down: at least one, at most 3660.
   Night *i* is the calendar date `check_in + i days`. HoloHomes dates are UTC midnights that name
   the property's calendar date, so no time zone or daylight-saving rule is applied; a stay across a
   clock change has the same nights as any other.
3. **A night's rate** is the listing's custom price for that date if it has one; otherwise, on a
   **Friday or Saturday night**, the weekend rate (nightly × `weekend_multiplier`, multiplier between
   0.5 and 5, rounded half-up to the cent once); otherwise the nightly price.
4. **One discount at most.** Monthly from 28 nights, weekly from 7 nights, each a whole percentage of
   the accommodation subtotal (rounded half-up to the cent). A promotion (the listing's special offer)
   applies its percentage to each night inside its dates, rounded per night. The **largest** amount
   applies; on a tie: monthly, then weekly, then the promotion. Discounts are never stacked and never
   apply to the cleaning fee, deposit or service fee.
5. **Cleaning fee:** charged once per booking; it is the host's.
6. **Deposit:** the nightly price × the escrow service's deposit nights (1 on the test network);
   refundable.
7. **Service fee:** the escrow service's flat fee per booking (5 units on the test network); it goes
   to the service's fee receiver.

The breakdown (`PriceBreakdown`) carries: nights, standard/weekend/custom nights and amounts, base and
weekend rates, accommodation subtotal, the applied discount (kind, percent, eligible nights, amount),
discounted accommodation, cleaning fee, **host accommodation** (discounted accommodation + cleaning
fee), deposit, service fee, **total**, the fee receiver's payout and the host's late-cancellation
payout. Every total is the exact sum of its parts.

### Worked example (live suite 13, HHT-EUR)

A 4-night stay from a Wednesday at a listing with nightly 89.99, weekend multiplier 1.25 and cleaning
fee 30.50, through the EUR escrow service (deposit 1 night, fee 5):

| Line | Amount |
|---|---|
| 2 standard nights × 89.99 | 179.98 |
| 2 weekend nights × 112.49 (89.99 × 1.25 = 112.4875, half-up to the cent) | 224.98 |
| Accommodation subtotal | 404.96 |
| Discount | none (4 nights) |
| Cleaning fee | 30.50 |
| Host accommodation (`PaymentTerms.accommodation`) | 435.46 |
| Refundable deposit | 89.99 |
| Escrow service fee | 5.00 |
| **Total authorised and locked** | **530.45** |

Settlement paid the host 435.46, returned 89.99 to the guest and paid the fee receiver 5, on three
separate conductors.

## Cancellation and refund policy matrix

The escrow script (`unyt/templates/holohomes_booking_escrow/execution_code.rhai`) decides every
payout; the coordinator's estimate (`escrow_cancellation_estimate`) and the UI show the same numbers.
Policies: Flexible (`flexible_v1`: free until 1 day before check-in, 50% late), Moderate
(`moderate_v1`: 5 days, 50%), Strict (`strict_v1`: 7 days, 100%).

| Outcome | Host | Fee receiver | Guest | Notes |
|---|---|---|---|---|
| Guest cancels before paying | — | — | — | Nothing was paid; dates released. |
| Unpaid acceptance expires (payment deadline: 2 days after acceptance or check-in, whichever is first) | — | — | — | Dates released; payment refused after the deadline. |
| Guest cancels after paying, before the policy deadline | 0 | 0 | everything (accommodation, cleaning, deposit, fee) | `guest_cancelled_full_refund` |
| Guest cancels after the policy deadline | policy share × **discounted nights** | service fee | the rest: cleaning fee, deposit and the unpaid share | `guest_cancelled_late`; the cleaning fee is always refunded when a stay is cancelled before it begins |
| Host cancels after payment | 0 | 0 | everything, service fee included | `host_cancelled_full_refund` |
| Completed stay (checkout) | host accommodation (discounted nights + cleaning) | service fee | deposit | `settled` |
| Dispute resolved | the award, 0 to host accommodation + deposit | service fee | the rest of host accommodation + deposit | `dispute_resolved`; the executor sets the award within the script's bounds |
| Late or duplicate payment | — | — | returned at once | `late_payment_returned` |

Compensation never exceeds the agreed entitlement: the script pays out exactly the locked amount in
every branch, and Unyt's validation enforces conservation on every peer. Deposits are handled
independently of the stay: returned on settlement and on every cancellation, and bounded in disputes.

## Immutable booking terms

- The host signs `PaymentTerms` (amounts, currency, unit, executor, fee receiver, deadlines) in the
  same commit as the acceptance. They are immutable entries.
- The itemised quote and the **listing revision** it was priced from travel in the tag of the host's
  link from the request to the terms (`hh.quote.v2:`), written in the same commit. The integrity zome,
  and so the DNA hash, is unchanged.
- Any client can recompute the quote from that revision (`verify_booking_quote`). A reader classifies
  each booking's terms as `Itemised` (quote agrees with the terms), `Legacy` (written before
  `hh-pricing-v2`: nightly price only), `Unknown` (quote not synchronised yet) or `Inconsistent`.
- `authorisePayment` re-reads the booking and refuses to pay if the signed terms are not the ones the
  guest reviewed, if the quote has not synchronised (`Unknown`) or contradicts the terms, or if it does
  not match its listing revision. A stale screen never authorises other terms.
- If the signed terms differ from the price shown when the guest requested (in total or in any
  itemised line), Pay stays unavailable until the guest ticks "I accept the new price".
- A listing price change after acceptance changes new quotes only. Live suite 12 (one conductor) and
  suite 13 (independent conductors) check that the accepted terms, the agreed quote and its listing
  revision are unchanged afterwards, and that payment succeeds for the original amount.

## Agreement versions

`hh-pricing-v2` agreements name their pricing version and cleaning fee, and pay the quote's
late-cancellation payout (the policy share of the discounted nights). Legacy terms build exactly the
agreement they always did, so agreements created before `hh-pricing-v2` still verify and are never
reinterpreted. Unknown or inconsistent pricing builds no agreement at all. The signed
`late_cancel_host_amount` (integrity, unchanged) is `accommodation × policy share`, which includes the
cleaning fee; for itemised terms the agreement pays the smaller quote figure, and clients check it
never exceeds the signed amount.

## Conversions are display-only

Amounts in another currency or in HoloFuel are indicative conversions at fixed demo rates. The
HoloFuel reference price on accepted escrow bookings is demo pricing (HOT as a stand-in). Escrow pays in
the listing currency's own HHT unit: HHT-GBP, HHT-EUR or HHT-USD, test credits with no monetary
value. There is no conversion between units in escrow.

## Shared fixtures and tests

`unyt/test/fixtures/pricing-scenarios.json` holds escrow quotes, listing estimates and 30 itemised
`stay_quotes`. The itemised cases cover weekday, weekend-only and mixed stays, one cleaning fee
across many nights, the 7- and 28-night boundaries, promotions, competing discounts, fractional
rounding, large values, daylight-saving dates and GBP/EUR/USD. Their expected values come from an
independent Python `Decimal` oracle (`stay_quotes_oracle.py`). They are checked by:

- Rust: `pricing_fixture_tests` (the coordinator's `price_stay` and `quote_amounts`);
- Unyt client: `test/unit/stay-pricing.test.ts`, `pricing.test.ts`, `pricing-terms.test.ts`;
- UI: `src/lib/pricingContract.test.ts`, `src/lib/quoteMemory.test.ts`;
- Sweettest `tests/pricing.rs`: price changes before and after acceptance on real conductors;
- live suite 12: itemised settlement, late and host cancellation, dispute bounds, a stale payment
  refused, USD and EUR;
- live suite 13: the worked example above across three independent conductors, priced identically
  by Rust and TypeScript.

## Limitations

- `Listing` prices are `f64` in the integrity schema (read once into micro-units). Changing the type
  needs a new DNA hash.
- No taxes, market pricing or currency exchange. The listing estimate's 2% network fee is
  illustrative only.
- Whether the guest accepted a changed price is enforced by the client (Pay is disabled until they
  tick the box), not by validation.
