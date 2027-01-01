//! Booking payments through a Unyt escrow: discovery of escrow services, quotes, the host's
//! payment terms, signed booking events, and the derived booking/payment state.
//!
//! The money moves on the Unyt network. This zome keeps the booking side and an index of what
//! happened there; `get_booking_payment` derives one state from both. See
//! `docs/UNYT_INTEGRATION.md` for the full lifecycle and the trust model.

use hdk::prelude::*;
use rentals_integrity::*;

use crate::booking::{booking_response_record, respond, RespondToBookingInput};
use crate::listing::latest_listing_record;
use crate::pricing::*;
use crate::{decode_entry, guest_error, must_get_record, records_for_links};

// ── Escrow services ─────────────────────────────────────────────────────────────────────────

fn escrow_services_anchor() -> ExternResult<EntryHash> {
    Path::from(ESCROW_SERVICES_PATH).path_entry_hash()
}

/// An executor announces the escrow service it runs. Returns the new record.
#[hdk_extern]
pub fn publish_escrow_service(service: EscrowService) -> ExternResult<Record> {
    let hash = create_entry(&EntryTypes::EscrowService(service))?;
    create_link(
        escrow_services_anchor()?,
        hash.clone(),
        LinkTypes::EscrowServices,
        (),
    )?;
    must_get_record(hash, true)
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct EscrowServiceView {
    pub service_hash: ActionHash,
    pub executor: AgentPubKey,
    pub service: EscrowService,
}

#[hdk_extern]
pub fn get_escrow_services() -> ExternResult<Vec<EscrowServiceView>> {
    let links = get_links(
        LinkQuery::try_new(escrow_services_anchor()?, LinkTypes::EscrowServices)?,
        GetStrategy::Network,
    )?;
    let mut views = Vec::new();
    for record in records_for_links(links, false)? {
        if let Ok(service) = decode_entry::<EscrowService>(&record) {
            views.push(EscrowServiceView {
                service_hash: record.action_address().clone(),
                executor: record.action().author().clone(),
                service,
            });
        }
    }
    views.sort_by_key(|v| std::cmp::Reverse(v.service_hash.clone()));
    Ok(views)
}

// ── Quotes ──────────────────────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct QuoteInput {
    pub listing_hash: ActionHash,
    pub check_in: Timestamp,
    pub check_out: Timestamp,
    pub escrow_service_hash: ActionHash,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct PaymentQuote {
    /// The escrow currency, e.g. HHT-EUR.
    pub currency: String,
    /// Its Unyt unit index.
    pub unit_index: u8,
    /// The listing's currency (1 HHT-EUR is quoted as 1 EUR).
    pub display_currency: String,
    pub nights: u32,
    /// The listing's nightly (base) rate.
    pub nightly: String,
    /// The host's accommodation entitlement: discounted nights + cleaning fee. This is the
    /// `accommodation` of the terms the host would sign.
    pub accommodation: String,
    pub deposit: String,
    pub service_fee: String,
    pub total: String,
    pub policy: String,
    /// The signed terms' late-cancellation amount (`accommodation` × policy share). The escrow
    /// pays `breakdown.late_cancel_host_payout`, which never includes the cleaning fee.
    pub late_cancel_host_amount: String,
    pub cancel_deadline: Timestamp,
    pub host_settle_after: Timestamp,
    pub test_network: bool,
    /// The itemised price (`hh-pricing-v2`).
    pub breakdown: PriceBreakdown,
    /// The listing revision the price was read from.
    pub listing_revision: ActionHash,
}

/// A listing's `nightly_price` (an `f64` in the integrity schema) rounded once to integer
/// micro-units. Every later amount is integer arithmetic on the result.
#[cfg(test)]
pub(crate) fn nightly_micros(price: f64) -> Option<i128> {
    listed_micros(price, "nightly price").ok().flatten()
}

/// The amounts of a nightly-price-only escrow quote, in micro-units of the escrow unit.
#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct QuoteAmounts {
    pub nights: u32,
    pub nightly: i128,
    pub accommodation: i128,
    pub deposit: i128,
    pub fee: i128,
}

/// The original escrow quote (nightly price × nights, deposit, fee), which is `price_stay` for a
/// listing with no weekend rates, custom prices, cleaning fee or discounts. Kept so the original
/// shared fixture (`escrow_quotes`) keeps proving that such listings price exactly as before.
#[cfg(test)]
pub(crate) fn quote_amounts(
    nightly_price: f64,
    check_in: Timestamp,
    check_out: Timestamp,
    deposit_nights: u32,
    service_fee: &str,
) -> Result<QuoteAmounts, String> {
    let none = std::collections::BTreeMap::new();
    let rules = PriceRules {
        nightly_price,
        weekend_multiplier: None,
        custom_day_prices: &none,
        cleaning_fee: 0.0,
        discounts: None,
    };
    let (_, a) = price_stay(&rules, check_in, check_out, deposit_nights, service_fee, 0)?;
    Ok(QuoteAmounts {
        nights: a.nights,
        nightly: a.base_rate,
        accommodation: a.host_accommodation,
        deposit: a.deposit,
        fee: a.fee,
    })
}

