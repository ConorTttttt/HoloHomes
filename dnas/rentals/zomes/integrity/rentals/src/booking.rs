use hdi::prelude::*;

use crate::{must_get_booking_request, must_get_booking_response, must_get_listing, MAX_GUESTS_LIMIT};

pub const MICROS_PER_DAY: i64 = 86_400_000_000;
pub const MAX_STAY_DAYS: i64 = 365;
pub const MAX_MESSAGE_CHARS: usize = 2000;

/// A guest asking to stay. The host answers with a `BookingResponse`, or the guest
/// withdraws a pending request with a `BookingDecision::Withdrawn` response.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct BookingRequest {
    /// The listing's original create action.
    pub listing_hash: ActionHash,
    pub check_in: Timestamp,
    pub check_out: Timestamp,
    pub guests: u32,
    pub message: String,
    /// v2 (docs/BOOKING_AGREEMENTS_V2.md): the disclosed policy revision, arrival and departure
    /// instants, the most the guest agrees to pay, and an offer. `None` for a listing without a
    /// booking policy, which can then only be accepted without escrow.
    #[serde(default)]
    pub v2: Option<crate::RequestV2>,
}

impl BookingRequest {
    /// Whether two requests for the same listing share at least one night.
    pub fn overlaps(&self, other: &BookingRequest) -> bool {
        self.listing_hash == other.listing_hash
            && self.check_in < other.check_out
            && other.check_in < self.check_out
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum BookingDecision {
    Accepted,
    Declined,
    /// Authored by the original guest to cancel a pending request before the host responds.
    Withdrawn,
    /// Authored by either the guest or the host to cancel an upcoming accepted booking.
    Cancelled,
}

/// The host's answer to a booking request (`Accepted`/`Declined`), the guest's
/// cancellation of a pending request (`Withdrawn`), or a cancellation of an
/// upcoming accepted stay (`Cancelled`).
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct BookingResponse {
    pub request_hash: ActionHash,
    pub decision: BookingDecision,
    pub note: String,
    /// For `BookingDecision::Cancelled`, references the `Accepted` `BookingResponse`
    /// being cancelled so validation can deterministically verify acceptance.
    #[serde(default)]
    pub accepted_response_hash: Option<ActionHash>,
}

/// A date range manually blocked by a listing's host (e.g. personal stay or maintenance).
/// Only the listing's host can author or remove blocks.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct HostDateBlock {
    /// The listing's original create action.
    pub listing_hash: ActionHash,
    pub check_in: Timestamp,
    pub check_out: Timestamp,
    #[serde(default)]
    pub note: String,
}

pub fn validate_booking_request(
    action: &TypedAction<EntryCreationData>,
    request: &BookingRequest,
) -> ExternResult<ValidateCallbackResult> {
    let stay = request
        .check_out
        .as_micros()
        .checked_sub(request.check_in.as_micros());
    reject_if!(
        !matches!(stay, Some(micros) if micros >= MICROS_PER_DAY),
        "A stay must be at least one night"
    );
    reject_if!(
        stay.unwrap_or(i64::MAX) > MAX_STAY_DAYS * MICROS_PER_DAY,
        "A stay can be at most {MAX_STAY_DAYS} nights"
    );
    reject_if!(
        request.guests == 0 || request.guests > MAX_GUESTS_LIMIT,
        "guests must be between 1 and {MAX_GUESTS_LIMIT}"
    );
    // The guest's note travels in the booking's private conversation (`PrivateMessage`).
    reject_if!(!request.message.is_empty(), "{}", crate::PRIVATE_TEXT_ONLY);

    let (listing_record, _) = check!(must_get_listing(&request.listing_hash)?);
    reject_if!(
        !matches!(listing_record.action().data, ActionData::Create(_)),
        "listing_hash must be the listing's original create action"
    );
    reject_if!(
        listing_record.action().author() == action.author(),
        "Hosts cannot book their own listing"
    );
    if let Some(v2) = &request.v2 {
        return crate::validate_request_v2(action, request, v2);
    }
    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_booking_response(
    action: &TypedAction<EntryCreationData>,
    response: &BookingResponse,
) -> ExternResult<ValidateCallbackResult> {
    // Acceptance, decline and cancellation notes travel in the private conversation.
    reject_if!(!response.note.is_empty(), "{}", crate::PRIVATE_TEXT_ONLY);
    let (request_record, request) = check!(must_get_booking_request(&response.request_hash)?);
    match response.decision {
        BookingDecision::Accepted | BookingDecision::Declined => {
            let (listing_record, _) = check!(must_get_listing(&request.listing_hash)?);
            reject_if!(
                listing_record.action().author() != action.author(),
                "Only the listing's host can respond to a booking request"
            );
        }
        BookingDecision::Withdrawn => {
            reject_if!(
                request_record.action().author() != action.author(),
                "Only the guest who made the booking request can withdraw it"
            );
        }
        BookingDecision::Cancelled => {
            let (listing_record, _) = check!(must_get_listing(&request.listing_hash)?);
            let is_guest = request_record.action().author() == action.author();
            let is_host = listing_record.action().author() == action.author();
            reject_if!(
                !is_guest && !is_host,
                "Only the booking guest or listing host can cancel an accepted booking"
            );
            let Some(accepted_hash) = &response.accepted_response_hash else {
                return Ok(ValidateCallbackResult::Invalid(
                    "A cancellation must reference the accepted booking response".into(),
                ));
            };
            let (_, accepted_resp) = check!(must_get_booking_response(accepted_hash)?);
            reject_if!(
                accepted_resp.request_hash != response.request_hash
                    || accepted_resp.decision != BookingDecision::Accepted,
                "Only an accepted booking can be cancelled"
            );
            reject_if!(
                action.timestamp() >= request.check_out,
                "Cannot cancel a booking after check-out has already passed"
            );
        }
    }
    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_host_date_block(
    action: &TypedAction<EntryCreationData>,
    block: &HostDateBlock,
) -> ExternResult<ValidateCallbackResult> {
    let span = block
        .check_out
        .as_micros()
        .checked_sub(block.check_in.as_micros());
    reject_if!(
        !matches!(span, Some(micros) if micros >= MICROS_PER_DAY),
        "A blocked date range must be at least one night"
    );
    reject_if!(
        span.unwrap_or(i64::MAX) > MAX_STAY_DAYS * MICROS_PER_DAY,
        "A blocked date range can be at most {MAX_STAY_DAYS} nights"
    );
    reject_if!(
        block.note.chars().count() > MAX_MESSAGE_CHARS,
        "Block notes are limited to {MAX_MESSAGE_CHARS} characters"
    );

    let (listing_record, _) = check!(must_get_listing(&block.listing_hash)?);
    reject_if!(
        !matches!(listing_record.action().data, ActionData::Create(_)),
        "listing_hash must be the listing's original create action"
    );
    reject_if!(
        listing_record.action().author() != action.author(),
        "Only the listing's host can block dates on this listing"
    );
    Ok(ValidateCallbackResult::Valid)
}
