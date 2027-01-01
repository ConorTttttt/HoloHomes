//! The canonical accommodation price of a stay (`hh-pricing-v2`), in exact integer micro-units.
//!
//! One function, [`price_stay`], prices a stay from a listing's stored pricing fields. The
//! coordinator uses it for the quote a guest sees (`quote_booking_payment`) and for the terms the
//! host signs (`accept_booking_with_escrow`). `unyt/lib/pricing.ts` `priceStay` is its TypeScript
//! twin. Both are checked against `unyt/test/fixtures/pricing-scenarios.json` (`stay_quotes`).
//!
//! Rules (docs/PRICING.md):
//! - Nights are whole days from check-in, rounded down, at least one, at most [`MAX_STAY_NIGHTS`].
//! - Night `i` is the calendar date `check_in + i days` as stored: HomesDemo dates are UTC
//!   midnights that name the property's calendar date, so no time zone (or daylight-saving rule)
//!   is applied to them.
//! - A night's rate: the listing's custom price for that date if it has one; otherwise, on a
//!   Friday or Saturday night, the weekend rate (nightly × `weekend_multiplier`, rounded half-up to
//!   the cent) when it differs from the nightly price; otherwise the nightly price.
//! - Length-of-stay discounts: monthly from 28 nights, weekly from 7, each a percentage of the
//!   accommodation subtotal rounded half-up to the cent. A promotional discount (the listing's
//!   special offer) applies its percentage to each night inside its dates, rounded per night.
//!   Exactly one discount applies: the largest amount; on a tie monthly, then weekly, then the
//!   promotion. Discounts never apply to the cleaning fee, deposit or service fee.
//! - The cleaning fee is charged once per booking and is the host's.
//! - The deposit is the nightly price × the escrow service's deposit nights; the service fee is the
//!   escrow service's flat fee. Both are unchanged from the original escrow quote.
//!
//! What the signed `PaymentTerms` carry: `accommodation` = discounted accommodation + cleaning fee
//! (the host's entitlement on settlement), `deposit`, `service_fee`, `total`. The integrity zome
//! is unchanged, so its `late_cancel_host_amount` stays `accommodation × policy share`; the
//! agreement pays the host the policy share of the discounted nights only
//! ([`PriceBreakdown::late_cancel_host_payout`]), so a cleaning fee is always refunded when a stay
//! is cancelled before it begins.

use std::collections::BTreeMap;

use hdk::prelude::*;
use rentals_integrity::*;

/// The version of these rules, recorded with every itemised quote and agreement.
pub const PRICING_VERSION: &str = "hh-pricing-v2";
/// The link tag prefix of an itemised quote on `BookingRequestToPaymentTerms`.
pub const QUOTE_TAG_PREFIX: &[u8] = b"hh.quote.v2:";
/// The longest stay that can be quoted (ten years).
pub const MAX_STAY_NIGHTS: u32 = 3660;
/// The largest listed price (nightly, custom, cleaning) the canonical quote accepts, in units.
/// 10⁹ units is 10¹⁵ micro-units, exact in a JavaScript number as well as in i128.
pub const MAX_LISTED_PRICE: f64 = 1_000_000_000.0;
pub const MICROS: i128 = 1_000_000;
/// A cent (0.01) in micro-units: the minor unit of GBP, EUR and USD.
pub const CENT: i128 = 10_000;
pub const WEEKLY_MIN_NIGHTS: u32 = 7;
pub const MONTHLY_MIN_NIGHTS: u32 = 28;

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiscountKind {
    Weekly,
    Monthly,
    Promotion,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct AppliedDiscount {
    pub kind: DiscountKind,
    pub percent: u8,
    /// Nights the discount was computed on (every night, or the promotion's nights).
    pub eligible_nights: u32,
    pub amount: String,
}

/// The itemised price of one stay. Amounts are exact decimal strings in the escrow currency.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct PriceBreakdown {
    pub pricing_version: String,
    pub nights: u32,
    pub standard_nights: u32,
    pub weekend_nights: u32,
    pub custom_nights: u32,
    /// The listing's nightly price.
    pub base_rate: String,
    /// The weekend rate; equal to `base_rate` when the listing has no weekend pricing.
    pub weekend_rate: String,
    pub standard_amount: String,
    pub weekend_amount: String,
    pub custom_amount: String,
    pub accommodation_subtotal: String,
    pub discount: Option<AppliedDiscount>,
    pub discounted_accommodation: String,
    pub cleaning_fee: String,
    /// discounted accommodation + cleaning fee: `PaymentTerms.accommodation`, the host's payout
    /// on settlement.
    pub host_accommodation: String,
    pub deposit: String,
    pub service_fee: String,
    pub total: String,
    /// What the fee receiver gets when the stay settles.
    pub fee_receiver_payout: String,
    /// What the host gets if the guest cancels after the free-cancellation deadline: the policy's
    /// share of the discounted accommodation, never of the cleaning fee.
    pub late_cancel_host_payout: String,
}

