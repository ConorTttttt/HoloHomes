use std::collections::HashSet;

use hdk::prelude::*;
use identity_attestation::IsSamePersonEntry;
use rentals_integrity::*;

use crate::booking::booking_response;
use crate::{call_local_zome, decode_entry, guest_error, must_get_record, records_for_links};

/// Reviews returned for one listing, newest first. The rating still counts all of them.
pub const MAX_REVIEWS_SHOWN: usize = 100;

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct CreateReviewInput {
    pub booking_request_hash: ActionHash,
    pub rating: u8,
    pub text: String,
}

/// Reviews a stay. If the guest has linked a Flowsta key, their newest attestation is attached.
///
/// Validation enforces that the reviewer made the booking, the host accepted it, and check-out
/// has passed. It cannot prove that no other review exists, so the check here is a courtesy;
/// what stops a guest reviewing twice is that readers count one review per booking.
#[hdk_extern]
pub fn create_review(input: CreateReviewInput) -> ExternResult<Record> {
    let me = agent_info()?.agent_initial_pubkey;
    let request_record = must_get_record(input.booking_request_hash.clone(), false)?;
    if request_record.action().author() != &me {
        return Err(guest_error("You can only review your own bookings"));
    }
    let request: BookingRequest = decode_entry(&request_record)?;
    let (booking_response_hash, _) = booking_response(&input.booking_request_hash)?
        .ok_or_else(|| guest_error("The host has not responded to this booking yet"))?;

    let existing = get_links(
        LinkQuery::try_new(
            input.booking_request_hash.clone(),
            LinkTypes::BookingRequestToReview,
        )?,
        GetStrategy::Network,
    )?;
    if !existing.is_empty() {
        return Err(guest_error("You have already reviewed this booking"));
    }

    let review = Review {
        booking_request_hash: input.booking_request_hash.clone(),
        booking_response_hash,
        rating: input.rating,
        text: input.text,
        identity_link_hash: my_identity_link(&me)?,
    };
    let review_hash = create_entry(&EntryTypes::Review(review))?;
    let tag = ReviewTag {
        booking_request_hash: input.booking_request_hash.clone(),
        rating: input.rating,
    };
    create_link(
        request.listing_hash,
        review_hash.clone(),
        LinkTypes::ListingToReviews,
        tag.to_link_tag().map_err(|e| wasm_error!(e))?,
    )?;
    create_link(
        input.booking_request_hash,
        review_hash.clone(),
        LinkTypes::BookingRequestToReview,
        (),
    )?;
    create_link(me, review_hash.clone(), LinkTypes::ReviewerToReviews, ())?;
    must_get_record(review_hash, true)
}

/// Mirrors the fields this zome needs from `agent_linking::IdentityLink`. A local mirror
/// avoids compiling the other coordinator's externs into this one.
#[derive(Serialize, Deserialize, Debug)]
struct IdentityLinkRef {
    action_hash: ActionHash,
}

fn my_identity_link(me: &AgentPubKey) -> ExternResult<Option<ActionHash>> {
    let links: Vec<IdentityLinkRef> =
        call_local_zome("agent_linking", "get_identity_links", me.clone())?;
    Ok(links.into_iter().next().map(|link| link.action_hash))
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ReviewView {
    pub review_hash: ActionHash,
    pub review: Review,
    pub reviewer: AgentPubKey,
    pub created_at: Timestamp,
    /// Another key the reviewer has shown they control, if that attestation still stands. This is
    /// not evidence of who they are: Flowsta does not sign its users' keys, so nothing here can
    /// tell a Flowsta Vault key from one made up on the spot.
    pub linked_identity: Option<AgentPubKey>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ListingReviews {
    /// Newest first.
    pub reviews: Vec<ReviewView>,
    pub summary: RatingOverview,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy)]
pub struct RatingOverview {
    pub review_count: u32,
    pub average_rating: Option<f64>,
}

/// The reviews that count for a listing: one per booking, and none dated in the future.
///
/// A guest can write several reviews of one stay, or link one review many times, and validation
/// cannot stop them. Link tags say which booking each is for, so all but the first are dropped
/// here, without fetching anything.
fn counted_reviews(listing_hash: ActionHash) -> ExternResult<Vec<(Link, ReviewTag)>> {
    let now = sys_time()?;
    let mut links = get_links(
        LinkQuery::try_new(listing_hash, LinkTypes::ListingToReviews)?,
        GetStrategy::Network,
    )?;
    // Ties broken by hash so every reader picks the same one.
    links.sort_by(|a, b| {
        (a.timestamp, &a.create_link_hash).cmp(&(b.timestamp, &b.create_link_hash))
    });
    let mut bookings = HashSet::new();
    Ok(links
        .into_iter()
        .filter(|link| link.timestamp <= now)
        .filter_map(|link| {
            let tag = ReviewTag::from_link_tag(&link.tag).ok()?;
            bookings
                .insert(tag.booking_request_hash.clone())
                .then_some((link, tag))
        })
        .collect())
}

fn overview(counted: &[(Link, ReviewTag)]) -> RatingOverview {
    let total: f64 = counted.iter().map(|(_, tag)| f64::from(tag.rating)).sum();
    RatingOverview {
        review_count: counted.len() as u32,
        average_rating: (!counted.is_empty()).then(|| total / counted.len() as f64),
    }
}

pub(crate) fn rating_overview(listing_hash: &ActionHash) -> ExternResult<RatingOverview> {
    Ok(overview(&counted_reviews(listing_hash.clone())?))
}

#[hdk_extern]
pub fn get_reviews_for_listing(listing_hash: ActionHash) -> ExternResult<ListingReviews> {
    let mut counted = counted_reviews(listing_hash)?;
    let summary = overview(&counted);
    counted.reverse();
    counted.truncate(MAX_REVIEWS_SHOWN);

    let mut reviews = Vec::new();
    let links = counted.into_iter().map(|(link, _)| link).collect();
    for record in records_for_links(links, false)? {
        let review: Review = decode_entry(&record)?;
        let reviewer = record.action().author().clone();
        let linked_identity = match &review.identity_link_hash {
            Some(link_hash) => active_identity(link_hash, &reviewer)?,
            None => None,
        };
        reviews.push(ReviewView {
            review_hash: record.action_address().clone(),
            review,
            reviewer,
            created_at: record.action().timestamp(),
            linked_identity,
        });
    }
    Ok(ListingReviews { reviews, summary })
}

/// The agent `reviewer` is linked to by the attestation at `link_hash`, unless it was revoked.
fn active_identity(link_hash: &ActionHash, reviewer: &AgentPubKey) -> ExternResult<Option<AgentPubKey>> {
    let Some(Details::Record(details)) = get_details(link_hash.clone(), GetOptions::default())? else {
        return Ok(None);
    };
    if !details.deletes.is_empty() {
        return Ok(None);
    }
    let Ok(Some(attestation)) = details.record.entry().to_app_option::<IsSamePersonEntry>() else {
        return Ok(None);
    };
    Ok(attestation.other_agent(reviewer).cloned())
}
