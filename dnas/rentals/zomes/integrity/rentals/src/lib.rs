//! Integrity zome for HoloAirBNB: listings, their geohash/H3 index, bookings and reviews.
//!
//! Anything compiled into this crate, including `geo_utils` and `identity_attestation`,
//! is part of the DNA hash. Changing it creates a new, separate network.

use hdi::prelude::*;

/// Unwraps a `Result<T, String>`, turning `Err(reason)` into an `Invalid` validation result.
macro_rules! check {
    ($result:expr) => {
        match $result {
            Ok(value) => value,
            Err(reason) => return Ok(ValidateCallbackResult::Invalid(reason)),
        }
    };
}

/// Returns an `Invalid` validation result when the condition holds.
macro_rules! reject_if {
    ($condition:expr, $($reason:tt)+) => {
        if $condition {
            return Ok(ValidateCallbackResult::Invalid(format!($($reason)+)));
        }
    };
}

pub mod agreement_v2;
pub mod booking;
pub mod geo_index;
pub mod listing;
pub mod message;
pub mod payment;
pub mod photo;
pub mod private_property;
pub mod review;

pub use agreement_v2::*;
pub use booking::*;
pub use geo_index::*;
pub use geo_utils;
pub use identity_attestation;
pub use listing::*;
pub use message::*;
pub use payment::*;
pub use photo::*;
pub use private_property::*;
pub use review::*;

#[derive(Serialize, Deserialize)]
#[serde(tag = "type")]
#[hdk_entry_types]
#[unit_enum(UnitEntryTypes)]
pub enum EntryTypes {
    Listing(Listing),
    ListingPhoto(ListingPhoto),
    BookingRequest(BookingRequest),
    BookingResponse(BookingResponse),
    HostDateBlock(HostDateBlock),
    Review(Review),
    EscrowService(EscrowService),
    PaymentTerms(PaymentTerms),
    BookingEvent(BookingEvent),
    /// The host's exact address and arrival instructions. Private: only the host's chain holds it.
    #[entry_type(visibility = "private")]
    PropertyPrivateDetails(PropertyPrivateDetails),
    /// The host's access codes. Private, and released separately from the address.
    #[entry_type(visibility = "private")]
    PropertyAccessDetails(PropertyAccessDetails),
    /// Arrival information sealed to one booked guest. Public ciphertext.
    ArrivalInfoDelivery(ArrivalInfoDelivery),
    /// The guest's acknowledgement of a delivered version.
    ArrivalInfoAcknowledgement(ArrivalInfoAcknowledgement),
    /// A message sealed between a conversation's two participants. Public ciphertext.
    PrivateMessage(PrivateMessage),
    /// The recipient's receipt for messages it fetched and opened (or chose to mark read).
    PrivateMessageReceipt(PrivateMessageReceipt),
    /// Which incoming messages this agent has read. Private: only the agent's chain holds it.
    #[entry_type(visibility = "private")]
    ConversationReadMarker(ConversationReadMarker),
    /// v2: a listing's disclosed booking policy (host; revisions are updates).
    BookingPolicy(BookingPolicy),
    /// v2: a host's public promotion.
    Promotion(Promotion),
    /// v2: the guest's signed agreement to changed terms for one request.
    TermsReconfirmation(TermsReconfirmation),
}

