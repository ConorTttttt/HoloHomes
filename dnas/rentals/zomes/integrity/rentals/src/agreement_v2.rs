//! Booking agreements v2 (docs/BOOKING_AGREEMENTS_V2.md): payment deadlines from the guest-signed
//! arrival instant, the host-side application fee, the listing's disclosed booking policy, the
//! deposit inspection period and offers.
//!
//! Everything here is part of the DNA. The pure rules (`payment_window`, `derive_terms_v2`,
//! `arrival_band_problem`) are shared with the coordinator and mirrored in TypeScript by
//! `unyt/lib/agreementsV2.ts`; both are checked against `unyt/test/fixtures/agreements-v2-vectors.json`.
//!
//! Rejections start with a stable `[CODE]` from the frontend contract
//! (`ui/src/contracts/bookingAgreementsV2.ts`, `ERROR_CODES`).

use hdi::prelude::*;

use crate::{
    escrow_policy, escrow_policy_for, must_get_booking_request, must_get_listing, parse_amount, BookingRequest,
    CancellationPolicy, EscrowPolicy, MICROS_PER_DAY, MAX_STAY_DAYS,
};

pub const MICROS_PER_MINUTE: i64 = 60_000_000;
pub const MICROS_PER_HOUR: i64 = 60 * MICROS_PER_MINUTE;

/// Acceptance is refused when the arrival instant is closer than this.
pub const MIN_ACCEPT_LEAD_MICROS: i64 = 20 * MICROS_PER_MINUTE;
/// After the payment deadline the escrow still locks a covering payment until this much later.
pub const LOCK_GRACE_MICROS: i64 = 10 * MICROS_PER_MINUTE;
/// The window for an acceptance less than an hour before arrival: pay now.
pub const IMMEDIATE_WINDOW_MICROS: i64 = 10 * MICROS_PER_MINUTE;
/// `(over, window)`: an acceptance more than `over` before arrival gets `window`. First match wins.
pub const PAYMENT_WINDOW_TIERS: [(i64, i64); 5] = [
    (7 * MICROS_PER_DAY, 24 * MICROS_PER_HOUR),
    (72 * MICROS_PER_HOUR, 12 * MICROS_PER_HOUR),
    (24 * MICROS_PER_HOUR, 4 * MICROS_PER_HOUR),
    (6 * MICROS_PER_HOUR, MICROS_PER_HOUR),
    (MICROS_PER_HOUR, 30 * MICROS_PER_MINUTE),
];
/// Check-in may be recorded from this long before the arrival instant.
pub const EARLY_CHECK_IN_MICROS: i64 = 12 * MICROS_PER_HOUR;
pub const INSPECTION_HOURS: u16 = 24;
pub const CLAIM_RESPONSE_MICROS: i64 = 72 * MICROS_PER_HOUR;
/// After check-out, a host checkout alone settles once this has passed.
pub const HOST_SETTLE_GRACE_V2_MICROS: i64 = MICROS_PER_DAY;
/// Every local time of a calendar date, in every zone (UTC−12 … UTC+14), lies in
/// `[date − 14 h, date + 36 h)` of that date's UTC midnight.
pub const ARRIVAL_BAND_BEFORE_MICROS: i64 = 14 * MICROS_PER_HOUR;
pub const ARRIVAL_BAND_AFTER_MICROS: i64 = 36 * MICROS_PER_HOUR;
pub const MAX_DEPOSIT_MICROS: i128 = 1_000_000_000 * 1_000_000;
pub const MAX_OFFER_LISTINGS: usize = 20;
pub const DEPOSIT_CLAIM_CATEGORIES: [&str; 5] = ["damage", "missing_items", "extra_cleaning", "rule_breach", "other"];

/// The payment window for an acceptance `lead` µs before arrival; `None` means acceptance is refused.
pub fn payment_window(lead: i64) -> Option<i64> {
    for (over, window) in PAYMENT_WINDOW_TIERS {
        if lead > over {
            return Some(window);
        }
    }
    (lead >= MIN_ACCEPT_LEAD_MICROS).then_some(IMMEDIATE_WINDOW_MICROS)
}

/// The deadlines of v2 terms, every one derived (validation recomputes them).
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub struct DeadlinesV2 {
    pub payment_deadline: Timestamp,
    pub lock_deadline: Timestamp,
    pub cancel_deadline: Timestamp,
    pub host_settle_after: Timestamp,
    pub inspection_ends: Timestamp,
    pub claim_response_until: Timestamp,
}

