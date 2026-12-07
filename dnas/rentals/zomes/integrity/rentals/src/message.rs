use hdi::prelude::*;

use crate::{must_get_booking_request, must_get_listing};

pub const MAX_THREAD_MESSAGE_CHARS: usize = 2000;

/// A P2P message between a guest and a listing's host, tied either to a booking request
/// (Pending, Accepted, Declined, Withdrawn, or Cancelled) or a pre-booking listing enquiry.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct BookingMessage {
    /// The listing's original create action.
    pub listing_hash: ActionHash,
    /// Optional booking request thread. Present for booking conversations; `None` for pre-booking enquiries.
    #[serde(default)]
    pub booking_request_hash: Option<ActionHash>,
    pub body: String,
}

pub fn validate_booking_message(
    action: &TypedAction<EntryCreationData>,
    message: &BookingMessage,
) -> ExternResult<ValidateCallbackResult> {
    reject_if!(
        message.body.trim().is_empty(),
        "Message body cannot be empty"
    );
    reject_if!(
        message.body.chars().count() > MAX_THREAD_MESSAGE_CHARS,
        "Messages are limited to {MAX_THREAD_MESSAGE_CHARS} characters"
    );

    let (listing_record, _) = check!(must_get_listing(&message.listing_hash)?);
    reject_if!(
        !matches!(listing_record.action().data, ActionData::Create(_)),
        "listing_hash must be the listing's original create action"
    );

    if let Some(request_hash) = &message.booking_request_hash {
        let (request_record, request) = check!(must_get_booking_request(request_hash)?);
        reject_if!(
            request.listing_hash != message.listing_hash,
            "Message listing_hash does not match the booking request's listing"
        );
        let author = action.author();
        let is_host = listing_record.action().author() == author;
        let is_guest = request_record.action().author() == author;
        reject_if!(
            !is_host && !is_guest,
            "Only the listing host or booking guest can post messages in this thread"
        );
    }

    Ok(ValidateCallbackResult::Valid)
}