#[derive(Serialize, Deserialize)]
#[hdk_link_types]
pub enum LinkTypes {
    /// Geohash bucket path → listing create action. Tag: `GeoIndexTag`.
    GeohashToListing,
    /// H3 cell path → listing create action. Tag: `GeoIndexTag`.
    H3CellToListing,
    /// Host agent → listing create action.
    HostToListings,
    /// Listing create action → photo metadata entry.
    ListingToPhotos,
    /// Listing create action → each of its update actions.
    ListingUpdates,
    /// Listing create action → booking request.
    ListingToBookingRequests,
    /// Guest agent → booking request.
    GuestToBookingRequests,
    /// Booking request → the host's response or guest's withdrawal.
    BookingRequestToResponse,
    /// Listing create action → host manual date block.
    ListingToDateBlocks,
    /// Listing create action → review.
    ListingToReviews,
    /// Booking request → its review.
    BookingRequestToReview,
    /// Reviewer agent → review.
    ReviewerToReviews,
    /// `escrow_services` path → an executor's `EscrowService` announcement.
    EscrowServices,
    /// Booking request → the host's `PaymentTerms`.
    BookingRequestToPaymentTerms,
    /// Booking request → a `BookingEvent`.
    BookingRequestToEvents,
    /// Escrow executor agent → `PaymentTerms` naming it, so it can find its work.
    ExecutorToPaymentTerms,
    /// Booking request → a sealed `ArrivalInfoDelivery` for its guest.
    BookingRequestToArrivalInfo,
    /// Booking request → the guest's `ArrivalInfoAcknowledgement`s.
    BookingRequestToArrivalAcks,
    /// Conversation id (an `EntryHash` that is never stored) → its `PrivateMessage`s.
    ConversationToPrivateMessages,
    /// Sender or recipient agent → a `PrivateMessage`. Tag: the conversation context.
    AgentToPrivateMessages,
    /// Conversation id → the participants' `PrivateMessageReceipt`s.
    ConversationToReceipts,
    /// v2: listing create action → its `BookingPolicy` revisions (create and updates).
    ListingToBookingPolicy,
    /// v2: listing create action → a `Promotion` naming it.
    ListingToPromotions,
    /// v2: booking request → the guest's `TermsReconfirmation`s.
    BookingRequestToReconfirmations,
}

pub const ESCROW_SERVICES_PATH: &str = "escrow_services";

// The network is open: anyone with the hApp can join. Identity is proven per action
// (Flowsta attestations attached to reviews), not at the membrane.
#[hdk_extern]
pub fn genesis_self_check(_data: GenesisSelfCheckData) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_agent_joining(
    _agent_pub_key: AgentPubKey,
    _membrane_proof: &Option<MembraneProof>,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

// Record-level ops run the same checks as entry-level ops. Skipping them would let
// `must_get_valid_record` hand back records whose entry validation failed, and the booking
// and review rules below depend on that call meaning what it says.
#[hdk_extern]
pub fn validate(op: Op) -> ExternResult<ValidateCallbackResult> {
    match op.flattened::<EntryTypes, LinkTypes>()? {
        FlatOp::CreateEntry(OpEntry::CreateEntry { app_entry, action }) => {
            validate_create_entry(action.into(), app_entry)
        }
        FlatOp::CreateEntry(OpEntry::UpdateEntry {
            app_entry, action, ..
        }) => validate_entry_content(&action.into(), &app_entry),
        FlatOp::Update(OpUpdate::Entry { app_entry, action }) => validate_update(action, app_entry),
        FlatOp::Delete(OpDelete { action }) => validate_delete(action),
        FlatOp::Link(OpLink::CreateLink { link_type, action }) => {
            validate_create_link(link_type, action)
        }
        FlatOp::Link(OpLink::DeleteLink {
            original_action,
            action,
            ..
        }) => validate_delete_link(action, original_action),
        FlatOp::CreateRecord(record) => match record {
            OpRecord::CreateEntry { app_entry, action } => {
                validate_create_entry(action.into(), app_entry)
            }
            OpRecord::UpdateEntry {
                app_entry, action, ..
            } => match validate_entry_content(&action.clone().into(), &app_entry)? {
                ValidateCallbackResult::Valid => validate_update(action, app_entry),
                other => Ok(other),
            },
            OpRecord::DeleteEntry { action, .. } => validate_delete(action),
            OpRecord::CreateLink { link_type, action } => validate_create_link(link_type, action),
            OpRecord::DeleteLink { action } => {
                let record = must_get_valid_record(action.link_add_address.clone())?;
                let create_link =
                    TypedAction::<CreateLinkData>::try_from_action(record.action().clone())?;
                validate_delete_link(action, create_link)
            }
            _ => Ok(ValidateCallbackResult::Valid),
        },
        FlatOp::AgentActivity(OpActivity::CreateAgent { agent, action }) => {
            let prev = action
                .prev_action()
                .ok_or_else(|| wasm_error!(WasmErrorInner::Guest("expected a prior action".into())))?
                .clone();
            let previous_action = must_get_action(prev)?;
            match &previous_action.action().data {
                ActionData::AgentValidationPkg(AgentValidationPkgData { membrane_proof, .. }) => {
                    validate_agent_joining(agent, membrane_proof)
                }
                _ => invalid(
                    "The previous action for a `CreateAgent` action must be an `AgentValidationPkg`",
                ),
            }
        }
        _ => Ok(ValidateCallbackResult::Valid),
    }
}

pub(crate) fn invalid(reason: impl Into<String>) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Invalid(reason.into()))
}

