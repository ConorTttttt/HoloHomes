//! Private property information and its authorised delivery to a booked guest.
//!
//! - `PropertyPrivateDetails` and `PropertyAccessDetails` are **private entries**: only the
//!   host's own source chain holds their content. The network sees their actions (author,
//!   entry type, entry hash, time), never the content. Each carries a 32-byte random salt so
//!   the public entry hash cannot be confirmed by hashing guessed addresses.
//! - `ArrivalInfoDelivery` is a **public entry holding only ciphertext**: the host's client
//!   seals the details to the guest's agent key (libsodium crypto_box via lair). Any peer may
//!   store it; only the guest (and the host, who sealed it) can open it. Validation checks who
//!   may publish one, for whom, and on what evidence (see `validate_arrival_info_delivery`).
//! - `ArrivalInfoAcknowledgement` is the guest's public "I have seen this version" record,
//!   used when a host corrects the address after a booking (docs/PRIVATE_ARRIVAL_INFORMATION.md).
//!
//! What validation cannot see: peers validating a private entry's action never receive its
//! content, so the content rules here bind the author's own conductor (and its coordinator)
//! only. Whether a booking was later cancelled cannot be proven absent in validation either;
//! the host's coordinator applies the canonical lifecycle before every delivery.

use geo_utils::{is_within_public_area, parse_public_cell, GeoPoint};
use hdi::prelude::*;

use crate::{
    must_get_booking_event, must_get_booking_request, must_get_booking_response,
    must_get_listing, must_get_payment_terms, must_get_rentals_entry, BookingDecision,
    BookingEventKind, EntryTypes,
};

pub const PRIVATE_SALT_BYTES: usize = 32;
pub const MAX_ADDRESS_FIELD_CHARS: usize = 200;
pub const MAX_INSTRUCTION_CHARS: usize = 4000;
/// Upper bound on a sealed delivery: the plaintext limits above plus encoding overhead.
pub const MAX_SEALED_BYTES: usize = 48 * 1024;
/// The latest a host may schedule a release: 30 days before check-in.
pub const MAX_RELEASE_HOURS: u32 = 24 * 30;

/// When a confirmed guest receives a piece of arrival information.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum ReleaseRule {
    /// As soon as the booking is confirmed.
    OnConfirmation,
    /// This many hours before check-in (or at confirmation, if that is later).
    HoursBeforeCheckIn(u32),
}

impl Default for ReleaseRule {
    fn default() -> Self {
        ReleaseRule::OnConfirmation
    }
}

/// The host's private record of where the property is and how to arrive. Never public.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct PropertyPrivateDetails {
    /// The listing's original create action.
    pub listing_hash: ActionHash,
    /// The exact location. Must lie inside the listing's public area.
    pub exact_location: GeoPoint,
    pub street_address: String,
    pub property_number: String,
    pub unit: String,
    pub postcode: String,
    pub locality: String,
    pub country: String,
    pub arrival_instructions: String,
    pub parking_instructions: String,
    pub directions: String,
    /// When confirmed guests receive the address and these instructions.
    pub address_release: ReleaseRule,
    /// Random bytes, so the entry hash published with the action reveals nothing.
    pub salt: Vec<u8>,
}

/// Access codes and similar secrets, kept apart from the address and released separately
/// (by default close to check-in). Never public.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct PropertyAccessDetails {
    pub listing_hash: ActionHash,
    /// Door or key-safe codes, smart-lock instructions, Wi-Fi password and the like.
    pub access_instructions: String,
    /// Hours before check-in at which confirmed guests receive these.
    pub release_hours_before_check_in: u32,
    pub salt: Vec<u8>,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, PartialOrd, Ord)]
pub enum ArrivalInfoKind {
    /// The address, exact location, arrival, parking and directions.
    Address,
    /// Access codes.
    Access,
}

