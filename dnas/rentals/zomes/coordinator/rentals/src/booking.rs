use hdk::prelude::*;
use rentals_integrity::*;

use std::cell::RefCell;
use std::collections::HashMap;

use crate::lifecycle::{
    derive_lifecycle, escrow_applicability, AcceptMode, ApplicabilityFacts, BookingLifecycle,
    CommitLookup, DecisionInput, EscrowApplicability, LifecycleInput, LifecycleStatus,
};
use crate::listing::latest_listing_record;
use crate::payment::{payment_view_from, BookingPaymentView, PaymentStatus, TermsLinkTag};
use crate::{
    decode_entry, guest_error, link_strategy, must_get_record, records_for_links, rentals_entry,
};

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct RequestBookingInput {
    /// The listing's original create action (`ListingMatch::listing_hash`).
    pub listing_hash: ActionHash,
    pub check_in: Timestamp,
    pub check_out: Timestamp,
    pub guests: u32,
    #[serde(default)]
    pub message: String,
}

/// A request without a booking policy (v1 shape). A listing that has a policy is requested with
/// `request_booking_v2`, which binds the disclosed terms.
#[hdk_extern]
pub fn request_booking(input: RequestBookingInput) -> ExternResult<Record> {
    if crate::policy::get_booking_policy(input.listing_hash.clone())?.is_some() {
        return Err(crate::policy::coded(
            "POLICY_CHANGED",
            "This listing has a booking policy: request it with request_booking_v2 so its terms are disclosed",
        ));
    }
    create_request(input, None)
}

pub(crate) fn create_request(
    input: RequestBookingInput,
    v2: Option<RequestV2>,
) -> ExternResult<Record> {
    let listing_record = latest_listing_record(input.listing_hash.clone(), false)?
        .ok_or_else(|| guest_error("Listing not found"))?;
    let listing: Listing = decode_entry(&listing_record)?;
    if listing.status != ListingStatus::Active {
        return Err(guest_error("This listing is not accepting bookings"));
    }
    if input.guests > listing.max_guests {
        return Err(guest_error(format!(
            "This listing hosts at most {} guests",
            listing.max_guests
        )));
    }

    // The guest's note is sealed into the booking's private conversation (below), never
    // published on the request itself.
    let note = input.message.trim().to_string();
    let request = BookingRequest {
        listing_hash: input.listing_hash.clone(),
        check_in: input.check_in,
        check_out: input.check_out,
        guests: input.guests,
        message: String::new(),
        v2,
    };
    let request_hash = create_entry(&EntryTypes::BookingRequest(request))?;
    create_link(
        input.listing_hash.clone(),
        request_hash.clone(),
        LinkTypes::ListingToBookingRequests,
        (),
    )?;
    let me = agent_info()?.agent_initial_pubkey;
    create_link(
        me.clone(),
        request_hash.clone(),
        LinkTypes::GuestToBookingRequests,
        (),
    )?;
    if !note.is_empty() {
        // Same call, same commit: the request is never written without its note, and the note
        // is never written in plaintext. Parties come from the records just used.
        let context = ConversationContext::Booking {
            request_hash: request_hash.clone(),
        };
        let conv = crate::message::Conversation {
            id: conversation_id(&context)?,
            context,
            parties: ConversationParties {
                host: listing_record.action().author().clone(),
                guest: me,
                listing_hash: input.listing_hash.clone(),
                check_out: Some(input.check_out),
            },
        };
        crate::message::send_in(&conv, MessageKind::BookingRequestNote, &note, None)?;
    }
    must_get_record(request_hash, true)
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct RespondToBookingInput {
    pub request_hash: ActionHash,
    pub decision: BookingDecision,
    #[serde(default)]
    pub note: String,
}

/// The host accepts or declines a request. Accepting is refused if the dates overlap a
/// booking this host already accepted for the same listing, or if the guest withdrew it.
/// Tag on the host's `BookingRequestToResponse` link to an acceptance: the payment mode the
/// host accepted with, written in the same commit as the response and signed by the host. It
/// lets every reader tell a booking accepted without escrow from one whose payment terms have
/// not reached it yet, without inferring anything from what it cannot see. Links written before
/// these tags existed have an empty tag and are resolved as before (see `AcceptEvidence`).
pub const ACCEPT_TAG_NO_ESCROW: &[u8] = b"hh.accept.v1:no-escrow";
pub const ACCEPT_TAG_ESCROW: &[u8] = b"hh.accept.v1:escrow";

/// What the host's signed response link says about an acceptance's payment mode.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AcceptEvidence {
    /// Accepted without escrow.
    NoEscrow,
    /// Accepted with escrow: payment terms exist, whether or not this reader sees them yet.
    Escrow,
    /// Written before acceptance tags existed (or an unknown tag): resolved the old way.
    Untagged,
    /// More than one link with different tags: treated as escrow, never as "no escrow".
    Conflicting,
}

impl AcceptEvidence {
    pub fn from_tag(tag: &[u8]) -> Self {
        match tag {
            ACCEPT_TAG_NO_ESCROW => Self::NoEscrow,
            ACCEPT_TAG_ESCROW => Self::Escrow,
            _ => Self::Untagged,
        }
    }

    fn merge(self, other: Self) -> Self {
        if self == other {
            self
        } else {
            Self::Conflicting
        }
    }
}

/// Plain acceptance (no escrow), decline: the host answers a booking request.
#[hdk_extern]
pub fn respond_to_booking(input: RespondToBookingInput) -> ExternResult<Record> {
    respond(input, false)
}