/// `None` when acceptance at `accepted_at` is too close to `check_in_at` (or after it).
pub fn derive_deadlines_v2(
    policy: EscrowPolicy,
    check_in_at: Timestamp,
    check_out_at: Timestamp,
    accepted_at: Timestamp,
) -> Option<DeadlinesV2> {
    let window = payment_window(check_in_at.as_micros().checked_sub(accepted_at.as_micros())?)?;
    let payment_deadline = accepted_at.as_micros() + window;
    let inspection_ends = check_out_at.as_micros() + INSPECTION_HOURS as i64 * MICROS_PER_HOUR;
    Some(DeadlinesV2 {
        payment_deadline: Timestamp::from_micros(payment_deadline),
        lock_deadline: Timestamp::from_micros(payment_deadline + LOCK_GRACE_MICROS),
        cancel_deadline: Timestamp::from_micros(
            check_in_at.as_micros() - policy.cancel_days_before_check_in * MICROS_PER_DAY,
        ),
        host_settle_after: Timestamp::from_micros(check_out_at.as_micros() + HOST_SETTLE_GRACE_V2_MICROS),
        inspection_ends: Timestamp::from_micros(inspection_ends),
        claim_response_until: Timestamp::from_micros(inspection_ends + CLAIM_RESPONSE_MICROS),
    })
}

/// Why `instant` cannot be a local time on the calendar date whose UTC midnight is `date`.
pub fn arrival_band_problem(date: Timestamp, instant: Timestamp) -> Option<String> {
    let lo = date.as_micros() - ARRIVAL_BAND_BEFORE_MICROS;
    let hi = date.as_micros() + ARRIVAL_BAND_AFTER_MICROS;
    (!(lo..hi).contains(&instant.as_micros()))
        .then(|| "[ARRIVAL_BAND] An arrival or departure instant must be a local time on its calendar date".into())
}

/// The policy's late share of `accommodation`: the cap on the signed late-cancellation amount.
pub fn late_cancel_host_amount(policy: EscrowPolicy, accommodation: i128) -> i128 {
    accommodation * policy.late_cancel_host_bps / 10_000
}

// ── Booking policy ───────────────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum PaymentRequirement {
    /// Paid through the Unyt escrow; the request discloses the deposit and policy.
    Escrow,
    /// Arranged directly; HoloHomes moves no money.
    NoEscrow,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum AcceptanceMode {
    Manual,
    Automatic,
    Conditional,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub struct AutoAcceptConditions {
    pub min_notice_minutes: u32,
    pub min_nights: u32,
    pub max_nights: u32,
    pub max_guests: u32,
}

/// A listing's booking policy, disclosed before a request. One per listing; updates are new
/// revisions, and a request binds the revision it names.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct BookingPolicy {
    /// The listing's original create action.
    pub listing_hash: ActionHash,
    /// IANA zone, e.g. "Europe/London".
    pub time_zone: String,
    pub check_in_minutes: u16,
    pub check_out_minutes: u16,
    pub payment: PaymentRequirement,
    /// Exact amount in the listing's currency; "0" for none.
    pub security_deposit: String,
    pub cancellation_policy: CancellationPolicy,
    pub acceptance: AcceptanceMode,
    pub conditions: AutoAcceptConditions,
    /// The escrow service automatic acceptance uses.
    pub escrow_service: Option<ActionHash>,
    pub inspection_hours: u16,
}

pub fn escrow_policy_of(policy: &BookingPolicy) -> EscrowPolicy {
    escrow_policy_for(policy.cancellation_policy)
}

fn time_zone_problem(tz: &str) -> Option<&'static str> {
    let ok = !tz.is_empty()
        && tz.len() <= 64
        && tz.bytes().all(|b| b.is_ascii_alphanumeric() || b"/_-+".contains(&b))
        && !tz.starts_with('/')
        && !tz.contains("//");
    (!ok).then_some("time_zone must be an IANA zone name such as Europe/London")
}