fn quote_for(
    listing_record: &Record,
    listing: &Listing,
    check_in: Timestamp,
    check_out: Timestamp,
    accepted_at: Timestamp,
    service: &EscrowService,
) -> ExternResult<(PaymentQuote, DerivedTerms)> {
    if escrow_currency_for(&listing.currency) != Some(service.currency.as_str()) {
        return Err(guest_error(match escrow_currency_for(&listing.currency) {
            Some(wanted) => format!(
                "This listing is priced in {}: it needs an escrow service in {wanted}, not {}",
                listing.currency, service.currency
            ),
            None => format!(
                "Escrow payments are not available for listings priced in {}",
                listing.currency
            ),
        }));
    }
    let policy = escrow_policy_for(listing.cancellation_policy);
    let (breakdown, amounts) = price_stay(
        &PriceRules::of(listing),
        check_in,
        check_out,
        service.deposit_nights,
        &service.service_fee,
        policy.late_cancel_host_bps,
    )
    .map_err(guest_error)?;
    let derived = derive_terms(
        policy,
        check_in,
        check_out,
        accepted_at,
        amounts.host_accommodation,
    );
    Ok((
        PaymentQuote {
            currency: service.currency.clone(),
            unit_index: service.unit_index,
            display_currency: listing.currency.clone(),
            nights: amounts.nights,
            nightly: format_amount(amounts.base_rate),
            accommodation: format_amount(amounts.host_accommodation),
            deposit: format_amount(amounts.deposit),
            service_fee: format_amount(amounts.fee),
            total: format_amount(amounts.total),
            policy: policy.id.to_string(),
            late_cancel_host_amount: format_amount(derived.late_cancel_host_amount),
            cancel_deadline: derived.cancel_deadline,
            host_settle_after: derived.host_settle_after,
            test_network: service.test_network,
            breakdown,
            listing_revision: listing_record.action_address().clone(),
        },
        derived,
    ))
}

fn get_service(hash: &ActionHash) -> ExternResult<(Record, EscrowService)> {
    let record = must_get_record(hash.clone(), false)?;
    let service = decode_entry::<EscrowService>(&record)?;
    Ok((record, service))
}

/// The currency a booking is priced in (its listing's), so a client can pick the escrow service
/// that settles in it (`EscrowService.currency` HHT-GBP for GBP, and so on).
#[hdk_extern]
pub fn get_booking_currency(request_hash: ActionHash) -> ExternResult<String> {
    let request: BookingRequest = decode_entry(&must_get_record(request_hash, false)?)?;
    let listing_record = latest_listing_record(request.listing_hash, false)?
        .ok_or_else(|| guest_error("Listing not found"))?;
    Ok(decode_entry::<Listing>(&listing_record)?.currency)
}

/// What a stay would cost, itemised, before it is requested.
#[hdk_extern]
pub fn quote_booking_payment(input: QuoteInput) -> ExternResult<PaymentQuote> {
    let listing_record = latest_listing_record(input.listing_hash, false)?
        .ok_or_else(|| guest_error("Listing not found"))?;
    let listing: Listing = decode_entry(&listing_record)?;
    let (_, service) = get_service(&input.escrow_service_hash)?;
    Ok(quote_for(
        &listing_record,
        &listing,
        input.check_in,
        input.check_out,
        sys_time()?,
        &service,
    )?
    .0)
}

// ── Host: accept with terms ─────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct AcceptWithEscrowInput {
    pub request_hash: ActionHash,
    pub escrow_service_hash: ActionHash,
    #[serde(default)]
    pub note: String,
    /// The pricing oracle's current price, read by the host's client from Unyt (DEMO pricing).
    #[serde(default)]
    pub price: Option<PriceInput>,
}

/// A price read from the HomesDemo Test pricing oracle's conversion sheet. The zome converts the
/// booking total with it and stores the result as the terms' `PriceReference`.
/// DEMO: HOT stands in for HoloFuel. TODO(release): use actual HoloFuel pricing.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct PriceInput {
    pub conversion_sheet: String,
    pub source: String,
    pub asset: String,
    pub display_currency: String,
    pub unit_price: String,
    pub priced_at: Timestamp,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct AcceptWithEscrowOutput {
    pub response_hash: ActionHash,
    pub terms_hash: ActionHash,
    pub terms: PaymentTerms,
}

/// The host accepts a request and publishes its payment terms in the same commit, so an
/// accepted booking on the escrow path always has terms. The dates are provisionally held
/// until `payment_deadline`.
#[hdk_extern]
pub fn accept_booking_with_escrow(
    input: AcceptWithEscrowInput,
) -> ExternResult<AcceptWithEscrowOutput> {
    // This network accepts v2 terms only (docs/BOOKING_AGREEMENTS_V2.md §11).
    let output = crate::bookings_v2::accept_booking_v2(crate::bookings_v2::AcceptV2Input {
        request_hash: input.request_hash.clone(),
        escrow_service_hash: Some(input.escrow_service_hash.clone()),
        note: input.note,
    })?;
    let _ = input.price;
    match (output.terms_hash, output.terms) {
        (Some(terms_hash), Some(terms)) => Ok(AcceptWithEscrowOutput { response_hash: output.response_hash, terms_hash, terms }),
        _ => Err(crate::policy::coded(
            "POLICY_REQUIRED",
            "This request was made without a booking policy that requires escrow, so it cannot be accepted with escrow; accept it without escrow (respond_to_booking) or ask the guest to request again under the listing's policy. Nothing was written.",
        )),
    }
}