fn validate_create_entry(
    action: TypedAction<EntryCreationData>,
    entry: EntryTypes,
) -> ExternResult<ValidateCallbackResult> {
    match validate_entry_content(&action, &entry)? {
        ValidateCallbackResult::Valid => {}
        other => return Ok(other),
    }
    if let EntryTypes::Listing(listing) = &entry {
        reject_if!(
            listing.status != ListingStatus::Active,
            "A new listing must be active"
        );
    }
    Ok(ValidateCallbackResult::Valid)
}

/// Rules every version of an entry must satisfy, whether created or updated.
fn validate_entry_content(
    action: &TypedAction<EntryCreationData>,
    entry: &EntryTypes,
) -> ExternResult<ValidateCallbackResult> {
    match entry {
        EntryTypes::Listing(listing) => validate_listing(listing),
        EntryTypes::ListingPhoto(photo) => validate_listing_photo(photo),
        EntryTypes::BookingRequest(request) => validate_booking_request(action, request),
        EntryTypes::BookingResponse(response) => validate_booking_response(action, response),
        EntryTypes::HostDateBlock(block) => validate_host_date_block(action, block),
        EntryTypes::Review(review) => validate_review(action, review),
        EntryTypes::EscrowService(service) => validate_escrow_service(service),
        EntryTypes::PaymentTerms(terms) => validate_payment_terms(action, terms),
        EntryTypes::BookingEvent(event) => validate_booking_event(action, event),
        EntryTypes::PropertyPrivateDetails(details) => {
            validate_property_private_details(action, details)
        }
        EntryTypes::PropertyAccessDetails(details) => validate_property_access_details(action, details),
        EntryTypes::ArrivalInfoDelivery(delivery) => validate_arrival_info_delivery(action, delivery),
        EntryTypes::ArrivalInfoAcknowledgement(ack) => {
            validate_arrival_info_acknowledgement(action, ack)
        }
        EntryTypes::PrivateMessage(message) => validate_private_message(action, message),
        EntryTypes::PrivateMessageReceipt(receipt) => {
            validate_private_message_receipt(action, receipt)
        }
        EntryTypes::ConversationReadMarker(marker) => validate_conversation_read_marker(marker),
        EntryTypes::BookingPolicy(policy) => validate_booking_policy(action, policy),
        EntryTypes::Promotion(promotion) => validate_promotion(action, promotion),
        EntryTypes::TermsReconfirmation(r) => validate_terms_reconfirmation(action, r),
    }
}