pub fn validate_booking_policy(
    action: &TypedAction<EntryCreationData>,
    policy: &BookingPolicy,
) -> ExternResult<ValidateCallbackResult> {
    let (listing_record, _) = check!(must_get_listing(&policy.listing_hash)?);
    reject_if!(
        listing_record.action().author() != action.author(),
        "Only the listing's host can set its booking policy"
    );
    reject_if!(
        !matches!(listing_record.action().data, ActionData::Create(_)),
        "listing_hash must be the listing's original create action"
    );
    if let Some(problem) = time_zone_problem(&policy.time_zone) {
        return Ok(ValidateCallbackResult::Invalid(problem.into()));
    }
    reject_if!(
        policy.check_in_minutes >= 1440 || policy.check_out_minutes >= 1440,
        "Check-in and check-out times are minutes after midnight (0–1439)"
    );
    let deposit = check!(parse_amount(&policy.security_deposit));
    reject_if!(deposit > MAX_DEPOSIT_MICROS, "The security deposit is larger than the supported maximum");
    reject_if!(
        policy.payment == PaymentRequirement::NoEscrow && deposit != 0,
        "A security deposit needs escrow: HoloHomes cannot hold it otherwise"
    );
    reject_if!(policy.inspection_hours != INSPECTION_HOURS, "The inspection period is {INSPECTION_HOURS} hours");
    let c = policy.conditions;
    reject_if!(
        c.min_nights == 0 || c.max_nights < c.min_nights || c.max_nights as i64 > MAX_STAY_DAYS,
        "Stay limits must satisfy 1 ≤ min_nights ≤ max_nights ≤ {MAX_STAY_DAYS}"
    );
    reject_if!(c.max_guests == 0 || c.max_guests > crate::MAX_GUESTS_LIMIT, "max_guests must be between 1 and {}", crate::MAX_GUESTS_LIMIT);
    reject_if!(c.min_notice_minutes > 365 * 24 * 60, "The notice period can be at most a year");
    reject_if!(
        policy.acceptance != AcceptanceMode::Manual
            && policy.payment == PaymentRequirement::Escrow
            && policy.escrow_service.is_none(),
        "Automatic acceptance with escrow needs the escrow service to use"
    );
    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_booking_policy_update(new: &BookingPolicy, old: &BookingPolicy) -> ExternResult<ValidateCallbackResult> {
    reject_if!(new.listing_hash != old.listing_hash, "A booking policy belongs to one listing");
    Ok(ValidateCallbackResult::Valid)
}

pub fn must_get_booking_policy(hash: &ActionHash) -> ExternResult<Result<(Record, BookingPolicy), String>> {
    Ok(match crate::must_get_rentals_entry(hash)? {
        Ok((record, crate::EntryTypes::BookingPolicy(p))) => Ok((record, p)),
        Ok(_) => Err(format!("{hash} is not a booking policy")),
        Err(reason) => Err(reason),
    })
}

// ── Offers ───────────────────────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
pub enum OfferDiscount {
    Percent(u8),
    /// Exact amount in the listing currency.
    Fixed(String),
}

/// What a promotion or a private offer grants. A private offer is these terms signed by the
/// host's agent key, never published until redeemed.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct OfferTerms {
    pub host: AgentPubKey,
    /// `None`: a public promotion. Otherwise only this agent may redeem it.
    pub recipient: Option<AgentPubKey>,
    pub listings: Vec<ActionHash>,
    pub discount: OfferDiscount,
    /// UTC-midnight dates: check-in on/after `stay_from`, check-out on/before `stay_until`.
    pub stay_from: Option<Timestamp>,
    pub stay_until: Option<Timestamp>,
    pub min_nights: u32,
    pub expires_at: Timestamp,
    pub max_redemptions: u32,
    pub nonce: String,
    pub title: String,
}

/// A host's public promotion.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct Promotion {
    pub terms: OfferTerms,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub enum OfferRef {
    Promotion { promotion_hash: ActionHash },
    Private { terms: OfferTerms, signature: Signature },
}

pub fn offer_terms_problem(terms: &OfferTerms) -> Option<String> {
    match &terms.discount {
        OfferDiscount::Percent(p) if !(1..=90).contains(p) => return Some("A percentage discount is 1–90%".into()),
        OfferDiscount::Fixed(a) => match parse_amount(a) {
            Ok(m) if m > 0 => {}
            _ => return Some("A fixed discount is a positive exact amount".into()),
        },
        _ => {}
    }
    if terms.listings.is_empty() || terms.listings.len() > MAX_OFFER_LISTINGS {
        return Some(format!("An offer names 1–{MAX_OFFER_LISTINGS} listings"));
    }
    if terms.max_redemptions == 0 || terms.title.chars().count() > 80 || terms.nonce.len() > 64 {
        return Some("An offer needs max_redemptions ≥ 1, a title of at most 80 characters and a short nonce".into());
    }
    if let (Some(a), Some(b)) = (terms.stay_from, terms.stay_until) {
        if b <= a {
            return Some("An offer's stay window must end after it starts".into());
        }
    }
    None
}