/// The v1 acceptance with terms (Alpha 1.3), kept for reference: its terms are refused by this
/// network's validation.
#[allow(dead_code)]
fn accept_booking_with_escrow_v1(
    input: AcceptWithEscrowInput,
) -> ExternResult<AcceptWithEscrowOutput> {
    let response_record = respond(
        RespondToBookingInput {
            request_hash: input.request_hash.clone(),
            decision: BookingDecision::Accepted,
            note: input.note,
        },
        true,
    )?;
    let (terms_hash, terms) = create_terms(
        &input.request_hash,
        &response_record,
        &input.escrow_service_hash,
        input.price,
    )?;
    Ok(AcceptWithEscrowOutput {
        response_hash: response_record.action_address().clone(),
        terms_hash,
        terms,
    })
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SetPaymentTermsInput {
    pub request_hash: ActionHash,
    pub escrow_service_hash: ActionHash,
    #[serde(default)]
    pub price: Option<PriceInput>,
}

/// Publishes terms for a booking the host already accepted without them. Idempotent.
#[hdk_extern]
pub fn set_payment_terms(input: SetPaymentTermsInput) -> ExternResult<AcceptWithEscrowOutput> {
    if let Some((terms_hash, terms)) = payment_terms_for(&input.request_hash)? {
        return Ok(AcceptWithEscrowOutput {
            response_hash: terms.accepted_response_hash.clone(),
            terms_hash,
            terms,
        });
    }
    // v2: adding escrow after a plain acceptance cannot be told apart from "terms not seen yet"
    // by a reader, so it is refused (docs/BOOKING_AGREEMENTS_V2.md §4, optional escrow).
    return Err(crate::policy::coded(
        "ESCROW_NOT_DISCLOSED",
        "Escrow cannot be added after a booking was accepted without it",
    ));
    #[allow(unreachable_code)]
    let response_record = booking_response_record(&input.request_hash)?
        .ok_or_else(|| guest_error("This request has not been accepted"))?;
    let (terms_hash, terms) = create_terms(
        &input.request_hash,
        &response_record,
        &input.escrow_service_hash,
        input.price,
    )?;
    Ok(AcceptWithEscrowOutput {
        response_hash: response_record.action_address().clone(),
        terms_hash,
        terms,
    })
}

fn create_terms(
    request_hash: &ActionHash,
    response_record: &Record,
    service_hash: &ActionHash,
    price: Option<PriceInput>,
) -> ExternResult<(ActionHash, PaymentTerms)> {
    let response: BookingResponse = decode_entry(response_record)?;
    if response.decision != BookingDecision::Accepted {
        return Err(guest_error("Payment terms need an accepted booking"));
    }
    let request: BookingRequest = decode_entry(&must_get_record(request_hash.clone(), false)?)?;
    let listing_record = latest_listing_record(request.listing_hash.clone(), false)?
        .ok_or_else(|| guest_error("Listing not found"))?;
    let listing: Listing = decode_entry(&listing_record)?;
    let (service_record, service) = get_service(service_hash)?;
    let (quote, derived) = quote_for(
        &listing_record,
        &listing,
        request.check_in,
        request.check_out,
        response_record.action().timestamp(),
        &service,
    )?;
    let price_reference = match price {
        None => None,
        Some(p) => {
            if p.display_currency != listing.currency {
                return Err(guest_error(format!(
                    "The price is in {} but this listing is priced in {}",
                    p.display_currency, listing.currency
                )));
            }
            let unit = parse_price(&p.unit_price).map_err(guest_error)?;
            let total = parse_amount(&quote.total).map_err(guest_error)?;
            if unit <= 0 {
                return Err(guest_error("The oracle price must be positive"));
            }
            let equivalent = total
                .checked_mul(1_000_000_000_000_000_000)
                .map(|t| t / unit)
                .ok_or_else(|| guest_error("Price conversion out of range"))?;
            Some(PriceReference {
                conversion_sheet: p.conversion_sheet,
                source: p.source,
                asset: p.asset,
                display_currency: p.display_currency,
                unit_price: p.unit_price,
                total_equivalent: format_amount(equivalent),
                priced_at: p.priced_at,
            })
        }
    };
    let terms = PaymentTerms {
        request_hash: request_hash.clone(),
        accepted_response_hash: response_record.action_address().clone(),
        escrow_service_hash: service_hash.clone(),
        executor: service_record.action().author().clone(),
        fee_receiver: service.fee_receiver.clone(),
        currency: quote.currency,
        unit_index: quote.unit_index,
        accommodation: quote.accommodation,
        deposit: quote.deposit,
        service_fee: quote.service_fee,
        total: quote.total,
        policy: quote.policy,
        late_cancel_host_amount: quote.late_cancel_host_amount,
        payment_deadline: derived.payment_deadline,
        cancel_deadline: derived.cancel_deadline,
        host_settle_after: derived.host_settle_after,
        price_reference,
        v2: None,
    };
    let terms_hash = create_entry(&EntryTypes::PaymentTerms(terms.clone()))?;
    // The itemised quote the terms were written from travels in the tag of the host's link to
    // them, in the same commit: as fixed as the terms, with no change to the integrity zome.
    let agreed = AgreedQuote {
        listing_hash: request.listing_hash.clone(),
        listing_revision: quote.listing_revision.clone(),
        breakdown: quote.breakdown.clone(),
        v2: None,
    };
    create_link(
        request_hash.clone(),
        terms_hash.clone(),
        LinkTypes::BookingRequestToPaymentTerms,
        encode_quote_tag(&agreed)?,
    )?;
    create_link(
        terms.executor.clone(),
        terms_hash.clone(),
        LinkTypes::ExecutorToPaymentTerms,
        (),
    )?;
    Ok((terms_hash, terms))
}

/// The earliest valid terms for a request (validation allows only the accepting host to write
/// them, and the coordinator writes them once).
pub(crate) fn payment_terms_for(
    request_hash: &ActionHash,
) -> ExternResult<Option<(ActionHash, PaymentTerms)>> {
    let mut links = get_links(
        LinkQuery::try_new(
            request_hash.clone(),
            LinkTypes::BookingRequestToPaymentTerms,
        )?,
        GetStrategy::Network,
    )?;
    links.sort_by_key(|l| l.timestamp);
    for record in records_for_links(links, false)? {
        if let Ok(terms) = decode_entry::<PaymentTerms>(&record) {
            return Ok(Some((record.action_address().clone(), terms)));
        }
    }
    Ok(None)
}

// ── Booking events ──────────────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct RecordBookingEventInput {
    pub request_hash: ActionHash,
    pub kind: BookingEventKind,
    #[serde(default)]
    pub note: String,
}