/// The pricing fields of a listing, as stored.
pub struct PriceRules<'a> {
    pub nightly_price: f64,
    pub weekend_multiplier: Option<f64>,
    pub custom_day_prices: &'a BTreeMap<String, f64>,
    pub cleaning_fee: f64,
    pub discounts: Option<&'a ListingDiscounts>,
}

impl<'a> PriceRules<'a> {
    pub fn of(listing: &'a Listing) -> Self {
        Self {
            nightly_price: listing.nightly_price,
            weekend_multiplier: listing.weekend_multiplier,
            custom_day_prices: &listing.custom_day_prices,
            cleaning_fee: listing.cleaning_fee,
            discounts: listing.discounts.as_ref(),
        }
    }
}

/// The amounts as integers, for callers that do arithmetic on them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StayAmounts {
    pub nights: u32,
    pub base_rate: i128,
    pub discounted_accommodation: i128,
    pub cleaning_fee: i128,
    pub host_accommodation: i128,
    pub deposit: i128,
    pub fee: i128,
    pub total: i128,
}

/// A listed price as micro-units: `round(price × 10⁶)`, read once. `None` for a missing, zero or
/// negative price; an error for one beyond [`MAX_LISTED_PRICE`].
pub fn listed_micros(price: f64, what: &str) -> Result<Option<i128>, String> {
    if !price.is_finite() || price <= 0.0 {
        return Ok(None);
    }
    if price > MAX_LISTED_PRICE {
        return Err(format!("The {what} is larger than the supported maximum"));
    }
    Ok(Some((price * 1_000_000.0).round() as i128))
}

/// `x` rounded half-up to a multiple of `step` (x ≥ 0).
fn round_half_up(x: i128, step: i128) -> i128 {
    (x + step / 2) / step * step
}

/// `percent` % of `micros`, rounded half-up to the cent.
pub fn percent_of(micros: i128, percent: u8) -> Result<i128, String> {
    let scaled = micros
        .checked_mul(percent as i128)
        .ok_or("This stay's price is too large")?;
    Ok(round_half_up(scaled, 100 * CENT) / 100)
}

/// The weekend rate: `base × multiplier`, the multiplier read to millionths, rounded half-up to the
/// cent once.
pub fn weekend_rate(base: i128, multiplier: Option<f64>) -> Result<i128, String> {
    let Some(m) = multiplier else { return Ok(base) };
    if !m.is_finite() || !(0.5..=5.0).contains(&m) {
        return Err("The weekend multiplier must be between 0.5 and 5".into());
    }
    let millionths = (m * 1_000_000.0).round() as i128;
    let scaled = base
        .checked_mul(millionths)
        .ok_or("This stay's price is too large")?;
    Ok(round_half_up(scaled, CENT * MICROS) / MICROS)
}

/// Days since 1970-01-01 → (year, month, day), proleptic Gregorian (H. Hinnant's algorithm).
pub fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    (y, m, d)
}

pub fn iso_date(days: i64) -> String {
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}")
}

/// Friday or Saturday night (1970-01-01, day 0, was a Thursday).
pub fn is_weekend_night(days: i64) -> bool {
    matches!((days + 4).rem_euclid(7), 5 | 6)
}

