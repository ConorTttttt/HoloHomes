//! Private property details and their delivery to an eligible guest.
//!
//! Data flow (docs/PRIVATE_ARRIVAL_INFORMATION.md):
//! 1. The host's exact location, address, arrival notes and access codes are **private entries**
//!    on the host's source chain (`PropertyPrivateDetails`, `PropertyAccessDetails`).
//! 2. When a booking is eligible, and the host's release schedule says it is time, the host's
//!    conductor seals the details to the guest's agent key and publishes the ciphertext as an
//!    `ArrivalInfoDelivery` linked from the booking request. Peers store and serve it, so the
//!    guest can read it later even when the host is offline.
//! 3. The guest's conductor opens the delivery with the guest's key. Nobody else can.
//!
//! Eligibility is always derived by the **host's** conductor from the canonical booking
//! lifecycle (`crate::booking::get_booking`), never from what a guest claims. A guest may ask
//! the host's conductor to run that check now (`request_arrival_info`, a remote call checked
//! against the caller's key); the answer never contains private data, which travels only as
//! sealed deliveries.

use std::collections::{BTreeMap, HashSet};
use std::time::Duration;

use geo_utils::{haversine_km, is_within_public_area, parse_public_cell, GeoPoint};
use hdk::prelude::*;
use rentals_integrity::*;

use crate::booking::{get_booking, BookingView};
use crate::lifecycle::{BookingLifecycle, EscrowApplicability, LifecycleStatus};
use crate::{guest_error, must_get_record, rentals_entry};

/// The function a guest's conductor may call on the host's: granted to everyone in `init`,
/// and checked against the caller's key inside.
pub const REQUEST_ARRIVAL_INFO_FN: &str = "request_arrival_info";
/// The scheduler's interval while the host's conductor runs.
pub const ARRIVAL_SCHEDULER_INTERVAL: Duration = Duration::from_secs(15 * 60);
/// Default release of access codes: two days before check-in.
pub const DEFAULT_ACCESS_RELEASE_HOURS: u32 = 48;
/// A correction that moves the exact point further than this is material.
pub const MATERIAL_MOVE_METRES: f64 = 30.0;
/// After check-out, a booking no longer receives new deliveries.
pub const DELIVERY_GRACE_AFTER_CHECK_OUT_MICROS: i64 = 24 * 60 * 60 * 1_000_000;
const MICROS_PER_HOUR: i64 = 60 * 60 * 1_000_000;

// ── Inputs ──────────────────────────────────────────────────────────────────

/// The address and arrival notes a host enters. Every field is optional text.
#[derive(Serialize, Deserialize, Debug, Clone, Default, PartialEq)]
#[serde(default)]
pub struct PrivateDetailsInput {
    pub street_address: String,
    pub property_number: String,
    pub unit: String,
    pub postcode: String,
    pub locality: String,
    pub country: String,
    pub arrival_instructions: String,
    pub parking_instructions: String,
    pub directions: String,
    pub address_release: ReleaseRule,
}