/// Records a signed booking event. Idempotent for escrow executions (keyed by RAVE) and for
/// payment authorisations (keyed by Unyt agreement): a retried call returns the existing one.
#[hdk_extern]
pub fn record_booking_event(input: RecordBookingEventInput) -> ExternResult<Record> {
    let (terms_hash, terms) = payment_terms_for(&input.request_hash)?
        .ok_or_else(|| guest_error("This booking has no payment terms"))?;
    let host = must_get_record(terms_hash.clone(), false)?
        .action()
        .author()
        .clone();
    // Free text never goes on the public event: a dispute publishes a category and its details
    // go to the other party privately; any other note is sent privately too. The executor is not
    // a participant, so a note from it is refused rather than published.
    let mut input = input;
    let mut private_notes: Vec<(MessageKind, String)> = Vec::new();
    if let BookingEventKind::DisputeOpened { reason } = &mut input.kind {
        let details = reason.trim().to_string();
        if !DISPUTE_CATEGORIES.contains(&details.as_str()) {
            private_notes.push((MessageKind::DisputeDetails, details));
            *reason = "other".into();
        }
    }
    let note = std::mem::take(&mut input.note);
    let note_kind = match input.kind {
        BookingEventKind::DisputeOpened { .. } => MessageKind::DisputeDetails,
        BookingEventKind::DepositClaimed { .. } => MessageKind::DepositClaimDetails,
        _ => MessageKind::Text,
    };
    private_notes.push((note_kind, note));
    let events = booking_events(&input.request_hash)?;
    // v2: a checkout names the check-in it follows. Clients may send the plain `CheckedOut`;
    // it becomes `CheckedOutV2` citing the earliest recorded check-in, or is refused.
    if terms.v2.is_some() && input.kind == BookingEventKind::CheckedOut {
        let checked_in = events
            .iter()
            .find(|(_, e)| e.kind == BookingEventKind::CheckedIn)
            .map(|(r, _)| r.action_address().clone())
            .ok_or_else(|| {
                crate::policy::coded("CHECK_OUT_BEFORE_CHECK_IN", "Check in before checking out")
            })?;
        input.kind = BookingEventKind::CheckedOutV2 { checked_in };
    }
    for (record, existing) in &events {
        let duplicate = match (&existing.kind, &input.kind) {
            (
                BookingEventKind::EscrowExecuted { unyt_rave: a, .. },
                BookingEventKind::EscrowExecuted { unyt_rave: b, .. },
            ) => a == b,
            (
                BookingEventKind::PaymentAuthorised {
                    unyt_agreement: a, ..
                },
                BookingEventKind::PaymentAuthorised {
                    unyt_agreement: b, ..
                },
            ) => a == b,
            (BookingEventKind::CheckedIn, BookingEventKind::CheckedIn)
            | (BookingEventKind::CheckedOut, BookingEventKind::CheckedOut)
            | (BookingEventKind::CheckedOutV2 { .. }, BookingEventKind::CheckedOutV2 { .. })
            | (BookingEventKind::DepositReleased, BookingEventKind::DepositReleased)
            | (BookingEventKind::DepositClaimed { .. }, BookingEventKind::DepositClaimed { .. })
            | (BookingEventKind::DepositClaimAccepted, BookingEventKind::DepositClaimAccepted) => {
                record.action().author() == &agent_info()?.agent_initial_pubkey
            }
            _ => false,
        };
        if duplicate {
            return Ok(record.clone());
        }
    }
    // Best-effort ordering for the steps that need a confirmed booking. The escrow itself
    // enforces the financial ordering; this keeps the HomesDemo record coherent.
    let state = derive_state(&terms, &host, &events, sys_time()?);
    match &input.kind {
        // A late PaymentAuthorised is accepted only to name the agreement of a payment the
        // executor already acted on (recovery after the guest's client stopped mid-payment).
        BookingEventKind::PaymentAuthorised { .. }
            if !matches!(
                state.payment_status,
                PaymentStatus::Unpaid | PaymentStatus::PaymentFailed
            ) && state.unyt_agreement.is_some() =>
        {
            return Err(guest_error(
                "This booking's payment has already been authorised",
            ));
        }
        BookingEventKind::CheckedIn | BookingEventKind::CheckedOut
            if !matches!(
                state.booking_status,
                BookingStatus::Confirmed | BookingStatus::CheckedIn | BookingStatus::CheckedOut
            ) =>
        {
            return Err(guest_error(
                "Check-in and check-out need a confirmed booking",
            ));
        }
        BookingEventKind::DisputeOpened { .. }
            if !matches!(
                state.payment_status,
                PaymentStatus::FundsLocked | PaymentStatus::SettlementPending
            ) && state.booking_status != BookingStatus::DepositClaimed =>
        {
            return Err(guest_error("A dispute needs funds held in escrow"));
        }
        BookingEventKind::CheckedOutV2 { .. }
            if !matches!(
                state.booking_status,
                BookingStatus::Confirmed
                    | BookingStatus::CheckedIn
                    | BookingStatus::SettlementPending
            ) =>
        {
            return Err(crate::policy::coded(
                "NOT_CONFIRMED",
                "Check-out needs a confirmed, checked-in booking",
            ));
        }
        BookingEventKind::DepositReleased | BookingEventKind::DepositClaimed { .. }
            if state.booking_status != BookingStatus::Inspection =>
        {
            return Err(guest_error("The deposit is not under inspection"));
        }
        BookingEventKind::DepositClaimed { .. }
            if terms
                .v2
                .as_ref()
                .is_some_and(|v| sys_time().is_ok_and(|n| n > v.inspection_ends)) =>
        {
            return Err(crate::policy::coded(
                "INSPECTION_OVER",
                "The inspection period has ended; the deposit is returned to the guest",
            ));
        }
        BookingEventKind::DepositClaimAccepted
            if state.booking_status != BookingStatus::DepositClaimed =>
        {
            return Err(guest_error("There is no deposit claim to accept"));
        }
        BookingEventKind::CheckedIn
            if terms.v2.as_ref().is_some_and(|v| {
                sys_time().is_ok_and(|n| {
                    n.as_micros() < v.check_in_at.as_micros() - EARLY_CHECK_IN_MICROS
                })
            }) =>
        {
            return Err(crate::policy::coded(
                "CHECK_IN_TOO_EARLY",
                "Check-in opens 12 hours before the arrival time",
            ));
        }
        _ => {}
    }
    let hash = create_entry(&EntryTypes::BookingEvent(BookingEvent {
        request_hash: input.request_hash.clone(),
        terms_hash,
        kind: input.kind,
        note: String::new(),
    }))?;
    create_link(
        input.request_hash.clone(),
        hash.clone(),
        LinkTypes::BookingRequestToEvents,
        (),
    )?;
    for (kind, text) in private_notes {
        crate::message::send_booking_note(&input.request_hash, kind, &text)?;
    }
    must_get_record(hash, true)
}