/// Whole nights of a stay, rounded down; refuses less than one night and more than the maximum.
pub fn stay_nights(check_in: Timestamp, check_out: Timestamp) -> Result<u32, String> {
    let stay = check_out.as_micros() - check_in.as_micros();
    if stay < MICROS_PER_DAY {
        return Err("A stay must be at least one night".into());
    }
    let nights = stay / MICROS_PER_DAY;
    if nights > MAX_STAY_NIGHTS as i64 {
        return Err(format!("A stay can be at most {MAX_STAY_NIGHTS} nights"));
    }
    Ok(nights as u32)
}

/// Prices a stay under `hh-pricing-v2`. Errors are readable reasons for the guest or host.
pub fn price_stay(
    rules: &PriceRules,
    check_in: Timestamp,
    check_out: Timestamp,
    deposit_nights: u32,
    service_fee: &str,
    late_cancel_host_bps: i128,
) -> Result<(PriceBreakdown, StayAmounts), String> {
    let nights = stay_nights(check_in, check_out)?;
    let base = listed_micros(rules.nightly_price, "nightly price")?
        .ok_or("This listing has no nightly price")?;
    let weekend = weekend_rate(base, rules.weekend_multiplier)?;
    let cleaning = listed_micros(rules.cleaning_fee, "cleaning fee")?.unwrap_or(0);
    let fee = parse_amount(service_fee)?;
    let first_day = check_in.as_micros().div_euclid(MICROS_PER_DAY);

    let offer = rules
        .discounts
        .and_then(|d| d.special_offer.as_ref())
        .filter(|o| o.percent > 0);
    let (mut standard_nights, mut weekend_nights, mut custom_nights) = (0u32, 0u32, 0u32);
    let (mut standard_amount, mut weekend_amount, mut custom_amount) = (0i128, 0i128, 0i128);
    let (mut promo_amount, mut promo_nights) = (0i128, 0u32);
    for i in 0..nights as i64 {
        let day = first_day + i;
        let date = iso_date(day);
        let custom = match rules.custom_day_prices.get(&date) {
            Some(p) => listed_micros(*p, "custom nightly price")?,
            None => None,
        };
        let rate = if let Some(c) = custom {
            custom_nights += 1;
            custom_amount += c;
            c
        } else if is_weekend_night(day) && weekend != base {
            weekend_nights += 1;
            weekend_amount += weekend;
            weekend
        } else {
            standard_nights += 1;
            standard_amount += base;
            base
        };
        if let Some(o) = offer {
            let from_ok = o.valid_from.as_deref().map_or(true, |f| date.as_str() >= f);
            let to_ok = o.valid_to.as_deref().map_or(true, |t| date.as_str() <= t);
            if from_ok && to_ok {
                promo_nights += 1;
                promo_amount += percent_of(rate, o.percent)?.min(rate);
            }
        }
    }
    let subtotal = standard_amount + weekend_amount + custom_amount;

    // The single most beneficial discount; ties go to monthly, then weekly, then the promotion.
    let mut candidates: Vec<AppliedDiscount> = Vec::new();
    let mut amounts: Vec<i128> = Vec::new();
    if let Some(d) = rules.discounts {
        if let Some(p) = d
            .monthly_percent
            .filter(|p| *p > 0 && nights >= MONTHLY_MIN_NIGHTS)
        {
            let amount = percent_of(subtotal, p)?;
            candidates.push(AppliedDiscount {
                kind: DiscountKind::Monthly,
                percent: p,
                eligible_nights: nights,
                amount: format_amount(amount),
            });
            amounts.push(amount);
        }
        if let Some(p) = d
            .weekly_percent
            .filter(|p| *p > 0 && nights >= WEEKLY_MIN_NIGHTS)
        {
            let amount = percent_of(subtotal, p)?;
            candidates.push(AppliedDiscount {
                kind: DiscountKind::Weekly,
                percent: p,
                eligible_nights: nights,
                amount: format_amount(amount),
            });
            amounts.push(amount);
        }
    }
    if let (Some(o), true) = (offer, promo_amount > 0) {
        candidates.push(AppliedDiscount {
            kind: DiscountKind::Promotion,
            percent: o.percent,
            eligible_nights: promo_nights,
            amount: format_amount(promo_amount),
        });
        amounts.push(promo_amount);
    }
    let mut best: Option<usize> = None;
    for (i, a) in amounts.iter().enumerate() {
        if *a > 0 && best.map_or(true, |b| *a > amounts[b]) {
            best = Some(i);
        }
    }
    let discount_amount = best.map_or(0, |b| amounts[b]).min(subtotal);
    let discount = best.map(|b| candidates[b].clone());
    let discounted = subtotal - discount_amount;
    if discounted <= 0 {
        return Err("This stay's discounted price must be positive".into());
    }

    let host_accommodation = discounted
        .checked_add(cleaning)
        .ok_or("This stay's price is too large")?;
    let deposit = base
        .checked_mul(deposit_nights as i128)
        .ok_or("This stay's deposit is too large")?;
    let total = host_accommodation
        .checked_add(deposit)
        .and_then(|t| t.checked_add(fee))
        .ok_or("This stay's price is too large")?;
    // Integer floor, as `derive_terms` computes the signed late-cancellation amount.
    let late = discounted * late_cancel_host_bps / 10_000;

    Ok((
        PriceBreakdown {
            pricing_version: PRICING_VERSION.into(),
            nights,
            standard_nights,
            weekend_nights,
            custom_nights,
            base_rate: format_amount(base),
            weekend_rate: format_amount(weekend),
            standard_amount: format_amount(standard_amount),
            weekend_amount: format_amount(weekend_amount),
            custom_amount: format_amount(custom_amount),
            accommodation_subtotal: format_amount(subtotal),
            discount,
            discounted_accommodation: format_amount(discounted),
            cleaning_fee: format_amount(cleaning),
            host_accommodation: format_amount(host_accommodation),
            deposit: format_amount(deposit),
            service_fee: format_amount(fee),
            total: format_amount(total),
            fee_receiver_payout: format_amount(fee),
            late_cancel_host_payout: format_amount(late),
        },
        StayAmounts {
            nights,
            base_rate: base,
            discounted_accommodation: discounted,
            cleaning_fee: cleaning,
            host_accommodation,
            deposit,
            fee,
            total,
        },
    ))
}

