# Pricing in HoloHomes (Alpha 1)

HoloHomes shows two kinds of price. They are computed differently on purpose, and the app labels
which one the guest is looking at.

| | Escrow price | Listing estimate |
|---|---|---|
| What it is | What the guest authorises when a host accepts with escrow | A guide to a stay's cost for any listing |
| Computed by | The coordinator (`quote_booking_payment`; the same `quote_amounts` writes the signed terms) | The UI (`calculateDetailedStayPricing`) |
| Includes | Nightly price × nights, a refundable deposit (nightly × the service's deposit nights), the escrow service's fee | Per-day rates (weekend multiplier, custom day prices), the best of weekly, monthly or special-offer discount, cleaning fee, a 2% network fee |
| Where it is shown | Listing page, once dates are chosen and an escrow service exists for the listing's currency (devnet only); the payment step (signed terms) | Search results, listing cards, comparison, listing page, trips |
| Authoritative for payment | Yes: the signed `PaymentTerms` | No, never |

In Alpha 1 escrow charges the nightly price only. A listing's cleaning fee, weekend rates and
discounts are not part of the escrow price; the listing page says so beside the escrow price.
Whether escrow should apply them is an open product decision (see
[KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md#pricing)). Changing it would change the terms hosts sign
from then on, not existing ones.

## The contract

All money is integer micro-units (6 decimals, the HHT unit precision), as decimal strings at
every boundary. Shared code: `unyt/lib/amounts.ts` (parse, format, add, subtract) and
`unyt/lib/pricing.ts` (the rules below). The coordinator uses `parse_amount`/`format_amount`
(integrity) and `quote_amounts` (payment.rs).

1. **Listed prices are read once.** A listing's prices are `f64` in the integrity schema. They
   become micro-units with one rule on both sides: `round(price × 10⁶)` (`nightly_micros` in
   Rust, `priceMicros` in TypeScript). Listed prices (nightly, custom day prices, cleaning fee) are
   never rounded further.
2. **Nights** are whole days from check-in to check-out, rounded down, and at least one.
   Check-in and check-out are UTC midnights, so daylight-saving changes never alter the count.
   Same-day, reversed and part-day ranges are not stays: the coordinator refuses to quote them, and
   the listing page shows a sample estimate (labelled as such) instead of a dated one.
3. **Escrow amounts** are integer products: accommodation = nightly × nights, deposit = nightly ×
   deposit nights, total = accommodation + deposit + service fee. Nothing is rounded.
4. **Estimate adjustments** (weekend multiplier, percentage discounts, the 2% fee, the 17%
   comparison figure) are computed at full precision and rounded once, half-up, to the cent (the
   minor unit of GBP, EUR and USD).
5. **Totals are their parts.** Every displayed total is the exact sum of its displayed parts, and
   amounts in the listing's own currency are displayed exactly (up to 6 decimals).
6. **Conversions are display-only.** Amounts shown in another currency or in HoloFuel are
   indicative conversions (whole units, marked "est." where the rate is indicative). The HoloFuel
   reference price on accepted escrow bookings is DEMO pricing (HOT as a stand-in for HoloFuel).
   Nothing is paid in a converted currency: escrow pays in the listing currency's HHT unit
   (HHT-GBP, HHT-EUR or HHT-USD, test credits with no monetary value).

## Quotes, changes and payment

- The listing page fetches the escrow price again whenever the dates or the guest count change,
  and discards any answer for an earlier selection.
- When the guest sends a request, the escrow price on screen is remembered for that request and
  identity (`ui/src/lib/quoteMemory.ts`).
- At the payment step the guest sees the signed terms' breakdown. If it differs from the price
  they saw when requesting (a different fee or nightly price by the time the host accepted), the
  differences are listed, and the payment confirmation repeats them, before anything is paid.
- The signed terms are never recalculated by a client. Payment authorises exactly `terms.total`
  in `terms.currency`.

## Tests

`unyt/test/fixtures/pricing-scenarios.json` holds escrow quotes (one night to a year, cents and
micro-units, a large valid amount, daylight-saving and leap-day boundaries, invalid ranges) and
listing estimates (fees, weekend rates, custom prices, fractional and competing discounts, special
offers) in GBP, EUR and USD. It is checked by:

- Rust: `payment::pricing_fixture_tests` (the coordinator's `quote_amounts`);
- Unyt client: `test/unit/pricing.test.ts` (the TypeScript twin, rounding helpers, and every
  scenario in `financial-scenarios.json`);
- UI: `src/lib/pricingContract.test.ts` (estimates, totals equal their parts, and the estimate's
  stay subtotal equals the escrow accommodation for listings without extra rules) and
  `src/lib/quoteMemory.test.ts`.

Live suite `10` (JOURNEY 1) checks that the quote a guest sees equals the terms the host signs and
the amount paid, on real conductors.