fn default_access_hours() -> u32 {
    DEFAULT_ACCESS_RELEASE_HOURS
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct AccessDetailsInput {
    pub access_instructions: String,
    #[serde(default = "default_access_hours")]
    pub release_hours_before_check_in: u32,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SetPrivateDetailsInput {
    /// The listing's original create action.
    pub listing_hash: ActionHash,
    /// A corrected exact location, inside the listing's public area. `None` keeps the current one.
    #[serde(default)]
    pub exact_location: Option<GeoPoint>,
    pub details: PrivateDetailsInput,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SetAccessDetailsInput {
    pub listing_hash: ActionHash,
    pub details: AccessDetailsInput,
}

// ── Views ───────────────────────────────────────────────────────────────────

/// The host's own view of a listing's private details. Only ever returned to the host.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct HostPrivateDetails {
    pub listing_hash: ActionHash,
    /// The private entry's latest action (its correction history is on the host's chain).
    pub details_action: ActionHash,
    pub updated_at: Timestamp,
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
    pub address_release: ReleaseRule,
    /// The listing's public area cell, which the exact location must stay inside.
    pub public_cell: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct HostAccessDetails {
    pub listing_hash: ActionHash,
    pub details_action: ActionHash,
    pub updated_at: Timestamp,
    pub access_instructions: String,
    pub release_hours_before_check_in: u32,
}

/// What a guest receives: the address part.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct GuestAddressInfo {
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
}

/// What a guest receives: the access part.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct GuestAccessInfo {
    pub access_instructions: String,
}

/// The sealed plaintext. It names its booking, so a ciphertext cannot be replayed onto another.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(tag = "type")]
enum ArrivalPayload {
    Address {
        request_hash: ActionHash,
        details_action: ActionHash,
        info: GuestAddressInfo,
    },
    Access {
        request_hash: ActionHash,
        details_action: ActionHash,
        info: GuestAccessInfo,
    },
}

impl ArrivalPayload {
    fn request_hash(&self) -> &ActionHash {
        match self {
            ArrivalPayload::Address { request_hash, .. }
            | ArrivalPayload::Access { request_hash, .. } => request_hash,
        }
    }
    fn details_action(&self) -> &ActionHash {
        match self {
            ArrivalPayload::Address { details_action, .. }
            | ArrivalPayload::Access { details_action, .. } => details_action,
        }
    }
}

/// Whether a booking may receive arrival information now, derived from the canonical lifecycle.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
pub enum SharingEligibility {
    /// Confirmed: escrow funds locked (or accepted without escrow), not cancelled, stay not over.
    Eligible,
    /// The host has not answered the request.
    PendingRequest,
    /// Accepted with escrow; the guest's payment is not locked yet.
    AwaitingPayment,
    /// This reader cannot yet see whether payment terms apply, or the lock event.
    Synchronising,
    Declined,
    Withdrawn,
    Cancelled,
    Expired,
    /// A dispute is open: nothing new is delivered until it is resolved.
    Disputed,
    /// Checked out, settled or past check-out.
    StayEnded,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct EligibilityView {
    pub eligibility: SharingEligibility,
    pub reason: String,
    pub lifecycle_status: Option<LifecycleStatus>,
}

/// One delivered version, as its host sees it.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct DeliveryRecord {
    pub delivery_hash: ActionHash,
    pub kind: ArrivalInfoKind,
    pub version: u32,
    pub delivered_at: Timestamp,
    pub acknowledged: bool,
}

/// The state of one kind of arrival information for a booking, from the host's side.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(tag = "state")]
pub enum HostItemStatus {
    /// The host has not entered these details.
    NotProvided,
    /// The booking is not eligible.
    NotEligible { reason: String },
    /// Eligible, but the host's schedule releases it later.
    Scheduled { release_at: Timestamp },
    /// Delivered and current.
    Delivered { latest: DeliveryRecord },
    /// Delivered, then corrected: the guest has not acknowledged the latest version yet.
    AwaitingGuestAcknowledgement { latest: DeliveryRecord },
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct HostSharingStatus {
    pub request_hash: ActionHash,
    pub listing_hash: ActionHash,
    pub guest: AgentPubKey,
    pub eligibility: EligibilityView,
    pub address: HostItemStatus,
    pub access: HostItemStatus,
    /// Deliveries published by this call.
    pub delivered_now: Vec<DeliveryRecord>,
    /// Deliveries withdrawn by this call (booking cancelled, expired or declined).
    pub withdrawn_now: u32,
}

/// The state of one kind of arrival information for a booking, from the guest's side.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(tag = "state")]
pub enum GuestItemState<T> {
    /// The booking is not (or not yet) eligible.
    NotEligible { reason: String },
    /// Eligible; the host's conductor has not delivered it yet (it may be scheduled for later,
    /// or the host may be offline). The guest can ask with `ask_host_for_arrival_info`.
    Pending { reason: String },
    Delivered {
        info: T,
        version: u32,
        delivered_at: Timestamp,
        delivery_hash: ActionHash,
        /// What changed from the previous version, for a correction.
        changes: Vec<String>,
        /// A material correction the guest has not acknowledged yet.
        needs_acknowledgement: bool,
    },
    /// The booking was cancelled, expired or declined. Details already delivered are not shown
    /// again; they cannot be removed from a device that already opened them.
    NoLongerAvailable { reason: String, was_delivered: bool },
    /// A delivery exists but cannot be opened here (wrong key, another device, or corrupted).
    Unavailable { reason: String },
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct GuestArrivalInfo {
    pub request_hash: ActionHash,
    pub eligibility: EligibilityView,
    pub address: GuestItemState<GuestAddressInfo>,
    pub access: GuestItemState<GuestAccessInfo>,
}

/// The host's answer to a guest's remote request. Never carries private data.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct RemoteArrivalOutcome {
    pub eligibility: EligibilityView,
    pub delivered_now: Vec<ArrivalInfoKind>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(tag = "result")]
pub enum AskHostResult {
    Answered {
        outcome: RemoteArrivalOutcome,
    },
    /// The host's conductor could not be reached; deliveries will follow when it is online.
    HostUnreachable {
        reason: String,
    },
}

// ── Private entry storage (host's own chain) ────────────────────────────────

fn salt() -> ExternResult<Vec<u8>> {
    Ok(random_bytes(PRIVATE_SALT_BYTES as u32)?.into_vec())
}

fn my_entries_of(unit: UnitEntryTypes) -> ExternResult<Vec<Record>> {
    query(
        ChainQueryFilter::new()
            .entry_type(unit.try_into()?)
            .include_entries(true),
    )
}

/// The latest private details for a listing, from this agent's own chain.
fn my_latest_private_details(
    listing_hash: &ActionHash,
) -> ExternResult<Option<(Record, PropertyPrivateDetails)>> {
    let mut latest = None;
    for record in my_entries_of(UnitEntryTypes::PropertyPrivateDetails)? {
        if let Ok(Some(details)) = record.entry().to_app_option::<PropertyPrivateDetails>() {
            if &details.listing_hash == listing_hash {
                latest = Some((record, details));
            }
        }
    }
    Ok(latest)
}

fn my_latest_access_details(
    listing_hash: &ActionHash,
) -> ExternResult<Option<(Record, PropertyAccessDetails)>> {
    let mut latest = None;
    for record in my_entries_of(UnitEntryTypes::PropertyAccessDetails)? {
        if let Ok(Some(details)) = record.entry().to_app_option::<PropertyAccessDetails>() {
            if &details.listing_hash == listing_hash {
                latest = Some((record, details));
            }
        }
    }
    Ok(latest)
}

fn private_details_from(
    listing_hash: &ActionHash,
    exact: GeoPoint,
    input: PrivateDetailsInput,
    salt: Vec<u8>,
) -> PropertyPrivateDetails {
    PropertyPrivateDetails {
        listing_hash: listing_hash.clone(),
        exact_location: exact,
        street_address: input.street_address,
        property_number: input.property_number,
        unit: input.unit,
        postcode: input.postcode,
        locality: input.locality,
        country: input.country,
        arrival_instructions: input.arrival_instructions,
        parking_instructions: input.parking_instructions,
        directions: input.directions,
        address_release: input.address_release,
        salt,
    }
}

/// Called by `create_listing` in the same commit as the listing.
pub(crate) fn commit_initial_private_details(
    listing_hash: &ActionHash,
    public_cell: &str,
    exact: GeoPoint,
    details: PrivateDetailsInput,
    access: Option<AccessDetailsInput>,
) -> ExternResult<()> {
    let private = private_details_from(listing_hash, exact, details, salt()?);
    if let Some(problem) = private_details_problem(&private, public_cell) {
        return Err(guest_error(problem));
    }
    create_entry(&EntryTypes::PropertyPrivateDetails(private))?;
    if let Some(access) = access {
        let entry = PropertyAccessDetails {
            listing_hash: listing_hash.clone(),
            access_instructions: access.access_instructions,
            release_hours_before_check_in: access.release_hours_before_check_in,
            salt: salt()?,
        };
        if let Some(problem) = access_details_problem(&entry) {
            return Err(guest_error(problem));
        }
        create_entry(&EntryTypes::PropertyAccessDetails(entry))?;
    }
    Ok(())
}

/// The listing's original record and public cell, if this agent is its host.
fn my_listing(listing_hash: &ActionHash) -> ExternResult<(Record, Listing)> {
    let record = must_get_record(listing_hash.clone(), false)?;
    let listing: Listing = crate::decode_entry(&record)?;
    if record.action().author() != &agent_info()?.agent_initial_pubkey {
        return Err(guest_error(
            "Only the listing's host can manage its private details",
        ));
    }
    Ok((record, listing))
}

fn host_view(listing: &Listing, record: &Record, d: &PropertyPrivateDetails) -> HostPrivateDetails {
    HostPrivateDetails {
        listing_hash: d.listing_hash.clone(),
        details_action: record.action_address().clone(),
        updated_at: record.action().timestamp(),
        exact_location: d.exact_location,
        street_address: d.street_address.clone(),
        property_number: d.property_number.clone(),
        unit: d.unit.clone(),
        postcode: d.postcode.clone(),
        locality: d.locality.clone(),
        country: d.country.clone(),
        arrival_instructions: d.arrival_instructions.clone(),
        parking_instructions: d.parking_instructions.clone(),
        directions: d.directions.clone(),
        address_release: d.address_release,
        public_cell: listing.h3_cell.clone(),
    }
}

/// The host's private details for one of their listings. Reads only the host's own chain.
#[hdk_extern]
pub fn get_my_private_property_details(
    listing_hash: ActionHash,
) -> ExternResult<Option<HostPrivateDetails>> {
    let (_, listing) = my_listing(&listing_hash)?;
    Ok(my_latest_private_details(&listing_hash)?
        .map(|(record, d)| host_view(&listing, &record, &d)))
}

#[hdk_extern]
pub fn get_my_access_details(listing_hash: ActionHash) -> ExternResult<Option<HostAccessDetails>> {
    my_listing(&listing_hash)?;
    Ok(
        my_latest_access_details(&listing_hash)?.map(|(record, d)| HostAccessDetails {
            listing_hash: d.listing_hash,
            details_action: record.action_address().clone(),
            updated_at: record.action().timestamp(),
            access_instructions: d.access_instructions,
            release_hours_before_check_in: d.release_hours_before_check_in,
        }),
    )
}

/// Sets or corrects a listing's private details. The exact location may move only within the
/// listing's public area; a move elsewhere needs a replacement listing. Eligible bookings that
/// already received the address get a new version (which the guest must acknowledge when the
/// change is material).
#[hdk_extern]
pub fn set_private_property_details(
    input: SetPrivateDetailsInput,
) -> ExternResult<HostPrivateDetails> {
    let (_, listing) = my_listing(&input.listing_hash)?;
    let previous = my_latest_private_details(&input.listing_hash)?;
    let exact = match (input.exact_location, &previous) {
        (Some(point), _) => point,
        (None, Some((_, d))) => d.exact_location,
        (None, None) => return Err(guest_error("An exact location is required")),
    };
    let entry = private_details_from(&input.listing_hash, exact, input.details, salt()?);
    if let Some(problem) = private_details_problem(&entry, &listing.h3_cell) {
        return Err(guest_error(problem));
    }
    let action = match &previous {
        Some((record, _)) => update_entry(
            record.action_address().clone(),
            &EntryTypes::PropertyPrivateDetails(entry.clone()),
        )?,
        None => create_entry(&EntryTypes::PropertyPrivateDetails(entry.clone()))?,
    };
    let record = must_get_record(action, true)?;
    Ok(host_view(&listing, &record, &entry))
}

#[hdk_extern]
pub fn set_access_details(input: SetAccessDetailsInput) -> ExternResult<HostAccessDetails> {
    my_listing(&input.listing_hash)?;
    let entry = PropertyAccessDetails {
        listing_hash: input.listing_hash.clone(),
        access_instructions: input.details.access_instructions,
        release_hours_before_check_in: input.details.release_hours_before_check_in,
        salt: salt()?,
    };
    if let Some(problem) = access_details_problem(&entry) {
        return Err(guest_error(problem));
    }
    let action = match my_latest_access_details(&input.listing_hash)? {
        Some((record, _)) => update_entry(
            record.action_address().clone(),
            &EntryTypes::PropertyAccessDetails(entry.clone()),
        )?,
        None => create_entry(&EntryTypes::PropertyAccessDetails(entry.clone()))?,
    };
    let record = must_get_record(action, true)?;
    Ok(HostAccessDetails {
        listing_hash: entry.listing_hash,
        details_action: record.action_address().clone(),
        updated_at: record.action().timestamp(),
        access_instructions: entry.access_instructions,
        release_hours_before_check_in: entry.release_hours_before_check_in,
    })
}

// ── Eligibility ─────────────────────────────────────────────────────────────

pub fn eligibility_of(
    lc: &BookingLifecycle,
    check_out: Timestamp,
    now: Timestamp,
) -> EligibilityView {
    use LifecycleStatus::*;
    use SharingEligibility as E;
    let (eligibility, reason) = match lc.status {
        Confirmed | CheckedIn | AcceptedNoEscrow => {
            if now.as_micros() > check_out.as_micros() + DELIVERY_GRACE_AFTER_CHECK_OUT_MICROS {
                (E::StayEnded, "The stay has ended")
            } else if lc.escrow == EscrowApplicability::Unknown {
                (
                    E::Synchronising,
                    "Waiting to see whether this booking uses escrow",
                )
            } else {
                (E::Eligible, "The booking is confirmed")
            }
        }
        Requested => (
            E::PendingRequest,
            "The host has not accepted the booking yet",
        ),
        AwaitingPayment | PaymentReconciling => {
            (E::AwaitingPayment, "The escrow payment is not locked yet")
        }
        Synchronising => (
            E::Synchronising,
            "Waiting for the booking's records to arrive",
        ),
        Declined => (E::Declined, "The host declined the booking"),
        Withdrawn => (E::Withdrawn, "The guest withdrew the request"),
        Cancelled | CancellationPending => (E::Cancelled, "The booking was cancelled"),
        Expired => (E::Expired, "The booking expired"),
        Disputed => (E::Disputed, "A dispute is open"),
        CheckedOut | SettlementPending | Completed | InspectionPending | DepositClaimed
        | DepositDisputed => (E::StayEnded, "The stay has ended"),
    };
    EligibilityView {
        eligibility,
        reason: reason.into(),
        lifecycle_status: Some(lc.status),
    }
}

fn is_closed(e: SharingEligibility) -> bool {
    matches!(
        e,
        SharingEligibility::Declined
            | SharingEligibility::Withdrawn
            | SharingEligibility::Cancelled
            | SharingEligibility::Expired
    )
}

/// The executor's `locked` event for an escrow booking, from the booking's payment view.
fn escrow_lock_event(view: &BookingView) -> Option<ActionHash> {
    let payment = view.payment.as_ref()?;
    payment
        .events
        .iter()
        .find(|e| {
            e.author == payment.terms.executor
                && matches!(&e.event.kind, BookingEventKind::EscrowExecuted { outcome, .. } if outcome == "locked")
        })
        .map(|e| e.event_hash.clone())
}

fn release_time(rule_hours: Option<u32>, check_in: Timestamp) -> Timestamp {
    match rule_hours {
        None => Timestamp::from_micros(0),
        Some(h) => Timestamp::from_micros(check_in.as_micros() - h as i64 * MICROS_PER_HOUR),
    }
}

// ── Deliveries ──────────────────────────────────────────────────────────────

struct DeliveryEntry {
    record: Record,
    delivery: ArrivalInfoDelivery,
}

/// The host's (validated) deliveries for a booking, newest version last per kind.
fn deliveries_for(
    request_hash: &ActionHash,
    host: &AgentPubKey,
) -> ExternResult<BTreeMap<ArrivalInfoKind, Vec<DeliveryEntry>>> {
    let links = get_links(
        LinkQuery::try_new(request_hash.clone(), LinkTypes::BookingRequestToArrivalInfo)?,
        GetStrategy::Network,
    )?;
    let mut by_kind: BTreeMap<ArrivalInfoKind, Vec<DeliveryEntry>> = BTreeMap::new();
    for record in crate::records_for_links(links, false)? {
        if record.action().author() != host {
            continue;
        }
        if let Ok(Some(EntryTypes::ArrivalInfoDelivery(delivery))) = rentals_entry(&record) {
            if &delivery.request_hash == request_hash {
                by_kind
                    .entry(delivery.kind)
                    .or_default()
                    .push(DeliveryEntry { record, delivery });
            }
        }
    }
    for list in by_kind.values_mut() {
        list.sort_by_key(|d| d.delivery.version);
        list.dedup_by_key(|d| d.delivery.version);
    }
    Ok(by_kind)
}

fn acknowledged_deliveries(
    request_hash: &ActionHash,
    guest: &AgentPubKey,
) -> ExternResult<HashSet<ActionHash>> {
    let links = get_links(
        LinkQuery::try_new(request_hash.clone(), LinkTypes::BookingRequestToArrivalAcks)?,
        GetStrategy::Network,
    )?;
    let mut acked = HashSet::new();
    for record in crate::records_for_links(links, false)? {
        if record.action().author() != guest {
            continue;
        }
        if let Ok(Some(EntryTypes::ArrivalInfoAcknowledgement(ack))) = rentals_entry(&record) {
            acked.insert(ack.delivery_hash);
        }
    }
    Ok(acked)
}

fn seal(
    host: &AgentPubKey,
    guest: &AgentPubKey,
    payload: &ArrivalPayload,
) -> ExternResult<XSalsa20Poly1305EncryptedData> {
    let bytes = ExternIO::encode(payload).map_err(|e| wasm_error!(e))?;
    ed_25519_x_salsa20_poly1305_encrypt(
        host.clone(),
        guest.clone(),
        XSalsa20Poly1305Data::from(bytes.0),
    )
}

/// Opens a delivery. `me` is either party; `other` is the other party.
fn open(
    me: &AgentPubKey,
    other: &AgentPubKey,
    sealed: &XSalsa20Poly1305EncryptedData,
) -> ExternResult<ArrivalPayload> {
    let data = ed_25519_x_salsa20_poly1305_decrypt(me.clone(), other.clone(), sealed.clone())?;
    ExternIO(data.as_ref().to_vec())
        .decode()
        .map_err(|e| wasm_error!(e))
}

fn delivery_record(entry: &DeliveryEntry, acked: &HashSet<ActionHash>) -> DeliveryRecord {
    DeliveryRecord {
        delivery_hash: entry.record.action_address().clone(),
        kind: entry.delivery.kind,
        version: entry.delivery.version,
        delivered_at: entry.record.action().timestamp(),
        acknowledged: acked.contains(entry.record.action_address()),
    }
}

/// Requires a guest acknowledgement when version `v > 1` changed materially from `v - 1`.
fn address_changes(previous: &GuestAddressInfo, current: &GuestAddressInfo) -> (Vec<String>, bool) {
    let mut changes = Vec::new();
    let mut material = false;
    let moved_m = haversine_km(previous.exact_location, current.exact_location) * 1000.0;
    if moved_m > MATERIAL_MOVE_METRES {
        changes.push(format!("The location moved about {} m", moved_m.round()));
        material = true;
    } else if moved_m > 0.0 {
        changes.push("The map pin was adjusted slightly".into());
    }
    let norm = |s: &str| {
        s.split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase()
    };
    for (label, a, b, is_material) in [
        (
            "Street",
            &previous.street_address,
            &current.street_address,
            true,
        ),
        (
            "Property number",
            &previous.property_number,
            &current.property_number,
            true,
        ),
        ("Unit", &previous.unit, &current.unit, true),
        ("Postcode", &previous.postcode, &current.postcode, true),
        ("Town", &previous.locality, &current.locality, true),
        ("Country", &previous.country, &current.country, true),
        (
            "Arrival instructions",
            &previous.arrival_instructions,
            &current.arrival_instructions,
            false,
        ),
        (
            "Parking",
            &previous.parking_instructions,
            &current.parking_instructions,
            false,
        ),
        (
            "Directions",
            &previous.directions,
            &current.directions,
            false,
        ),
    ] {
        if norm(a) != norm(b) {
            changes.push(format!("{label} changed"));
            material |= is_material;
        }
    }
    (changes, material)
}

struct HostContext {
    view: BookingView,
    host: AgentPubKey,
    guest: AgentPubKey,
    listing_hash: ActionHash,
    eligibility: EligibilityView,
}

fn host_context(request_hash: &ActionHash, now: Timestamp) -> ExternResult<HostContext> {
    let view = get_booking(request_hash.clone())?.ok_or_else(|| {
        guest_error("Booking request not found (it may not have reached this node yet)")
    })?;
    let listing_record = must_get_record(view.request.listing_hash.clone(), false)?;
    let host = listing_record.action().author().clone();
    let me = agent_info()?.agent_initial_pubkey;
    if host != me {
        return Err(guest_error(
            "Only the listing's host can share its arrival information",
        ));
    }
    let guest = view.request_record.action().author().clone();
    let eligibility = match &view.lifecycle {
        Some(lc) => eligibility_of(lc, view.request.check_out, now),
        None => EligibilityView {
            eligibility: SharingEligibility::Synchronising,
            reason: "The booking's lifecycle is not available yet".into(),
            lifecycle_status: None,
        },
    };
    Ok(HostContext {
        listing_hash: view.request.listing_hash.clone(),
        view,
        host,
        guest,
        eligibility,
    })
}

/// Delivers whatever is due for one booking (idempotent), withdraws deliveries of a closed
/// booking, and reports the sharing state. Host only.
fn deliver_for(
    request_hash: &ActionHash,
    now: Timestamp,
    act: bool,
) -> ExternResult<HostSharingStatus> {
    let ctx = host_context(request_hash, now)?;
    let mut existing = deliveries_for(request_hash, &ctx.host)?;
    let acked = acknowledged_deliveries(request_hash, &ctx.guest)?;
    let mut delivered_now = Vec::new();
    let mut withdrawn_now = 0;

    if act && is_closed(ctx.eligibility.eligibility) {
        // Courtesy only: the guest may already have opened them.
        withdrawn_now = withdraw_deliveries(request_hash, &ctx.host)?;
        existing.clear();
    }

    let address_details = my_latest_private_details(&ctx.listing_hash)?;
    let access_details = my_latest_access_details(&ctx.listing_hash)?;
    let eligible = ctx.eligibility.eligibility == SharingEligibility::Eligible;
    let accepted = ctx
        .view
        .lifecycle
        .as_ref()
        .and_then(|lc| lc.accepted_response_hash.clone());
    let uses_escrow =
        ctx.view.lifecycle.as_ref().map(|lc| lc.escrow) == Some(EscrowApplicability::Escrow);
    let lock = if uses_escrow {
        escrow_lock_event(&ctx.view)
    } else {
        None
    };
    // Escrow bookings need the lock event as evidence; until it is visible, nothing is sent.
    let evidence_ready = accepted.is_some() && (!uses_escrow || lock.is_some());

    let mut statuses: BTreeMap<ArrivalInfoKind, HostItemStatus> = BTreeMap::new();
    for kind in [ArrivalInfoKind::Address, ArrivalInfoKind::Access] {
        let source: Option<(Record, ArrivalPayload, Option<u32>)> = match kind {
            ArrivalInfoKind::Address => address_details.as_ref().map(|(record, d)| {
                let hours = match d.address_release {
                    ReleaseRule::OnConfirmation => None,
                    ReleaseRule::HoursBeforeCheckIn(h) => Some(h),
                };
                (
                    record.clone(),
                    ArrivalPayload::Address {
                        request_hash: request_hash.clone(),
                        details_action: record.action_address().clone(),
                        info: GuestAddressInfo {
                            exact_location: d.exact_location,
                            street_address: d.street_address.clone(),
                            property_number: d.property_number.clone(),
                            unit: d.unit.clone(),
                            postcode: d.postcode.clone(),
                            locality: d.locality.clone(),
                            country: d.country.clone(),
                            arrival_instructions: d.arrival_instructions.clone(),
                            parking_instructions: d.parking_instructions.clone(),
                            directions: d.directions.clone(),
                        },
                    },
                    hours,
                )
            }),
            ArrivalInfoKind::Access => access_details
                .as_ref()
                .filter(|(_, d)| !d.access_instructions.trim().is_empty())
                .map(|(record, d)| {
                    (
                        record.clone(),
                        ArrivalPayload::Access {
                            request_hash: request_hash.clone(),
                            details_action: record.action_address().clone(),
                            info: GuestAccessInfo {
                                access_instructions: d.access_instructions.clone(),
                            },
                        },
                        Some(d.release_hours_before_check_in),
                    )
                }),
        };
        let versions = existing.get(&kind);
        let latest = versions.and_then(|v| v.last());
        let Some((_, payload, hours)) = source else {
            statuses.insert(kind, HostItemStatus::NotProvided);
            continue;
        };
        if !eligible {
            statuses.insert(
                kind,
                match latest {
                    Some(l) if !is_closed(ctx.eligibility.eligibility) => {
                        HostItemStatus::Delivered {
                            latest: delivery_record(l, &acked),
                        }
                    }
                    _ => HostItemStatus::NotEligible {
                        reason: ctx.eligibility.reason.clone(),
                    },
                },
            );
            continue;
        }
        let release_at = release_time(hours, ctx.view.request.check_in);
        if now < release_at {
            statuses.insert(kind, HostItemStatus::Scheduled { release_at });
            continue;
        }
        // Up to date when the latest delivery was sealed from the current private entry.
        let up_to_date = latest.is_some_and(|l| {
            open(&ctx.host, &ctx.guest, &l.delivery.sealed)
                .map(|p| p.details_action() == payload.details_action())
                .unwrap_or(false)
        });
        if up_to_date || !act || !evidence_ready {
            statuses.insert(
                kind,
                match latest {
                    Some(l) => HostItemStatus::Delivered {
                        latest: delivery_record(l, &acked),
                    },
                    None => HostItemStatus::Scheduled { release_at: now },
                },
            );
            continue;
        }
        let delivery = ArrivalInfoDelivery {
            request_hash: request_hash.clone(),
            kind,
            version: latest.map(|l| l.delivery.version + 1).unwrap_or(1),
            supersedes: latest.map(|l| l.record.action_address().clone()),
            accepted_response_hash: accepted.clone().unwrap_or_else(|| request_hash.clone()),
            escrow_lock_event: lock.clone(),
            sealed: seal(&ctx.host, &ctx.guest, &payload)?,
        };
        let hash = create_entry(&EntryTypes::ArrivalInfoDelivery(delivery.clone()))?;
        create_link(
            request_hash.clone(),
            hash.clone(),
            LinkTypes::BookingRequestToArrivalInfo,
            (),
        )?;
        let record = must_get_record(hash, true)?;
        let entry = DeliveryEntry { record, delivery };
        let rec = delivery_record(&entry, &acked);
        delivered_now.push(rec.clone());
        let needs_ack = kind == ArrivalInfoKind::Address && rec.version > 1;
        statuses.insert(
            kind,
            if needs_ack {
                HostItemStatus::AwaitingGuestAcknowledgement { latest: rec }
            } else {
                HostItemStatus::Delivered { latest: rec }
            },
        );
    }
    Ok(HostSharingStatus {
        request_hash: request_hash.clone(),
        listing_hash: ctx.listing_hash,
        guest: ctx.guest,
        eligibility: ctx.eligibility,
        address: statuses
            .remove(&ArrivalInfoKind::Address)
            .unwrap_or(HostItemStatus::NotProvided),
        access: statuses
            .remove(&ArrivalInfoKind::Access)
            .unwrap_or(HostItemStatus::NotProvided),
        delivered_now,
        withdrawn_now,
    })
}

fn withdraw_deliveries(request_hash: &ActionHash, host: &AgentPubKey) -> ExternResult<u32> {
    let links = get_links(
        LinkQuery::try_new(request_hash.clone(), LinkTypes::BookingRequestToArrivalInfo)?,
        GetStrategy::Network,
    )?;
    let mut count = 0;
    for link in links {
        if &link.author != host {
            continue;
        }
        if let Some(target) = link.target.clone().into_action_hash() {
            delete_link(link.create_link_hash.clone(), GetOptions::default())?;
            delete_entry(target)?;
            count += 1;
        }
    }
    Ok(count)
}

/// The host's view of arrival sharing for one booking, without delivering anything.
#[hdk_extern]
pub fn get_arrival_sharing_status(request_hash: ActionHash) -> ExternResult<HostSharingStatus> {
    deliver_for(&request_hash, sys_time()?, false)
}

/// Delivers whatever is due for one booking now. Host only.
#[hdk_extern]
pub fn deliver_arrival_info(request_hash: ActionHash) -> ExternResult<HostSharingStatus> {
    deliver_for(&request_hash, sys_time()?, true)
}

/// Delivers whatever is due for every booking on every listing of this host. Bookings whose
/// records cannot be read yet are skipped and retried on the next pass.
#[hdk_extern]
pub fn deliver_due_arrival_info(_: ()) -> ExternResult<Vec<HostSharingStatus>> {
    let me = agent_info()?.agent_initial_pubkey;
    let now = sys_time()?;
    let listing_links = get_links(
        LinkQuery::try_new(me, LinkTypes::HostToListings)?,
        GetStrategy::Network,
    )?;
    let mut out = Vec::new();
    for listing_link in listing_links {
        let Some(listing_hash) = listing_link.target.into_action_hash() else {
            continue;
        };
        let request_links = get_links(
            LinkQuery::try_new(listing_hash, LinkTypes::ListingToBookingRequests)?,
            GetStrategy::Network,
        )?;
        for request_link in request_links {
            let Some(request_hash) = request_link.target.into_action_hash() else {
                continue;
            };
            if let Ok(status) = deliver_for(&request_hash, now, true) {
                if !status.delivered_now.is_empty() || status.withdrawn_now > 0 {
                    out.push(status);
                }
            }
        }
    }
    Ok(out)
}

/// Turns on the background scheduler on this conductor (idempotent). The host's UI calls it
/// at start-up; it runs while the conductor runs and stops when it stops.
#[hdk_extern]
pub fn enable_arrival_scheduler(_: ()) -> ExternResult<()> {
    schedule("arrival_scheduler")
}

/// Scheduled: deliver what has become due. Defensive by design: it reads the canonical state
/// itself, so being triggered early or often changes nothing.
#[hdk_extern(infallible)]
pub fn arrival_scheduler(_: Option<Schedule>) -> Option<Schedule> {
    if let Err(e) = deliver_due_arrival_info(()) {
        debug!("arrival scheduler: {e:?}");
    }
    Some(Schedule::Ephemeral(ARRIVAL_SCHEDULER_INTERVAL))
}

/// Called remotely by a guest's conductor: run the eligibility check and delivery for this
/// booking now. The caller must be the booking's guest. The answer carries no private data.
#[hdk_extern]
pub fn request_arrival_info(request_hash: ActionHash) -> ExternResult<RemoteArrivalOutcome> {
    let caller = call_info()?.provenance;
    let request = must_get_record(request_hash.clone(), false)?;
    if request.action().author() != &caller {
        return Err(guest_error(
            "Only the booking's guest can ask for its arrival information",
        ));
    }
    let status = deliver_for(&request_hash, sys_time()?, true)?;
    Ok(RemoteArrivalOutcome {
        eligibility: status.eligibility,
        delivered_now: status.delivered_now.iter().map(|d| d.kind).collect(),
    })
}

// ── Guest side ──────────────────────────────────────────────────────────────

/// Asks the host's conductor to check this booking and deliver what is due. Guest only.
#[hdk_extern]
pub fn ask_host_for_arrival_info(request_hash: ActionHash) -> ExternResult<AskHostResult> {
    let me = agent_info()?.agent_initial_pubkey;
    let request_record = must_get_record(request_hash.clone(), false)?;
    if request_record.action().author() != &me {
        return Err(guest_error(
            "Only the booking's guest can ask for its arrival information",
        ));
    }
    let request: BookingRequest = crate::decode_entry(&request_record)?;
    let host = must_get_record(request.listing_hash, false)?
        .action()
        .author()
        .clone();
    match call_remote(
        host,
        zome_info()?.name,
        REQUEST_ARRIVAL_INFO_FN.into(),
        None,
        request_hash,
    )? {
        ZomeCallResponse::Ok(io) => Ok(AskHostResult::Answered {
            outcome: io.decode().map_err(|e| wasm_error!(e))?,
        }),
        ZomeCallResponse::NetworkError(e) => Ok(AskHostResult::HostUnreachable { reason: e }),
        other => Ok(AskHostResult::HostUnreachable {
            reason: format!("{other:?}"),
        }),
    }
}

/// The guest's arrival information for one of their bookings, opened with the guest's key.
/// Only the booking's guest may call it, and only the guest's key can open the deliveries.
#[hdk_extern]
pub fn get_arrival_info(request_hash: ActionHash) -> ExternResult<GuestArrivalInfo> {
    let me = agent_info()?.agent_initial_pubkey;
    let view = get_booking(request_hash.clone())?.ok_or_else(|| {
        guest_error("Booking request not found (it may not have reached this node yet)")
    })?;
    if view.request_record.action().author() != &me {
        return Err(guest_error(
            "Only the booking's guest can read its arrival information",
        ));
    }
    let listing_record = must_get_record(view.request.listing_hash.clone(), false)?;
    let host = listing_record.action().author().clone();
    // The public area the guest booked: the delivered address must lie inside it. Validators
    // cannot check the host's private entry (it is never published), so the guest's own
    // conductor checks what it decrypts: no silent substitution of another property.
    let booked: Listing = crate::decode_entry(&listing_record)?;
    let booked_cell = parse_public_cell(&booked.h3_cell).ok();
    let now = sys_time()?;
    let eligibility = match &view.lifecycle {
        Some(lc) => eligibility_of(lc, view.request.check_out, now),
        None => EligibilityView {
            eligibility: SharingEligibility::Synchronising,
            reason: "The booking's lifecycle is not available yet".into(),
            lifecycle_status: None,
        },
    };
    let deliveries = deliveries_for(&request_hash, &host)?;
    let acked = acknowledged_deliveries(&request_hash, &me)?;
    let closed = is_closed(eligibility.eligibility);

    let state_for = |kind: ArrivalInfoKind| -> Result<
        (
            Option<(ArrivalPayload, &DeliveryEntry)>,
            Option<ArrivalPayload>,
        ),
        GuestItemState<()>,
    > {
        let versions = deliveries.get(&kind);
        let Some(latest) = versions.and_then(|v| v.last()) else {
            return Ok((None, None));
        };
        if closed {
            return Err(GuestItemState::NoLongerAvailable {
                reason: eligibility.reason.clone(),
                was_delivered: true,
            });
        }
        let payload = match open(&me, &host, &latest.delivery.sealed) {
            Ok(p) if p.request_hash() == &request_hash => p,
            Ok(_) => {
                return Err(GuestItemState::Unavailable {
                    reason: "The delivery names another booking".into(),
                })
            }
            Err(e) => {
                return Err(GuestItemState::Unavailable {
                    reason: format!("This device cannot open the delivery: {e:?}"),
                })
            }
        };
        let previous = versions
            .and_then(|v| v.len().checked_sub(2).map(|i| &v[i]))
            .and_then(|p| open(&me, &host, &p.delivery.sealed).ok());
        Ok((Some((payload, latest)), previous))
    };

    let undelivered = |e: &EligibilityView| -> (bool, String) {
        match e.eligibility {
            SharingEligibility::Eligible => (
                true,
                "Not delivered yet: the host shares it when it is due, or the host may be offline"
                    .into(),
            ),
            _ => (false, e.reason.clone()),
        }
    };

    let address = match state_for(ArrivalInfoKind::Address) {
        Err(state) => retag(state),
        Ok((None, _)) => match (closed, undelivered(&eligibility)) {
            (true, _) => GuestItemState::NoLongerAvailable {
                reason: eligibility.reason.clone(),
                was_delivered: false,
            },
            (false, (true, reason)) => GuestItemState::Pending { reason },
            (false, (false, reason)) => GuestItemState::NotEligible { reason },
        },
        Ok((Some((ArrivalPayload::Address { info, .. }, _)), _))
            if !booked_cell.is_some_and(|cell| {
                is_within_public_area(info.exact_location, cell).unwrap_or(false)
            }) =>
        {
            GuestItemState::Unavailable {
                reason: "The address the host sent is outside the area of the listing you booked. \
                         Contact the host before travelling."
                    .into(),
            }
        }
        Ok((Some((ArrivalPayload::Address { info, .. }, latest)), previous)) => {
            let (changes, material) = match previous {
                Some(ArrivalPayload::Address { info: before, .. }) => {
                    address_changes(&before, &info)
                }
                _ => (Vec::new(), false),
            };
            GuestItemState::Delivered {
                info,
                version: latest.delivery.version,
                delivered_at: latest.record.action().timestamp(),
                delivery_hash: latest.record.action_address().clone(),
                changes,
                needs_acknowledgement: material && !acked.contains(latest.record.action_address()),
            }
        }
        Ok((Some(_), _)) => GuestItemState::Unavailable {
            reason: "Unexpected delivery content".into(),
        },
    };
    let access = match state_for(ArrivalInfoKind::Access) {
        Err(state) => retag(state),
        Ok((None, _)) => match (closed, undelivered(&eligibility)) {
            (true, _) => GuestItemState::NoLongerAvailable {
                reason: eligibility.reason.clone(),
                was_delivered: false,
            },
            (false, (true, _)) => GuestItemState::Pending {
                reason: "Access details are shared closer to check-in".into(),
            },
            (false, (false, reason)) => GuestItemState::NotEligible { reason },
        },
        Ok((Some((ArrivalPayload::Access { info, .. }, latest)), previous)) => {
            let changes = match previous {
                Some(ArrivalPayload::Access { info: before, .. }) if before != info => {
                    vec!["Access instructions changed".to_string()]
                }
                _ => Vec::new(),
            };
            GuestItemState::Delivered {
                info,
                version: latest.delivery.version,
                delivered_at: latest.record.action().timestamp(),
                delivery_hash: latest.record.action_address().clone(),
                changes,
                needs_acknowledgement: false,
            }
        }
        Ok((Some(_), _)) => GuestItemState::Unavailable {
            reason: "Unexpected delivery content".into(),
        },
    };
    Ok(GuestArrivalInfo {
        request_hash,
        eligibility,
        address,
        access,
    })
}

fn retag<T>(state: GuestItemState<()>) -> GuestItemState<T> {
    match state {
        GuestItemState::NotEligible { reason } => GuestItemState::NotEligible { reason },
        GuestItemState::Pending { reason } => GuestItemState::Pending { reason },
        GuestItemState::NoLongerAvailable {
            reason,
            was_delivered,
        } => GuestItemState::NoLongerAvailable {
            reason,
            was_delivered,
        },
        GuestItemState::Unavailable { reason } => GuestItemState::Unavailable { reason },
        GuestItemState::Delivered { .. } => GuestItemState::Unavailable {
            reason: "Unexpected state".into(),
        },
    }
}

/// The guest acknowledges a delivered version (after a material correction). Guest only.
#[hdk_extern]
pub fn acknowledge_arrival_info(delivery_hash: ActionHash) -> ExternResult<ActionHash> {
    let record = must_get_record(delivery_hash.clone(), false)?;
    let delivery: ArrivalInfoDelivery = crate::decode_entry(&record)?;
    let ack = ArrivalInfoAcknowledgement {
        request_hash: delivery.request_hash.clone(),
        delivery_hash,
    };
    let hash = create_entry(&EntryTypes::ArrivalInfoAcknowledgement(ack))?;
    create_link(
        delivery.request_hash,
        hash.clone(),
        LinkTypes::BookingRequestToArrivalAcks,
        (),
    )?;
    Ok(hash)
}

/// Creates the grant that lets any agent call `request_arrival_info` (which then checks the
/// caller is the booking's guest). Called from `init`.
pub(crate) fn grant_arrival_requests() -> ExternResult<()> {
    let mut functions = HashSet::new();
    functions.insert((
        zome_info()?.name,
        FunctionName::from(REQUEST_ARRIVAL_INFO_FN),
    ));
    create_cap_grant(CapGrant::new_zome_call_grant(
        "arrival-info-requests".into(),
        GrantConstraint::Unrestricted,
        GrantedFunctions::Listed(functions),
    ))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn address(lat: f64, street: &str, parking: &str) -> GuestAddressInfo {
        GuestAddressInfo {
            exact_location: GeoPoint {
                lat,
                lng: -0.140457,
            },
            street_address: street.into(),
            property_number: "12".into(),
            unit: String::new(),
            postcode: "NW5 2QE".into(),
            locality: "London".into(),
            country: "United Kingdom".into(),
            arrival_instructions: String::new(),
            parking_instructions: parking.into(),
            directions: String::new(),
        }
    }

    #[test]
    fn material_corrections_need_the_guests_acknowledgement() {
        let before = address(51.550731, "Leighton Road", "");
        // Instructions only: delivered, not material.
        let (changes, material) =
            address_changes(&before, &address(51.550731, "Leighton Road", "Permit"));
        assert_eq!(changes, vec!["Parking changed".to_string()]);
        assert!(!material);
        // Whitespace and case are not changes.
        assert_eq!(
            address_changes(&before, &address(51.550731, " leighton  road ", ""))
                .0
                .len(),
            0
        );
        // A pin nudge (about 11 m) is reported but not material.
        let (changes, material) =
            address_changes(&before, &address(51.550831, "Leighton Road", ""));
        assert!(!material && changes[0].contains("adjusted"), "{changes:?}");
        // A move of about 110 m, or another street, is material.
        assert!(address_changes(&before, &address(51.551731, "Leighton Road", "")).1);
        assert!(address_changes(&before, &address(51.550731, "Leighton Grove", "")).1);
    }

    #[test]
    fn release_times_count_back_from_check_in() {
        let check_in = Timestamp::from_micros(1_000 * MICROS_PER_HOUR);
        assert_eq!(release_time(None, check_in), Timestamp::from_micros(0));
        assert_eq!(
            release_time(Some(48), check_in),
            Timestamp::from_micros(952 * MICROS_PER_HOUR)
        );
    }
}
