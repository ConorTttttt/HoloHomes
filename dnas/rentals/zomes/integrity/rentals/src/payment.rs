//! Booking payments through a Unyt Smart Agreement escrow (test network, HHT test credits).
//!
//! HoloHomes keeps the *booking* side here, on its own DHT:
//! - `EscrowService`: an executor announces that it runs HoloHomes escrows on a Unyt network,
//!   with the fee and deposit it charges. Anyone may announce one; hosts choose.
//! - `PaymentTerms`: the host's signed, immutable financial terms for one accepted booking.
//!   Validation re-derives every policy-dependent value from the demo policy table below, so a
//!   host cannot publish terms that contradict the policy they name.
//! - `BookingEvent`: a signed record of a lifecycle step (payment authorised, check-in/out,
//!   dispute) or of an escrow execution the executor ran on Unyt (citing its RAVE).
//!
//! The money itself lives on the Unyt network, in the `holohomes_booking_escrow` agreement
//! (unyt/templates). Validation here cannot read another DNA, so it checks *who* may write
//! each record and that the numbers are self-consistent; each participant's client checks the
//! cited Unyt agreement and RAVEs against the terms (unyt/lib/escrow.ts).
//!
//! Each fiat currency has its own Unyt unit (HHT-GBP, HHT-EUR, HHT-USD), so a booking settles in
//! the unit of its listing's currency and balances in different currencies never mix.
//! All amounts are exact decimal strings with at most 6 decimals (the units' precision),
//! handled as integer micro-units. No floating point touches an agreed amount.

use hdi::prelude::*;

use crate::{
    must_get_booking_request, must_get_booking_response, must_get_escrow_service,
    must_get_payment_terms, BookingDecision, MICROS_PER_DAY,
};

/// The escrow currencies: one Unyt unit per fiat currency a listing can be priced in, quoted at
/// 1 unit = 1 of that currency. A unit's index on the Unyt network is set by the network, so the
/// `EscrowService` names it.
pub const ESCROW_CURRENCIES: [(&str, &str); 3] = [("HHT-GBP", "GBP"), ("HHT-EUR", "EUR"), ("HHT-USD", "USD")];

/// The escrow currency for a listing priced in `fiat`, if escrow supports it.
pub fn escrow_currency_for(fiat: &str) -> Option<&'static str> {
    ESCROW_CURRENCIES.iter().find(|(_, f)| *f == fiat).map(|(c, _)| *c)
}

/// The fiat currency an escrow currency is quoted in.
pub fn fiat_for_escrow_currency(currency: &str) -> Option<&'static str> {
    ESCROW_CURRENCIES.iter().find(|(c, _)| *c == currency).map(|(_, f)| *f)
}
pub const AMOUNT_DECIMALS: u32 = 6;
pub const MAX_NOTE_CHARS: usize = 2000;
/// An accepted booking must be paid within this window (and before check-in), or it expires.
pub const PAYMENT_WINDOW_MICROS: i64 = 2 * MICROS_PER_DAY;
/// After check-out, the host alone can trigger settlement once this grace period has passed.
pub const HOST_SETTLE_GRACE_MICROS: i64 = MICROS_PER_DAY;

// ── Exact amounts ───────────────────────────────────────────────────────────────────────────

/// Parses a non-negative decimal amount string ("150", "0.5", "12.000001") into micro-units.
pub fn parse_amount(value: &str) -> Result<i128, String> {
    let (whole, frac) = match value.split_once('.') {
        Some((w, f)) => (w, f),
        None => (value, ""),
    };
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if !digits(whole) || (!frac.is_empty() && !digits(frac)) || value.ends_with('.') {
        return Err(format!("{value:?} is not a non-negative decimal amount"));
    }
    if frac.len() > AMOUNT_DECIMALS as usize {
        return Err(format!("{value:?} has more than {AMOUNT_DECIMALS} decimals"));
    }
    if whole.len() > 18 {
        return Err(format!("{value:?} is too large"));
    }
    let scale = 10i128.pow(AMOUNT_DECIMALS);
    let whole: i128 = whole.parse().map_err(|_| format!("{value:?} is too large"))?;
    let frac: i128 = if frac.is_empty() {
        0
    } else {
        format!("{frac:0<6}").parse().map_err(|_| format!("bad decimals in {value:?}"))?
    };
    Ok(whole * scale + frac)
}