/// Writes the host's response and its link. `with_escrow` only marks the acceptance's link: the
/// caller (`accept_booking_with_escrow`) writes the terms in the same commit.
pub(crate) fn respond(input: RespondToBookingInput, with_escrow: bool) -> ExternResult<Record> {
    if input.decision == BookingDecision::Withdrawn || input.decision == BookingDecision::Cancelled
    {
        return Err(guest_error(
            "Hosts use Accepted or Declined in respond_to_booking; use withdraw_booking_request or cancel_booking instead",
        ));
    }
    let me = agent_info()?.agent_initial_pubkey;
    let request: BookingRequest =
        decode_entry(&must_get_record(input.request_hash.clone(), false)?)?;
    let listing_record = must_get_record(request.listing_hash.clone(), false)?;
    if listing_record.action().author() != &me {
        return Err(guest_error(
            "Only the listing's host can respond to this booking request",
        ));
    }

    if let Some(existing_record) = booking_response_record(&input.request_hash)? {
        let existing: BookingResponse = decode_entry(&existing_record)?;
        if existing.decision == BookingDecision::Withdrawn {
            return Err(guest_error(
                "Cannot respond to a booking request that was withdrawn by the guest",
            ));
        }
        return Err(guest_error(
            "You have already responded to this booking request",
        ));
    }

    let my_responses = my_booking_responses()?;
    if my_responses
        .iter()
        .any(|response| response.request_hash == input.request_hash)
    {
        return Err(guest_error(
            "You have already responded to this booking request",
        ));
    }
    if input.decision == BookingDecision::Accepted {
        if let Some(rv2) = &request.v2 {
            if rv2.check_in_at <= sys_time()? {
                return Err(crate::policy::coded(
                    "ARRIVAL_PASSED",
                    "The check-in time has already passed.",
                ));
            }
            if !with_escrow {
                let pv =
                    crate::policy::policy_revision(&rv2.policy_revision, &request.listing_hash)?;
                if pv.policy.payment == PaymentRequirement::Escrow {
                    return Err(guest_error(
                        "This request was made under a policy that requires escrow: accept it with accept_booking_v2",
                    ));
                }
            }
        }
        // Only the host can accept, so this agent's own chain lists every acceptance. Each
        // overlapping one blocks the dates unless its lifecycle has released them (expired
        // unpaid, cancelled, or refunded). A pending refund still holds them.
        let ctx = LifecycleCtx::new(false)?;
        for response in my_responses
            .iter()
            .filter(|response| response.decision == BookingDecision::Accepted)
        {
            if response.request_hash == input.request_hash {
                continue;
            }
            let accepted_record = must_get_record(response.request_hash.clone(), false)?;
            let accepted: BookingRequest = decode_entry(&accepted_record)?;
            if !accepted.overlaps(&request) {
                continue;
            }
            let view = ctx.view(resolve_booking(accepted_record)?, Some(me.clone()), false)?;
            if view.lifecycle.as_ref().is_some_and(|lc| lc.holds_dates) {
                return Err(guest_error(format!(
                    "These dates overlap booking {} that you already accepted",
                    response.request_hash
                )));
            }
        }
    }

    let tag: &[u8] = match (input.decision, with_escrow) {
        (BookingDecision::Accepted, true) => ACCEPT_TAG_ESCROW,
        (BookingDecision::Accepted, false) => ACCEPT_TAG_NO_ESCROW,
        _ => &[],
    };
    let response_hash = create_entry(&EntryTypes::BookingResponse(BookingResponse {
        request_hash: input.request_hash.clone(),
        decision: input.decision,
        note: String::new(),
        accepted_response_hash: None,
    }))?;
    create_link(
        input.request_hash.clone(),
        response_hash.clone(),
        LinkTypes::BookingRequestToResponse,
        LinkTag::new(tag),
    )?;
    let kind = match input.decision {
        BookingDecision::Accepted => MessageKind::AcceptanceNote,
        BookingDecision::Declined => MessageKind::DeclineNote,
        _ => MessageKind::Text,
    };
    crate::message::send_booking_note(&input.request_hash, kind, &input.note)?;
    must_get_record(response_hash, true)
}

