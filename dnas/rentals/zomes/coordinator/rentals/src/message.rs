use std::collections::BTreeSet;

use hdk::prelude::*;
use rentals_integrity::*;

use crate::{decode_entry, guest_error, must_get_record, records_for_links};

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SendMessageInput {
    /// Listing create action hash. Optional when `booking_request_hash` is provided
    /// (the listing hash is automatically derived from the booking request).
    #[serde(default)]
    pub listing_hash: Option<ActionHash>,
    /// Optional booking request thread hash. `None` for pre-booking enquiries.
    #[serde(default)]
    pub booking_request_hash: Option<ActionHash>,
    pub body: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct MessageView {
    pub message_hash: ActionHash,
    pub listing_hash: ActionHash,
    pub booking_request_hash: Option<ActionHash>,
    pub sender: AgentPubKey,
    pub body: String,
    pub sent_at: Timestamp,
}

fn record_to_message_view(record: Record) -> ExternResult<MessageView> {
    let message: BookingMessage = decode_entry(&record)?;
    Ok(MessageView {
        message_hash: record.action_address().clone(),
        listing_hash: message.listing_hash,
        booking_request_hash: message.booking_request_hash,
        sender: record.action().author().clone(),
        body: message.body,
        sent_at: record.action().timestamp(),
    })
}

/// Sends a P2P message on a booking thread (Pending, Accepted, Declined, Withdrawn, or Cancelled)
/// or as a pre-booking enquiry on a listing. Links to the booking, listing, and both participants.
#[hdk_extern]
pub fn send_message(input: SendMessageInput) -> ExternResult<MessageView> {
    let body = input.body.trim().to_string();
    if body.is_empty() {
        return Err(guest_error("Message body cannot be empty"));
    }

    let me = agent_info()?.agent_initial_pubkey;

    let (listing_hash, guest_agent) = if let Some(req_hash) = &input.booking_request_hash {
        let req_record = must_get_record(req_hash.clone(), false)?;
        let req: BookingRequest = decode_entry(&req_record)?;
        if let Some(provided) = &input.listing_hash {
            if provided != &req.listing_hash {
                return Err(guest_error(
                    "listing_hash does not match the booking request's listing",
                ));
            }
        }
        (req.listing_hash, Some(req_record.action().author().clone()))
    } else if let Some(lh) = input.listing_hash {
        (lh, None)
    } else {
        return Err(guest_error(
            "Either listing_hash or booking_request_hash must be provided",
        ));
    };

    let listing_record = must_get_record(listing_hash.clone(), false)?;
    let host_agent = listing_record.action().author().clone();

    if let Some(ref guest) = guest_agent {
        if &me != guest && me != host_agent {
            return Err(guest_error(
                "Only the listing host or booking guest can post messages in this thread",
            ));
        }
    }

    let msg = BookingMessage {
        listing_hash: listing_hash.clone(),
        booking_request_hash: input.booking_request_hash.clone(),
        body,
    };
    let msg_hash = create_entry(&EntryTypes::BookingMessage(msg))?;

    create_link(
        listing_hash,
        msg_hash.clone(),
        LinkTypes::ListingToMessages,
        (),
    )?;
    if let Some(req_hash) = &input.booking_request_hash {
        create_link(
            req_hash.clone(),
            msg_hash.clone(),
            LinkTypes::BookingRequestToMessages,
            (),
        )?;
    }

    // Index under both participants so either party can discover threads via `get_my_messages`.
    let mut participants = BTreeSet::new();
    participants.insert(me);
    participants.insert(host_agent);
    if let Some(guest) = guest_agent {
        participants.insert(guest);
    }
    for agent in participants {
        create_link(agent, msg_hash.clone(), LinkTypes::AgentToMessages, ())?;
    }

    let record = must_get_record(msg_hash, true)?;
    record_to_message_view(record)
}

fn collect_messages_from_links(links: Vec<Link>) -> ExternResult<Vec<MessageView>> {
    let mut seen = BTreeSet::new();
    let mut views = Vec::new();
    for record in records_for_links(links, false)? {
        let hash = record.action_address().clone();
        if !seen.insert(hash) {
            continue;
        }
        views.push(record_to_message_view(record)?);
    }
    views.sort_by(|a, b| {
        a.sent_at
            .cmp(&b.sent_at)
            .then_with(|| a.message_hash.cmp(&b.message_hash))
    });
    Ok(views)
}

/// All messages in a specific booking request thread (including Pending, Accepted, Declined,
/// Withdrawn, and Cancelled requests).
#[hdk_extern]
pub fn get_messages_for_booking(
    booking_request_hash: ActionHash,
) -> ExternResult<Vec<MessageView>> {
    let links = get_links(
        LinkQuery::try_new(booking_request_hash, LinkTypes::BookingRequestToMessages)?,
        GetStrategy::Network,
    )?;
    collect_messages_from_links(links)
}

/// All messages attached to a listing (both pre-booking enquiries and booking threads).
#[hdk_extern]
pub fn get_messages_for_listing(listing_hash: ActionHash) -> ExternResult<Vec<MessageView>> {
    let links = get_links(
        LinkQuery::try_new(listing_hash, LinkTypes::ListingToMessages)?,
        GetStrategy::Network,
    )?;
    collect_messages_from_links(links)
}

/// All messages this agent has sent or received across all listings and booking threads.
#[hdk_extern]
pub fn get_my_messages() -> ExternResult<Vec<MessageView>> {
    let links = get_links(
        LinkQuery::try_new(
            agent_info()?.agent_initial_pubkey,
            LinkTypes::AgentToMessages,
        )?,
        GetStrategy::Network,
    )?;
    collect_messages_from_links(links)
}
