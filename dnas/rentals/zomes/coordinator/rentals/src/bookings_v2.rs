//! Booking agreements v2 (docs/BOOKING_AGREEMENTS_V2.md): quotes with disclosure, v2 requests,
//! v2 acceptance with host-side fee and tiered deadlines, guest reconfirmation, and automatic
//! acceptance by the host's own conductor.

use hdk::prelude::*;
use rentals_integrity::*;

use crate::booking::{booking_response_record, respond, RespondToBookingInput};
use crate::listing::latest_listing_record;
use crate::offers::{offer_id, offer_input, redemptions_on_my_chain, resolve_offer};
use crate::policy::{
    coded, get_booking_policy, listing_host, policy_revision, stay_instants, BookingPolicyView,
};
use crate::pricing::{
    encode_quote_tag, price_stay_v2, AgreedQuote, AppliedOffer, PriceRules, QuoteV2Part,
};
use crate::{decode_entry, guest_error, must_get_record};

/// The guest's client does not start a payment with less than this left.
pub const PAYMENT_START_MARGIN_MICROS: i64 = 2 * MICROS_PER_MINUTE;
/// The coordinator refuses an acceptance this close to the minimum lead, so the response's own
/// timestamp (a moment later) still leaves a valid window.
const ACCEPT_SAFETY_MICROS: i64 = MICROS_PER_MINUTE;
pub const AUTO_ACCEPT_FN: &str = "auto_accept_request";
const HOST_DUTIES_INTERVAL: std::time::Duration = std::time::Duration::from_secs(60);

// ── Money, in the contract's shape ──────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
pub enum FeePayer {
    Guest,
    Host,
}

/// Mirrors `MoneyBreakdownV2` in ui/src/contracts/bookingAgreementsV2.ts.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct MoneyBreakdownV2 {
    pub terms_version: u8,
    pub currency: Option<String>,
    pub listing_currency: String,
    pub nights: u32,
    pub accommodation_subtotal: String,
    pub automatic_discount: String,
    pub offer: Option<AppliedOffer>,
    pub cleaning_fee: String,
    pub accommodation: String,
    pub security_deposit: String,
    pub service_fee: String,
    pub fee_payer: FeePayer,
    pub guest_total: String,
    pub host_payout: String,
    /// The Unyt network's own transaction fees: none on HomesDemo networks (`unit_fees: []`).
    pub network_fee: String,
}

pub(crate) fn money_v2(
    q: &AgreedQuote,
    listing_currency: &str,
    escrow_currency: Option<&str>,
) -> Option<MoneyBreakdownV2> {
    let v2 = q.v2.as_ref()?;
    let b = &q.breakdown;
    Some(MoneyBreakdownV2 {
        terms_version: 2,
        currency: escrow_currency.map(str::to_string),
        listing_currency: listing_currency.into(),
        nights: b.nights,
        accommodation_subtotal: b.accommodation_subtotal.clone(),
        automatic_discount: v2.automatic_discount.clone(),
        offer: v2.offer.clone(),
        cleaning_fee: b.cleaning_fee.clone(),
        accommodation: b.host_accommodation.clone(),
        security_deposit: b.deposit.clone(),
        service_fee: b.service_fee.clone(),
        fee_payer: FeePayer::Host,
        guest_total: v2.guest_total.clone(),
        host_payout: v2.host_payout.clone(),
        network_fee: "0".into(),
    })
}

/// Legacy v1 terms in the same shape (the guest paid the fee).
pub(crate) fn money_v1(
    terms: &PaymentTerms,
    listing_currency: &str,
    nights: u32,
) -> MoneyBreakdownV2 {
    MoneyBreakdownV2 {
        terms_version: 1,
        currency: Some(terms.currency.clone()),
        listing_currency: listing_currency.into(),
        nights,
        accommodation_subtotal: terms.accommodation.clone(),
        automatic_discount: "0".into(),
        offer: None,
        cleaning_fee: "0".into(),
        accommodation: terms.accommodation.clone(),
        security_deposit: terms.deposit.clone(),
        service_fee: terms.service_fee.clone(),
        fee_payer: FeePayer::Guest,
        guest_total: terms.total.clone(),
        host_payout: terms.accommodation.clone(),
        network_fee: "0".into(),
    }
}