/// Whether `terms` may be redeemed by `guest` for `request` made at `at`.
pub fn offer_applicability_problem(
    terms: &OfferTerms,
    guest: &AgentPubKey,
    request: &BookingRequest,
    at: Timestamp,
) -> Option<String> {
    if let Some(p) = offer_terms_problem(terms) {
        return Some(format!("[OFFER_INVALID] {p}"));
    }
    if terms.recipient.as_ref().is_some_and(|r| r != guest) {
        return Some("[OFFER_NOT_FOR_YOU] This offer was made for someone else".into());
    }
    if at > terms.expires_at {
        return Some("[OFFER_EXPIRED] This offer has expired".into());
    }
    let nights = (request.check_out.as_micros() - request.check_in.as_micros()) / MICROS_PER_DAY;
    let outside = !terms.listings.contains(&request.listing_hash)
        || nights < terms.min_nights as i64
        || terms.stay_from.is_some_and(|f| request.check_in < f)
        || terms.stay_until.is_some_and(|u| request.check_out > u);
    outside.then(|| "[OFFER_INVALID] This offer does not apply to this stay".into())
}

pub fn validate_promotion(action: &TypedAction<EntryCreationData>, p: &Promotion) -> ExternResult<ValidateCallbackResult> {
    reject_if!(&p.terms.host != action.author(), "A promotion's host is its author");
    reject_if!(p.terms.recipient.is_some(), "A promotion is public; private offers are signed and sent privately");
    if let Some(problem) = offer_terms_problem(&p.terms) {
        return Ok(ValidateCallbackResult::Invalid(problem));
    }
    for listing in &p.terms.listings {
        let (record, _) = check!(must_get_listing(listing)?);
        reject_if!(record.action().author() != action.author(), "A promotion names only its host's listings");
    }
    Ok(ValidateCallbackResult::Valid)
}

// ── Guest reconfirmation of changed terms ───────────────────────────────────────────────────

/// The guest's signed agreement to a changed booking policy revision and price for one request.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct TermsReconfirmation {
    pub request_hash: ActionHash,
    pub policy_revision: ActionHash,
    /// The most the guest now agrees to pay.
    pub accepted_total: String,
}

pub fn validate_terms_reconfirmation(
    action: &TypedAction<EntryCreationData>,
    r: &TermsReconfirmation,
) -> ExternResult<ValidateCallbackResult> {
    let (request_record, request) = check!(must_get_booking_request(&r.request_hash)?);
    reject_if!(request_record.action().author() != action.author(), "Only the guest can reconfirm their request's terms");
    let (_, policy) = check!(must_get_booking_policy(&r.policy_revision)?);
    reject_if!(policy.listing_hash != request.listing_hash, "The reconfirmed policy belongs to another listing");
    check!(parse_amount(&r.accepted_total));
    Ok(ValidateCallbackResult::Valid)
}

pub fn must_get_terms_reconfirmation(hash: &ActionHash) -> ExternResult<Result<(Record, TermsReconfirmation), String>> {
    Ok(match crate::must_get_rentals_entry(hash)? {
        Ok((record, crate::EntryTypes::TermsReconfirmation(r))) => Ok((record, r)),
        Ok(_) => Err(format!("{hash} is not a terms reconfirmation")),
        Err(reason) => Err(reason),
    })
}

// ── The request's v2 part ───────────────────────────────────────────────────────────────────

/// What a v2 request binds: the policy revision it was made under, the exact arrival and
/// departure instants, the most the guest agrees to pay, and an offer to redeem.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct RequestV2 {
    pub policy_revision: ActionHash,
    pub check_in_at: Timestamp,
    pub check_out_at: Timestamp,
    /// Exact amount; `None` for a NoEscrow policy.
    pub max_guest_total: Option<String>,
    pub offer: Option<OfferRef>,
}