/// Why a listing's pricing could not be quoted exactly, if so: a listed price above
/// [`MAX_LISTED_PRICE`] (beyond it micro-units stop being exact in a JavaScript client and stays
/// could overflow). Checked by the coordinator when a host creates or updates a listing; everything
/// else (negative or non-finite prices, percentages over 90, invalid dates, a promotion ending
/// before it starts, the weekend multiplier's range, the currency) is refused by integrity
/// validation, unchanged. Existing listings are not affected.
pub fn listing_pricing_problem(listing: &Listing) -> Option<String> {
    let too_big = |p: f64| p.is_finite() && p > MAX_LISTED_PRICE;
    if too_big(listing.nightly_price) {
        return Some(format!(
            "The nightly price can be at most {MAX_LISTED_PRICE}"
        ));
    }
    if too_big(listing.cleaning_fee) {
        return Some(format!(
            "The cleaning fee can be at most {MAX_LISTED_PRICE}"
        ));
    }
    for (date, p) in &listing.custom_day_prices {
        if too_big(*p) {
            return Some(format!(
                "The price for {date} can be at most {MAX_LISTED_PRICE}"
            ));
        }
    }
    None
}

// ── The agreed quote, recorded with the signed terms ────────────────────────────────────────

/// The itemised quote a host's terms were written from, carried in the tag of the host's own
/// `BookingRequestToPaymentTerms` link (same commit as the terms, so it is as immutable as they
/// are). Link tags are not validated by the integrity zome, so the DNA hash is unchanged; clients
/// check it against the signed terms ([`agreed_quote_problems`]) and can recompute it from the
/// listing revision it names (`verify_booking_quote`).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, SerializedBytes)]
pub struct AgreedQuote {
    /// The listing's original create action.
    pub listing_hash: ActionHash,
    /// The listing revision (create or update action) the price was read from.
    pub listing_revision: ActionHash,
    pub breakdown: PriceBreakdown,
    /// v2 terms (booking agreements v2): the offer applied after the automatic discount, the
    /// policy revision the deposit came from, and the host-side fee split. `None` on v1 quotes.
    #[serde(default)]
    pub v2: Option<QuoteV2Part>,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
pub enum OfferKind {
    Promotion,
    Private,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct AppliedOffer {
    /// The promotion's hash, or the hex hash of a private offer's signed terms.
    pub offer_id: String,
    pub kind: OfferKind,
    pub title: String,
    pub discount: OfferDiscount,
    pub amount: String,
}

/// The v2 part of an agreed quote.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct QuoteV2Part {
    pub policy_revision: ActionHash,
    pub automatic_discount: String,
    pub offer: Option<AppliedOffer>,
    /// accommodation + deposit: what the guest pays.
    pub guest_total: String,
    /// accommodation − service fee: what the host receives on a completed stay.
    pub host_payout: String,
}

/// The offer to apply to a v2 quote.
pub struct OfferInput<'a> {
    pub terms: &'a OfferTerms,
    pub offer_id: String,
    pub kind: OfferKind,
}