/// One sealed delivery of arrival information from a host to the guest of one booking.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct ArrivalInfoDelivery {
    pub request_hash: ActionHash,
    pub kind: ArrivalInfoKind,
    /// 1 for the first delivery of this kind for this booking, then one more per correction.
    pub version: u32,
    /// The delivery this one replaces (required exactly when `version > 1`).
    pub supersedes: Option<ActionHash>,
    /// The host's `Accepted` response for the booking.
    pub accepted_response_hash: ActionHash,
    /// For an escrow booking: the executor's `EscrowExecuted { outcome: "locked" }` event.
    /// `None` only for a booking accepted without escrow.
    pub escrow_lock_event: Option<ActionHash>,
    /// The payload, sealed to the guest's agent key by the host's agent key.
    pub sealed: XSalsa20Poly1305EncryptedData,
}

/// The guest's acknowledgement of a delivered version (needed after a material correction).
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct ArrivalInfoAcknowledgement {
    pub request_hash: ActionHash,
    pub delivery_hash: ActionHash,
}

fn text_problem(label: &str, value: &str, max: usize) -> Option<String> {
    (value.chars().count() > max).then(|| format!("{label} is limited to {max} characters"))
}

/// Content rules for private details, shared with the coordinator so the host's client refuses
/// what validation would refuse. `public_cell` is the listing's public area cell.
pub fn private_details_problem(details: &PropertyPrivateDetails, public_cell: &str) -> Option<String> {
    if details.salt.len() != PRIVATE_SALT_BYTES {
        return Some(format!("salt must be {PRIVATE_SALT_BYTES} random bytes"));
    }
    if let Err(e) = details.exact_location.check() {
        return Some(e.to_string());
    }
    match parse_public_cell(public_cell).and_then(|cell| is_within_public_area(details.exact_location, cell)) {
        Ok(true) => {}
        Ok(false) => {
            return Some(
                "The exact location is outside this listing's public area. A move to another area needs a replacement listing."
                    .into(),
            )
        }
        Err(e) => return Some(e.to_string()),
    }
    if let ReleaseRule::HoursBeforeCheckIn(h) = details.address_release {
        if h > MAX_RELEASE_HOURS {
            return Some(format!("address release is limited to {MAX_RELEASE_HOURS} hours before check-in"));
        }
    }
    for (label, value) in [
        ("street_address", &details.street_address),
        ("property_number", &details.property_number),
        ("unit", &details.unit),
        ("postcode", &details.postcode),
        ("locality", &details.locality),
        ("country", &details.country),
    ] {
        if let Some(p) = text_problem(label, value, MAX_ADDRESS_FIELD_CHARS) {
            return Some(p);
        }
    }
    for (label, value) in [
        ("arrival_instructions", &details.arrival_instructions),
        ("parking_instructions", &details.parking_instructions),
        ("directions", &details.directions),
    ] {
        if let Some(p) = text_problem(label, value, MAX_INSTRUCTION_CHARS) {
            return Some(p);
        }
    }
    None
}

pub fn access_details_problem(details: &PropertyAccessDetails) -> Option<String> {
    if details.salt.len() != PRIVATE_SALT_BYTES {
        return Some(format!("salt must be {PRIVATE_SALT_BYTES} random bytes"));
    }
    if details.release_hours_before_check_in > MAX_RELEASE_HOURS {
        return Some(format!("access release is limited to {MAX_RELEASE_HOURS} hours before check-in"));
    }
    text_problem("access_instructions", &details.access_instructions, MAX_INSTRUCTION_CHARS)
}

/// The listing (original create) a private entry belongs to, which the author must own.
fn owned_listing_cell(author: &AgentPubKey, listing_hash: &ActionHash) -> ExternResult<Result<String, String>> {
    let (record, listing) = match must_get_listing(listing_hash)? {
        Ok(found) => found,
        Err(reason) => return Ok(Err(reason)),
    };
    if !matches!(record.action().data, ActionData::Create(_)) {
        return Ok(Err("Private details must reference the listing's original create action".into()));
    }
    if record.action().author() != author {
        return Ok(Err("Only the listing's host can hold its private details".into()));
    }
    Ok(Ok(listing.h3_cell))
}