/// Formats micro-units as the shortest exact decimal string.
pub fn format_amount(micros: i128) -> String {
    let scale = 10i128.pow(AMOUNT_DECIMALS);
    let sign = if micros < 0 { "-" } else { "" };
    let abs = micros.abs();
    let frac = abs % scale;
    if frac == 0 {
        format!("{sign}{}", abs / scale)
    } else {
        let frac = format!("{frac:06}");
        format!("{sign}{}.{}", abs / scale, frac.trim_end_matches('0'))
    }
}

// ── Demonstration cancellation policies (not legal terms) ──────────────────────────────────

/// The escrow parameters of a cancellation policy. This table is the only place HoloHomes
/// defines them: the coordinator quotes from it, validation re-derives from it, and the Unyt
/// agreement receives the derived numbers as Fixed inputs.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub struct EscrowPolicy {
    pub id: &'static str,
    /// Full refund if the guest cancels at least this long before check-in.
    pub cancel_days_before_check_in: i64,
    /// After the deadline the host keeps this share of the accommodation, in basis points.
    pub late_cancel_host_bps: i128,
}

pub const ESCROW_POLICIES: [EscrowPolicy; 3] = [
    EscrowPolicy { id: "flexible_v1", cancel_days_before_check_in: 1, late_cancel_host_bps: 5_000 },
    EscrowPolicy { id: "moderate_v1", cancel_days_before_check_in: 5, late_cancel_host_bps: 5_000 },
    EscrowPolicy { id: "strict_v1", cancel_days_before_check_in: 7, late_cancel_host_bps: 10_000 },
];

pub fn escrow_policy(id: &str) -> Option<EscrowPolicy> {
    ESCROW_POLICIES.into_iter().find(|p| p.id == id)
}

pub fn escrow_policy_for(policy: crate::CancellationPolicy) -> EscrowPolicy {
    match policy {
        crate::CancellationPolicy::Flexible => ESCROW_POLICIES[0],
        crate::CancellationPolicy::Moderate => ESCROW_POLICIES[1],
        crate::CancellationPolicy::Strict => ESCROW_POLICIES[2],
    }
}

/// The policy-derived parts of a booking's terms.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct DerivedTerms {
    pub cancel_deadline: Timestamp,
    pub late_cancel_host_amount: i128,
    pub payment_deadline: Timestamp,
    pub host_settle_after: Timestamp,
}

pub fn derive_terms(
    policy: EscrowPolicy,
    check_in: Timestamp,
    check_out: Timestamp,
    accepted_at: Timestamp,
    accommodation: i128,
) -> DerivedTerms {
    let cancel_deadline =
        Timestamp::from_micros(check_in.as_micros() - policy.cancel_days_before_check_in * MICROS_PER_DAY);
    let payment_deadline = Timestamp::from_micros(
        (accepted_at.as_micros().saturating_add(PAYMENT_WINDOW_MICROS)).min(check_in.as_micros()),
    );
    DerivedTerms {
        cancel_deadline,
        late_cancel_host_amount: accommodation * policy.late_cancel_host_bps / 10_000,
        payment_deadline,
        host_settle_after: Timestamp::from_micros(check_out.as_micros().saturating_add(HOST_SETTLE_GRACE_MICROS)),
    }
}

// ── Entries ─────────────────────────────────────────────────────────────────────────────────