pub fn validate_request_v2(
    action: &TypedAction<EntryCreationData>,
    request: &BookingRequest,
    v2: &RequestV2,
) -> ExternResult<ValidateCallbackResult> {
    let (_, policy) = check!(must_get_booking_policy(&v2.policy_revision)?);
    reject_if!(policy.listing_hash != request.listing_hash, "[POLICY_CHANGED] The booking policy belongs to another listing");
    if let Some(p) = arrival_band_problem(request.check_in, v2.check_in_at)
        .or_else(|| arrival_band_problem(request.check_out, v2.check_out_at))
    {
        return Ok(ValidateCallbackResult::Invalid(p));
    }
    reject_if!(v2.check_out_at <= v2.check_in_at, "Departure must be after arrival");
    reject_if!(v2.check_in_at <= action.timestamp(), "[ARRIVAL_PASSED] The check-in time has already passed");
    match (&policy.payment, &v2.max_guest_total) {
        (PaymentRequirement::Escrow, Some(t)) => {
            check!(parse_amount(t));
        }
        (PaymentRequirement::Escrow, None) => return crate::invalid("An escrow request states the most the guest agrees to pay"),
        (PaymentRequirement::NoEscrow, _) => {}
    }
    match &v2.offer {
        None => {}
        Some(_) if policy.payment != PaymentRequirement::Escrow => {
            return crate::invalid("[OFFER_INVALID] Offers apply to escrow bookings only");
        }
        Some(OfferRef::Promotion { promotion_hash }) => {
            let (record, promotion) = match crate::must_get_rentals_entry(promotion_hash)? {
                Ok((record, crate::EntryTypes::Promotion(p))) => (record, p),
                _ => return crate::invalid("[OFFER_INVALID] Not a promotion"),
            };
            let (listing_record, _) = check!(must_get_listing(&request.listing_hash)?);
            reject_if!(record.action().author() != listing_record.action().author(), "[OFFER_INVALID] Not this host's promotion");
            if let Some(p) = offer_applicability_problem(&promotion.terms, action.author(), request, action.timestamp()) {
                return Ok(ValidateCallbackResult::Invalid(p));
            }
        }
        Some(OfferRef::Private { terms, signature }) => {
            let (listing_record, _) = check!(must_get_listing(&request.listing_hash)?);
            reject_if!(&terms.host != listing_record.action().author(), "[OFFER_INVALID] Not this host's offer");
            reject_if!(terms.recipient.is_none(), "[OFFER_INVALID] A private offer names its recipient");
            reject_if!(
                !verify_signature(terms.host.clone(), signature.clone(), terms)?,
                "[OFFER_INVALID] The offer's signature is not the host's"
            );
            if let Some(p) = offer_applicability_problem(terms, action.author(), request, action.timestamp()) {
                return Ok(ValidateCallbackResult::Invalid(p));
            }
        }
    }
    Ok(ValidateCallbackResult::Valid)
}

// ── The terms' v2 part ──────────────────────────────────────────────────────────────────────

/// The v2 part of `PaymentTerms`. Present exactly on v2 terms (`terms_version` 2); its fee is
/// paid by the host: `total = accommodation + deposit`, `host_payout = accommodation − service_fee`.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct TermsV2 {
    pub policy_revision: ActionHash,
    pub reconfirmation: Option<ActionHash>,
    pub check_in_at: Timestamp,
    pub check_out_at: Timestamp,
    pub lock_deadline: Timestamp,
    pub inspection_ends: Timestamp,
    pub claim_response_until: Timestamp,
    pub host_payout: String,
}