/// The v2 price: `price_stay` for the nights, cleaning fee and the one automatic discount; then
/// the offer on the discounted accommodation (percent half-up to the cent, fixed capped so the
/// accommodation stays above the fee); the policy's deposit; the fee paid by the host.
/// Stacking: at most one automatic discount and one offer.
pub fn price_stay_v2(
    rules: &PriceRules,
    check_in: Timestamp,
    check_out: Timestamp,
    service_fee: &str,
    late_cancel_host_bps: i128,
    deposit: i128,
    policy_revision: &ActionHash,
    offer: Option<OfferInput>,
) -> Result<(PriceBreakdown, QuoteV2Part), String> {
    let (mut b, a) = price_stay(rules, check_in, check_out, 0, "0", late_cancel_host_bps)?;
    let fee = parse_amount(service_fee)?;
    let automatic = b
        .discount
        .as_ref()
        .map_or(Ok(0), |d| parse_amount(&d.amount))?;
    let applied = match offer {
        None => None,
        Some(o) => {
            let amount = match &o.terms.discount {
                OfferDiscount::Percent(p) => percent_of(a.discounted_accommodation, *p)?,
                OfferDiscount::Fixed(x) => parse_amount(x)?,
            };
            // Never below the fee the host pays from it.
            let room = a.discounted_accommodation + a.cleaning_fee - fee - 1;
            let amount = amount.min(a.discounted_accommodation).min(room.max(0));
            Some((amount, o))
        }
    };
    let offer_amount = applied.as_ref().map_or(0, |(x, _)| *x);
    let discounted = a.discounted_accommodation - offer_amount;
    let accommodation = discounted + a.cleaning_fee;
    if accommodation <= fee {
        return Err("This stay's accommodation does not cover the HomesDemo service fee".into());
    }
    let total = accommodation + deposit;
    let late = discounted * late_cancel_host_bps / 10_000;
    b.discounted_accommodation = format_amount(discounted);
    b.host_accommodation = format_amount(accommodation);
    b.deposit = format_amount(deposit);
    b.service_fee = format_amount(fee);
    b.total = format_amount(total);
    b.fee_receiver_payout = format_amount(fee);
    b.late_cancel_host_payout = format_amount(late);
    Ok((
        b,
        QuoteV2Part {
            policy_revision: policy_revision.clone(),
            automatic_discount: format_amount(automatic),
            offer: applied.map(|(amount, o)| AppliedOffer {
                offer_id: o.offer_id,
                kind: o.kind,
                title: o.terms.title.clone(),
                discount: o.terms.discount.clone(),
                amount: format_amount(amount),
            }),
            guest_total: format_amount(total),
            host_payout: format_amount(accommodation - fee),
        },
    ))
}