pub(crate) fn booking_events(
    request_hash: &ActionHash,
) -> ExternResult<Vec<(Record, BookingEvent)>> {
    let links = get_links(
        LinkQuery::try_new(request_hash.clone(), LinkTypes::BookingRequestToEvents)?,
        GetStrategy::Network,
    )?;
    let mut events: Vec<(Record, BookingEvent)> = records_for_links(links, false)?
        .into_iter()
        .filter_map(|record| {
            decode_entry::<BookingEvent>(&record)
                .ok()
                .map(|e| (record, e))
        })
        .collect();
    events.sort_by_key(|(record, _)| record.action().timestamp());
    Ok(events)
}

// ── Derived state ───────────────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
pub enum BookingStatus {
    AwaitingPayment,
    Confirmed,
    CheckedIn,
    CheckedOut,
    SettlementPending,
    Completed,
    Cancelled,
    Expired,
    Disputed,
    /// v2: accommodation settled, deposit held for inspection.
    Inspection,
    /// v2: the host claimed from the deposit.
    DepositClaimed,
    /// v2: the guest disputed the claim.
    DepositDisputed,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
pub enum PaymentStatus {
    Unpaid,
    AuthorisationPending,
    FundsLocked,
    PaymentFailed,
    SettlementPending,
    /// v2: the host and fee are paid; the deposit is still locked.
    DepositHeld,
    Settled,
    PartiallyRefunded,
    Refunded,
    Disputed,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct DerivedState {
    pub booking_status: BookingStatus,
    pub payment_status: PaymentStatus,
    /// The latest escrow outcome the executor recorded, if any.
    pub last_outcome: Option<String>,
    pub unyt_agreement: Option<String>,
    pub guest_checked_in: bool,
    pub host_checked_in: bool,
    pub guest_checked_out: bool,
    pub host_checked_out: bool,
    /// The dates no longer need holding (expired, cancelled or refunded).
    pub releases_dates: bool,
    /// v2: the host's deposit claim, once recorded (amount, category, when).
    #[serde(default)]
    pub deposit_claim: Option<(String, String, Timestamp)>,
    /// v2: the host released the deposit (the executor's run follows).
    #[serde(default)]
    pub deposit_release_requested: bool,
    /// v2: the guest accepted the host's claim (the executor's run follows).
    #[serde(default)]
    pub claim_accepted: bool,
}

/// Folds the signed events, in commit order, into one booking/payment state. Executor events
/// are authoritative for money (they cite a RAVE every participant can check on Unyt).
pub fn derive_state(
    terms: &PaymentTerms,
    host: &AgentPubKey,
    events: &[(Record, BookingEvent)],
    now: Timestamp,
) -> DerivedState {
    derive_state_from(
        terms,
        host,
        events.iter().map(|(record, event)| EventFact {
            author: record.action().author(),
            kind: &event.kind,
            at: record.action().timestamp(),
        }),
        now,
    )
}

/// One signed event as `derive_state_from` reads it.
pub struct EventFact<'a> {
    pub author: &'a AgentPubKey,
    pub kind: &'a BookingEventKind,
    pub at: Timestamp,
}

/// [`derive_state`] over events already in commit order, from whatever records hold them.
pub fn derive_state_from<'a>(
    terms: &PaymentTerms,
    host: &AgentPubKey,
    events: impl IntoIterator<Item = EventFact<'a>>,
    now: Timestamp,
) -> DerivedState {
    let mut s = DerivedState {
        booking_status: BookingStatus::AwaitingPayment,
        payment_status: PaymentStatus::Unpaid,
        last_outcome: None,
        unyt_agreement: None,
        guest_checked_in: false,
        host_checked_in: false,
        guest_checked_out: false,
        host_checked_out: false,
        releases_dates: false,
        deposit_claim: None,
        deposit_release_requested: false,
        claim_accepted: false,
    };
    for event in events {
        let by_executor = event.author == &terms.executor;
        let by_host = event.author == host;
        match event.kind {
            BookingEventKind::PaymentAuthorised { unyt_agreement, .. } => {
                if s.payment_status == PaymentStatus::Unpaid
                    || s.payment_status == PaymentStatus::PaymentFailed
                {
                    s.payment_status = PaymentStatus::AuthorisationPending;
                    s.unyt_agreement = Some(unyt_agreement.clone());
                } else if s.unyt_agreement.is_none() {
                    // Recovery backfill: the guest's client parked the payment but stopped before
                    // recording it, and the executor has since run the agreement. The late event
                    // only names the agreement; it never moves a money state (only executor
                    // events do).
                    s.unyt_agreement = Some(unyt_agreement.clone());
                }
            }
            BookingEventKind::CheckedIn => {
                if by_host {
                    s.host_checked_in = true
                } else {
                    s.guest_checked_in = true
                }
                if s.booking_status == BookingStatus::Confirmed {
                    s.booking_status = BookingStatus::CheckedIn;
                }
            }
            BookingEventKind::CheckedOut | BookingEventKind::CheckedOutV2 { .. } => {
                if by_host {
                    s.host_checked_out = true
                } else {
                    s.guest_checked_out = true
                }
                if matches!(
                    s.booking_status,
                    BookingStatus::Confirmed | BookingStatus::CheckedIn
                ) {
                    s.booking_status = BookingStatus::SettlementPending;
                    s.payment_status = PaymentStatus::SettlementPending;
                }
            }
            BookingEventKind::DisputeOpened { .. } => {
                if matches!(
                    s.payment_status,
                    PaymentStatus::FundsLocked | PaymentStatus::SettlementPending
                ) {
                    s.booking_status = BookingStatus::Disputed;
                    s.payment_status = PaymentStatus::Disputed;
                } else if s.booking_status == BookingStatus::DepositClaimed && !by_host {
                    s.booking_status = BookingStatus::DepositDisputed;
                    s.payment_status = PaymentStatus::Disputed;
                }
            }
            BookingEventKind::DepositReleased if by_host => {
                if s.booking_status == BookingStatus::Inspection {
                    s.deposit_release_requested = true;
                }
            }
            BookingEventKind::DepositClaimed { amount, category } if by_host => {
                if s.booking_status == BookingStatus::Inspection && s.deposit_claim.is_none() {
                    s.deposit_claim = Some((amount.clone(), category.clone(), event.at));
                }
            }
            BookingEventKind::DepositClaimAccepted if !by_host && !by_executor => {
                if s.booking_status == BookingStatus::DepositClaimed {
                    s.claim_accepted = true;
                }
            }
            BookingEventKind::ExecutionFailed { .. } if by_executor => {
                if s.payment_status == PaymentStatus::AuthorisationPending {
                    s.payment_status = PaymentStatus::PaymentFailed;
                }
            }
            BookingEventKind::EscrowExecuted { outcome, .. } if by_executor => {
                s.last_outcome = Some(outcome.clone());
                match outcome.as_str() {
                    "locked" => {
                        s.payment_status = PaymentStatus::FundsLocked;
                        s.booking_status = BookingStatus::Confirmed;
                    }
                    "settled" => {
                        s.payment_status = PaymentStatus::Settled;
                        s.booking_status = BookingStatus::Completed;
                    }
                    "dispute_resolved" => {
                        s.payment_status = PaymentStatus::Settled;
                        s.booking_status = BookingStatus::Completed;
                    }
                    "disputed" => {
                        s.payment_status = PaymentStatus::Disputed;
                        s.booking_status = BookingStatus::Disputed;
                    }
                    "guest_cancelled_late" => {
                        s.payment_status = PaymentStatus::PartiallyRefunded;
                        s.booking_status = BookingStatus::Cancelled;
                    }
                    "host_cancelled_full_refund"
                    | "guest_cancelled_full_refund"
                    | "cancelled_before_confirmation" => {
                        s.payment_status = PaymentStatus::Refunded;
                        s.booking_status = BookingStatus::Cancelled;
                    }
                    "expired" => {
                        s.payment_status = PaymentStatus::Refunded;
                        s.booking_status = BookingStatus::Expired;
                    }
                    "accommodation_settled" => {
                        s.payment_status = PaymentStatus::DepositHeld;
                        s.booking_status = BookingStatus::Inspection;
                    }
                    "deposit_claimed" => {
                        s.payment_status = PaymentStatus::DepositHeld;
                        s.booking_status = BookingStatus::DepositClaimed;
                    }
                    "deposit_disputed" => {
                        s.payment_status = PaymentStatus::Disputed;
                        s.booking_status = BookingStatus::DepositDisputed;
                    }
                    "deposit_released" | "deposit_claim_settled" | "deposit_dispute_resolved" => {
                        s.payment_status = PaymentStatus::Settled;
                        s.booking_status = BookingStatus::Completed;
                    }
                    _ => {} // "held", "late_payment_returned": no change of state
                }
            }
            _ => {}
        }
    }
    // An unpaid reservation lapses at its payment deadline without anyone having to act. v2
    // terms wait for the lock deadline, so a payment still in flight is not shown as expired.
    let lapses_at = terms
        .v2
        .as_ref()
        .map_or(terms.payment_deadline, |v| v.lock_deadline);
    if s.payment_status == PaymentStatus::Unpaid && now > lapses_at {
        s.booking_status = BookingStatus::Expired;
    }
    s.releases_dates = matches!(
        s.booking_status,
        BookingStatus::Cancelled | BookingStatus::Expired
    );
    s
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct BookingPaymentView {
    pub request_hash: ActionHash,
    pub guest: AgentPubKey,
    pub host: AgentPubKey,
    pub check_in: Timestamp,
    pub check_out: Timestamp,
    pub terms_hash: ActionHash,
    pub terms: PaymentTerms,
    pub events: Vec<BookingEventView>,
    pub state: DerivedState,
    /// How the signed terms were priced, for this reader (see [`PricingTerms`]).
    pub pricing: PricingTerms,
    /// The itemised quote the host's terms were written from, when one is visible.
    pub agreed_quote: Option<AgreedQuote>,
    /// What contradicts the signed terms in that quote (empty unless `pricing` is `Inconsistent`).
    pub quote_problems: Vec<String>,
    /// What the escrow pays the host if the guest cancels late: the quote's
    /// `late_cancel_host_payout` for itemised terms, the signed amount for legacy terms.
    pub late_cancel_host_payout: Option<String>,
}

/// A visible link from a booking request to payment terms: target, author, tag.
pub(crate) type TermsLinkTag = (AnyLinkableHash, AgentPubKey, Vec<u8>);

/// How the terms in `terms_record` were priced, from the host's links to them.
pub(crate) fn pricing_of(
    request: &BookingRequest,
    terms_record: &Record,
    terms: &PaymentTerms,
    links: &[TermsLinkTag],
) -> (
    PricingTerms,
    Option<AgreedQuote>,
    Vec<String>,
    Option<String>,
) {
    let target = AnyLinkableHash::from(terms_record.action_address().clone());
    let author = terms_record.action().author();
    // Only the terms' author can link them (integrity checks that); checked again here.
    let own: Vec<&TermsLinkTag> = links
        .iter()
        .filter(|(t, a, _)| t == &target && a == author)
        .collect();
    if own.is_empty() {
        return (PricingTerms::Unknown, None, Vec::new(), None);
    }
    match own.iter().find_map(|(_, _, tag)| decode_quote_tag(tag)) {
        None => (
            PricingTerms::Legacy,
            None,
            Vec::new(),
            Some(terms.late_cancel_host_amount.clone()),
        ),
        Some(quote) => {
            let problems = agreed_quote_problems(&quote, terms, request);
            if problems.is_empty() {
                let late = quote.breakdown.late_cancel_host_payout.clone();
                (PricingTerms::Itemised, Some(quote), problems, Some(late))
            } else {
                (PricingTerms::Inconsistent, Some(quote), problems, None)
            }
        }
    }
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct BookingEventView {
    pub event_hash: ActionHash,
    pub author: AgentPubKey,
    pub timestamp: Timestamp,
    pub event: BookingEvent,
}

/// The escrow view of a booking from records already fetched (see `booking::resolve_booking`).
pub(crate) fn payment_view_from(
    request_hash: &ActionHash,
    request_record: &Record,
    request: &BookingRequest,
    terms_record: &Record,
    terms: &PaymentTerms,
    events: &[(Record, BookingEvent)],
    terms_links: &[TermsLinkTag],
    ordinarily_cancelled: bool,
    now: Timestamp,
) -> BookingPaymentView {
    let (pricing, agreed_quote, quote_problems, late_cancel_host_payout) =
        pricing_of(request, terms_record, terms, terms_links);
    let host = terms_record.action().author().clone();
    let mut state = derive_state(terms, &host, events, now);
    // An unpaid booking can still be cancelled the ordinary way (`cancel_booking`); once money
    // is in escrow, cancellation goes through the escrow so the refund follows the policy.
    if state.payment_status == PaymentStatus::Unpaid && ordinarily_cancelled {
        state.booking_status = BookingStatus::Cancelled;
        state.releases_dates = true;
    }
    BookingPaymentView {
        request_hash: request_hash.clone(),
        guest: request_record.action().author().clone(),
        host,
        check_in: request.check_in,
        check_out: request.check_out,
        terms_hash: terms_record.action_address().clone(),
        terms: terms.clone(),
        events: events
            .iter()
            .map(|(record, event)| BookingEventView {
                event_hash: record.action_address().clone(),
                author: record.action().author().clone(),
                timestamp: record.action().timestamp(),
                event: event.clone(),
            })
            .collect(),
        state,
        pricing,
        agreed_quote,
        quote_problems,
        late_cancel_host_payout,
    }
}

/// The escrow view of one booking, or `None` when no payment terms are visible.
pub(crate) fn booking_payment_view(
    request_hash: &ActionHash,
) -> ExternResult<Option<BookingPaymentView>> {
    let Some(request_record) = get(request_hash.clone(), GetOptions::default())? else {
        return Ok(None);
    };
    let resolved = crate::booking::resolve_booking(request_record)?;
    Ok(resolved.payment_view(sys_time()?))
}

#[hdk_extern]
pub fn get_booking_payment(request_hash: ActionHash) -> ExternResult<Option<BookingPaymentView>> {
    booking_payment_view(&request_hash)
}

/// Every booking whose terms name me as escrow executor, newest first.
#[hdk_extern]
pub fn get_escrow_work() -> ExternResult<Vec<BookingPaymentView>> {
    let me = agent_info()?.agent_initial_pubkey;
    let links = get_links(
        LinkQuery::try_new(me, LinkTypes::ExecutorToPaymentTerms)?,
        GetStrategy::Network,
    )?;
    let mut views = Vec::new();
    for record in records_for_links(links, false)? {
        if let Ok(terms) = decode_entry::<PaymentTerms>(&record) {
            if let Some(view) = booking_payment_view(&terms.request_hash)? {
                views.push(view);
            }
        }
    }
    views.sort_by_key(|v| std::cmp::Reverse(v.check_in));
    Ok(views)
}

// ── Independent verification of an agreed quote ──────────────────────────────────────────────

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct QuoteVerification {
    pub pricing: PricingTerms,
    /// Empty when the quote was recomputed from the listing revision it names and matched the
    /// signed terms exactly (or the terms are legacy and carry no quote to check).
    pub problems: Vec<String>,
    /// The breakdown recomputed from that listing revision, the request's dates and the chosen
    /// escrow service.
    pub recomputed: Option<PriceBreakdown>,
}

/// Recomputes a booking's agreed quote from the listing revision it names, so a client can
/// check that the host's signed terms follow the listing's published prices. A later change to
/// the listing does not affect the result: the revision is an immutable record.
#[hdk_extern]
pub fn verify_booking_quote(request_hash: ActionHash) -> ExternResult<QuoteVerification> {
    let view = booking_payment_view(&request_hash)?
        .ok_or_else(|| guest_error("This booking has no payment terms"))?;
    let mut problems = view.quote_problems.clone();
    let Some(agreed) = view.agreed_quote.clone() else {
        return Ok(QuoteVerification {
            pricing: view.pricing,
            problems,
            recomputed: None,
        });
    };
    let request_record = must_get_record(request_hash, false)?;
    let request: BookingRequest = decode_entry(&request_record)?;
    let revision = must_get_record(agreed.listing_revision.clone(), false)?;
    let listing: Listing = decode_entry(&revision)?;
    if revision.action().author() != &view.host {
        problems.push("the quoted listing revision was not written by the host".into());
    }
    if agreed.listing_revision != agreed.listing_hash {
        let updates = get_links(
            LinkQuery::try_new(agreed.listing_hash.clone(), LinkTypes::ListingUpdates)?,
            GetStrategy::Network,
        )?;
        let target = AnyLinkableHash::from(agreed.listing_revision.clone());
        if !updates
            .iter()
            .any(|l| l.target == target && l.author == view.host)
        {
            problems.push("the quoted listing revision is not a revision of this listing".into());
        }
    }
    // Booking agreements v2: re-price exactly as `accept_booking_v2` did, from the listing
    // revision and policy revision the terms name, the request's offer and the escrow service,
    // at the acceptance's time (the instant integrity derives the deadlines from). The offer's
    // applicability to this guest and its redemption count were checked at acceptance (the
    // count on the host's chain) and are not re-derived here.
    if let (Some(tv2), Some(rv2)) = (&view.terms.v2, &request.v2) {
        let accepted_at = must_get_record(view.terms.accepted_response_hash.clone(), false)?
            .action()
            .timestamp();
        let pv = crate::policy::policy_revision(&tv2.policy_revision, &agreed.listing_hash)?;
        let q = crate::bookings_v2::quote_v2_with(
            &revision,
            &listing,
            &agreed.listing_hash,
            Some(pv),
            request.check_in,
            request.check_out,
            request.guests,
            rv2.offer.as_ref(),
            Some(&view.terms.escrow_service_hash),
            None,
            accepted_at,
        )?;
        match &q.agreed {
            Some(a) if a.breakdown == agreed.breakdown && a.v2 == agreed.v2 => {}
            Some(_) => problems.push(
                "the quote differs from what the signed listing and policy revisions price".into(),
            ),
            None => problems.push(format!(
                "the signed listing and policy revisions cannot be priced: {}",
                q.problems
                    .iter()
                    .map(|p| p.message.clone())
                    .collect::<Vec<_>>()
                    .join("; ")
            )),
        }
        return Ok(QuoteVerification {
            pricing: if problems.is_empty() {
                view.pricing
            } else {
                PricingTerms::Inconsistent
            },
            problems,
            recomputed: q.agreed.map(|a| a.breakdown),
        });
    }
    let (_, service) = get_service(&view.terms.escrow_service_hash)?;
    let policy = escrow_policy_for(listing.cancellation_policy);
    if policy.id != view.terms.policy {
        problems.push(format!(
            "the listing revision's policy {} differs from the signed {}",
            policy.id, view.terms.policy
        ));
    }
    let recomputed = match price_stay(
        &PriceRules::of(&listing),
        request.check_in,
        request.check_out,
        service.deposit_nights,
        &service.service_fee,
        policy.late_cancel_host_bps,
    ) {
        Ok((breakdown, _)) => {
            if breakdown != agreed.breakdown {
                problems.push("the quote differs from the listing revision's prices".into());
            }
            Some(breakdown)
        }
        Err(e) => {
            problems.push(format!("the listing revision cannot be priced: {e}"));
            None
        }
    };
    Ok(QuoteVerification {
        pricing: if problems.is_empty() {
            view.pricing
        } else {
            PricingTerms::Inconsistent
        },
        problems,
        recomputed,
    })
}

#[cfg(test)]
mod pricing_fixture_tests {
    use super::*;

    #[derive(serde::Deserialize)]
    struct Fixture {
        escrow_quotes: Vec<Quote>,
    }
    #[derive(serde::Deserialize)]
    struct Quote {
        name: String,
        nightly_f64: f64,
        check_in_us: i64,
        check_out_us: i64,
        deposit_nights: u32,
        service_fee: String,
        expect: Option<Expect>,
        error: Option<String>,
    }
    #[derive(serde::Deserialize)]
    struct Expect {
        nights: u32,
        nightly: String,
        accommodation: String,
        deposit: String,
        service_fee: String,
        total: String,
    }

    #[test]
    fn quote_amounts_match_the_shared_pricing_fixture() {
        let fixture: Fixture = serde_json::from_str(include_str!(
            "../../../../../../unyt/test/fixtures/pricing-scenarios.json"
        ))
        .unwrap();
        assert!(fixture.escrow_quotes.len() >= 10);
        for q in fixture.escrow_quotes {
            let got = quote_amounts(
                q.nightly_f64,
                Timestamp::from_micros(q.check_in_us),
                Timestamp::from_micros(q.check_out_us),
                q.deposit_nights,
                &q.service_fee,
            );
            match (got, q.expect, q.error) {
                (Ok(a), Some(e), None) => {
                    assert_eq!(a.nights, e.nights, "{}", q.name);
                    assert_eq!(format_amount(a.nightly), e.nightly, "{}", q.name);
                    assert_eq!(
                        format_amount(a.accommodation),
                        e.accommodation,
                        "{}",
                        q.name
                    );
                    assert_eq!(format_amount(a.deposit), e.deposit, "{}", q.name);
                    assert_eq!(format_amount(a.fee), e.service_fee, "{}", q.name);
                    assert_eq!(
                        format_amount(a.accommodation + a.deposit + a.fee),
                        e.total,
                        "{}",
                        q.name
                    );
                }
                (Err(err), None, Some(want)) => {
                    assert!(err.contains(&want), "{}: {err}", q.name)
                }
                (got, _, _) => panic!("{}: unexpected {got:?}", q.name),
            }
        }
    }
}