/// The v2 checks of `PaymentTerms` (the v1 checks of authorship and service run first).
pub fn validate_terms_v2(
    terms: &crate::PaymentTerms,
    v2: &TermsV2,
    request_record: &Record,
    request: &BookingRequest,
    accepted_at: Timestamp,
    service_fee: i128,
) -> ExternResult<ValidateCallbackResult> {
    let Some(rv2) = &request.v2 else {
        return crate::invalid("[POLICY_REQUIRED] This request was made without a booking policy; escrow terms were never disclosed");
    };
    let (revision, max_total) = match &v2.reconfirmation {
        None => (rv2.policy_revision.clone(), rv2.max_guest_total.clone()),
        Some(hash) => {
            let (record, r) = check!(must_get_terms_reconfirmation(hash)?);
            reject_if!(
                r.request_hash != terms.request_hash || record.action().author() != request_record.action().author(),
                "The reconfirmation is not the guest's for this request"
            );
            (r.policy_revision, Some(r.accepted_total))
        }
    };
    reject_if!(v2.policy_revision != revision, "[POLICY_CHANGED] The terms must follow the policy revision the guest agreed to");
    let (_, policy) = check!(must_get_booking_policy(&revision)?);
    reject_if!(
        policy.payment != PaymentRequirement::Escrow,
        "[ESCROW_NOT_DISCLOSED] The guest agreed to a booking without escrow; they must reconfirm first"
    );
    let ep = escrow_policy_of(&policy);
    reject_if!(terms.policy != ep.id, "The cancellation policy must be the disclosed one ({})", ep.id);
    let accommodation = check!(parse_amount(&terms.accommodation));
    let deposit = check!(parse_amount(&terms.deposit));
    let total = check!(parse_amount(&terms.total));
    reject_if!(
        deposit != check!(parse_amount(&policy.security_deposit)),
        "[DEPOSIT_MISMATCH] The deposit differs from the disclosed security deposit"
    );
    reject_if!(total != accommodation + deposit, "v2: total must equal accommodation + deposit (the host pays the fee)");
    reject_if!(accommodation <= service_fee, "v2: the accommodation must exceed the service fee the host pays");
    reject_if!(
        check!(parse_amount(&v2.host_payout)) != accommodation - service_fee,
        "v2: host_payout must equal accommodation − service_fee"
    );
    let max_total = match max_total {
        Some(t) => check!(parse_amount(&t)),
        None => return crate::invalid("[PRICE_ABOVE_AGREED] The guest stated no maximum total"),
    };
    reject_if!(total > max_total, "[PRICE_ABOVE_AGREED] The total is above what the guest agreed to pay");
    reject_if!(
        v2.check_in_at != rv2.check_in_at || v2.check_out_at != rv2.check_out_at,
        "The terms must use the arrival and departure instants the guest signed"
    );
    let Some(d) = derive_deadlines_v2(ep, v2.check_in_at, v2.check_out_at, accepted_at) else {
        return crate::invalid("[TOO_CLOSE_TO_ARRIVAL] Too close to arrival: there is not enough time for the guest to pay before check-in");
    };
    reject_if!(
        terms.payment_deadline != d.payment_deadline
            || v2.lock_deadline != d.lock_deadline
            || terms.cancel_deadline != d.cancel_deadline
            || terms.host_settle_after != d.host_settle_after
            || v2.inspection_ends != d.inspection_ends
            || v2.claim_response_until != d.claim_response_until,
        "The deadlines do not follow the v2 rules for {}",
        ep.id
    );
    // The signed amount is the policy's share of the discounted nights (the coordinator's quote,
    // so a cleaning fee is always refunded before arrival). Integrity cannot see the nights, so it
    // bounds it by the share of the whole accommodation; the escrow pays exactly the signed amount.
    let late = check!(parse_amount(&terms.late_cancel_host_amount));
    reject_if!(
        late < 0 || late > late_cancel_host_amount(ep, accommodation),
        "late_cancel_host_amount exceeds the {} share of the accommodation",
        ep.id
    );
    reject_if!(escrow_policy(&terms.policy).is_none(), "Unknown escrow policy");
    Ok(ValidateCallbackResult::Valid)
}

#[cfg(test)]
mod tests {
    use super::*;

    const M: i64 = MICROS_PER_MINUTE;
    const H: i64 = MICROS_PER_HOUR;
    const D: i64 = MICROS_PER_DAY;

    #[test]
    fn payment_window_tiers_and_boundaries() {
        let cases = [
            (7 * D + 1, Some(24 * H)),
            (7 * D, Some(12 * H)),
            (72 * H + 1, Some(12 * H)),
            (72 * H, Some(4 * H)),
            (24 * H + 1, Some(4 * H)),
            (24 * H, Some(H)),
            (6 * H + 1, Some(H)),
            (6 * H, Some(30 * M)),
            (H + 1, Some(30 * M)),
            (H, Some(10 * M)),
            (20 * M, Some(10 * M)),
            (20 * M - 1, None),
            (0, None),
            (-H, None),
        ];
        for (lead, want) in cases {
            assert_eq!(payment_window(lead), want, "lead {lead}");
        }
    }