/// The guest withdraws their own pending booking request before the host responds.
#[hdk_extern]
pub fn withdraw_booking_request(request_hash: ActionHash) -> ExternResult<Record> {
    let me = agent_info()?.agent_initial_pubkey;
    let request_record = must_get_record(request_hash.clone(), false)?;
    if request_record.action().author() != &me {
        return Err(guest_error(
            "Only the guest who made the booking request can withdraw it",
        ));
    }
    if let Some(existing_record) = booking_response_record(&request_hash)? {
        let existing: BookingResponse = decode_entry(&existing_record)?;
        return match existing.decision {
            BookingDecision::Accepted => Err(guest_error(
                "Cannot withdraw a booking that has already been accepted",
            )),
            BookingDecision::Declined => Err(guest_error(
                "Cannot withdraw a booking that has already been declined",
            )),
            BookingDecision::Withdrawn => {
                Err(guest_error("Booking request has already been withdrawn"))
            }
            BookingDecision::Cancelled => Err(guest_error(
                "Cannot withdraw a booking that has already been cancelled",
            )),
        };
    }

    let response_hash = create_entry(&EntryTypes::BookingResponse(BookingResponse {
        request_hash: request_hash.clone(),
        decision: BookingDecision::Withdrawn,
        note: String::new(),
        accepted_response_hash: None,
    }))?;
    create_link(
        request_hash,
        response_hash.clone(),
        LinkTypes::BookingRequestToResponse,
        (),
    )?;
    must_get_record(response_hash, true)
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct CancelBookingInput {
    pub booking_request_hash: ActionHash,
    #[serde(default)]
    pub reason: Option<String>,
}

/// Cancels an accepted booking that has no money in escrow: a booking without escrow, or an
/// escrow booking the guest has not paid. Either the guest or the listing's host may cancel
/// before `check_out`. Its dates are released at once.
///
/// Once a payment has been parked or locked, cancellation goes through the escrow agreement
/// (`record_escrow_cancellation`) so the refund follows the cancellation policy.
#[hdk_extern]
pub fn cancel_booking(input: CancelBookingInput) -> ExternResult<Record> {
    let me = agent_info()?.agent_initial_pubkey;
    let request_record = must_get_record(input.booking_request_hash.clone(), false)?;
    let request: BookingRequest = decode_entry(&request_record)?;
    let listing_record = must_get_record(request.listing_hash.clone(), false)?;

    let is_guest = request_record.action().author() == &me;
    let is_host = listing_record.action().author() == &me;
    if !is_guest && !is_host {
        return Err(guest_error(
            "Only the booking guest or listing host can cancel an accepted booking",
        ));
    }

    let ctx = LifecycleCtx::new(true)?;
    let view = ctx.view(
        resolve_booking(request_record)?,
        Some(listing_record.action().author().clone()),
        false,
    )?;
    let existing = view
        .response
        .as_ref()
        .ok_or_else(|| guest_error("Only accepted bookings can be cancelled"))?;
    match existing.decision {
        BookingDecision::Accepted => {}
        BookingDecision::Declined => return Err(guest_error("Cannot cancel a declined booking")),
        BookingDecision::Withdrawn => return Err(guest_error("Cannot cancel a withdrawn booking")),
        BookingDecision::Cancelled => {
            return Err(guest_error("This booking has already been cancelled"))
        }
    }
    let lc = view.lifecycle.as_ref().expect("views carry a lifecycle");
    if ctx.now >= request.check_out {
        return Err(guest_error(
            "Cannot cancel a booking after check-out has already passed",
        ));
    }
    if !lc.actions.can_cancel {
        return Err(guest_error(match (lc.status, lc.payment_status) {
            (LifecycleStatus::Synchronising, _) => {
                "This booking's payment details are still synchronising; try again shortly"
            }
            (LifecycleStatus::Expired, _) => {
                "This reservation has expired; its dates are already released"
            }
            (_, Some(status)) if status != PaymentStatus::Unpaid => {
                "This booking's payment is in Unyt escrow: cancel it through the escrow so the refund follows the cancellation policy"
            }
            _ => "This booking can no longer be cancelled",
        }));
    }
    let accepted_response_hash = lc.accepted_response_hash.clone().ok_or_else(|| {
        guest_error("The host's acceptance is not visible yet; try again shortly")
    })?;

    let response_hash = create_entry(&EntryTypes::BookingResponse(BookingResponse {
        request_hash: input.booking_request_hash.clone(),
        decision: BookingDecision::Cancelled,
        note: String::new(),
        accepted_response_hash: Some(accepted_response_hash),
    }))?;
    create_link(
        input.booking_request_hash.clone(),
        response_hash.clone(),
        LinkTypes::BookingRequestToResponse,
        (),
    )?;
    crate::message::send_booking_note(
        &input.booking_request_hash,
        MessageKind::CancellationReason,
        input.reason.as_deref().unwrap_or_default(),
    )?;
    must_get_record(response_hash, true)
}

/// Records on HomesDemo that the guest or host cancelled an escrow booking whose payment is
/// parked or locked. Call it after parking the `cancel` signal on the Unyt agreement: that
/// signal is what the escrow acts on; this record says who cancelled, why, and when, so every
/// reader sees the booking as "cancellation pending" until the executor's refund is recorded.
///
/// It moves no money and claims no refund. Idempotent: a booking that already has a
/// cancellation returns it.
#[hdk_extern]
pub fn record_escrow_cancellation(input: CancelBookingInput) -> ExternResult<Record> {
    let me = agent_info()?.agent_initial_pubkey;
    let request_record = must_get_record(input.booking_request_hash.clone(), false)?;
    let request: BookingRequest = decode_entry(&request_record)?;
    let listing_record = must_get_record(request.listing_hash.clone(), false)?;
    if request_record.action().author() != &me && listing_record.action().author() != &me {
        return Err(guest_error(
            "Only the booking guest or listing host can cancel an accepted booking",
        ));
    }
    let ctx = LifecycleCtx::new(true)?;
    let resolved = resolve_booking(request_record)?;
    if let Some((record, _)) = resolved.effective_response() {
        let response: BookingResponse = decode_entry(&record)?;
        if response.decision == BookingDecision::Cancelled {
            return Ok(record);
        }
    }
    let view = ctx.view(
        resolved,
        Some(listing_record.action().author().clone()),
        false,
    )?;
    let lc = view.lifecycle.as_ref().expect("views carry a lifecycle");
    // The executor may already have refunded by the time this is recorded.
    let refunded_already = lc.status == LifecycleStatus::Cancelled
        && matches!(
            lc.last_outcome.as_deref(),
            Some(
                "host_cancelled_full_refund"
                    | "guest_cancelled_full_refund"
                    | "guest_cancelled_late"
                    | "cancelled_before_confirmation"
            )
        );
    if !(lc.actions.can_escrow_cancel || refunded_already) {
        return Err(guest_error(match lc.escrow {
            EscrowApplicability::NotApplicable => {
                "This booking has no escrow payment: use cancel_booking"
            }
            EscrowApplicability::Unknown => {
                "This booking's payment details are still synchronising; try again shortly"
            }
            EscrowApplicability::Escrow if lc.payment_status == Some(PaymentStatus::Unpaid) => {
                "No payment has been made yet: use cancel_booking"
            }
            EscrowApplicability::Escrow => {
                "This booking can no longer be cancelled through the escrow"
            }
        }));
    }
    let accepted_response_hash = lc.accepted_response_hash.clone().ok_or_else(|| {
        guest_error("The host's acceptance is not visible yet; try again shortly")
    })?;
    if ctx.now >= request.check_out {
        return Err(guest_error(
            "Cannot cancel a booking after check-out has already passed",
        ));
    }
    let response_hash = create_entry(&EntryTypes::BookingResponse(BookingResponse {
        request_hash: input.booking_request_hash.clone(),
        decision: BookingDecision::Cancelled,
        note: String::new(),
        accepted_response_hash: Some(accepted_response_hash),
    }))?;
    create_link(
        input.booking_request_hash.clone(),
        response_hash.clone(),
        LinkTypes::BookingRequestToResponse,
        (),
    )?;
    crate::message::send_booking_note(
        &input.booking_request_hash,
        MessageKind::CancellationReason,
        input.reason.as_deref().unwrap_or_default(),
    )?;
    must_get_record(response_hash, true)
}

/// Every response this agent has authored, read from its own source chain. Only a listing's
/// host can author a valid response to it, so for double-booking checks this local read is
/// complete: no other agent can accept a booking on the host's behalf.
fn my_booking_responses() -> ExternResult<Vec<BookingResponse>> {
    let filter = ChainQueryFilter::new()
        .action_type(ActionType::Create)
        .include_entries(true);
    let mut responses = Vec::new();
    for record in query(filter)? {
        if let Some(EntryTypes::BookingResponse(response)) = rentals_entry(&record)? {
            responses.push(response);
        }
    }
    Ok(responses)
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct BookingView {
    pub request_hash: ActionHash,
    pub request_record: Record,
    pub request: BookingRequest,
    /// The effective response: a `Cancelled` one if any, otherwise the earliest.
    pub response_hash: Option<ActionHash>,
    pub response: Option<BookingResponse>,
    /// The escrow terms, events and money state, when payment terms are visible.
    #[serde(default)]
    pub payment: Option<BookingPaymentView>,
    /// The canonical lifecycle, derived for the calling agent at call time.
    #[serde(default)]
    pub lifecycle: Option<BookingLifecycle>,
    /// The guest's review of this booking, if one is visible.
    #[serde(default)]
    pub review_hash: Option<ActionHash>,
}

/// The effective response for a booking request: if a valid `Cancelled` response exists
/// (which validation guarantees can only follow an `Accepted` response), it supersedes
/// `Accepted`; otherwise the earliest response wins.
pub(crate) fn booking_response_record(request_hash: &ActionHash) -> ExternResult<Option<Record>> {
    let mut links = get_links(
        LinkQuery::try_new(request_hash.clone(), LinkTypes::BookingRequestToResponse)?,
        GetStrategy::Network,
    )?;
    if links.is_empty() {
        return Ok(None);
    }
    links.sort_by(|a, b| a.timestamp.cmp(&b.timestamp));

    let records = records_for_links(links, false)?;
    let mut earliest: Option<Record> = None;
    for record in records {
        let response: BookingResponse = decode_entry(&record)?;
        if response.decision == BookingDecision::Cancelled {
            return Ok(Some(record));
        }
        if earliest.is_none() {
            earliest = Some(record);
        }
    }
    Ok(earliest)
}

/// Everything HomesDemo holds about one booking, read with one link query and one batched get.
pub(crate) struct ResolvedBooking {
    pub request_hash: ActionHash,
    pub request_record: Record,
    pub request: BookingRequest,
    /// In link order (oldest first).
    pub responses: Vec<(Record, BookingResponse)>,
    /// The earliest valid payment terms.
    pub terms: Option<(Record, PaymentTerms)>,
    /// In commit order.
    pub events: Vec<(Record, BookingEvent)>,
    pub review_hash: Option<ActionHash>,
    /// What the host's link to the acceptance says about its payment mode (`None`: no visible
    /// acceptance).
    pub accept_evidence: Option<AcceptEvidence>,
    /// The tags of the visible links to payment terms (they carry the agreed quote).
    pub terms_links: Vec<TermsLinkTag>,
}

impl ResolvedBooking {
    pub fn effective_response(&self) -> Option<(Record, BookingResponse)> {
        self.responses
            .iter()
            .find(|(_, r)| r.decision == BookingDecision::Cancelled)
            .or_else(|| self.responses.first())
            .cloned()
    }

    fn accepted_response(&self) -> Option<&Record> {
        self.responses
            .iter()
            .find(|(_, r)| r.decision == BookingDecision::Accepted)
            .map(|(record, _)| record)
    }

    fn ordinarily_cancelled(&self) -> bool {
        self.responses
            .iter()
            .any(|(_, r)| r.decision == BookingDecision::Cancelled)
    }

    fn payment_view_with(
        &self,
        terms: &(Record, PaymentTerms),
        own_links: &[TermsLinkTag],
        now: Timestamp,
    ) -> BookingPaymentView {
        let mut links = self.terms_links.clone();
        links.extend_from_slice(own_links);
        payment_view_from(
            &self.request_hash,
            &self.request_record,
            &self.request,
            &terms.0,
            &terms.1,
            &self.events,
            &links,
            self.ordinarily_cancelled(),
            now,
        )
    }

    /// The escrow view, when payment terms are visible.
    pub fn payment_view(&self, now: Timestamp) -> Option<BookingPaymentView> {
        self.terms
            .as_ref()
            .map(|terms| self.payment_view_with(terms, &[], now))
    }
}

pub(crate) fn resolve_booking(request_record: Record) -> ExternResult<ResolvedBooking> {
    let request_hash = request_record.action_address().clone();
    let request: BookingRequest = decode_entry(&request_record)?;
    let mut links = get_links(
        LinkQuery::new(
            request_hash.clone(),
            vec![
                LinkTypes::BookingRequestToResponse,
                LinkTypes::BookingRequestToPaymentTerms,
                LinkTypes::BookingRequestToEvents,
                LinkTypes::BookingRequestToReview,
            ]
            .try_into_filter()?,
        ),
        GetStrategy::Network,
    )?;
    links.sort_by_key(|link| link.timestamp);
    let mut review_hash = None;
    let mut to_fetch = Vec::new();
    let mut response_tags: Vec<(AnyLinkableHash, AgentPubKey, AcceptEvidence)> = Vec::new();
    let mut terms_links: Vec<TermsLinkTag> = Vec::new();
    for link in links {
        match LinkTypes::from_type(link.zome_index, link.link_type)? {
            Some(LinkTypes::BookingRequestToReview) => {
                if review_hash.is_none() {
                    review_hash = link.target.into_action_hash();
                }
            }
            Some(LinkTypes::BookingRequestToPaymentTerms) => {
                terms_links.push((link.target.clone(), link.author.clone(), link.tag.0.clone()));
                to_fetch.push(link)
            }
            Some(LinkTypes::BookingRequestToResponse) => {
                response_tags.push((
                    link.target.clone(),
                    link.author.clone(),
                    AcceptEvidence::from_tag(&link.tag.0),
                ));
                to_fetch.push(link)
            }
            Some(_) => to_fetch.push(link),
            None => {}
        }
    }
    let mut responses = Vec::new();
    let mut terms = None;
    let mut events = Vec::new();
    for record in records_for_links(to_fetch, false)? {
        match rentals_entry(&record)? {
            Some(EntryTypes::BookingResponse(r)) if r.request_hash == request_hash => {
                responses.push((record, r))
            }
            Some(EntryTypes::PaymentTerms(t)) if t.request_hash == request_hash => {
                if terms.is_none() {
                    terms = Some((record, t));
                }
            }
            Some(EntryTypes::BookingEvent(e)) if e.request_hash == request_hash => {
                events.push((record, e))
            }
            _ => {}
        }
    }
    events.sort_by_key(|(record, _)| record.action().timestamp());
    // Only the response's own author can link it (integrity checks that); the author check here
    // keeps that true even for a reader that has not validated the link itself.
    let accept_evidence = responses
        .iter()
        .find(|(_, r)| r.decision == BookingDecision::Accepted)
        .and_then(|(record, _)| {
            let target = AnyLinkableHash::from(record.action_address().clone());
            response_tags
                .iter()
                .filter(|(t, author, _)| t == &target && author == record.action().author())
                .map(|(_, _, evidence)| *evidence)
                .reduce(AcceptEvidence::merge)
        });
    Ok(ResolvedBooking {
        request_hash,
        request_record,
        request,
        responses,
        terms,
        events,
        review_hash,
        accept_evidence,
        terms_links,
    })
}

/// What one zome call knows while it derives lifecycles: who is asking, the one clock reading
/// every booking is judged at, and (lazily) the caller's own payment terms.
pub(crate) struct LifecycleCtx {
    pub me: AgentPubKey,
    pub now: Timestamp,
    /// Whether to spend a network read telling "no escrow" from "terms not arrived yet" for a
    /// fresh acceptance. Paths that treat both the same (calendar holds) skip it.
    resolve_ambiguity: bool,
    my_chain: RefCell<Option<MyChain>>,
}

/// What the caller's own source chain says about bookings. A chain is complete for its owner.
#[derive(Default)]
struct MyChain {
    terms: HashMap<ActionHash, (Record, PaymentTerms)>,
    /// Bookings this agent recorded a `BookingEvent` for (so they have escrow terms).
    evented: std::collections::HashSet<ActionHash>,
    /// This agent's own links to payment terms, with their tags (the agreed quote).
    terms_links: Vec<TermsLinkTag>,
}

impl LifecycleCtx {
    pub fn new(resolve_ambiguity: bool) -> ExternResult<Self> {
        Ok(Self {
            me: agent_info()?.agent_initial_pubkey,
            now: sys_time()?,
            resolve_ambiguity,
            my_chain: RefCell::new(None),
        })
    }

    fn with_my_chain<T>(&self, f: impl FnOnce(&MyChain) -> T) -> ExternResult<T> {
        if self.my_chain.borrow().is_none() {
            let mut chain = MyChain::default();
            let filter = ChainQueryFilter::new()
                .action_type(ActionType::Create)
                .include_entries(true);
            for record in query(filter)? {
                match rentals_entry(&record)? {
                    Some(EntryTypes::PaymentTerms(terms)) => {
                        chain
                            .terms
                            .entry(terms.request_hash.clone())
                            .or_insert((record, terms));
                    }
                    Some(EntryTypes::BookingEvent(event)) => {
                        chain.evented.insert(event.request_hash);
                    }
                    _ => {}
                }
            }
            let links = ChainQueryFilter::new().action_type(ActionType::CreateLink);
            for record in query(links)? {
                if let ActionData::CreateLink(link) = &record.action().data {
                    if let Ok(Some(LinkTypes::BookingRequestToPaymentTerms)) =
                        LinkTypes::from_type(link.zome_index, link.link_type)
                    {
                        chain.terms_links.push((
                            link.target_address.clone(),
                            record.action().author().clone(),
                            link.tag.0.clone(),
                        ));
                    }
                }
            }
            *self.my_chain.borrow_mut() = Some(chain);
        }
        Ok(f(self.my_chain.borrow().as_ref().expect("loaded above")))
    }

    /// Terms this agent wrote, from its own source chain.
    fn my_terms_for(
        &self,
        request_hash: &ActionHash,
    ) -> ExternResult<Option<(Record, PaymentTerms)>> {
        self.with_my_chain(|chain| chain.terms.get(request_hash).cloned())
    }

    /// Whether this agent itself recorded an escrow event for the booking.
    fn i_recorded_events_for(&self, request_hash: &ActionHash) -> ExternResult<bool> {
        self.with_my_chain(|chain| chain.evented.contains(request_hash))
    }

    /// The booking view, with its lifecycle derived for this caller. `host` is the listing's
    /// host if the caller already knows it; with `lookup_host` the listing is read when needed.
    pub fn view(
        &self,
        resolved: ResolvedBooking,
        host: Option<AgentPubKey>,
        lookup_host: bool,
    ) -> ExternResult<BookingView> {
        let guest = resolved.request_record.action().author().clone();
        let effective = resolved.effective_response();
        let accepted = resolved.accepted_response().cloned();

        let mut host = host
            .or_else(|| {
                resolved
                    .terms
                    .as_ref()
                    .map(|(r, _)| r.action().author().clone())
            })
            .or_else(|| accepted.as_ref().map(|r| r.action().author().clone()))
            .or_else(|| {
                resolved
                    .responses
                    .iter()
                    .find(|(_, r)| r.decision == BookingDecision::Declined)
                    .map(|(record, _)| record.action().author().clone())
            });
        if host.is_none() && lookup_host && self.me != guest {
            host = get(resolved.request.listing_hash.clone(), GetOptions::default())?
                .map(|record| record.action().author().clone());
        }

        let decision = match &effective {
            None => DecisionInput::None,
            Some((record, response)) => match response.decision {
                BookingDecision::Withdrawn => DecisionInput::Withdrawn,
                BookingDecision::Declined => DecisionInput::Declined,
                BookingDecision::Accepted => DecisionInput::Accepted {
                    response_hash: record.action_address().clone(),
                    at: record.action().timestamp(),
                },
                BookingDecision::Cancelled => DecisionInput::Cancelled {
                    accepted_response_hash: response
                        .accepted_response_hash
                        .clone()
                        .or_else(|| accepted.as_ref().map(|r| r.action_address().clone())),
                    by: record.action().author().clone(),
                    at: record.action().timestamp(),
                },
            },
        };

        let mut terms = resolved.terms.clone();
        let escrow = if matches!(
            decision,
            DecisionInput::Accepted { .. } | DecisionInput::Cancelled { .. }
        ) {
            if terms.is_none() && host.as_ref() == Some(&self.me) {
                terms = self.my_terms_for(&resolved.request_hash)?;
            }
            let viewer_is_host = host.as_ref() == Some(&self.me);
            let viewer_recorded_events = terms.is_none()
                && !viewer_is_host
                && self.i_recorded_events_for(&resolved.request_hash)?;
            let decided = accepted.as_ref().or(effective.as_ref().map(|(r, _)| r));
            let facts = ApplicabilityFacts {
                terms_visible: terms.is_some(),
                viewer_is_host,
                viewer_recorded_events,
                mode: match resolved.accept_evidence {
                    Some(AcceptEvidence::NoEscrow) => AcceptMode::NoEscrow,
                    Some(AcceptEvidence::Escrow | AcceptEvidence::Conflicting) => {
                        AcceptMode::Escrow
                    }
                    Some(AcceptEvidence::Untagged) | None => AcceptMode::Unstated,
                },
                decided_age_micros: decided
                    .map(|r| self.now.as_micros() - r.action().timestamp().as_micros()),
                may_look_up: self.resolve_ambiguity && accepted.is_some() && host.is_some(),
            };
            let mut found = None;
            let escrow = escrow_applicability(&facts, || {
                let (Some(record), Some(host)) = (accepted.as_ref(), host.as_ref()) else {
                    return CommitLookup::Unknown;
                };
                match terms_in_accept_commit(host, record, &resolved.request_hash) {
                    AcceptCommit::Terms(t) => {
                        found = Some(t);
                        CommitLookup::Terms
                    }
                    AcceptCommit::NoTerms => CommitLookup::NoTerms,
                    AcceptCommit::Unknown => CommitLookup::Unknown,
                }
            });
            if found.is_some() {
                terms = found;
            }
            escrow
        } else {
            EscrowApplicability::NotApplicable
        };

        let own_links = if terms.is_some() && host.as_ref() == Some(&self.me) {
            self.with_my_chain(|chain| chain.terms_links.clone())?
        } else {
            Vec::new()
        };
        let payment = terms
            .as_ref()
            .map(|t| resolved.payment_view_with(t, &own_links, self.now));
        let lifecycle = derive_lifecycle(
            &LifecycleInput {
                request: &resolved.request,
                guest: &guest,
                host: host.as_ref(),
                viewer: &self.me,
                decision,
                escrow,
                payment: payment.as_ref(),
                reviewed: resolved.review_hash.is_some(),
            },
            self.now,
        );
        Ok(BookingView {
            request_hash: resolved.request_hash,
            request_record: resolved.request_record,
            request: resolved.request,
            response_hash: effective.as_ref().map(|(r, _)| r.action_address().clone()),
            response: effective.map(|(_, r)| r),
            payment,
            lifecycle: Some(lifecycle),
            review_hash: resolved.review_hash,
        })
    }
}

enum AcceptCommit {
    Terms((Record, PaymentTerms)),
    NoTerms,
    Unknown,
}

/// `accept_booking_with_escrow` writes the response, its link, then the terms, in one commit,
/// so escrow terms sit two actions after the acceptance on the host's chain. Reading that one
/// action from the host's agent activity tells a booking without escrow from one whose terms
/// have not reached this reader yet. Any failure to read it is "unknown", never "no escrow".
fn terms_in_accept_commit(
    host: &AgentPubKey,
    accepted: &Record,
    request_hash: &ActionHash,
) -> AcceptCommit {
    let seq = accepted.action().action_seq() + 2;
    let activity_at = |options: GetOptions| {
        get_agent_activity(
            host.clone(),
            ChainQueryFilter::new().sequence_range(ChainQueryFilterRange::ActionSeqRange(seq, seq)),
            ActivityRequest::Full,
            options,
        )
        .ok()
    };
    let network = activity_at(GetOptions::default());
    let found_at = |activity: &Option<AgentActivityStatus>| {
        activity
            .as_ref()
            .and_then(|a| a.valid_activity.iter().find(|(s, _)| *s == seq).cloned())
    };
    let hash = match found_at(&network) {
        Some((_, hash)) => hash,
        None => {
            // The network read reports nothing at all (`ChainStatus::Empty`) when no remote
            // authority answers: on Holochain 0.7.1 it does not fall back to this node's own
            // store even when this node is an authority holding the host's activity (every agent
            // on one conductor, a small or partly offline network). The local store is then
            // asked for the same action, and only a positive find counts.
            let network_answered = network
                .as_ref()
                .is_some_and(|a| !matches!(a.status, ChainStatus::Empty));
            if !network_answered {
                if let Some((_, hash)) = found_at(&activity_at(GetOptions::local())) {
                    hash
                } else {
                    return AcceptCommit::Unknown;
                }
            } else {
                // Nothing after the acceptance's own commit. If the authority has seen that
                // commit's last action (the response link) and nothing beyond, the commit held no
                // terms. If it has seen later actions it has not validated yet, we cannot tell.
                return match network
                    .and_then(|a| a.highest_observed)
                    .map(|h| h.action_seq)
                {
                    Some(highest) if highest + 1 == seq => AcceptCommit::NoTerms,
                    _ => AcceptCommit::Unknown,
                };
            }
        }
    };
    match get(hash, GetOptions::default()) {
        Ok(Some(record)) => match rentals_entry(&record) {
            Ok(Some(EntryTypes::PaymentTerms(terms))) if &terms.request_hash == request_hash => {
                AcceptCommit::Terms((record, terms))
            }
            Ok(_) => AcceptCommit::NoTerms,
            Err(_) => AcceptCommit::Unknown,
        },
        _ => AcceptCommit::Unknown,
    }
}

#[hdk_extern]
pub fn get_booking(request_hash: ActionHash) -> ExternResult<Option<BookingView>> {
    let Some(record) = get(request_hash, GetOptions::default())? else {
        return Ok(None);
    };
    let ctx = LifecycleCtx::new(true)?;
    Ok(Some(ctx.view(resolve_booking(record)?, None, true)?))
}

/// Just the canonical lifecycle of one booking, for the calling agent.
#[hdk_extern]
pub fn get_booking_lifecycle(request_hash: ActionHash) -> ExternResult<Option<BookingLifecycle>> {
    Ok(get_booking(request_hash)?.and_then(|view| view.lifecycle))
}

/// An unavailable date range on a listing (accepted booking or host manual block).
/// Carries no guest identity — safe to expose to anyone.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq)]
pub struct BusyRange {
    pub check_in: Timestamp,
    pub check_out: Timestamp,
}

pub(crate) fn ranges_overlap(
    a_start: Timestamp,
    a_end: Timestamp,
    b_start: Timestamp,
    b_end: Timestamp,
) -> bool {
    a_start < b_end && b_start < a_end
}

/// Date ranges held by bookings (excluding host manual blocks): every booking whose lifecycle
/// holds its dates. That is an accepted booking without escrow, or an escrow booking from
/// acceptance until it expires unpaid or its cancellation is refunded.
pub(crate) fn booking_busy_ranges_for_listing(
    listing_hash: &ActionHash,
) -> ExternResult<Vec<BusyRange>> {
    let links = get_links(
        LinkQuery::try_new(listing_hash.clone(), LinkTypes::ListingToBookingRequests)?,
        GetStrategy::Network,
    )?;
    let ctx = LifecycleCtx::new(false)?;
    let mut ranges = Vec::new();
    for record in records_for_links(links, false)? {
        let view = ctx.view(resolve_booking(record)?, None, false)?;
        if view.lifecycle.as_ref().is_some_and(|lc| lc.holds_dates) {
            ranges.push(BusyRange {
                check_in: view.request.check_in,
                check_out: view.request.check_out,
            });
        }
    }
    Ok(ranges)
}

/// Active host manual date blocks for a listing.
pub(crate) fn host_blocked_ranges_for_listing(
    listing_hash: &ActionHash,
) -> ExternResult<Vec<BusyRange>> {
    let links = get_links(
        LinkQuery::try_new(listing_hash.clone(), LinkTypes::ListingToDateBlocks)?,
        GetStrategy::Network,
    )?;
    let mut ranges = Vec::new();
    for record in records_for_links(links, false)? {
        let block: HostDateBlock = decode_entry(&record)?;
        ranges.push(BusyRange {
            check_in: block.check_in,
            check_out: block.check_out,
        });
    }
    Ok(ranges)
}

/// All unavailable date ranges for a listing: accepted bookings plus active host date blocks.
/// Used by `get_busy_ranges_for_listing` and `search_listings` availability filtering.
pub(crate) fn busy_ranges_for_listing(listing_hash: &ActionHash) -> ExternResult<Vec<BusyRange>> {
    let mut ranges = booking_busy_ranges_for_listing(listing_hash)?;
    ranges.extend(host_blocked_ranges_for_listing(listing_hash)?);
    Ok(ranges)
}

#[hdk_extern]
pub fn get_busy_ranges_for_listing(listing_hash: ActionHash) -> ExternResult<Vec<BusyRange>> {
    busy_ranges_for_listing(&listing_hash)
}

#[hdk_extern]
pub fn get_booking_busy_ranges_for_listing(
    listing_hash: ActionHash,
) -> ExternResult<Vec<BusyRange>> {
    booking_busy_ranges_for_listing(&listing_hash)
}

#[hdk_extern]
pub fn get_host_blocked_ranges(listing_hash: ActionHash) -> ExternResult<Vec<BusyRange>> {
    host_blocked_ranges_for_listing(&listing_hash)
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct BlockDatesInput {
    pub listing_hash: ActionHash,
    pub check_in: Timestamp,
    pub check_out: Timestamp,
    #[serde(default)]
    pub note: String,
}

/// Host manually blocks a date range on their own listing.
#[hdk_extern]
pub fn block_dates(input: BlockDatesInput) -> ExternResult<Record> {
    let me = agent_info()?.agent_initial_pubkey;
    let listing_record = must_get_record(input.listing_hash.clone(), false)?;
    if listing_record.action().author() != &me {
        return Err(guest_error(
            "Only the listing's host can block dates on this listing",
        ));
    }

    let block = HostDateBlock {
        listing_hash: input.listing_hash.clone(),
        check_in: input.check_in,
        check_out: input.check_out,
        note: input.note,
    };
    let block_hash = create_entry(&EntryTypes::HostDateBlock(block))?;
    create_link(
        input.listing_hash,
        block_hash.clone(),
        LinkTypes::ListingToDateBlocks,
        (),
    )?;
    must_get_record(block_hash, true)
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct UnblockDatesInput {
    pub listing_hash: ActionHash,
    pub check_in: Timestamp,
    pub check_out: Timestamp,
}

/// Host removes (or trims) any manual date blocks overlapping `[check_in, check_out)`.
/// Returns the listing's remaining active host date blocks.
#[hdk_extern]
pub fn unblock_dates(input: UnblockDatesInput) -> ExternResult<Vec<BusyRange>> {
    let me = agent_info()?.agent_initial_pubkey;
    let listing_record = must_get_record(input.listing_hash.clone(), false)?;
    if listing_record.action().author() != &me {
        return Err(guest_error(
            "Only the listing's host can unblock dates on this listing",
        ));
    }

    let links = get_links(
        LinkQuery::try_new(input.listing_hash.clone(), LinkTypes::ListingToDateBlocks)?,
        GetStrategy::Network,
    )?;

    let mut remaining = Vec::new();
    for link in links {
        let Some(block_hash) = link.target.into_action_hash() else {
            continue;
        };
        let Some(record) = get(block_hash.clone(), GetOptions::default())? else {
            continue;
        };
        let block: HostDateBlock = decode_entry(&record)?;
        if !ranges_overlap(
            block.check_in,
            block.check_out,
            input.check_in,
            input.check_out,
        ) {
            remaining.push(BusyRange {
                check_in: block.check_in,
                check_out: block.check_out,
            });
            continue;
        }

        delete_link(link.create_link_hash, GetOptions::default())?;
        delete_entry(block_hash)?;

        if block.check_in < input.check_in
            && input.check_in.as_micros() - block.check_in.as_micros() >= MICROS_PER_DAY
        {
            let left = HostDateBlock {
                listing_hash: input.listing_hash.clone(),
                check_in: block.check_in,
                check_out: input.check_in,
                note: block.note.clone(),
            };
            let left_hash = create_entry(&EntryTypes::HostDateBlock(left))?;
            create_link(
                input.listing_hash.clone(),
                left_hash,
                LinkTypes::ListingToDateBlocks,
                (),
            )?;
            remaining.push(BusyRange {
                check_in: block.check_in,
                check_out: input.check_in,
            });
        }
        if block.check_out > input.check_out
            && block.check_out.as_micros() - input.check_out.as_micros() >= MICROS_PER_DAY
        {
            let right = HostDateBlock {
                listing_hash: input.listing_hash.clone(),
                check_in: input.check_out,
                check_out: block.check_out,
                note: block.note,
            };
            let right_hash = create_entry(&EntryTypes::HostDateBlock(right))?;
            create_link(
                input.listing_hash.clone(),
                right_hash,
                LinkTypes::ListingToDateBlocks,
                (),
            )?;
            remaining.push(BusyRange {
                check_in: input.check_out,
                check_out: block.check_out,
            });
        }
    }

    Ok(remaining)
}

/// All booking requests for a listing, with the host's responses and their lifecycle. For the
/// host's inbox.
#[hdk_extern]
pub fn get_booking_requests_for_listing(
    listing_hash: ActionHash,
) -> ExternResult<Vec<BookingView>> {
    let host =
        get(listing_hash.clone(), GetOptions::default())?.map(|r| r.action().author().clone());
    let links = get_links(
        LinkQuery::try_new(listing_hash, LinkTypes::ListingToBookingRequests)?,
        GetStrategy::Network,
    )?;
    let ctx = LifecycleCtx::new(true)?;
    records_for_links(links, false)?
        .into_iter()
        .map(|record| ctx.view(resolve_booking(record)?, host.clone(), false))
        .collect()
}

/// This agent's own booking requests, with any responses and their lifecycle.
#[hdk_extern]
pub fn get_my_bookings() -> ExternResult<Vec<BookingView>> {
    let links = get_links(
        LinkQuery::try_new(
            agent_info()?.agent_initial_pubkey,
            LinkTypes::GuestToBookingRequests,
        )?,
        link_strategy(true),
    )?;
    let ctx = LifecycleCtx::new(true)?;
    records_for_links(links, true)?
        .into_iter()
        .map(|record| ctx.view(resolve_booking(record)?, None, false))
        .collect()
}

#[cfg(test)]
mod accept_evidence_tests {
    use super::*;

    #[test]
    fn tags_name_the_payment_mode_and_anything_else_is_legacy() {
        assert_eq!(
            AcceptEvidence::from_tag(ACCEPT_TAG_NO_ESCROW),
            AcceptEvidence::NoEscrow
        );
        assert_eq!(
            AcceptEvidence::from_tag(ACCEPT_TAG_ESCROW),
            AcceptEvidence::Escrow
        );
        assert_eq!(AcceptEvidence::from_tag(&[]), AcceptEvidence::Untagged);
        assert_eq!(
            AcceptEvidence::from_tag(b"hh.accept.v2:something"),
            AcceptEvidence::Untagged
        );
        assert_ne!(ACCEPT_TAG_NO_ESCROW, ACCEPT_TAG_ESCROW);
    }

    #[test]
    fn disagreeing_links_never_read_as_no_escrow() {
        use AcceptEvidence::*;
        assert_eq!(NoEscrow.merge(NoEscrow), NoEscrow);
        assert_eq!(Escrow.merge(Escrow), Escrow);
        for (a, b) in [
            (NoEscrow, Escrow),
            (Escrow, NoEscrow),
            (NoEscrow, Untagged),
            (Untagged, Escrow),
        ] {
            assert_eq!(a.merge(b), Conflicting);
        }
    }
}