fn validate_update(
    action: TypedAction<UpdateData>,
    entry: EntryTypes,
) -> ExternResult<ValidateCallbackResult> {
    let previous_record = must_get_valid_record(action.original_action_address.clone())?;
    reject_if!(
        action.author() != previous_record.action().author(),
        "Only the original author can update this entry"
    );
    match entry {
        EntryTypes::Listing(listing) => {
            let Ok(Some(previous)) = previous_record.entry().to_app_option::<Listing>() else {
                return invalid("A listing can only replace a listing");
            };
            validate_listing_update(&listing, &previous)
        }
        EntryTypes::BookingRequest(_) => {
            invalid("Booking requests cannot be edited; withdraw the request and send a new one")
        }
        EntryTypes::BookingResponse(_) => invalid("Booking responses are final"),
        EntryTypes::HostDateBlock(_) => {
            invalid("Date blocks cannot be edited; unblock and create a new block")
        }
        EntryTypes::Review(_) => invalid("Reviews cannot be edited"),
        EntryTypes::ListingPhoto(_) => {
            invalid("Listing photos cannot be edited; delete and add a new photo")
        }
        EntryTypes::EscrowService(_) => Ok(ValidateCallbackResult::Valid),
        EntryTypes::PaymentTerms(_) => invalid("Payment terms are immutable once agreed"),
        EntryTypes::BookingEvent(_) => invalid("Booking events cannot be edited"),
        // A correction within the same listing (and, by the content rules, the same public area).
        // Only the author ever sees these updates' content.
        EntryTypes::PropertyPrivateDetails(details) => {
            match previous_record.entry().to_app_option::<PropertyPrivateDetails>() {
                Ok(Some(previous)) if previous.listing_hash == details.listing_hash => {
                    Ok(ValidateCallbackResult::Valid)
                }
                _ => invalid("Private details can only be corrected for the same listing"),
            }
        }
        EntryTypes::PropertyAccessDetails(details) => {
            match previous_record.entry().to_app_option::<PropertyAccessDetails>() {
                Ok(Some(previous)) if previous.listing_hash == details.listing_hash => {
                    Ok(ValidateCallbackResult::Valid)
                }
                _ => invalid("Access details can only be changed for the same listing"),
            }
        }
        EntryTypes::ArrivalInfoDelivery(_) => {
            invalid("Deliveries cannot be edited; deliver a new version that supersedes it")
        }
        EntryTypes::ArrivalInfoAcknowledgement(_) => invalid("Acknowledgements cannot be edited"),
        EntryTypes::PrivateMessage(_) => invalid("Messages cannot be edited"),
        EntryTypes::PrivateMessageReceipt(_) => invalid("Receipts cannot be edited"),
        EntryTypes::ConversationReadMarker(_) => invalid("Read markers are added, not edited"),
        EntryTypes::BookingPolicy(policy) => {
            let Ok(Some(previous)) = previous_record.entry().to_app_option::<BookingPolicy>() else {
                return invalid("A booking policy can only replace a booking policy");
            };
            validate_booking_policy_update(&policy, &previous)
        }
        EntryTypes::Promotion(_) => invalid("Promotions cannot be edited; delete it and publish a new one"),
        EntryTypes::TermsReconfirmation(_) => invalid("Reconfirmations cannot be edited"),
    }
}

fn validate_delete(action: TypedAction<DeleteData>) -> ExternResult<ValidateCallbackResult> {
    let (record, entry) = match must_get_rentals_entry(&action.deletes_address)? {
        Ok(found) => found,
        // Not one of this zome's entry types, so not ours to judge.
        Err(_) => return Ok(ValidateCallbackResult::Valid),
    };
    reject_if!(
        action.author() != record.action().author(),
        "Only the original author can delete this entry"
    );
    match entry {
        EntryTypes::Listing(_)
        | EntryTypes::ListingPhoto(_)
        | EntryTypes::BookingRequest(_)
        | EntryTypes::HostDateBlock(_) => Ok(ValidateCallbackResult::Valid),
        EntryTypes::BookingResponse(_) => invalid("Booking responses are permanent"),
        EntryTypes::Review(_) => invalid("Reviews are permanent"),
        EntryTypes::EscrowService(_) => Ok(ValidateCallbackResult::Valid),
        EntryTypes::PaymentTerms(_) => invalid("Payment terms are permanent"),
        EntryTypes::BookingEvent(_) => invalid("Booking events are permanent"),
        EntryTypes::PropertyPrivateDetails(_)
        | EntryTypes::PropertyAccessDetails(_)
        | EntryTypes::ArrivalInfoDelivery(_) => Ok(ValidateCallbackResult::Valid),
        EntryTypes::ArrivalInfoAcknowledgement(_) => invalid("Acknowledgements are permanent"),
        // Kept for future dispute evidence: a sender cannot quietly withdraw what it said.
        EntryTypes::PrivateMessage(_) => invalid("Messages are permanent"),
        EntryTypes::PrivateMessageReceipt(_) => invalid("Receipts are permanent"),
        EntryTypes::ConversationReadMarker(_) => Ok(ValidateCallbackResult::Valid),
        EntryTypes::BookingPolicy(_) => invalid("Booking policies are permanent: requests bind their revisions"),
        // Withdrawing a promotion stops new requests naming it from finding it; requests already
        // made keep the terms they validated against.
        EntryTypes::Promotion(_) => Ok(ValidateCallbackResult::Valid),
        EntryTypes::TermsReconfirmation(_) => invalid("Reconfirmations are permanent"),
    }
}