    #[test]
    fn every_tier_fits_before_arrival_with_its_grace() {
        // For every lead an acceptance is allowed at, payment window + grace ≤ lead: the agreement
        // can never be generated already expired, and the lock deadline never passes arrival.
        let mut lead = MIN_ACCEPT_LEAD_MICROS;
        while lead < 9 * D {
            let w = payment_window(lead).unwrap();
            assert!(w + LOCK_GRACE_MICROS <= lead, "lead {lead}");
            assert!(w > 0);
            lead += 7 * M + 13;
        }
    }

    #[test]
    fn next_day_booking_accepted_the_morning_of_arrival_is_payable() {
        // The reported defect: request on 21 Dec for 22 Dec (Europe/London, 15:00 arrival), host
        // accepts at 08:00 UTC on 22 Dec. v1 gave a deadline of 00:00 UTC 22 Dec: already passed.
        let check_in_date = 1_797_897_600_000_000; // 2026-12-22T00:00:00Z
        let check_in_at = Timestamp::from_micros(check_in_date + 15 * H);
        let check_out_at = Timestamp::from_micros(check_in_date + 3 * D + 11 * H);
        let accepted = Timestamp::from_micros(check_in_date + 8 * H);
        let d = derive_deadlines_v2(crate::ESCROW_POLICIES[0], check_in_at, check_out_at, accepted).unwrap();
        assert_eq!(d.payment_deadline.as_micros() - accepted.as_micros(), H, "7 h before arrival → 1 h");
        assert!(d.payment_deadline > accepted);
        assert!(d.lock_deadline <= check_in_at);
        let v1 = crate::derive_terms(
            crate::ESCROW_POLICIES[0],
            Timestamp::from_micros(check_in_date),
            Timestamp::from_micros(check_in_date + 3 * D),
            accepted,
            1,
        );
        assert!(v1.payment_deadline < accepted, "v1 reproduces the defect");
    }

    #[test]
    fn acceptance_after_or_just_before_arrival_is_refused() {
        let at = Timestamp::from_micros(100 * D);
        let p = crate::ESCROW_POLICIES[1];
        assert!(derive_deadlines_v2(p, at, Timestamp::from_micros(101 * D), Timestamp::from_micros(100 * D + 1)).is_none());
        assert!(derive_deadlines_v2(p, at, Timestamp::from_micros(101 * D), Timestamp::from_micros(100 * D - 19 * M)).is_none());
        assert!(derive_deadlines_v2(p, at, Timestamp::from_micros(101 * D), Timestamp::from_micros(100 * D - 20 * M)).is_some());
    }

    #[test]
    fn inspection_and_claim_deadlines() {
        let d = derive_deadlines_v2(
            crate::ESCROW_POLICIES[2],
            Timestamp::from_micros(30 * D),
            Timestamp::from_micros(33 * D),
            Timestamp::from_micros(10 * D),
        )
        .unwrap();
        assert_eq!(d.inspection_ends.as_micros(), 34 * D);
        assert_eq!(d.claim_response_until.as_micros(), 37 * D);
        assert_eq!(d.cancel_deadline.as_micros(), 23 * D);
        assert_eq!(d.payment_deadline.as_micros(), 11 * D);
    }

    #[test]
    fn arrival_band_covers_every_zone() {
        let date = Timestamp::from_micros(50 * D);
        assert!(arrival_band_problem(date, Timestamp::from_micros(50 * D - 14 * H)).is_none(), "00:00 at UTC+14");
        assert!(arrival_band_problem(date, Timestamp::from_micros(51 * D + 12 * H - 1)).is_none(), "23:59:59 at UTC−12");
        assert!(arrival_band_problem(date, Timestamp::from_micros(50 * D - 14 * H - 1)).is_some());
        assert!(arrival_band_problem(date, Timestamp::from_micros(51 * D + 12 * H)).is_some());
    }

    #[test]
    fn time_zone_names() {
        for ok in ["Europe/London", "America/Argentina/Buenos_Aires", "Etc/GMT-14", "UTC"] {
            assert!(time_zone_problem(ok).is_none(), "{ok}");
        }
        for bad in ["", "/etc/passwd", "Europe//London", "Europe/Lon don", &"A".repeat(65)] {
            assert!(time_zone_problem(bad).is_some(), "{bad}");
        }
    }
}