// ── Quote ───────────────────────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct QuoteV2Input {
    pub listing_hash: ActionHash,
    pub check_in: Timestamp,
    pub check_out: Timestamp,
    pub guests: u32,
    #[serde(default)]
    pub offer: Option<OfferRef>,
    /// Overrides the policy's escrow service (for a Manual listing that names none).
    #[serde(default)]
    pub escrow_service_hash: Option<ActionHash>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct PaymentWindowRule {
    pub up_to_micros: Option<i64>,
    pub window_micros: i64,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
pub enum AutoAcceptForecast {
    Instant,
    HostReview,
    NotOffered,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct QuoteProblem {
    pub code: String,
    pub message: String,
}

/// Mirrors `QuoteV2`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct QuoteV2 {
    pub listing_hash: ActionHash,
    pub policy: Option<BookingPolicyView>,
    pub check_in: Timestamp,
    pub check_out: Timestamp,
    pub check_in_at: Option<Timestamp>,
    pub check_out_at: Option<Timestamp>,
    pub money: Option<MoneyBreakdownV2>,
    pub free_cancellation_until: Option<Timestamp>,
    pub free_cancellation_available: bool,
    pub payment_window_micros: Option<i64>,
    pub payment_window_rules: Vec<PaymentWindowRule>,
    pub auto_accept: AutoAcceptForecast,
    pub auto_accept_reason: Option<String>,
    pub problems: Vec<QuoteProblem>,
    pub evaluated_at: Timestamp,
    /// Internal: the agreed quote the terms would carry (not part of the frontend contract).
    #[serde(skip)]
    pub agreed: Option<AgreedQuote>,
}

pub fn payment_window_rules() -> Vec<PaymentWindowRule> {
    let mut rules = Vec::new();
    for (i, (_, window)) in PAYMENT_WINDOW_TIERS.iter().enumerate() {
        rules.push(PaymentWindowRule {
            up_to_micros: if i == 0 {
                None
            } else {
                Some(PAYMENT_WINDOW_TIERS[i - 1].0)
            },
            window_micros: *window,
        });
    }
    rules.push(PaymentWindowRule {
        up_to_micros: Some(MICROS_PER_HOUR),
        window_micros: IMMEDIATE_WINDOW_MICROS,
    });
    rules.push(PaymentWindowRule {
        up_to_micros: Some(MIN_ACCEPT_LEAD_MICROS),
        window_micros: 0,
    });
    rules
}

fn problem(code: &str, message: &str) -> QuoteProblem {
    QuoteProblem {
        code: code.into(),
        message: message.into(),
    }
}

/// Whether the policy would accept this stay by itself, and if not, why.
pub fn auto_accept_forecast(
    policy: &BookingPolicy,
    lead_micros: i64,
    nights: u32,
    guests: u32,
) -> (AutoAcceptForecast, Option<String>) {
    match policy.acceptance {
        AcceptanceMode::Manual => (AutoAcceptForecast::NotOffered, None),
        AcceptanceMode::Automatic => (AutoAcceptForecast::Instant, None),
        AcceptanceMode::Conditional => {
            let c = policy.conditions;
            if lead_micros < c.min_notice_minutes as i64 * MICROS_PER_MINUTE {
                (
                    AutoAcceptForecast::HostReview,
                    Some(format!(
                        "Instant booking needs {} minutes' notice",
                        c.min_notice_minutes
                    )),
                )
            } else if nights < c.min_nights || nights > c.max_nights {
                (
                    AutoAcceptForecast::HostReview,
                    Some(format!(
                        "Instant booking is for stays of {}–{} nights",
                        c.min_nights, c.max_nights
                    )),
                )
            } else if guests > c.max_guests {
                (
                    AutoAcceptForecast::HostReview,
                    Some(format!(
                        "Instant booking is for up to {} guests",
                        c.max_guests
                    )),
                )
            } else {
                (AutoAcceptForecast::Instant, None)
            }
        }
    }
}

fn nights_of(check_in: Timestamp, check_out: Timestamp) -> u32 {
    ((check_out.as_micros() - check_in.as_micros()) / MICROS_PER_DAY).max(0) as u32
}

/// The full v2 quote for a stay under a given policy revision and offer, at `accept_at`.
pub(crate) fn quote_v2_with(
    listing_record: &Record,
    listing: &Listing,
    listing_hash: &ActionHash,
    policy: Option<BookingPolicyView>,
    check_in: Timestamp,
    check_out: Timestamp,
    guests: u32,
    offer: Option<&OfferRef>,
    escrow_service: Option<&ActionHash>,
    guest: Option<&AgentPubKey>,
    accept_at: Timestamp,
) -> ExternResult<QuoteV2> {
    let host = listing_record.action().author().clone();
    let mut q = QuoteV2 {
        listing_hash: listing_hash.clone(),
        policy: policy.clone(),
        check_in,
        check_out,
        check_in_at: None,
        check_out_at: None,
        money: None,
        free_cancellation_until: None,
        free_cancellation_available: false,
        payment_window_micros: None,
        payment_window_rules: payment_window_rules(),
        auto_accept: AutoAcceptForecast::NotOffered,
        auto_accept_reason: None,
        problems: Vec::new(),
        evaluated_at: accept_at,
        agreed: None,
    };
    let Some(pv) = policy else {
        q.problems.push(problem(
            "POLICY_REQUIRED",
            "This listing has no booking policy; it can be requested without escrow only",
        ));
        return Ok(q);
    };
    let p = &pv.policy;
    let (ci, co) = stay_instants(p, check_in, check_out).map_err(guest_error)?;
    q.check_in_at = Some(ci);
    q.check_out_at = Some(co);
    let lead = ci.as_micros() - accept_at.as_micros();
    if ci <= accept_at {
        q.problems.push(problem(
            "ARRIVAL_PASSED",
            "The check-in time has already passed.",
        ));
    }
    let nights = nights_of(check_in, check_out);
    if guests > listing.max_guests {
        q.problems.push(problem(
            "OFFER_INVALID",
            &format!("This listing hosts at most {} guests", listing.max_guests),
        ));
    }
    let (auto, reason) = auto_accept_forecast(p, lead, nights, guests);
    q.auto_accept = auto;
    q.auto_accept_reason = reason;
    let ep = escrow_policy_of(p);
    match payment_window(lead - ACCEPT_SAFETY_MICROS) {
        Some(w) => q.payment_window_micros = Some(w),
        None if p.payment == PaymentRequirement::Escrow => {
            q.problems.push(problem("TOO_CLOSE_TO_ARRIVAL", "Too close to arrival: there is not enough time for the guest to pay before check-in."));
            q.auto_accept = AutoAcceptForecast::NotOffered;
            q.auto_accept_reason = Some("Too close to arrival".into());
        }
        None => {}
    }
    let free_until =
        Timestamp::from_micros(ci.as_micros() - ep.cancel_days_before_check_in * MICROS_PER_DAY);
    q.free_cancellation_until = Some(free_until);
    q.free_cancellation_available = accept_at < free_until;

    let (service_fee, escrow_currency) = match (
        p.payment,
        escrow_service.or(p.escrow_service.as_ref()),
    ) {
        (PaymentRequirement::NoEscrow, _) => ("0".to_string(), None),
        (PaymentRequirement::Escrow, Some(hash)) => {
            let service: EscrowService = decode_entry(&must_get_record(hash.clone(), false)?)?;
            if escrow_currency_for(&listing.currency) != Some(service.currency.as_str()) {
                return Err(guest_error(
                    "The escrow service settles in another currency than this listing",
                ));
            }
            if service.escrow_version != 2 {
                q.problems.push(problem("ESCROW_TEMPLATE", "This escrow service runs the v1 escrow; booking agreements v2 need a version-2 service"));
                return Ok(q);
            }
            (service.service_fee, Some(service.currency))
        }
        (PaymentRequirement::Escrow, None) => {
            q.problems.push(problem(
                "POLICY_REQUIRED",
                "This listing has not chosen an escrow service yet",
            ));
            return Ok(q);
        }
    };
    let deposit = parse_amount(&p.security_deposit).map_err(guest_error)?;
    let resolved = match offer {
        None => None,
        Some(o) => {
            let (terms, kind) = resolve_offer(o, &host)?;
            let dummy = BookingRequest {
                listing_hash: listing_hash.clone(),
                check_in,
                check_out,
                guests,
                message: String::new(),
                v2: None,
            };
            if let Some(g) = guest {
                if let Some(why) = offer_applicability_problem(&terms, g, &dummy, accept_at) {
                    let code = why
                        .trim_start_matches('[')
                        .split(']')
                        .next()
                        .unwrap_or("OFFER_INVALID")
                        .to_string();
                    q.problems.push(QuoteProblem { code, message: why });
                }
            }
            Some((terms, kind, offer_id(o)?))
        }
    };
    let (breakdown, v2) = price_stay_v2(
        &PriceRules::of(listing),
        check_in,
        check_out,
        &service_fee,
        ep.late_cancel_host_bps,
        deposit,
        &pv.revision,
        resolved
            .as_ref()
            .map(|(t, k, id)| offer_input(t, *k, id.clone())),
    )
    .map_err(guest_error)?;
    let agreed = AgreedQuote {
        listing_hash: listing_hash.clone(),
        listing_revision: listing_record.action_address().clone(),
        breakdown,
        v2: Some(v2),
    };
    q.money = money_v2(&agreed, &listing.currency, escrow_currency.as_deref());
    q.agreed = Some(agreed);
    Ok(q)
}

/// What a stay would cost and require, before it is requested: price, deposit, policy, arrival
/// time, payment window and whether it would be accepted instantly.
#[hdk_extern]
pub fn quote_booking_v2(input: QuoteV2Input) -> ExternResult<QuoteV2> {
    let listing_record = latest_listing_record(input.listing_hash.clone(), false)?
        .ok_or_else(|| guest_error("Listing not found"))?;
    let listing: Listing = decode_entry(&listing_record)?;
    let policy = get_booking_policy(input.listing_hash.clone())?;
    let me = agent_info()?.agent_initial_pubkey;
    quote_v2_with(
        &listing_record,
        &listing,
        &input.listing_hash,
        policy,
        input.check_in,
        input.check_out,
        input.guests,
        input.offer.as_ref(),
        input.escrow_service_hash.as_ref(),
        Some(&me),
        sys_time()?,
    )
}

// ── Request ─────────────────────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct RequestBookingV2Input {
    pub listing_hash: ActionHash,
    pub check_in: Timestamp,
    pub check_out: Timestamp,
    pub guests: u32,
    #[serde(default)]
    pub message: String,
    /// The revision the quote showed; refused if the listing's policy changed since.
    pub policy_revision: Option<ActionHash>,
    /// The quote's guest total: the most the guest agrees to pay.
    pub max_guest_total: Option<String>,
    #[serde(default)]
    pub offer: Option<OfferRef>,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
pub enum AutoAcceptOutcome {
    Accepted,
    PendingHost,
    HostOffline,
    NotOffered,
    Refused,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct RequestBookingV2Output {
    pub request_hash: ActionHash,
    pub auto_accept: AutoAcceptOutcome,
    pub auto_accept_reason: Option<String>,
}

/// Guest: requests a stay under the disclosed policy. Then, if the policy accepts automatically,
/// asks the host's conductor to accept now (online host-authorised acceptance).
#[hdk_extern]
pub fn request_booking_v2(input: RequestBookingV2Input) -> ExternResult<RequestBookingV2Output> {
    let current = get_booking_policy(input.listing_hash.clone())?;
    let v2 = match (&input.policy_revision, &current) {
        (None, None) => None,
        (None, Some(_)) => {
            return Err(coded(
                "POLICY_CHANGED",
                "This listing has a booking policy: quote it and name its revision",
            ))
        }
        (Some(rev), Some(cur)) if rev != &cur.revision => {
            return Err(coded(
                "POLICY_CHANGED",
                "The listing's booking policy changed since the quote; review the new terms.",
            ))
        }
        (Some(rev), _) => {
            let pv = policy_revision(rev, &input.listing_hash)?;
            let (ci, co) =
                stay_instants(&pv.policy, input.check_in, input.check_out).map_err(guest_error)?;
            if pv.policy.payment == PaymentRequirement::Escrow && input.max_guest_total.is_none() {
                return Err(guest_error(
                    "State the most you agree to pay (the quote's guest total)",
                ));
            }
            Some(RequestV2 {
                policy_revision: rev.clone(),
                check_in_at: ci,
                check_out_at: co,
                max_guest_total: input.max_guest_total.clone(),
                offer: input.offer.clone(),
            })
        }
    };
    let mode = current.as_ref().map(|p| p.policy.acceptance);
    let record = crate::booking::create_request(
        crate::booking::RequestBookingInput {
            listing_hash: input.listing_hash.clone(),
            check_in: input.check_in,
            check_out: input.check_out,
            guests: input.guests,
            message: input.message,
        },
        v2,
    )?;
    let request_hash = record.action_address().clone();
    let (auto_accept, auto_accept_reason) = match mode {
        None | Some(AcceptanceMode::Manual) => (AutoAcceptOutcome::NotOffered, None),
        Some(_) => ask_host_to_auto_accept(&input.listing_hash, &request_hash)?,
    };
    Ok(RequestBookingV2Output {
        request_hash,
        auto_accept,
        auto_accept_reason,
    })
}

/// The guest's conductor asks the host's conductor to run automatic acceptance now.
fn ask_host_to_auto_accept(
    listing_hash: &ActionHash,
    request_hash: &ActionHash,
) -> ExternResult<(AutoAcceptOutcome, Option<String>)> {
    let host = listing_host(listing_hash)?;
    Ok(match call_remote(host, zome_info()?.name, AUTO_ACCEPT_FN.into(), None, request_hash.clone())? {
        ZomeCallResponse::Ok(io) => {
            let r: AutoAcceptResult = io.decode().map_err(|e| wasm_error!(e))?;
            (r.outcome, r.reason)
        }
        ZomeCallResponse::NetworkError(e) => (
            AutoAcceptOutcome::HostOffline,
            Some(format!("Automatic acceptance: the host's device is offline ({e}); it runs when the host is back")),
        ),
        other => (AutoAcceptOutcome::PendingHost, Some(format!("{other:?}"))),
    })
}

/// Guest: asks the host's conductor again to run automatic acceptance for my pending request
/// (for example once the request has reached the host). Never accepts anything itself: the host's
/// conductor checks every condition and writes the acceptance.
#[hdk_extern]
pub fn retry_auto_accept(request_hash: ActionHash) -> ExternResult<RequestBookingV2Output> {
    let me = agent_info()?.agent_initial_pubkey;
    let record = must_get_record(request_hash.clone(), false)?;
    if record.action().author() != &me {
        return Err(guest_error(
            "Only the guest who made the request can ask for automatic acceptance",
        ));
    }
    let request: BookingRequest = decode_entry(&record)?;
    let mode = get_booking_policy(request.listing_hash.clone())?.map(|p| p.policy.acceptance);
    let (auto_accept, auto_accept_reason) = match mode {
        None | Some(AcceptanceMode::Manual) => (AutoAcceptOutcome::NotOffered, None),
        Some(_) => ask_host_to_auto_accept(&request.listing_hash, &request_hash)?,
    };
    Ok(RequestBookingV2Output {
        request_hash,
        auto_accept,
        auto_accept_reason,
    })
}

// ── Accept (host) ───────────────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct AcceptV2Input {
    pub request_hash: ActionHash,
    /// Overrides the policy's escrow service.
    #[serde(default)]
    pub escrow_service_hash: Option<ActionHash>,
    #[serde(default)]
    pub note: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct AcceptV2Output {
    pub response_hash: ActionHash,
    pub terms_hash: Option<ActionHash>,
    pub terms: Option<PaymentTerms>,
}

/// The guest's latest reconfirmation of this request, if any.
fn latest_reconfirmation(
    request_hash: &ActionHash,
    guest: &AgentPubKey,
) -> ExternResult<Option<(ActionHash, TermsReconfirmation)>> {
    let mut links = get_links(
        LinkQuery::try_new(
            request_hash.clone(),
            LinkTypes::BookingRequestToReconfirmations,
        )?,
        GetStrategy::Network,
    )?;
    links.retain(|l| &l.author == guest);
    links.sort_by_key(|l| l.timestamp);
    for link in links.into_iter().rev() {
        let Some(hash) = link.target.into_action_hash() else {
            continue;
        };
        if let Ok(r) = decode_entry::<TermsReconfirmation>(&must_get_record(hash.clone(), false)?) {
            return Ok(Some((hash, r)));
        }
    }
    Ok(None)
}

/// Host: accepts a v2 request: with escrow terms when the agreed policy requires escrow, plainly
/// otherwise. Refused, with nothing written, when the guest could not pay in time, the price
/// exceeds what they agreed, an offer is exhausted, or the dates are taken.
#[hdk_extern]
pub fn accept_booking_v2(input: AcceptV2Input) -> ExternResult<AcceptV2Output> {
    let request_record = must_get_record(input.request_hash.clone(), false)?;
    let request: BookingRequest = decode_entry(&request_record)?;
    let guest = request_record.action().author().clone();
    let Some(rv2) = request.v2.clone() else {
        // A request made without a policy: the guest never saw escrow terms.
        let r = respond(
            RespondToBookingInput {
                request_hash: input.request_hash,
                decision: BookingDecision::Accepted,
                note: input.note,
            },
            false,
        )?;
        return Ok(AcceptV2Output {
            response_hash: r.action_address().clone(),
            terms_hash: None,
            terms: None,
        });
    };
    let reconfirmation = latest_reconfirmation(&input.request_hash, &guest)?;
    let (revision, max_total) = match &reconfirmation {
        Some((_, r)) => (r.policy_revision.clone(), Some(r.accepted_total.clone())),
        None => (rv2.policy_revision.clone(), rv2.max_guest_total.clone()),
    };
    let pv = policy_revision(&revision, &request.listing_hash)?;
    let now = sys_time()?;
    if rv2.check_in_at <= now {
        return Err(coded(
            "ARRIVAL_PASSED",
            "The check-in time has already passed.",
        ));
    }
    if pv.policy.payment == PaymentRequirement::NoEscrow {
        let r = respond(
            RespondToBookingInput {
                request_hash: input.request_hash,
                decision: BookingDecision::Accepted,
                note: input.note,
            },
            false,
        )?;
        return Ok(AcceptV2Output {
            response_hash: r.action_address().clone(),
            terms_hash: None,
            terms: None,
        });
    }
    // Everything is checked before anything is written.
    let lead = rv2.check_in_at.as_micros() - now.as_micros() - ACCEPT_SAFETY_MICROS;
    if payment_window(lead).is_none() {
        return Err(coded(
            "TOO_CLOSE_TO_ARRIVAL",
            "Too close to arrival: there is not enough time for the guest to pay before check-in.",
        ));
    }
    let listing_record = latest_listing_record(request.listing_hash.clone(), false)?
        .ok_or_else(|| guest_error("Listing not found"))?;
    let listing: Listing = decode_entry(&listing_record)?;
    let service_hash = input
        .escrow_service_hash
        .clone()
        .or(pv.policy.escrow_service.clone())
        .ok_or_else(|| {
            coded(
                "POLICY_REQUIRED",
                "Choose an escrow service for this listing",
            )
        })?;
    let q = quote_v2_with(
        &listing_record,
        &listing,
        &request.listing_hash,
        Some(pv.clone()),
        request.check_in,
        request.check_out,
        request.guests,
        rv2.offer.as_ref(),
        Some(&service_hash),
        None,
        now,
    )?;
    let agreed = q
        .agreed
        .clone()
        .ok_or_else(|| guest_error("This stay cannot be priced"))?;
    let v2q = agreed.v2.clone().expect("v2 quotes carry their v2 part");
    let total = parse_amount(&v2q.guest_total).map_err(guest_error)?;
    let max = max_total
        .as_deref()
        .map(parse_amount)
        .transpose()
        .map_err(guest_error)?
        .unwrap_or(-1);
    if total > max {
        return Err(coded(
            "PRICE_ABOVE_AGREED",
            format!("The total {} is above what the guest agreed to pay ({}); propose the new terms so the guest can reconfirm", v2q.guest_total, max_total.unwrap_or_default()),
        ));
    }
    if let (Some(o), Some(applied)) = (&rv2.offer, &v2q.offer) {
        let (terms, _) = resolve_offer(o, listing_record.action().author())?;
        if redemptions_on_my_chain(&applied.offer_id)? >= terms.max_redemptions {
            return Err(coded(
                "OFFER_EXHAUSTED",
                "This offer has already been redeemed the maximum number of times.",
            ));
        }
    }
    let response_record = respond(
        RespondToBookingInput {
            request_hash: input.request_hash.clone(),
            decision: BookingDecision::Accepted,
            note: input.note,
        },
        true,
    )?;
    let accepted_at = response_record.action().timestamp();
    let (terms_hash, terms) = create_terms_v2(
        &input.request_hash,
        &response_record,
        &service_hash,
        &rv2,
        &pv,
        reconfirmation.map(|(h, _)| h),
        &agreed,
        &v2q,
        accepted_at,
    )?;
    Ok(AcceptV2Output {
        response_hash: response_record.action_address().clone(),
        terms_hash: Some(terms_hash),
        terms: Some(terms),
    })
}

#[allow(clippy::too_many_arguments)]
fn create_terms_v2(
    request_hash: &ActionHash,
    response_record: &Record,
    service_hash: &ActionHash,
    rv2: &RequestV2,
    pv: &BookingPolicyView,
    reconfirmation: Option<ActionHash>,
    agreed: &AgreedQuote,
    v2q: &QuoteV2Part,
    accepted_at: Timestamp,
) -> ExternResult<(ActionHash, PaymentTerms)> {
    let service_record = must_get_record(service_hash.clone(), false)?;
    let service: EscrowService = decode_entry(&service_record)?;
    let ep = escrow_policy_of(&pv.policy);
    let d = derive_deadlines_v2(ep, rv2.check_in_at, rv2.check_out_at, accepted_at)
        .ok_or_else(|| coded("TOO_CLOSE_TO_ARRIVAL", "Too close to arrival: there is not enough time for the guest to pay before check-in."))?;
    let b = &agreed.breakdown;
    let accommodation = parse_amount(&b.host_accommodation).map_err(guest_error)?;
    let terms = PaymentTerms {
        request_hash: request_hash.clone(),
        accepted_response_hash: response_record.action_address().clone(),
        escrow_service_hash: service_hash.clone(),
        executor: service_record.action().author().clone(),
        fee_receiver: service.fee_receiver.clone(),
        currency: service.currency.clone(),
        unit_index: service.unit_index,
        accommodation: b.host_accommodation.clone(),
        deposit: b.deposit.clone(),
        service_fee: b.service_fee.clone(),
        total: v2q.guest_total.clone(),
        policy: ep.id.to_string(),
        // The policy's share of the discounted nights (cleaning fee always refunded), never above
        // the integrity cap; the v2 escrow pays exactly this.
        late_cancel_host_amount: {
            let late = parse_amount(&b.late_cancel_host_payout).map_err(guest_error)?;
            if late > late_cancel_host_amount(ep, accommodation) {
                return Err(coded(
                    "QUOTE_INCONSISTENT",
                    "The quote's late-cancellation share exceeds the policy's share",
                ));
            }
            format_amount(late)
        },
        payment_deadline: d.payment_deadline,
        cancel_deadline: d.cancel_deadline,
        host_settle_after: d.host_settle_after,
        price_reference: None,
        v2: Some(TermsV2 {
            policy_revision: pv.revision.clone(),
            reconfirmation,
            check_in_at: rv2.check_in_at,
            check_out_at: rv2.check_out_at,
            lock_deadline: d.lock_deadline,
            inspection_ends: d.inspection_ends,
            claim_response_until: d.claim_response_until,
            host_payout: v2q.host_payout.clone(),
        }),
    };
    let terms_hash = create_entry(&EntryTypes::PaymentTerms(terms.clone()))?;
    create_link(
        request_hash.clone(),
        terms_hash.clone(),
        LinkTypes::BookingRequestToPaymentTerms,
        encode_quote_tag(agreed)?,
    )?;
    create_link(
        terms.executor.clone(),
        terms_hash.clone(),
        LinkTypes::ExecutorToPaymentTerms,
        (),
    )?;
    Ok((terms_hash, terms))
}

// ── Reconfirmation (guest) ──────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ReconfirmInput {
    pub request_hash: ActionHash,
    pub policy_revision: ActionHash,
    pub accepted_total: String,
}

/// Guest: agrees to changed terms the host proposed: a newer policy revision and a new maximum
/// total. Only the guest can sign this; the host's terms may then follow it.
#[hdk_extern]
pub fn reconfirm_terms(input: ReconfirmInput) -> ExternResult<ActionHash> {
    let request_record = must_get_record(input.request_hash.clone(), false)?;
    if request_record.action().author() != &agent_info()?.agent_initial_pubkey {
        return Err(guest_error("Only the guest can reconfirm their request"));
    }
    if booking_response_record(&input.request_hash)?.is_some() {
        return Err(coded(
            "ALREADY_DONE",
            "The host has already answered this request",
        ));
    }
    let hash = create_entry(&EntryTypes::TermsReconfirmation(TermsReconfirmation {
        request_hash: input.request_hash.clone(),
        policy_revision: input.policy_revision,
        accepted_total: input.accepted_total,
    }))?;
    create_link(
        input.request_hash,
        hash.clone(),
        LinkTypes::BookingRequestToReconfirmations,
        (),
    )?;
    Ok(hash)
}

// ── Automatic acceptance (on the host's conductor) ─────────────────────────────────────────

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct AutoAcceptResult {
    pub outcome: AutoAcceptOutcome,
    pub reason: Option<String>,
}

/// Whether this host's current policy accepts `request` by itself now, and why not.
fn auto_acceptable(request: &BookingRequest, now: Timestamp) -> ExternResult<Result<(), String>> {
    let Some(rv2) = &request.v2 else {
        return Ok(Err("Requested without a booking policy".into()));
    };
    let Some(current) = get_booking_policy(request.listing_hash.clone())? else {
        return Ok(Err("No booking policy".into()));
    };
    let lead = rv2.check_in_at.as_micros() - now.as_micros();
    let (forecast, reason) = auto_accept_forecast(
        &current.policy,
        lead,
        nights_of(request.check_in, request.check_out),
        request.guests,
    );
    Ok(match forecast {
        AutoAcceptForecast::Instant => Ok(()),
        AutoAcceptForecast::HostReview => {
            Err(reason.unwrap_or_else(|| "Needs the host's review".into()))
        }
        AutoAcceptForecast::NotOffered => Err("Manual acceptance".into()),
    })
}

fn try_auto_accept(request_hash: &ActionHash) -> ExternResult<AutoAcceptResult> {
    let me = agent_info()?.agent_initial_pubkey;
    // Called remotely right after the guest wrote the request, it may not have reached this
    // conductor yet: not an error, and never "offline". The duties pass (or the guest's
    // retry_auto_accept) accepts it once it arrives.
    let Some(record) = get(request_hash.clone(), crate::get_options(false))? else {
        return Ok(AutoAcceptResult {
            outcome: AutoAcceptOutcome::PendingHost,
            reason: Some("The request has not reached the host's device yet; it is accepted automatically as soon as it does (within a minute while the host is online)".into()),
        });
    };
    let request: BookingRequest = decode_entry(&record)?;
    if listing_host(&request.listing_hash)? != me {
        return Ok(AutoAcceptResult {
            outcome: AutoAcceptOutcome::Refused,
            reason: Some("Not this host's listing".into()),
        });
    }
    if booking_response_record(request_hash)?.is_some() {
        return Ok(AutoAcceptResult {
            outcome: AutoAcceptOutcome::NotOffered,
            reason: Some("Already answered".into()),
        });
    }
    if let Err(reason) = auto_acceptable(&request, sys_time()?)? {
        return Ok(AutoAcceptResult {
            outcome: AutoAcceptOutcome::PendingHost,
            reason: Some(reason),
        });
    }
    match accept_booking_v2(AcceptV2Input {
        request_hash: request_hash.clone(),
        escrow_service_hash: None,
        note: String::new(),
    }) {
        Ok(_) => Ok(AutoAcceptResult {
            outcome: AutoAcceptOutcome::Accepted,
            reason: None,
        }),
        // Dates taken, too close to pay, price above the guest's maximum, offer exhausted: left
        // for the host to decide, never accepted on worse terms.
        Err(e) => Ok(AutoAcceptResult {
            outcome: AutoAcceptOutcome::PendingHost,
            reason: Some(format!("{e:?}")),
        }),
    }
}

/// Called remotely by the guest's conductor right after `request_booking_v2`. Checks everything
/// itself; idempotent. The answer carries no private data.
#[hdk_extern]
pub fn auto_accept_request(request_hash: ActionHash) -> ExternResult<AutoAcceptResult> {
    try_auto_accept(&request_hash)
}

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub struct HostDutiesReport {
    pub accepted: Vec<ActionHash>,
    pub left_for_host: Vec<ActionHash>,
    pub arrival_delivered: Vec<ActionHash>,
}

/// Host: auto-accepts every eligible pending request and delivers due arrival information.
/// The host's client calls it on each poll; the scheduler runs it while the conductor runs.
#[hdk_extern]
pub fn process_host_duties(_: ()) -> ExternResult<HostDutiesReport> {
    let me = agent_info()?.agent_initial_pubkey;
    let mut report = HostDutiesReport::default();
    let listings = get_links(
        LinkQuery::try_new(me, LinkTypes::HostToListings)?,
        GetStrategy::Network,
    )?;
    for listing in listings {
        let Some(listing_hash) = listing.target.into_action_hash() else {
            continue;
        };
        let auto = get_booking_policy(listing_hash.clone())?
            .is_some_and(|p| p.policy.acceptance != AcceptanceMode::Manual);
        if !auto {
            continue;
        }
        let requests = get_links(
            LinkQuery::try_new(listing_hash, LinkTypes::ListingToBookingRequests)?,
            GetStrategy::Network,
        )?;
        for link in requests {
            let Some(request_hash) = link.target.into_action_hash() else {
                continue;
            };
            if booking_response_record(&request_hash)?.is_some() {
                continue;
            }
            match try_auto_accept(&request_hash) {
                Ok(r) if r.outcome == AutoAcceptOutcome::Accepted => {
                    report.accepted.push(request_hash)
                }
                _ => report.left_for_host.push(request_hash),
            }
        }
    }
    for status in crate::arrival::deliver_due_arrival_info(())? {
        report.arrival_delivered.push(status.request_hash);
    }
    Ok(report)
}

/// Turns on the host-duties scheduler on this conductor (idempotent).
#[hdk_extern]
pub fn enable_host_duties_scheduler(_: ()) -> ExternResult<()> {
    schedule("host_duties_scheduler")
}

#[hdk_extern(infallible)]
pub fn host_duties_scheduler(_: Option<Schedule>) -> Option<Schedule> {
    if let Err(e) = process_host_duties(()) {
        debug!("host duties scheduler: {e:?}");
    }
    Some(Schedule::Ephemeral(HOST_DUTIES_INTERVAL))
}

pub(crate) fn grant_auto_accept() -> ExternResult<()> {
    let mut functions = std::collections::HashSet::new();
    functions.insert((zome_info()?.name, FunctionName::from(AUTO_ACCEPT_FN)));
    create_cap_grant(CapGrant::new_zome_call_grant(
        "auto-accept-requests".into(),
        GrantConstraint::Unrestricted,
        GrantedFunctions::Listed(functions),
    ))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn policy(mode: AcceptanceMode) -> BookingPolicy {
        BookingPolicy {
            listing_hash: ActionHash::from_raw_36(vec![0; 36]),
            time_zone: "Europe/London".into(),
            check_in_minutes: 900,
            check_out_minutes: 660,
            payment: PaymentRequirement::Escrow,
            security_deposit: "150".into(),
            cancellation_policy: CancellationPolicy::Flexible,
            acceptance: mode,
            conditions: AutoAcceptConditions {
                min_notice_minutes: 120,
                min_nights: 2,
                max_nights: 14,
                max_guests: 4,
            },
            escrow_service: None,
            inspection_hours: 24,
        }
    }

    #[test]
    fn conditional_acceptance_checks_every_condition() {
        let p = policy(AcceptanceMode::Conditional);
        let h = MICROS_PER_HOUR;
        assert_eq!(
            auto_accept_forecast(&p, 3 * h, 3, 2).0,
            AutoAcceptForecast::Instant
        );
        assert_eq!(
            auto_accept_forecast(&p, h, 3, 2).0,
            AutoAcceptForecast::HostReview,
            "notice"
        );
        assert_eq!(
            auto_accept_forecast(&p, 3 * h, 1, 2).0,
            AutoAcceptForecast::HostReview,
            "too short"
        );
        assert_eq!(
            auto_accept_forecast(&p, 3 * h, 15, 2).0,
            AutoAcceptForecast::HostReview,
            "too long"
        );
        assert_eq!(
            auto_accept_forecast(&p, 3 * h, 3, 5).0,
            AutoAcceptForecast::HostReview,
            "guests"
        );
        assert_eq!(
            auto_accept_forecast(&policy(AcceptanceMode::Automatic), 0, 30, 9).0,
            AutoAcceptForecast::Instant
        );
        assert_eq!(
            auto_accept_forecast(&policy(AcceptanceMode::Manual), 9 * h, 3, 1).0,
            AutoAcceptForecast::NotOffered
        );
    }

    #[test]
    fn window_rules_match_the_integrity_tiers() {
        let rules = payment_window_rules();
        assert_eq!(rules.len(), 7);
        assert_eq!(
            rules[0],
            PaymentWindowRule {
                up_to_micros: None,
                window_micros: 24 * MICROS_PER_HOUR
            }
        );
        assert_eq!(rules[5].window_micros, IMMEDIATE_WINDOW_MICROS);
        assert_eq!(
            rules[6],
            PaymentWindowRule {
                up_to_micros: Some(MIN_ACCEPT_LEAD_MICROS),
                window_micros: 0
            }
        );
    }
}