/// An escrow executor's public announcement. Its author is the executor.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct EscrowService {
    pub name: String,
    /// Base64 DnaHash of the Unyt network ("alliance" DNA) the escrow runs on.
    pub unyt_dna_hash: String,
    /// Base64 ActionHash of the `holohomes_booking_escrow` code template on that network.
    pub code_template: String,
    /// Base64 ActionHash of the network's GlobalDefinition the executor runs against.
    pub global_definition: String,
    /// One of [`ESCROW_CURRENCIES`]: the service escrows listings priced in its fiat currency.
    pub currency: String,
    /// The index of `currency`'s unit on the Unyt network (the key of its unit maps).
    pub unit_index: u8,
    /// Receives the HoloHomes service fee.
    pub fee_receiver: AgentPubKey,
    /// Flat service fee per booking, exact, in `currency`.
    pub service_fee: String,
    /// Refundable deposit, in nights of the booked stay.
    pub deposit_nights: u32,
    /// True for a test network whose credits have no real monetary value.
    pub test_network: bool,
    /// Which escrow template `code_template` is: 0 or 1 = `holohomes_booking_escrow` (v1 terms),
    /// 2 = `holohomes_booking_escrow_v2` (booking agreements v2). Absent in services written
    /// before v2, which read as 0. v2 terms are only valid against a version-2 service.
    #[serde(default)]
    pub escrow_version: u8,
}

/// The host's financial terms for an accepted booking. Immutable once written.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct PaymentTerms {
    pub request_hash: ActionHash,
    /// The host's `Accepted` response these terms belong to.
    pub accepted_response_hash: ActionHash,
    /// The `EscrowService` entry the host chose.
    pub escrow_service_hash: ActionHash,
    pub executor: AgentPubKey,
    pub fee_receiver: AgentPubKey,
    /// The escrow currency, the service's.
    pub currency: String,
    /// The Unyt unit index the escrow pays and locks in, the service's.
    pub unit_index: u8,
    pub accommodation: String,
    pub deposit: String,
    pub service_fee: String,
    pub total: String,
    pub policy: String,
    pub late_cancel_host_amount: String,
    pub payment_deadline: Timestamp,
    pub cancel_deadline: Timestamp,
    pub host_settle_after: Timestamp,
    /// A reference price for the total, fixed when the host accepts. `None` when no price was
    /// available. See [`PriceReference`].
    #[serde(default)]
    pub price_reference: Option<PriceReference>,
    /// v2 terms (docs/BOOKING_AGREEMENTS_V2.md): the host pays the fee, the deadlines follow the
    /// guest-signed arrival instant, the deposit is held through an inspection period. `None`
    /// marks v1 terms (Alpha 1.3 and earlier), which keep their meaning but are refused on this DNA.
    #[serde(default)]
    pub v2: Option<crate::TermsV2>,
}

impl PaymentTerms {
    /// 1 for Alpha 1.3 terms (the guest pays the fee), 2 for booking agreements v2.
    pub fn terms_version(&self) -> u8 {
        if self.v2.is_some() { 2 } else { 1 }
    }
}

/// DEMO PRICING: what the booking total was worth in HoloFuel terms when the host accepted,
/// from the newest conversion sheet of the HoloHomes Test network's pricing oracle.
///
/// The demo oracle prices the HOT token from CoinGecko as a STAND-IN for HoloFuel, which no
/// public price API lists. TODO(release): replace with actual HoloFuel pricing (Holo's HoloFuel
/// network oracle) before any real release. Informational only: payments are still in the
/// booking's HHT unit.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct PriceReference {
    /// The Unyt `ConversionTable` action this price was read from (base64).
    pub conversion_sheet: String,
    /// Where the oracle got the price, e.g. `coingecko:holotoken`.
    pub source: String,
    /// The reference asset priced, e.g. `HOT (stand-in for HoloFuel)`.
    pub asset: String,
    /// The fiat currency of the booking's escrow unit (1 HHT-GBP = 1 GBP).
    pub display_currency: String,
    /// Price of one unit of `asset` in `display_currency`, a decimal string (up to 18 places).
    pub unit_price: String,
    /// The booking total in units of `asset` (6 places): total / unit_price, rounded down.
    pub total_equivalent: String,
    /// When the oracle's source last updated the price.
    pub priced_at: Timestamp,
}