pub fn encode_quote_tag(quote: &AgreedQuote) -> ExternResult<LinkTag> {
    let bytes = SerializedBytes::try_from(quote.clone()).map_err(|e| wasm_error!(e))?;
    let mut tag = QUOTE_TAG_PREFIX.to_vec();
    tag.extend_from_slice(bytes.bytes());
    Ok(LinkTag::new(tag))
}

pub fn decode_quote_tag(tag: &[u8]) -> Option<AgreedQuote> {
    let body = tag.strip_prefix(QUOTE_TAG_PREFIX)?;
    AgreedQuote::try_from(SerializedBytes::from(UnsafeBytes::from(body.to_vec()))).ok()
}

/// How a booking's signed terms were priced, as far as this reader can see.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
pub enum PricingTerms {
    /// An itemised `hh-pricing-v2` quote accompanies the terms and agrees with them.
    Itemised,
    /// The terms link carries no quote: written before `hh-pricing-v2` (nightly price only).
    Legacy,
    /// The terms are visible but their link is not (yet), so the rules they follow are unknown.
    Unknown,
    /// A quote accompanies the terms but contradicts them. Never paid against.
    Inconsistent,
}

/// Everything in an agreed quote that contradicts the host's signed terms.
pub fn agreed_quote_problems(
    quote: &AgreedQuote,
    terms: &PaymentTerms,
    request: &BookingRequest,
) -> Vec<String> {
    let b = &quote.breakdown;
    let mut problems = Vec::new();
    if b.pricing_version != PRICING_VERSION {
        problems.push(format!("unknown pricing version {}", b.pricing_version));
    }
    if quote.listing_hash != request.listing_hash {
        problems.push("the quote is for another listing".into());
    }
    let eq = |a: &str, b: &str| {
        parse_amount(a).ok().is_some() && parse_amount(a).ok() == parse_amount(b).ok()
    };
    for (name, quoted, signed) in [
        ("accommodation", &b.host_accommodation, &terms.accommodation),
        ("deposit", &b.deposit, &terms.deposit),
        ("service fee", &b.service_fee, &terms.service_fee),
        ("total", &b.total, &terms.total),
    ] {
        if !eq(quoted, signed) {
            problems.push(format!(
                "quoted {name} {quoted} differs from the signed {signed}"
            ));
        }
    }
    let amt = |s: &str| parse_amount(s).unwrap_or(-1);
    let parts = amt(&b.standard_amount) + amt(&b.weekend_amount) + amt(&b.custom_amount);
    let discount = b.discount.as_ref().map_or(0, |d| amt(&d.amount))
        + quote
            .v2
            .as_ref()
            .and_then(|v| v.offer.as_ref())
            .map_or(0, |o| amt(&o.amount));
    match (&terms.v2, &quote.v2) {
        (Some(t2), Some(q2)) => {
            if t2.policy_revision != q2.policy_revision {
                problems.push("the quote's policy revision differs from the terms'".into());
            }
            if amt(&q2.guest_total) != amt(&terms.total)
                || amt(&q2.host_payout) != amt(&t2.host_payout)
            {
                problems.push(
                    "the quote's guest total or host payout differs from the signed terms".into(),
                );
            }
            if amt(&q2.guest_total) != amt(&b.host_accommodation) + amt(&b.deposit)
                || amt(&q2.host_payout) != amt(&b.host_accommodation) - amt(&b.service_fee)
            {
                problems.push("the v2 quote does not put the fee on the host".into());
            }
        }
        (None, None) => {}
        _ => problems.push("the quote and the terms follow different agreement versions".into()),
    }
    if parts != amt(&b.accommodation_subtotal)
        || amt(&b.accommodation_subtotal) - discount != amt(&b.discounted_accommodation)
        || amt(&b.discounted_accommodation) + amt(&b.cleaning_fee) != amt(&b.host_accommodation)
        || b.standard_nights + b.weekend_nights + b.custom_nights != b.nights
    {
        problems.push("the quote's parts do not add up".into());
    }
    match stay_nights(request.check_in, request.check_out) {
        Ok(n) if n == b.nights => {}
        _ => problems.push("the quote's nights differ from the booking's dates".into()),
    }
    if let Some(policy) = escrow_policy(&terms.policy) {
        let late = amt(&b.discounted_accommodation) * policy.late_cancel_host_bps / 10_000;
        if late != amt(&b.late_cancel_host_payout) {
            problems.push("the quote's late-cancellation payout does not follow the policy".into());
        }
        if amt(&b.late_cancel_host_payout) > amt(&terms.late_cancel_host_amount) {
            problems.push("the late-cancellation payout exceeds the signed amount".into());
        }
    }
    problems
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: i64 = MICROS_PER_DAY;
    // 2027-01-04 (a Monday) at UTC midnight.
    const MON: i64 = 1_799_020_800_000_000;

    fn rules(nightly: f64) -> (BTreeMap<String, f64>, f64) {
        (BTreeMap::new(), nightly)
    }

    #[test]
    fn calendar_dates_and_weekends() {
        assert_eq!(iso_date(0), "1970-01-01");
        assert_eq!(iso_date(MON / DAY), "2027-01-04");
        assert_eq!(iso_date(-1), "1969-12-31");
        assert_eq!(iso_date(19_782), "2024-02-29");
        assert!(!is_weekend_night(MON / DAY));
        assert!(is_weekend_night(MON / DAY + 4)); // Friday
        assert!(is_weekend_night(MON / DAY + 5)); // Saturday
        assert!(!is_weekend_night(MON / DAY + 6)); // Sunday
    }

    #[test]
    fn the_brief_example_prices_exactly() {
        // 3 standard nights × 100, 2 weekend nights × 120, 10% promotion, cleaning 40, fee 15,
        // deposit 1 night: 300 + 240 = 540, -54, +40, +15, +100 = 641.
        let (custom, nightly) = rules(100.0);
        let discounts = ListingDiscounts {
            weekly_percent: None,
            monthly_percent: None,
            special_offer: Some(SpecialOffer {
                label: "Winter".into(),
                percent: 10,
                valid_from: None,
                valid_to: None,
            }),
        };
        let r = PriceRules {
            nightly_price: nightly,
            weekend_multiplier: Some(1.2),
            custom_day_prices: &custom,
            cleaning_fee: 40.0,
            discounts: Some(&discounts),
        };
        // Wednesday to Monday: Wed, Thu, Fri, Sat, Sun.
        let check_in = Timestamp::from_micros(MON + 2 * DAY);
        let (b, a) = price_stay(
            &r,
            check_in,
            Timestamp::from_micros(MON + 7 * DAY),
            1,
            "15",
            5_000,
        )
        .unwrap();
        assert_eq!((b.standard_nights, b.weekend_nights), (3, 2));
        assert_eq!(b.accommodation_subtotal, "540");
        assert_eq!(b.discount.as_ref().unwrap().amount, "54");
        assert_eq!(b.discounted_accommodation, "486");
        assert_eq!(b.host_accommodation, "526");
        assert_eq!(b.total, "641");
        assert_eq!(b.late_cancel_host_payout, "243");
        assert_eq!(a.total, 641 * MICROS);
    }

    #[test]
    fn quote_tags_fit_a_link_tag() {
        let (custom, _) = rules(0.0);
        let r = PriceRules {
            nightly_price: 999_999_999.99,
            weekend_multiplier: Some(4.999_999),
            custom_day_prices: &custom,
            cleaning_fee: 999_999_999.99,
            discounts: None,
        };
        let (breakdown, _) = price_stay(
            &r,
            Timestamp::from_micros(MON),
            Timestamp::from_micros(MON + 3000 * DAY),
            30,
            "999999999999.999999",
            10_000,
        )
        .unwrap();
        let hash = ActionHash::from_raw_36(vec![0xdb; 36]);
        let mut breakdown = breakdown;
        breakdown.discount = Some(AppliedDiscount {
            kind: DiscountKind::Promotion,
            percent: 90,
            eligible_nights: 3000,
            amount: "999999999999999.99".into(),
        });
        let quote = AgreedQuote {
            listing_hash: hash.clone(),
            listing_revision: hash,
            breakdown,
            v2: None,
        };
        let tag = encode_quote_tag(&quote).unwrap();
        assert!(tag.0.len() < 1000, "quote tag is {} bytes", tag.0.len());
        assert_eq!(decode_quote_tag(&tag.0), Some(quote));
        assert_eq!(decode_quote_tag(b"hh.accept.v1:escrow"), None);
        assert_eq!(decode_quote_tag(b""), None);
    }

    #[test]
    fn overlong_and_oversized_inputs_are_refused() {
        let (custom, _) = rules(0.0);
        let r = PriceRules {
            nightly_price: 100.0,
            weekend_multiplier: None,
            custom_day_prices: &custom,
            cleaning_fee: 0.0,
            discounts: None,
        };
        let long = price_stay(
            &r,
            Timestamp::from_micros(MON),
            Timestamp::from_micros(MON + 3661 * DAY),
            0,
            "0",
            0,
        );
        assert!(long.unwrap_err().contains("at most"));
        let big = PriceRules {
            nightly_price: 1e10,
            ..r
        };
        assert!(price_stay(
            &big,
            Timestamp::from_micros(MON),
            Timestamp::from_micros(MON + DAY),
            0,
            "0",
            0
        )
        .is_err());
    }

    #[derive(serde::Deserialize)]
    struct FixtureListing {
        nightly_price: f64,
        weekend_multiplier: Option<f64>,
        #[serde(default)]
        custom_day_prices: BTreeMap<String, f64>,
        cleaning_fee: f64,
        discounts: Option<ListingDiscounts>,
    }
    #[derive(serde::Deserialize)]
    struct StayQuote {
        name: String,
        listing: FixtureListing,
        check_in_us: i64,
        check_out_us: i64,
        deposit_nights: u32,
        service_fee: String,
        policy: String,
        expect: Option<serde_json::Value>,
        error: Option<String>,
    }

    #[test]
    fn price_stay_matches_the_shared_fixture() {
        #[derive(serde::Deserialize)]
        struct Fixture {
            stay_quotes: Vec<StayQuote>,
        }
        let fixture: Fixture = serde_json::from_str(include_str!(
            "../../../../../../unyt/test/fixtures/pricing-scenarios.json"
        ))
        .unwrap();
        assert!(fixture.stay_quotes.len() >= 25);
        for q in fixture.stay_quotes {
            let l = &q.listing;
            let rules = PriceRules {
                nightly_price: l.nightly_price,
                weekend_multiplier: l.weekend_multiplier,
                custom_day_prices: &l.custom_day_prices,
                cleaning_fee: l.cleaning_fee,
                discounts: l.discounts.as_ref(),
            };
            let policy = escrow_policy(&q.policy).unwrap();
            let got = price_stay(
                &rules,
                Timestamp::from_micros(q.check_in_us),
                Timestamp::from_micros(q.check_out_us),
                q.deposit_nights,
                &q.service_fee,
                policy.late_cancel_host_bps,
            );
            match (got, q.expect, q.error) {
                (Ok((b, a)), Some(mut want), None) => {
                    let signed = want
                        .as_object_mut()
                        .unwrap()
                        .remove("signed_late_cancel_host_amount")
                        .unwrap();
                    assert_eq!(serde_json::to_value(&b).unwrap(), want, "{}", q.name);
                    // The amount integrity derives for the signed terms from `accommodation`.
                    let d = derive_terms(
                        policy,
                        Timestamp::from_micros(q.check_in_us),
                        Timestamp::from_micros(q.check_out_us),
                        Timestamp::from_micros(q.check_in_us - 10 * DAY),
                        a.host_accommodation,
                    );
                    assert_eq!(
                        format_amount(d.late_cancel_host_amount),
                        signed.as_str().unwrap(),
                        "{}",
                        q.name
                    );
                    assert!(
                        parse_amount(&b.late_cancel_host_payout).unwrap()
                            <= d.late_cancel_host_amount
                    );
                }
                (Err(err), None, Some(want)) => assert!(err.contains(&want), "{}: {err}", q.name),
                (got, _, _) => panic!("{}: unexpected {got:?}", q.name),
            }
        }
    }
}