fn validate_create_link(
    link_type: LinkTypes,
    action: TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    let author = action.author().clone();
    let author_base = AnyLinkableHash::from(author.clone());
    let Some(target) = action.target_address.clone().into_action_hash() else {
        return invalid("Rentals links must target an action hash");
    };
    match link_type {
        LinkTypes::GeohashToListing | LinkTypes::H3CellToListing => {
            validate_geo_index_link(&link_type, &action, &target)
        }
        LinkTypes::HostToListings => {
            let (record, _) = check!(must_get_listing(&target)?);
            reject_if!(
                action.base_address != author_base,
                "HostToListings links must start from the host's own key"
            );
            reject_if!(
                record.action().author() != &author,
                "Hosts can only index their own listings"
            );
            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::ListingToPhotos => {
            let Some(base) = action.base_address.clone().into_action_hash() else {
                return invalid("ListingToPhotos links must start from a listing");
            };

            let (listing_record, _) = check!(must_get_listing(&base)?);
            let (photo_record, photo) = check!(must_get_listing_photo(&target)?);

            reject_if!(
                photo.listing_hash != base,
                "Photo metadata must reference the listing it is linked from"
            );
            reject_if!(
                listing_record.action().author() != &author
                    || photo_record.action().author() != &author,
                "Only the listing host can add photos to their listing"
            );

            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::ListingUpdates => {
            let Some(base) = action.base_address.clone().into_action_hash() else {
                return invalid("ListingUpdates links must start from a listing");
            };
            let (original, _) = check!(must_get_listing(&base)?);
            let (update, _) = check!(must_get_listing(&target)?);
            reject_if!(
                original.action().author() != &author || update.action().author() != &author,
                "Only the host can link updates to their listing"
            );
            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::ListingToBookingRequests => {
            let (record, request) = check!(must_get_booking_request(&target)?);
            reject_if!(
                action.base_address != AnyLinkableHash::from(request.listing_hash),
                "Booking request links must start from the booked listing"
            );
            reject_if!(
                record.action().author() != &author,
                "Only the guest can link their booking request"
            );
            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::GuestToBookingRequests => {
            let (record, _) = check!(must_get_booking_request(&target)?);
            reject_if!(
                action.base_address != author_base || record.action().author() != &author,
                "Guests can only index their own booking requests under their own key"
            );
            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::BookingRequestToResponse => {
            let (record, response) = check!(must_get_booking_response(&target)?);
            reject_if!(
                action.base_address != AnyLinkableHash::from(response.request_hash),
                "Booking response links must start from the request they answer"
            );
            reject_if!(
                record.action().author() != &author,
                "Only the response author can link their response"
            );
            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::ListingToDateBlocks => {
            let Some(base) = action.base_address.clone().into_action_hash() else {
                return invalid("ListingToDateBlocks links must start from a listing");
            };
            let (listing_record, _) = check!(must_get_listing(&base)?);
            let (block_record, block) = check!(must_get_host_date_block(&target)?);
            reject_if!(
                block.listing_hash != base,
                "Date block must reference the listing it is linked from"
            );
            reject_if!(
                listing_record.action().author() != &author
                    || block_record.action().author() != &author,
                "Only the listing's host can link date blocks to their listing"
            );
            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::ListingToReviews => {
            let (record, review) = check!(must_get_review(&target)?);
            let (_, request) = check!(must_get_booking_request(&review.booking_request_hash)?);
            reject_if!(
                action.base_address != AnyLinkableHash::from(request.listing_hash),
                "Review links must start from the reviewed listing"
            );
            reject_if!(
                record.action().author() != &author,
                "Only the reviewer can link their review"
            );
            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::BookingRequestToReview => {
            let (record, review) = check!(must_get_review(&target)?);
            reject_if!(
                action.base_address != AnyLinkableHash::from(review.booking_request_hash),
                "Review links must start from the reviewed booking request"
            );
            reject_if!(
                record.action().author() != &author,
                "Only the reviewer can link their review"
            );
            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::ReviewerToReviews => {
            let (record, _) = check!(must_get_review(&target)?);
            reject_if!(
                action.base_address != author_base || record.action().author() != &author,
                "Reviewers can only index their own reviews under their own key"
            );
            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::EscrowServices => {
            let (record, _) = check!(must_get_escrow_service(&target)?);
            let anchor = Path::from(ESCROW_SERVICES_PATH).path_entry_hash()?;
            reject_if!(
                action.base_address != AnyLinkableHash::from(anchor),
                "Escrow services are listed under the {ESCROW_SERVICES_PATH} path"
            );
            reject_if!(
                record.action().author() != &author,
                "Only the executor can list its own escrow service"
            );
            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::BookingRequestToPaymentTerms => {
            let (record, terms) = check!(must_get_payment_terms(&target)?);
            reject_if!(
                action.base_address != AnyLinkableHash::from(terms.request_hash),
                "Payment terms are linked from the request they price"
            );
            reject_if!(record.action().author() != &author, "Only the host can link their terms");
            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::ExecutorToPaymentTerms => {
            let (record, terms) = check!(must_get_payment_terms(&target)?);
            reject_if!(
                action.base_address != AnyLinkableHash::from(terms.executor),
                "Payment terms are indexed under their executor's key"
            );
            reject_if!(record.action().author() != &author, "Only the host can index their terms");
            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::BookingRequestToEvents => {
            let (record, event) = check!(must_get_booking_event(&target)?);
            reject_if!(
                action.base_address != AnyLinkableHash::from(event.request_hash),
                "Booking events are linked from their booking request"
            );
            reject_if!(record.action().author() != &author, "Only an event's author can link it");
            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::BookingRequestToArrivalInfo => {
            let (record, delivery) = check!(must_get_arrival_info_delivery(&target)?);
            reject_if!(
                action.base_address != AnyLinkableHash::from(delivery.request_hash),
                "Arrival information is linked from its booking request"
            );
            reject_if!(record.action().author() != &author, "Only the host can link their delivery");
            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::BookingRequestToArrivalAcks => {
            let (record, ack) = check!(must_get_arrival_info_acknowledgement(&target)?);
            reject_if!(
                action.base_address != AnyLinkableHash::from(ack.request_hash),
                "Acknowledgements are linked from their booking request"
            );
            reject_if!(record.action().author() != &author, "Only the guest can link their acknowledgement");
            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::ConversationToPrivateMessages => {
            let (record, message) = check!(must_get_private_message(&target)?);
            reject_if!(record.action().author() != &author, "Only the sender can link their message");
            reject_if!(
                action.base_address != AnyLinkableHash::from(conversation_id(&message.context)?),
                "Messages are linked from their conversation's id"
            );
            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::AgentToPrivateMessages => {
            let (record, message) = check!(must_get_private_message(&target)?);
            reject_if!(record.action().author() != &author, "Only the sender can index their message");
            reject_if!(
                action.base_address != author_base
                    && action.base_address != AnyLinkableHash::from(message.recipient.clone()),
                "Messages are indexed only under their sender and their recipient"
            );
            reject_if!(
                context_from_tag(&action.tag).as_ref() != Some(&message.context),
                "The link tag must be the message's conversation"
            );
            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::ConversationToReceipts => {
            let (record, receipt) = check!(must_get_private_message_receipt(&target)?);
            reject_if!(record.action().author() != &author, "Only the recipient can link their receipt");
            reject_if!(
                action.base_address != AnyLinkableHash::from(conversation_id(&receipt.context)?),
                "Receipts are linked from their conversation's id"
            );
            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::ListingToBookingPolicy => {
            let (record, policy) = check!(must_get_booking_policy(&target)?);
            reject_if!(
                action.base_address != AnyLinkableHash::from(policy.listing_hash),
                "A booking policy is linked from its listing"
            );
            reject_if!(record.action().author() != &author, "Only the host can link their booking policy");
            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::ListingToPromotions => {
            let (record, promotion) = match must_get_rentals_entry(&target)? {
                Ok((record, EntryTypes::Promotion(p))) => (record, p),
                _ => return invalid("ListingToPromotions must target a promotion"),
            };
            let Some(base) = action.base_address.clone().into_action_hash() else {
                return invalid("ListingToPromotions starts from a listing");
            };
            reject_if!(!promotion.terms.listings.contains(&base), "The promotion does not name this listing");
            reject_if!(record.action().author() != &author, "Only the host can link their promotion");
            Ok(ValidateCallbackResult::Valid)
        }
        LinkTypes::BookingRequestToReconfirmations => {
            let (record, r) = check!(must_get_terms_reconfirmation(&target)?);
            reject_if!(
                action.base_address != AnyLinkableHash::from(r.request_hash),
                "A reconfirmation is linked from its request"
            );
            reject_if!(record.action().author() != &author, "Only the guest can link their reconfirmation");
            Ok(ValidateCallbackResult::Valid)
        }
    }
}

fn validate_delete_link(
    action: TypedAction<DeleteLinkData>,
    original_action: TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    reject_if!(
        action.author() != original_action.author(),
        "Only the link's author can delete it"
    );
    // A conversation's index is permanent, like its messages: a sender cannot hide a message
    // from the recipient (or from a later dispute) by unlinking it.
    if let Ok(Some(
        LinkTypes::ConversationToPrivateMessages
        | LinkTypes::AgentToPrivateMessages
        | LinkTypes::ConversationToReceipts,
    )) = LinkTypes::from_type(original_action.zome_index, original_action.link_type)
    {
        return invalid("Conversation links are permanent");
    }
    Ok(ValidateCallbackResult::Valid)
}

// ── Fetching referenced entries ─────────────────────────────────────────

/// Fetches a valid record and decodes it as one of this zome's entry types.
/// The inner `Err` is a reason to reject the op that referenced it.
pub fn must_get_rentals_entry(
    hash: &ActionHash,
) -> ExternResult<Result<(Record, EntryTypes), String>> {
    let record = must_get_valid_record(hash.clone())?;
    let Some(EntryType::App(def)) = record.action().entry_type() else {
        return Ok(Err(format!("{hash} is not an app entry")));
    };
    let Some(entry) = record.entry().as_option() else {
        return Ok(Err(format!("{hash} carries no entry")));
    };
    let decoded = EntryTypes::deserialize_from_type(def.zome_index, def.entry_index, entry)?;
    Ok(match decoded {
        Some(app_entry) => Ok((record, app_entry)),
        None => Err(format!("{hash} is not a rentals entry")),
    })
}

macro_rules! typed_getter {
    ($fn_name:ident, $variant:ident, $what:literal) => {
        #[doc = concat!("Fetches a valid record that must hold a ", $what, ".")]
        pub fn $fn_name(hash: &ActionHash) -> ExternResult<Result<(Record, $variant), String>> {
            Ok(match must_get_rentals_entry(hash)? {
                Ok((record, EntryTypes::$variant(entry))) => Ok((record, entry)),
                Ok(_) => Err(format!("{hash} is not a {}", $what)),
                Err(reason) => Err(reason),
            })
        }
    };
}

typed_getter!(must_get_listing, Listing, "listing");
typed_getter!(must_get_listing_photo, ListingPhoto, "listing photo");
typed_getter!(must_get_booking_request, BookingRequest, "booking request");
typed_getter!(must_get_booking_response, BookingResponse, "booking response");
typed_getter!(must_get_host_date_block, HostDateBlock, "host date block");
typed_getter!(must_get_private_message, PrivateMessage, "private message");
typed_getter!(must_get_private_message_receipt, PrivateMessageReceipt, "private message receipt");
typed_getter!(must_get_review, Review, "review");
typed_getter!(must_get_escrow_service, EscrowService, "escrow service");
typed_getter!(must_get_payment_terms, PaymentTerms, "payment terms");
typed_getter!(must_get_booking_event, BookingEvent, "booking event");
typed_getter!(must_get_arrival_info_delivery, ArrivalInfoDelivery, "arrival information delivery");
typed_getter!(
    must_get_arrival_info_acknowledgement,
    ArrivalInfoAcknowledgement,
    "arrival information acknowledgement"
);
