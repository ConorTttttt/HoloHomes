use std::collections::{HashMap, HashSet};

use hdk::prelude::*;
use rentals_integrity::*;

use crate::listing::{latest_listing_record, my_listing_address};
use crate::sealed::{open_between, seal_to};
use crate::{
    decode_entry, guest_error, link_strategy, must_get_record, records_for_links, rentals_entry,
};

/// Unanswered requests shown to a host from any one guest. Answering some reveals the rest.
pub const MAX_PENDING_PER_GUEST: usize = 5;
/// Unanswered requests shown to a host for one listing, oldest first.
pub const MAX_PENDING_SHOWN: usize = 100;
/// Answered requests shown to a host for one listing, newest first.
pub const MAX_ANSWERED_SHOWN: usize = 100;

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

/// Asks to book. The dates, party size and message are encrypted so only the host can read them.
#[hdk_extern]
pub fn request_booking(input: RequestBookingInput) -> ExternResult<Record> {
    let me = agent_info()?.agent_initial_pubkey;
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

    // The network cannot check what it cannot read, so check here what the host will.
    let details = BookingDetails {
        stay: Stay {
            check_in: input.check_in,
            check_out: input.check_out,
        },
        guests: input.guests,
        message: input.message,
    };
    details.check(sys_time()?).map_err(guest_error)?;

    let host = listing_record.action().author().clone();
    let request_hash = create_entry(&EntryTypes::BookingRequest(BookingRequest {
        listing_hash: input.listing_hash.clone(),
        sealed_details: seal_to(&me, &host, details)?,
    }))?;
    create_link(
        input.listing_hash,
        request_hash.clone(),
        LinkTypes::ListingToBookingRequests,
        (),
    )?;
    create_link(
        me,
        request_hash.clone(),
        LinkTypes::GuestToBookingRequests,
        (),
    )?;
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
/// booking this host already accepted for the same listing. The guest gets the note, and on
/// acceptance the exact address, encrypted so only they can read it.
#[hdk_extern]
pub fn respond_to_booking(input: RespondToBookingInput) -> ExternResult<Record> {
    let me = agent_info()?.agent_initial_pubkey;
    let request_record = must_get_record(input.request_hash.clone(), false)?;
    let request: BookingRequest = decode_entry(&request_record)?;
    let guest = request_record.action().author().clone();
    let listing_hash = request.listing_hash.clone();
    let listing_record = must_get_record(listing_hash.clone(), false)?;
    if listing_record.action().author() != &me {
        return Err(guest_error(
            "Only the listing's host can respond to this booking request",
        ));
    }
    if input.note.chars().count() > MAX_MESSAGE_CHARS {
        return Err(guest_error(format!(
            "Response notes are limited to {MAX_MESSAGE_CHARS} characters"
        )));
    }

    let my_responses = my_booking_responses()?;
    if my_responses.contains_key(&input.request_hash) {
        return Err(guest_error("You have already responded to this booking request"));
    }

    let (stay, address) = match input.decision {
        BookingDecision::Declined => (None, None),
        BookingDecision::Accepted => {
            let details: BookingDetails = open_between(&me, &guest, &request.sealed_details)
                .ok_or_else(|| guest_error("This booking request cannot be read, so it cannot be accepted"))?;
            details.check(sys_time()?).map_err(guest_error)?;
            // My own responses say which listing and nights they took, so this needs nothing
            // from the network and nothing from the guests.
            let clash = my_responses.iter().find(|(_, (_, response))| {
                response.listing_hash == listing_hash
                    && response.stay.is_some_and(|taken| taken.overlaps(&details.stay))
            });
            if let Some((other_request, _)) = clash {
                return Err(guest_error(format!(
                    "These dates overlap booking {other_request} that you already accepted"
                )));
            }
            (Some(details.stay), my_listing_address(&listing_hash)?)
        }
    };

    let reply = HostReply {
        note: input.note,
        address: address.map(|found| ExactAddress {
            address: found.address,
            location: found.location,
        }),
    };
    let response_hash = create_entry(&EntryTypes::BookingResponse(BookingResponse {
        request_hash: input.request_hash.clone(),
        listing_hash: listing_hash.clone(),
        decision: input.decision,
        stay,
        sealed_reply: seal_to(&me, &guest, reply)?,
    }))?;
    create_link(
        input.request_hash,
        response_hash.clone(),
        LinkTypes::BookingRequestToResponse,
        (),
    )?;
    if let Some(stay) = stay {
        create_link(
            listing_hash,
            response_hash.clone(),
            LinkTypes::ListingToStays,
            stay.to_link_tag().map_err(|e| wasm_error!(e))?,
        )?;
    }
    must_get_record(response_hash, true)
}

/// Every response this agent has authored, by the request it answers, read from its own source
/// chain. Only a listing's host can author a valid response to it, so for double-booking checks
/// this local read is complete: no other agent can accept a booking on the host's behalf.
fn my_booking_responses() -> ExternResult<HashMap<ActionHash, (ActionHash, BookingResponse)>> {
    let filter = ChainQueryFilter::new()
        .action_type(ActionType::Create)
        .include_entries(true);
    let mut responses = HashMap::new();
    for record in query(filter)? {
        if let Some(EntryTypes::BookingResponse(response)) = rentals_entry(&record)? {
            responses
                .entry(response.request_hash.clone())
                .or_insert((record.action_address().clone(), response));
        }
    }
    Ok(responses)
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct BookingView {
    pub request_hash: ActionHash,
    pub listing_hash: ActionHash,
    pub guest: AgentPubKey,
    /// `None` if this agent is neither the guest nor the host, or the guest sent something
    /// that is not a sensible booking.
    pub details: Option<BookingDetails>,
    pub response_hash: Option<ActionHash>,
    pub decision: Option<BookingDecision>,
    /// The nights the host accepted. A modified app could accept nights other than the ones in
    /// `details`, and validation cannot compare them, so whatever shows this must.
    pub stay: Option<Stay>,
    /// The host's note and address, if this agent is the guest or the host.
    pub reply: Option<HostReply>,
}

/// The host's response to a booking request, if one has arrived.
pub(crate) fn booking_response(
    request_hash: &ActionHash,
) -> ExternResult<Option<(ActionHash, BookingResponse)>> {
    let links = get_links(
        LinkQuery::try_new(request_hash.clone(), LinkTypes::BookingRequestToResponse)?,
        GetStrategy::Network,
    )?;
    // Validation only admits responses authored by the host, and the host's coordinator
    // writes one per request; take the earliest in case of a race between devices.
    let Some(first) = links.into_iter().min_by(|a, b| a.timestamp.cmp(&b.timestamp)) else {
        return Ok(None);
    };
    let Some(response_hash) = first.target.into_action_hash() else {
        return Ok(None);
    };
    let Some(record) = get(response_hash.clone(), GetOptions::default())? else {
        return Ok(None);
    };
    Ok(Some((response_hash, decode_entry(&record)?)))
}

/// `host` is whoever published the listing; `response` is their answer, if any.
fn booking_view(
    request_record: &Record,
    host: &AgentPubKey,
    response: Option<(ActionHash, BookingResponse)>,
) -> ExternResult<BookingView> {
    let me = agent_info()?.agent_initial_pubkey;
    let request: BookingRequest = decode_entry(request_record)?;
    let guest = request_record.action().author().clone();
    let other = if me == guest {
        Some(host)
    } else if &me == host {
        Some(&guest)
    } else {
        None
    };
    let asked_at = request_record.action().timestamp();
    let details = other
        .and_then(|other| open_between::<BookingDetails>(&me, other, &request.sealed_details))
        .filter(|details| details.check(asked_at).is_ok());
    let reply = other.zip(response.as_ref()).and_then(|(other, (_, response))| {
        open_between::<HostReply>(&me, other, &response.sealed_reply)
    });
    Ok(BookingView {
        request_hash: request_record.action_address().clone(),
        listing_hash: request.listing_hash,
        guest,
        details,
        decision: response.as_ref().map(|(_, response)| response.decision),
        stay: response.as_ref().and_then(|(_, response)| response.stay),
        response_hash: response.map(|(hash, _)| hash),
        reply,
    })
}

fn host_of(request_record: &Record) -> ExternResult<Option<AgentPubKey>> {
    let request: BookingRequest = decode_entry(request_record)?;
    // The original action is enough to know who the host is, even if the listing is gone.
    Ok(get_details(request.listing_hash, GetOptions::default())?.and_then(|details| match details {
        Details::Record(details) => Some(details.record.action().author().clone()),
        Details::Entry(_) => None,
    }))
}

fn booking_view_from_network(request_record: &Record) -> ExternResult<Option<BookingView>> {
    let Some(host) = host_of(request_record)? else {
        return Ok(None);
    };
    let response = booking_response(request_record.action_address())?;
    booking_view(request_record, &host, response).map(Some)
}

/// One booking. Anyone can ask, but only its guest and host get the details.
#[hdk_extern]
pub fn get_booking(request_hash: ActionHash) -> ExternResult<Option<BookingView>> {
    match get(request_hash, GetOptions::default())? {
        Some(record) => booking_view_from_network(&record),
        None => Ok(None),
    }
}

/// The nights already taken at a listing, for showing guests what is free and for the
/// `available_check_in`/`available_check_out` search filter. Only the host can add to these, so
/// the work here is bounded by the bookings they accepted, not by how many requests were sent.
pub(crate) fn busy_ranges_for_listing(listing_hash: &ActionHash) -> ExternResult<Vec<Stay>> {
    let links = get_links(
        LinkQuery::try_new(listing_hash.clone(), LinkTypes::ListingToStays)?,
        GetStrategy::Network,
    )?;
    let mut stays: Vec<Stay> = links
        .iter()
        .filter_map(|link| decode_link_tag(&link.tag).ok())
        .collect();
    stays.sort_by_key(|stay| (stay.check_in, stay.check_out));
    stays.dedup();
    Ok(stays)
}

#[hdk_extern]
pub fn get_busy_ranges_for_listing(listing_hash: ActionHash) -> ExternResult<Vec<Stay>> {
    busy_ranges_for_listing(&listing_hash)
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct BookingInbox {
    /// Unanswered requests, oldest first, then answered ones, newest first.
    pub bookings: Vec<BookingView>,
    /// Unanswered requests held back by the limits above. They show up as others are answered.
    pub hidden_pending: u32,
}

/// The host's inbox for one of their listings.
///
/// Anyone can send any number of requests, so this decides what to show from the links alone and
/// only then fetches and decrypts that many.
#[hdk_extern]
pub fn get_booking_requests_for_listing(listing_hash: ActionHash) -> ExternResult<BookingInbox> {
    let me = agent_info()?.agent_initial_pubkey;
    if must_get_record(listing_hash.clone(), false)?.action().author() != &me {
        return Err(guest_error("Only the host can read a listing's booking requests"));
    }
    let mut my_responses = my_booking_responses()?;
    let mut links = get_links(
        LinkQuery::try_new(listing_hash, LinkTypes::ListingToBookingRequests)?,
        GetStrategy::Network,
    )?;
    links.sort_by(|a, b| a.timestamp.cmp(&b.timestamp));
    let mut seen = HashSet::new();
    links.retain(|link| seen.insert(link.target.clone()));

    let (mut answered, pending): (Vec<Link>, Vec<Link>) = links.into_iter().partition(|link| {
        link.target
            .clone()
            .into_action_hash()
            .is_some_and(|hash| my_responses.contains_key(&hash))
    });
    answered.reverse();
    answered.truncate(MAX_ANSWERED_SHOWN);

    let total_pending = pending.len();
    let mut per_guest: HashMap<AgentPubKey, usize> = HashMap::new();
    let mut shown = pending;
    shown.retain(|link| {
        let count = per_guest.entry(link.author.clone()).or_default();
        *count += 1;
        *count <= MAX_PENDING_PER_GUEST
    });
    shown.truncate(MAX_PENDING_SHOWN);
    let hidden_pending = (total_pending - shown.len()) as u32;

    shown.append(&mut answered);
    let mut bookings = Vec::new();
    for record in records_for_links(shown, false)? {
        let response = my_responses.remove(record.action_address());
        bookings.push(booking_view(&record, &me, response)?);
    }
    Ok(BookingInbox {
        bookings,
        hidden_pending,
    })
}

/// This agent's own booking requests, with any responses.
#[hdk_extern]
pub fn get_my_bookings() -> ExternResult<Vec<BookingView>> {
    let links = get_links(
        LinkQuery::try_new(
            agent_info()?.agent_initial_pubkey,
            LinkTypes::GuestToBookingRequests,
        )?,
        link_strategy(true),
    )?;
    let mut views = Vec::new();
    for record in records_for_links(links, true)? {
        if let Some(view) = booking_view_from_network(&record)? {
            views.push(view);
        }
    }
    Ok(views)
}