/// Parses a positive decimal string with up to 18 places into units of 10^-18.
pub fn parse_price(value: &str) -> Result<i128, String> {
    let (whole, frac) = value.split_once('.').unwrap_or((value, ""));
    if whole.is_empty() || !whole.chars().all(|c| c.is_ascii_digit()) || frac.len() > 18 || !frac.chars().all(|c| c.is_ascii_digit()) {
        return Err(format!("not a decimal price: {value}"));
    }
    let scaled = format!("{whole}{frac:0<18}");
    scaled.parse::<i128>().map_err(|_| format!("price out of range: {value}"))
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub enum BookingEventKind {
    /// Guest: created the Unyt escrow agreement for these terms and parked the total on it.
    PaymentAuthorised { unyt_agreement: String, unyt_spend: String },
    /// Guest or host.
    CheckedIn,
    /// Guest or host. The matching signal is parked on the Unyt agreement too.
    CheckedOut,
    /// Guest or host; the evidence stays on HoloHomes, the signal goes to the escrow.
    DisputeOpened { reason: String },
    /// Executor: it ran the escrow on Unyt. Mirrors the RAVE's computed values.
    EscrowExecuted {
        unyt_rave: String,
        outcome: String,
        paid_host: String,
        paid_guest: String,
        paid_fee: String,
        locked: String,
    },
    /// Executor: an execution it attempted was refused or failed; nothing moved.
    ExecutionFailed { reason: String },
    /// v2, guest or host: checkout, naming the check-in it follows.
    CheckedOutV2 { checked_in: ActionHash },
    /// v2, host: returns the whole deposit now (inspection done). Signalled to the escrow too.
    DepositReleased,
    /// v2, host: claims part or all of the deposit before the inspection ends.
    DepositClaimed { amount: String, category: String },
    /// v2, guest: accepts the host's deposit claim.
    DepositClaimAccepted,
}

pub const ESCROW_OUTCOMES: [&str; 17] = [
    "locked",
    "expired",
    "cancelled_before_confirmation",
    "settled",
    "host_cancelled_full_refund",
    "guest_cancelled_full_refund",
    "guest_cancelled_late",
    "disputed",
    "dispute_resolved",
    "held",
    "late_payment_returned",
    "accommodation_settled",
    "deposit_released",
    "deposit_claimed",
    "deposit_claim_settled",
    "deposit_disputed",
    "deposit_dispute_resolved",
];

#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct BookingEvent {
    pub request_hash: ActionHash,
    pub terms_hash: ActionHash,
    pub kind: BookingEventKind,
    #[serde(default)]
    pub note: String,
}

// ── Validation ──────────────────────────────────────────────────────────────────────────────

/// Why a price reference is malformed or does not convert `total`, if it is.
pub fn price_reference_problem(price: &PriceReference, total: &str, committed_at: &Timestamp) -> Option<String> {
    if !is_b64_hash(&price.conversion_sheet, "uhCkk") {
        return Some("price_reference.conversion_sheet must be a base64 ActionHash".into());
    }
    if price.source.trim().is_empty() || price.source.len() > 80 || price.asset.trim().is_empty() || price.asset.len() > 80 {
        return Some("price_reference needs a source and an asset of at most 80 characters".into());
    }
    if !["GBP", "EUR", "USD"].contains(&price.display_currency.as_str()) {
        return Some("price_reference.display_currency must be GBP, EUR or USD".into());
    }
    if price.priced_at > *committed_at {
        return Some("price_reference.priced_at is after the terms were written".into());
    }
    let unit = match parse_price(&price.unit_price) {
        Ok(u) if u > 0 => u,
        _ => return Some("price_reference.unit_price must be a positive decimal".into()),
    };
    let (Ok(equivalent), Ok(total)) = (parse_amount(&price.total_equivalent), parse_amount(total)) else {
        return Some("price_reference.total_equivalent must be an amount".into());
    };
    // total_equivalent = floor(total / unit_price) to 6 places, so
    // equivalent * unit <= total * 10^18 < (equivalent + 1) * unit, all in 10^-24 units.
    let lhs = equivalent.checked_mul(unit);
    let rhs = total.checked_mul(1_000_000_000_000_000_000);
    let next = equivalent.checked_add(1).and_then(|e| e.checked_mul(unit));
    match (lhs, rhs, next) {
        (Some(l), Some(r), Some(n)) if l <= r && r < n => None,
        (Some(_), Some(_), Some(_)) => Some("price_reference.total_equivalent is not total / unit_price".into()),
        _ => Some("price_reference amounts are out of range".into()),
    }
}