pub fn validate_property_private_details(
    action: &TypedAction<EntryCreationData>,
    details: &PropertyPrivateDetails,
) -> ExternResult<ValidateCallbackResult> {
    let cell = check!(owned_listing_cell(action.author(), &details.listing_hash)?);
    if let Some(problem) = private_details_problem(details, &cell) {
        return Ok(ValidateCallbackResult::Invalid(problem));
    }
    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_property_access_details(
    action: &TypedAction<EntryCreationData>,
    details: &PropertyAccessDetails,
) -> ExternResult<ValidateCallbackResult> {
    check!(owned_listing_cell(action.author(), &details.listing_hash)?);
    if let Some(problem) = access_details_problem(details) {
        return Ok(ValidateCallbackResult::Invalid(problem));
    }
    Ok(ValidateCallbackResult::Valid)
}

/// The host and guest of a booking, and its listing, from the request.
pub struct BookingParties {
    pub host: AgentPubKey,
    pub guest: AgentPubKey,
    pub listing_hash: ActionHash,
}

pub fn booking_parties(request_hash: &ActionHash) -> ExternResult<Result<BookingParties, String>> {
    let (request_record, request) = match must_get_booking_request(request_hash)? {
        Ok(found) => found,
        Err(reason) => return Ok(Err(reason)),
    };
    let (listing_record, _) = match must_get_listing(&request.listing_hash)? {
        Ok(found) => found,
        Err(reason) => return Ok(Err(reason)),
    };
    Ok(Ok(BookingParties {
        host: listing_record.action().author().clone(),
        guest: request_record.action().author().clone(),
        listing_hash: request.listing_hash,
    }))
}

/// A delivery is valid only when:
/// - its author is the booked listing's host;
/// - it cites the host's `Accepted` response to that very request;
/// - an escrow lock it cites is the named executor's `locked` outcome for that request;
/// - versions form a chain: 1 has no predecessor, n > 1 supersedes the host's version n - 1 of
///   the same kind for the same booking;
/// - the ciphertext is of a bounded size.
///
/// Who can read it is decided by the cryptography (it is sealed to the request's author), not
/// by validation, which cannot see inside. Whether the booking is still live (not cancelled or
/// expired) is applied by the host's coordinator from the canonical lifecycle.
pub fn validate_arrival_info_delivery(
    action: &TypedAction<EntryCreationData>,
    delivery: &ArrivalInfoDelivery,
) -> ExternResult<ValidateCallbackResult> {
    let parties = check!(booking_parties(&delivery.request_hash)?);
    reject_if!(
        action.author() != &parties.host,
        "Only the booked listing's host can deliver arrival information"
    );
    let (response_record, response) = check!(must_get_booking_response(&delivery.accepted_response_hash)?);
    reject_if!(
        response.request_hash != delivery.request_hash
            || response.decision != BookingDecision::Accepted
            || response_record.action().author() != &parties.host,
        "accepted_response_hash must be the host's acceptance of this booking"
    );
    if let Some(lock_hash) = &delivery.escrow_lock_event {
        let (event_record, event) = check!(must_get_booking_event(lock_hash)?);
        reject_if!(
            event.request_hash != delivery.request_hash,
            "The escrow lock event belongs to another booking"
        );
        reject_if!(
            !matches!(&event.kind, BookingEventKind::EscrowExecuted { outcome, .. } if outcome == "locked"),
            "escrow_lock_event must be the executor's locked outcome"
        );
        let (_, terms) = check!(must_get_payment_terms(&event.terms_hash)?);
        reject_if!(
            terms.request_hash != delivery.request_hash || &terms.executor != event_record.action().author(),
            "The escrow lock must come from the executor named in this booking's terms"
        );
        reject_if!(
            terms.accepted_response_hash != delivery.accepted_response_hash,
            "The escrow lock belongs to another acceptance of this booking"
        );
    }
    reject_if!(delivery.version == 0, "Delivery versions start at 1");
    match (&delivery.supersedes, delivery.version) {
        (None, 1) => {}
        (Some(previous_hash), v) if v > 1 => {
            let (previous_record, previous) = match must_get_rentals_entry(previous_hash)? {
                Ok((record, EntryTypes::ArrivalInfoDelivery(previous))) => (record, previous),
                Ok(_) => return Ok(ValidateCallbackResult::Invalid("supersedes must be a delivery".into())),
                Err(reason) => return Ok(ValidateCallbackResult::Invalid(reason)),
            };
            reject_if!(
                previous_record.action().author() != action.author()
                    || previous.request_hash != delivery.request_hash
                    || previous.kind != delivery.kind
                    || previous.version + 1 != v,
                "supersedes must be the host's previous version of the same delivery"
            );
        }
        _ => return Ok(ValidateCallbackResult::Invalid(
            "Version 1 supersedes nothing; later versions must supersede the previous one".into(),
        )),
    }
    reject_if!(
        delivery.sealed.as_encrypted_data_ref().len() > MAX_SEALED_BYTES,
        "Sealed arrival information is limited to {MAX_SEALED_BYTES} bytes"
    );
    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_arrival_info_acknowledgement(
    action: &TypedAction<EntryCreationData>,
    ack: &ArrivalInfoAcknowledgement,
) -> ExternResult<ValidateCallbackResult> {
    let parties = check!(booking_parties(&ack.request_hash)?);
    reject_if!(
        action.author() != &parties.guest,
        "Only the booking's guest can acknowledge its arrival information"
    );
    let delivery = match must_get_rentals_entry(&ack.delivery_hash)? {
        Ok((_, EntryTypes::ArrivalInfoDelivery(d))) => d,
        Ok(_) => return Ok(ValidateCallbackResult::Invalid("delivery_hash must be a delivery".into())),
        Err(reason) => return Ok(ValidateCallbackResult::Invalid(reason)),
    };
    reject_if!(
        delivery.request_hash != ack.request_hash,
        "The acknowledged delivery belongs to another booking"
    );
    Ok(ValidateCallbackResult::Valid)
}

#[cfg(test)]
mod tests {
    use super::*;
    use geo_utils::{public_area, GeoPoint};

    const HOME: GeoPoint = GeoPoint {
        lat: 51.550731,
        lng: -0.140457,
    };

    fn details(at: GeoPoint) -> PropertyPrivateDetails {
        PropertyPrivateDetails {
            listing_hash: ActionHash::from_raw_36(vec![1; 36]),
            exact_location: at,
            street_address: "Leighton Road".into(),
            property_number: "12".into(),
            unit: String::new(),
            postcode: "NW5 2QE".into(),
            locality: "London".into(),
            country: "United Kingdom".into(),
            arrival_instructions: String::new(),
            parking_instructions: String::new(),
            directions: String::new(),
            address_release: ReleaseRule::OnConfirmation,
            salt: vec![7; PRIVATE_SALT_BYTES],
        }
    }

    #[test]
    fn private_details_must_lie_in_the_public_area() {
        let cell = public_area(HOME, 7).unwrap().cell.to_string();
        assert_eq!(private_details_problem(&details(HOME), &cell), None);
        let elsewhere = GeoPoint { lat: 51.4613, lng: -0.1156 };
        assert!(private_details_problem(&details(elsewhere), &cell)
            .unwrap()
            .contains("outside this listing's public area"));
    }

    #[test]
    fn private_details_need_a_full_salt_and_bounded_fields() {
        let cell = public_area(HOME, 7).unwrap().cell.to_string();
        let mut d = details(HOME);
        d.salt = vec![0; 8];
        assert!(private_details_problem(&d, &cell).unwrap().contains("salt"));
        let mut d = details(HOME);
        d.street_address = "x".repeat(MAX_ADDRESS_FIELD_CHARS + 1);
        assert!(private_details_problem(&d, &cell).is_some());
        let mut d = details(HOME);
        d.address_release = ReleaseRule::HoursBeforeCheckIn(MAX_RELEASE_HOURS + 1);
        assert!(private_details_problem(&d, &cell).is_some());
    }

    #[test]
    fn access_details_are_bounded() {
        let ok = PropertyAccessDetails {
            listing_hash: ActionHash::from_raw_36(vec![1; 36]),
            access_instructions: "Key safe 4711".into(),
            release_hours_before_check_in: 48,
            salt: vec![7; PRIVATE_SALT_BYTES],
        };
        assert_eq!(access_details_problem(&ok), None);
        let late = PropertyAccessDetails {
            release_hours_before_check_in: MAX_RELEASE_HOURS + 1,
            ..ok.clone()
        };
        assert!(access_details_problem(&late).is_some());
    }
}
