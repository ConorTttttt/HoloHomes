use hdk::prelude::*;
use rentals_integrity::*;

use crate::listing::latest_listing_record;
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

#[hdk_extern]
pub fn request_booking(input: RequestBookingInput) -> ExternResult<Record> {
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

    let request = BookingRequest {
        listing_hash: input.listing_hash.clone(),
        check_in: input.check_in,
        check_out: input.check_out,
        guests: input.guests,
        message: input.message,
    };
    let request_hash = create_entry(&EntryTypes::BookingRequest(request))?;
    create_link(
        input.listing_hash,
        request_hash.clone(),
        LinkTypes::ListingToBookingRequests,
        (),
    )?;
    create_link(
        agent_info()?.agent_initial_pubkey,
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
/// booking this host already accepted for the same listing, or if the guest withdrew it.
#[hdk_extern]
pub fn respond_to_booking(input: RespondToBookingInput) -> ExternResult<Record> {
    if input.decision == BookingDecision::Withdrawn || input.decision == BookingDecision::Cancelled
    {
        return Err(guest_error(
            "Hosts use Accepted or Declined in respond_to_booking; use withdraw_booking_request or cancel_booking instead",
        ));
    }
    let me = agent_info()?.agent_initial_pubkey;
    let request: BookingRequest = decode_entry(&must_get_record(input.request_hash.clone(), false)?)?;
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
        return Err(guest_error("You have already responded to this booking request"));
    }

    let my_responses = my_booking_responses()?;
    if my_responses
        .iter()
        .any(|response| response.request_hash == input.request_hash)
    {
        return Err(guest_error("You have already responded to this booking request"));
    }
    if input.decision == BookingDecision::Accepted {
        for response in my_responses
            .iter()
            .filter(|response| response.decision == BookingDecision::Accepted)
        {
            // Ignore previously accepted bookings that have since been cancelled.
            if let Some(current_record) = booking_response_record(&response.request_hash)? {
                let current: BookingResponse = decode_entry(&current_record)?;
                if current.decision != BookingDecision::Accepted {
                    continue;
                }
            }
            // An escrow booking that expired unpaid or was refunded no longer holds its dates.
            if crate::payment::releases_dates(&response.request_hash)? {
                continue;
            }
            let accepted: BookingRequest =
                decode_entry(&must_get_record(response.request_hash.clone(), false)?)?;
            if accepted.overlaps(&request) {
                return Err(guest_error(format!(
                    "These dates overlap booking {} that you already accepted",
                    response.request_hash
                )));
            }
        }
    }

    let response_hash = create_entry(&EntryTypes::BookingResponse(BookingResponse {
        request_hash: input.request_hash.clone(),
        decision: input.decision,
        note: input.note,
        accepted_response_hash: None,
    }))?;
    create_link(
        input.request_hash,
        response_hash.clone(),
        LinkTypes::BookingRequestToResponse,
        (),
    )?;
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
            BookingDecision::Withdrawn => Err(guest_error(
                "Booking request has already been withdrawn",
            )),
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

/// Cancels an upcoming `Accepted` booking. Either the guest or the listing's host may cancel
/// before `check_out`. Cancelled bookings are excluded from `busy_ranges_for_listing` and
/// `search_listings`, immediately reopening those dates.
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

    let existing_record = booking_response_record(&input.booking_request_hash)?
        .ok_or_else(|| guest_error("Only accepted bookings can be cancelled"))?;
    let existing: BookingResponse = decode_entry(&existing_record)?;
    match existing.decision {
        BookingDecision::Accepted => {}
        BookingDecision::Declined => {
            return Err(guest_error("Cannot cancel a declined booking"));
        }
        BookingDecision::Withdrawn => {
            return Err(guest_error("Cannot cancel a withdrawn booking"));
        }
        BookingDecision::Cancelled => {
            return Err(guest_error("This booking has already been cancelled"));
        }
    }
    crate::payment::ensure_no_escrow_payment(&input.booking_request_hash)?;

    let now = sys_time()?;
    if now >= request.check_out {
        return Err(guest_error(
            "Cannot cancel a booking after check-out has already passed",
        ));
    }

    let response_hash = create_entry(&EntryTypes::BookingResponse(BookingResponse {
        request_hash: input.booking_request_hash.clone(),
        decision: BookingDecision::Cancelled,
        note: input.reason.unwrap_or_default().trim().to_string(),
        accepted_response_hash: Some(existing_record.action_address().clone()),
    }))?;
    create_link(
        input.booking_request_hash,
        response_hash.clone(),
        LinkTypes::BookingRequestToResponse,
        (),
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
    pub response_hash: Option<ActionHash>,
    pub response: Option<BookingResponse>,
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

fn booking_view(request_record: Record) -> ExternResult<BookingView> {
    let request_hash = request_record.action_address().clone();
    let request: BookingRequest = decode_entry(&request_record)?;
    let response_record = booking_response_record(&request_hash)?;
    let response = response_record
        .as_ref()
        .map(decode_entry::<BookingResponse>)
        .transpose()?;
    Ok(BookingView {
        request_hash,
        request_record,
        request,
        response_hash: response_record.map(|record| record.action_address().clone()),
        response,
    })
}

#[hdk_extern]
pub fn get_booking(request_hash: ActionHash) -> ExternResult<Option<BookingView>> {
    get(request_hash, GetOptions::default())?
        .map(booking_view)
        .transpose()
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

/// Accepted booking date ranges only (excluding host manual blocks).
pub(crate) fn booking_busy_ranges_for_listing(
    listing_hash: &ActionHash,
) -> ExternResult<Vec<BusyRange>> {
    let links = get_links(
        LinkQuery::try_new(listing_hash.clone(), LinkTypes::ListingToBookingRequests)?,
        GetStrategy::Network,
    )?;
    let mut ranges = Vec::new();
    for record in records_for_links(links, false)? {
        let request_hash = record.action_address().clone();
        let request: BookingRequest = decode_entry(&record)?;
        let Some(response_record) = booking_response_record(&request_hash)? else {
            continue;
        };
        let response: BookingResponse = decode_entry(&response_record)?;
        if response.decision == BookingDecision::Accepted
            && !crate::payment::releases_dates(&request_hash)?
        {
            ranges.push(BusyRange {
                check_in: request.check_in,
                check_out: request.check_out,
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
        if !ranges_overlap(block.check_in, block.check_out, input.check_in, input.check_out) {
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

/// All booking requests for a listing, with the host's responses. For the host's inbox.
#[hdk_extern]
pub fn get_booking_requests_for_listing(listing_hash: ActionHash) -> ExternResult<Vec<BookingView>> {
    let links = get_links(
        LinkQuery::try_new(listing_hash, LinkTypes::ListingToBookingRequests)?,
        GetStrategy::Network,
    )?;
    records_for_links(links, false)?
        .into_iter()
        .map(booking_view)
        .collect()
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
    records_for_links(links, true)?
        .into_iter()
        .map(booking_view)
        .collect()
}