fn is_b64_hash(value: &str, prefix: &str) -> bool {
    value.len() == 53 && value.starts_with(prefix)
}

pub fn validate_escrow_service(service: &EscrowService) -> ExternResult<ValidateCallbackResult> {
    reject_if!(
        service.name.trim().is_empty() || service.name.chars().count() > 120,
        "An escrow service needs a name of at most 120 characters"
    );
    reject_if!(
        !is_b64_hash(&service.unyt_dna_hash, "uhC0k"),
        "unyt_dna_hash must be a base64 DnaHash"
    );
    reject_if!(
        !is_b64_hash(&service.code_template, "uhCkk") || !is_b64_hash(&service.global_definition, "uhCkk"),
        "code_template and global_definition must be base64 ActionHashes"
    );
    reject_if!(
        fiat_for_escrow_currency(&service.currency).is_none(),
        "An escrow service's currency must be one of HHT-GBP, HHT-EUR or HHT-USD"
    );
    check!(parse_amount(&service.service_fee));
    reject_if!(service.deposit_nights > 30, "deposit_nights can be at most 30");
    reject_if!(service.escrow_version > 2, "Unknown escrow template version");
    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_payment_terms(
    action: &TypedAction<EntryCreationData>,
    terms: &PaymentTerms,
) -> ExternResult<ValidateCallbackResult> {
    if let Some(price) = &terms.price_reference {
        if let Some(problem) = price_reference_problem(price, &terms.total, &action.timestamp()) {
            return Ok(ValidateCallbackResult::Invalid(problem));
        }
    }
    let (request_record, request) = check!(must_get_booking_request(&terms.request_hash)?);
    let (response_record, response) = check!(must_get_booking_response(&terms.accepted_response_hash)?);
    reject_if!(
        response.request_hash != terms.request_hash || response.decision != BookingDecision::Accepted,
        "Payment terms must reference the host's Accepted response to this request"
    );
    // Only the listing's host can author an Accepted response, so this pins the author to the host.
    reject_if!(
        response_record.action().author() != action.author(),
        "Only the host who accepted the booking can set its payment terms"
    );
    reject_if!(
        request_record.action().author() == action.author(),
        "A host cannot set payment terms for their own request"
    );
    let (service_record, service) = check!(must_get_escrow_service(&terms.escrow_service_hash)?);
    reject_if!(
        service_record.action().author() != &terms.executor || service.fee_receiver != terms.fee_receiver,
        "The executor and fee receiver must be the chosen escrow service's"
    );
    reject_if!(
        terms.executor == request_record.action().author().clone() || &terms.executor == action.author(),
        "Neither the guest nor the host can be the escrow executor"
    );
    reject_if!(
        terms.currency != service.currency || terms.unit_index != service.unit_index,
        "Terms must use the escrow service's currency and unit"
    );
    reject_if!(
        terms.v2.is_some() != (service.escrow_version == 2),
        "[ESCROW_TEMPLATE] v2 terms need a version-2 escrow service, and v1 terms a v1 one"
    );
    if let Some(price) = &terms.price_reference {
        reject_if!(
            fiat_for_escrow_currency(&terms.currency) != Some(price.display_currency.as_str()),
            "The price reference must be in the currency of the escrow unit"
        );
    }

    let accommodation = check!(parse_amount(&terms.accommodation));
    let deposit = check!(parse_amount(&terms.deposit));
    let service_fee = check!(parse_amount(&terms.service_fee));
    let total = check!(parse_amount(&terms.total));
    let late = check!(parse_amount(&terms.late_cancel_host_amount));
    reject_if!(accommodation <= 0, "The accommodation amount must be positive");
    reject_if!(
        service_fee != check!(parse_amount(&service.service_fee)),
        "The service fee must be the escrow service's fee"
    );
    // This DNA (booking agreements v2) accepts v2 terms only; v1 terms keep their meaning on the
    // Alpha 1.3 network and in every reader, but are never written here.
    let Some(v2) = &terms.v2 else {
        return Ok(ValidateCallbackResult::Invalid(
            "[POLICY_REQUIRED] This network accepts booking agreements v2 terms only".into(),
        ));
    };
    let _ = (deposit, total, late);
    crate::validate_terms_v2(terms, v2, &request_record, &request, response_record.action().timestamp(), service_fee)
}

/// The v1 checks of `PaymentTerms` (Alpha 1.3), kept for reference and tests: the guest pays the
/// fee and the deadlines follow `derive_terms`.
pub fn validate_payment_terms_v1_amounts(
    terms: &PaymentTerms,
    request: &crate::BookingRequest,
    accepted_at: Timestamp,
    service_fee_of_service: i128,
) -> ExternResult<ValidateCallbackResult> {
    let accommodation = check!(parse_amount(&terms.accommodation));
    let deposit = check!(parse_amount(&terms.deposit));
    let service_fee = check!(parse_amount(&terms.service_fee));
    let total = check!(parse_amount(&terms.total));
    let late = check!(parse_amount(&terms.late_cancel_host_amount));
    reject_if!(accommodation <= 0, "The accommodation amount must be positive");
    reject_if!(
        total != accommodation + deposit + service_fee,
        "total must equal accommodation + deposit + service_fee"
    );
    reject_if!(service_fee != service_fee_of_service, "The service fee must be the escrow service's fee");

    let Some(policy) = escrow_policy(&terms.policy) else {
        return Ok(ValidateCallbackResult::Invalid(format!("Unknown escrow policy {:?}", terms.policy)));
    };
    let derived = derive_terms(policy, request.check_in, request.check_out, accepted_at, accommodation);
    reject_if!(late != derived.late_cancel_host_amount, "late_cancel_host_amount does not follow {}", policy.id);
    reject_if!(
        terms.cancel_deadline != derived.cancel_deadline
            || terms.payment_deadline != derived.payment_deadline
            || terms.host_settle_after != derived.host_settle_after,
        "The deadlines do not follow {}",
        policy.id
    );
    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_booking_event(
    action: &TypedAction<EntryCreationData>,
    event: &BookingEvent,
) -> ExternResult<ValidateCallbackResult> {
    reject_if!(!event.note.is_empty(), "{}", crate::PRIVATE_TEXT_ONLY);
    let (terms_record, terms) = check!(must_get_payment_terms(&event.terms_hash)?);
    reject_if!(terms.request_hash != event.request_hash, "The event's terms belong to another booking");
    let (request_record, _) = check!(must_get_booking_request(&event.request_hash)?);
    let author = action.author();
    let is_guest = request_record.action().author() == author;
    let is_host = terms_record.action().author() == author;
    let is_executor = &terms.executor == author;
    let at = action.timestamp();

    if let Some(v2) = &terms.v2 {
        match &event.kind {
            BookingEventKind::CheckedOut => {
                return Ok(ValidateCallbackResult::Invalid(
                    "[CHECK_OUT_BEFORE_CHECK_IN] v2 checkout names its check-in (CheckedOutV2)".into(),
                ));
            }
            BookingEventKind::CheckedIn => {
                reject_if!(
                    at.as_micros() < v2.check_in_at.as_micros() - crate::EARLY_CHECK_IN_MICROS,
                    "[CHECK_IN_TOO_EARLY] Check-in opens 12 hours before the arrival time"
                );
                reject_if!(at > v2.check_out_at, "The stay has ended; check-in is no longer possible");
            }
            BookingEventKind::CheckedOutV2 { checked_in } => {
                reject_if!(!is_guest && !is_host, "Only the guest or the host can confirm check-out");
                let (ci_record, ci) = check!(crate::must_get_booking_event(checked_in)?);
                reject_if!(
                    ci.request_hash != event.request_hash || ci.kind != BookingEventKind::CheckedIn,
                    "[CHECK_OUT_BEFORE_CHECK_IN] A checkout names a check-in of the same booking"
                );
                reject_if!(ci_record.action().timestamp() > at, "[CHECK_OUT_BEFORE_CHECK_IN] Check in before checking out");
                return Ok(ValidateCallbackResult::Valid);
            }
            BookingEventKind::DepositReleased => {
                reject_if!(!is_host, "Only the host can release the deposit");
                return Ok(ValidateCallbackResult::Valid);
            }
            BookingEventKind::DepositClaimed { amount, category } => {
                reject_if!(!is_host, "Only the host can claim from the deposit");
                let claim = check!(parse_amount(amount));
                reject_if!(
                    claim == 0 || claim > check!(parse_amount(&terms.deposit)),
                    "[CLAIM_TOO_LARGE] A claim is more than 0 and at most the security deposit"
                );
                reject_if!(
                    !crate::DEPOSIT_CLAIM_CATEGORIES.contains(&category.as_str()),
                    "A claim's public category is one of {:?}; send the details privately",
                    crate::DEPOSIT_CLAIM_CATEGORIES
                );
                reject_if!(at > v2.inspection_ends, "[INSPECTION_OVER] The inspection period has ended");
                return Ok(ValidateCallbackResult::Valid);
            }
            BookingEventKind::DepositClaimAccepted => {
                reject_if!(!is_guest, "Only the guest can accept a deposit claim");
                return Ok(ValidateCallbackResult::Valid);
            }
            _ => {}
        }
    } else if matches!(
        event.kind,
        BookingEventKind::CheckedOutV2 { .. }
            | BookingEventKind::DepositReleased
            | BookingEventKind::DepositClaimed { .. }
            | BookingEventKind::DepositClaimAccepted
    ) {
        return Ok(ValidateCallbackResult::Invalid("Deposit inspection events need v2 terms".into()));
    }

    match &event.kind {
        BookingEventKind::PaymentAuthorised { unyt_agreement, unyt_spend } => {
            reject_if!(!is_guest, "Only the guest can authorise the payment");
            reject_if!(
                !is_b64_hash(unyt_agreement, "uhCkk") || !is_b64_hash(unyt_spend, "uhCkk"),
                "unyt_agreement and unyt_spend must be base64 ActionHashes"
            );
        }
        BookingEventKind::CheckedIn | BookingEventKind::CheckedOut => {
            reject_if!(!is_guest && !is_host, "Only the guest or the host can confirm check-in or check-out");
        }
        BookingEventKind::DisputeOpened { reason } => {
            reject_if!(!is_guest && !is_host, "Only the guest or the host can open a dispute");
            // Public: a category only. The details go to the other party privately.
            reject_if!(
                !crate::DISPUTE_CATEGORIES.contains(&reason.as_str()),
                "A dispute's public reason is one of {:?}; send the details privately",
                crate::DISPUTE_CATEGORIES
            );
        }
        BookingEventKind::EscrowExecuted { unyt_rave, outcome, paid_host, paid_guest, paid_fee, locked } => {
            reject_if!(!is_executor, "Only the booking's escrow executor can record an escrow execution");
            reject_if!(!is_b64_hash(unyt_rave, "uhCkk"), "unyt_rave must be a base64 ActionHash");
            reject_if!(!ESCROW_OUTCOMES.contains(&outcome.as_str()), "Unknown escrow outcome {outcome:?}");
            for amount in [paid_host, paid_guest, paid_fee, locked] {
                check!(parse_amount(amount));
            }
            let total = check!(parse_amount(&terms.total));
            reject_if!(
                check!(parse_amount(paid_host)) + check!(parse_amount(paid_fee)) > total,
                "An escrow cannot pay the host and fee more than the booking total"
            );
        }
        BookingEventKind::ExecutionFailed { reason } => {
            reject_if!(!is_executor, "Only the booking's escrow executor can record a failed execution");
            reject_if!(reason.chars().count() > MAX_NOTE_CHARS, "Reasons are limited to {MAX_NOTE_CHARS} characters");
        }
        // Handled above for v2 terms.
        BookingEventKind::CheckedOutV2 { .. }
        | BookingEventKind::DepositReleased
        | BookingEventKind::DepositClaimed { .. }
        | BookingEventKind::DepositClaimAccepted => {}
    }
    Ok(ValidateCallbackResult::Valid)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn price(unit_price: &str, total_equivalent: &str) -> PriceReference {
        PriceReference {
            conversion_sheet: format!("uhCkk{}", "A".repeat(48)),
            source: "coingecko:holotoken".into(),
            asset: "HOT (stand-in for HoloFuel)".into(),
            display_currency: "GBP".into(),
            unit_price: unit_price.into(),
            total_equivalent: total_equivalent.into(),
            priced_at: Timestamp::from_micros(1),
        }
    }

    #[test]
    fn price_reference_must_convert_the_total_exactly() {
        let now = Timestamp::from_micros(2);
        // 205 GBP at 0.00022377 GBP per HOT = 916119.229566 HOT (rounded down to 6 places).
        assert_eq!(price_reference_problem(&price("0.00022377", "916119.229566"), "205", &now), None);
        assert!(price_reference_problem(&price("0.00022377", "916119.229567"), "205", &now).is_some());
        assert!(price_reference_problem(&price("0.00022377", "900000"), "205", &now).is_some());
        assert!(price_reference_problem(&price("0", "0"), "205", &now).is_some());
        assert!(price_reference_problem(&price("1e-4", "1"), "205", &now).is_some());
        let mut late = price("0.00022377", "916119.229566");
        late.priced_at = Timestamp::from_micros(3);
        assert!(price_reference_problem(&late, "205", &now).is_some(), "priced after the terms");
    }

    #[test]
    fn each_fiat_currency_has_its_own_escrow_currency() {
        assert_eq!(escrow_currency_for("EUR"), Some("HHT-EUR"));
        assert_eq!(fiat_for_escrow_currency("HHT-USD"), Some("USD"));
        assert_eq!(escrow_currency_for("HF"), None);
        assert_eq!(fiat_for_escrow_currency("HHT"), None);
    }

    #[test]
    fn amounts_round_trip_exactly() {
        for (s, m) in [("0", 0), ("150", 150_000_000), ("0.5", 500_000), ("12.000001", 12_000_001)] {
            assert_eq!(parse_amount(s).unwrap(), m);
            assert_eq!(format_amount(m), s);
        }
        for bad in ["", "-1", "1.", ".5", "1.0000001", "1e3", "NaN", "1,5", " 1"] {
            assert!(parse_amount(bad).is_err(), "{bad:?} must be refused");
        }
    }

    #[test]
    fn example_booking_terms_follow_flexible_v1() {
        let day = MICROS_PER_DAY;
        let check_in = Timestamp::from_micros(1_800_000_000_000_000);
        let check_out = Timestamp::from_micros(check_in.as_micros() + 3 * day);
        let accepted = Timestamp::from_micros(check_in.as_micros() - 10 * day);
        let accommodation = parse_amount("150").unwrap();
        let d = derive_terms(escrow_policy("flexible_v1").unwrap(), check_in, check_out, accepted, accommodation);
        assert_eq!(format_amount(d.late_cancel_host_amount), "75");
        assert_eq!(d.cancel_deadline.as_micros(), check_in.as_micros() - day);
        assert_eq!(d.payment_deadline.as_micros(), accepted.as_micros() + 2 * day);
        assert_eq!(d.host_settle_after.as_micros(), check_out.as_micros() + day);
        let total = accommodation + parse_amount("50").unwrap() + parse_amount("5").unwrap();
        assert_eq!(format_amount(total), "205");
    }

    #[test]
    fn payment_deadline_never_passes_check_in() {
        let check_in = Timestamp::from_micros(10 * MICROS_PER_DAY);
        let accepted = Timestamp::from_micros(9 * MICROS_PER_DAY + 1);
        let d = derive_terms(ESCROW_POLICIES[2], check_in, check_in, accepted, 1);
        assert_eq!(d.payment_deadline, check_in);
        assert_eq!(d.late_cancel_host_amount, 1);
    }
}
