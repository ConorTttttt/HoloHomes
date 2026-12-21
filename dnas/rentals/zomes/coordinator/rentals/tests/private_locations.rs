//! Privacy-preserving locations and authorised arrival information, on real conductors.
//!
//! Agents: 0 host, 1 guest, 2 escrow executor, 3 an unrelated agent. As in `lifecycle.rs`, the
//! executor records its Unyt outcomes on HoloHomes directly; no Unyt network runs here.
//! Run one test per process (memory): `cargo test --test private_locations <name>`.

use std::collections::BTreeMap;

use geo_utils::{geohash, h3_cell, public_area, GeoPoint, Resolution};
use holochain::prelude::*;
use holochain::sweettest::*;
use rentals::arrival::{
    AccessDetailsInput, AskHostResult, GuestArrivalInfo, GuestItemState, HostItemStatus,
    HostPrivateDetails, HostSharingStatus, PrivateDetailsInput, SetPrivateDetailsInput,
    SharingEligibility,
};
use rentals::booking::CancelBookingInput;
use rentals::listing::CreateListingInput;
use rentals::payment::{AcceptWithEscrowInput, AcceptWithEscrowOutput, RecordBookingEventInput};
use rentals::search::{SearchListingsInput, SearchListingsOutput, SearchMethod};
use rentals_integrity::{
    BookingDecision, BookingEventKind, CancellationPolicy, EscrowService, Listing, ReleaseRule,
};

mod common;
use common::*;

const HOST: usize = 0;
const GUEST: usize = 1;
const EXEC: usize = 2;
const OTHER: usize = 3;

/// A home near Kentish Town, London.
const HOME: GeoPoint = GeoPoint {
    lat: 51.550_731,
    lng: -0.140_457,
};
const STREET: &str = "Leighton Rd-Privacy-Marker";
const ACCESS_CODE: &str = "KeySafe-4711-Marker";

struct World {
    conductors: SweetConductorBatch,
    cells: Vec<SweetCell>,
}

impl World {
    async fn new(agents: usize) -> Self {
        let (conductors, cells) = setup(agents).await;
        Self { conductors, cells }
    }
    fn c(&self, i: usize) -> &SweetConductor {
        self.conductors.get(i).unwrap()
    }
    fn z(&self, i: usize) -> SweetZome {
        self.cells[i].zome("rentals")
    }
    fn agent(&self, i: usize) -> AgentPubKey {
        self.cells[i].agent_pubkey().clone()
    }
    async fn sync(&self) {
        await_consistency(&self.cells).await.unwrap();
    }
    /// A zome call that must succeed. A conductor that has just restarted refuses network calls
    /// until its transport knows its relay; that one transient error is retried (up to 30 s).
    async fn call<I, O>(&self, who: usize, f: &str, input: I) -> O
    where
        I: serde::Serialize + std::fmt::Debug + Clone,
        O: serde::de::DeserializeOwned + std::fmt::Debug,
    {
        for _ in 0..60 {
            match self
                .c(who)
                .call_fallible(&self.z(who), f, input.clone())
                .await
            {
                Ok(out) => return out,
                Err(e) if format!("{e:?}").contains("before home relay URL is known") => {
                    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                }
                Err(e) => panic!("{f} failed: {e:?}"),
            }
        }
        panic!("{f}: the conductor's network did not come up within 30 s");
    }
    async fn try_call<I, O>(
        &self,
        who: usize,
        f: &str,
        input: I,
    ) -> holochain::conductor::api::error::ConductorApiResult<O>
    where
        I: serde::Serialize + std::fmt::Debug,
        O: serde::de::DeserializeOwned + std::fmt::Debug,
    {
        self.c(who).call_fallible(&self.z(who), f, input).await
    }
    async fn arrival(&self, who: usize, request: &ActionHash) -> GuestArrivalInfo {
        self.call(who, "get_arrival_info", request.clone()).await
    }
    async fn deliver(&self, request: &ActionHash) -> HostSharingStatus {
        self.call(HOST, "deliver_arrival_info", request.clone())
            .await
    }
    async fn event(&self, who: usize, request: &ActionHash, kind: BookingEventKind) -> Record {
        self.call(
            who,
            "record_booking_event",
            RecordBookingEventInput {
                request_hash: request.clone(),
                kind,
                note: String::new(),
            },
        )
        .await
    }
}

fn details(street: &str) -> PrivateDetailsInput {
    PrivateDetailsInput {
        street_address: street.into(),
        property_number: "12".into(),
        unit: "Flat 3".into(),
        postcode: "NW5 2QE".into(),
        locality: "London".into(),
        country: "United Kingdom".into(),
        arrival_instructions: "Ring the top bell".into(),
        parking_instructions: "Permit parking only".into(),
        directions: "Five minutes from the station".into(),
        address_release: ReleaseRule::OnConfirmation,
    }
}

fn listing_input(title: &str, exact: GeoPoint, access_hours: Option<u32>) -> CreateListingInput {
    CreateListingInput {
        title: title.into(),
        description: format!("{title}, a privacy test listing"),
        exact_location: exact,
        public_area_resolution: None,
        private_details: Some(details(STREET)),
        access_details: access_hours.map(|h| AccessDetailsInput {
            access_instructions: ACCESS_CODE.into(),
            release_hours_before_check_in: h,
        }),
        max_guests: 4,
        nightly_price: 50.0,
        currency: "GBP".into(),
        cleaning_fee: 0.0,
        weekend_multiplier: None,
        custom_day_prices: BTreeMap::new(),
        accepts_holofuel: false,
        nightly_price_hf: None,
        discounts: None,
        property_type: "Flat".into(),
        bedrooms: 1,
        beds: 1,
        bathrooms: 1.0,
        amenities: vec![],
        category: "City Loft".into(),
        cancellation_policy: CancellationPolicy::Flexible,
        host_name: None,
        neighborhood: Some("Kentish Town, London, United Kingdom".into()),
    }
}

async fn create(w: &World, title: &str, exact: GeoPoint, access_hours: Option<u32>) -> ActionHash {
    let record: Record = w
        .call(
            HOST,
            "create_listing",
            listing_input(title, exact, access_hours),
        )
        .await;
    record.action_address().clone()
}

fn b64ish(prefix: &str, n: u8) -> String {
    format!("{prefix}{}", (b'A' + n % 26) as char) + &"A".repeat(53 - prefix.len() - 1)
}

async fn publish_service(w: &World) -> ActionHash {
    let record: Record = w
        .call(
            EXEC,
            "publish_escrow_service",
            EscrowService {
                name: "Test executor HHT-GBP".into(),
                unyt_dna_hash: b64ish("uhC0k", 1),
                code_template: b64ish("uhCkk", 2),
                global_definition: b64ish("uhCkk", 3),
                currency: "HHT-GBP".into(),
                unit_index: 0,
                fee_receiver: w.agent(EXEC),
                service_fee: "5".into(),
                deposit_nights: 1,
                test_network: true,
                escrow_version: 0,
            },
        )
        .await;
    record.action_address().clone()
}

async fn accept_escrow(
    w: &World,
    request: &ActionHash,
    service: &ActionHash,
) -> AcceptWithEscrowOutput {
    w.call(
        HOST,
        "accept_booking_with_escrow",
        AcceptWithEscrowInput {
            request_hash: request.clone(),
            escrow_service_hash: service.clone(),
            note: String::new(),
            price: None,
        },
    )
    .await
}

fn locked() -> BookingEventKind {
    BookingEventKind::EscrowExecuted {
        unyt_rave: b64ish("uhCkk", 20),
        outcome: "locked".into(),
        paid_host: "0".into(),
        paid_guest: "0".into(),
        paid_fee: "0".into(),
        locked: "155".into(),
    }
}

fn authorised() -> BookingEventKind {
    BookingEventKind::PaymentAuthorised {
        unyt_agreement: b64ish("uhCkk", 7),
        unyt_spend: b64ish("uhCkk", 8),
    }
}

fn not_eligible<T: std::fmt::Debug>(state: &GuestItemState<T>) -> bool {
    matches!(state, GuestItemState::NotEligible { .. })
}

fn delivered_address(info: &GuestArrivalInfo) -> &rentals::arrival::GuestAddressInfo {
    match &info.address {
        GuestItemState::Delivered { info, .. } => info,
        other => panic!("address not delivered: {other:?}"),
    }
}

/// Everything a node holds for the DNA (integrated DHT ops, including other agents' records),
/// as bytes, for scanning.
async fn held_bytes(w: &World, who: usize) -> Vec<u8> {
    let dump = w
        .c(who)
        .raw_handle()
        .dump_full_cell_state(w.cells[who].cell_id(), None, None)
        .await
        .unwrap();
    let mut bytes = holochain_serialized_bytes::encode(&dump).unwrap();
    bytes.extend_from_slice(serde_json::to_string(&dump).unwrap().as_bytes());
    bytes
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|w| w == needle)
}

/// Fails if `bytes` holds the exact location (as an f64 or as precise cell names) or the
/// private text.
fn assert_no_private_data(bytes: &[u8], who: &str) {
    for value in [HOME.lat, HOME.lng] {
        assert!(
            !contains(bytes, &value.to_be_bytes()),
            "{who}: exact coordinate (f64) found"
        );
        assert!(
            !contains(bytes, value.to_string().as_bytes()),
            "{who}: exact coordinate (text) found"
        );
    }
    let precise_geohash = geohash(HOME, 8).unwrap();
    assert!(
        !contains(bytes, precise_geohash.as_bytes()),
        "{who}: precise geohash found"
    );
    for res in [Resolution::Eight, Resolution::Nine] {
        let cell = h3_cell(HOME, res).unwrap().to_string();
        assert!(
            !contains(bytes, cell.as_bytes()),
            "{who}: precise H3 cell found"
        );
    }
    for text in [STREET, ACCESS_CODE, "NW5 2QE", "Ring the top bell"] {
        assert!(
            !contains(bytes, text.as_bytes()),
            "{who}: private text {text:?} found"
        );
    }
}

/// Public listing data and indexes carry only the public area; nothing private reaches peers;
/// search still finds the listing; the host can read its own private details.
#[tokio::test(flavor = "multi_thread")]
async fn public_listing_and_index_reveal_only_the_area() {
    let w = World::new(4).await;
    let listing_hash = create(&w, "Private flat", HOME, Some(48)).await;
    w.sync().await;

    let area = public_area(HOME, 7).unwrap();
    let record: Option<Record> = w.call(OTHER, "get_listing", listing_hash.clone()).await;
    let listing: Listing = record.unwrap().entry().to_app_option().unwrap().unwrap();
    assert_eq!(listing.h3_cell, area.cell.to_string());
    assert_eq!(listing.public_area_resolution, 7);
    assert!((listing.location.lat - area.centre.lat).abs() < 1e-6);
    assert!((listing.location.lng - area.centre.lng).abs() < 1e-6);
    assert_ne!(listing.location, HOME);
    let offset_km = geo_utils::haversine_km(listing.location, HOME);
    assert!(
        offset_km > 0.05 && offset_km < area.radius_km,
        "home is {offset_km} km from the centre"
    );

    // Search from the home itself: distances are to the public centre, not to the home.
    let found: SearchListingsOutput = w
        .call(
            OTHER,
            "search_listings",
            SearchListingsInput {
                center: HOME,
                radius_km: 3.0,
                method: SearchMethod::Both,
                limit: None,
                local_only: false,
                min_guests: None,
                max_guests: None,
                available_check_in: None,
                available_check_out: None,
            },
        )
        .await;
    assert_eq!(found.matches.len(), 1, "search stays useful");
    let m = &found.matches[0];
    assert!(
        (m.haversine_km - offset_km).abs() < 0.01,
        "index tags carry the centre: {}",
        m.haversine_km
    );
    assert!(m.public_area_radius_km > 1.0);

    // Nothing a peer holds (entries, actions, link tags, index paths) contains private data;
    // the same scan does find the public data, so it is not vacuous.
    for (who, name) in [
        (OTHER, "unrelated peer"),
        (GUEST, "guest without a booking"),
    ] {
        let bytes = held_bytes(&w, who).await;
        assert!(
            contains(&bytes, b"Private flat"),
            "{name}: the scan sees the listing"
        );
        assert!(
            contains(&bytes, listing.h3_cell.as_bytes()),
            "{name}: the scan sees the public cell"
        );
        assert_no_private_data(&bytes, name);
    }

    // The host reads its own details from its own chain; nobody else can call it.
    let mine: Option<HostPrivateDetails> = w
        .call(
            HOST,
            "get_my_private_property_details",
            listing_hash.clone(),
        )
        .await;
    let mine = mine.unwrap();
    assert_eq!(mine.exact_location, HOME);
    assert_eq!(mine.street_address, STREET);
    assert_error_contains(
        w.try_call::<_, Option<HostPrivateDetails>>(
            OTHER,
            "get_my_private_property_details",
            listing_hash.clone(),
        )
        .await,
        "Only the listing's host",
    );

    // A precise "public area" and an exact location outside the area are refused.
    let mut too_fine = listing_input("Too precise", HOME, None);
    too_fine.public_area_resolution = Some(9);
    assert_error_contains(
        w.try_call::<_, Record>(HOST, "create_listing", too_fine)
            .await,
        "resolution",
    );
    assert_error_contains(
        w.try_call::<_, HostPrivateDetails>(
            HOST,
            "set_private_property_details",
            SetPrivateDetailsInput {
                listing_hash: listing_hash.clone(),
                exact_location: Some(GeoPoint {
                    lat: 51.4,
                    lng: -0.3,
                }),
                details: details(STREET),
            },
        )
        .await,
        "outside this listing's public area",
    );
}

/// Pending, awaiting payment, confirmed (escrow locked): only then is the address delivered,
/// only the guest can open it, access codes follow their own schedule, and a correction is
/// re-delivered for acknowledgement.
#[cfg(feature = "legacy-alpha-1-3-tests")]
#[tokio::test(flavor = "multi_thread")]
async fn escrow_booking_receives_details_only_once_confirmed() {
    let w = World::new(4).await;
    // Access codes 3 days before check-in; the stay starts in 10 days.
    let listing = create(&w, "Escrow flat", HOME, Some(72)).await;
    let service = publish_service(&w).await;
    w.sync().await;

    let request = request_booking(w.c(GUEST), &w.cells[GUEST], &listing, 10, 13).await;
    w.sync().await;

    // Pending request.
    let info = w.arrival(GUEST, &request).await;
    assert_eq!(
        info.eligibility.eligibility,
        SharingEligibility::PendingRequest
    );
    assert!(not_eligible(&info.address) && not_eligible(&info.access));
    let status = w.deliver(&request).await;
    assert!(status.delivered_now.is_empty());
    assert!(matches!(status.address, HostItemStatus::NotEligible { .. }));

    // Unrelated agents: cannot read, cannot deliver.
    assert_error_contains(
        w.try_call::<_, GuestArrivalInfo>(OTHER, "get_arrival_info", request.clone())
            .await,
        "Only the booking's guest",
    );
    assert_error_contains(
        w.try_call::<_, HostSharingStatus>(OTHER, "deliver_arrival_info", request.clone())
            .await,
        "Only the listing's host",
    );
    assert_error_contains(
        w.try_call::<_, AskHostResult>(OTHER, "ask_host_for_arrival_info", request.clone())
            .await,
        "Only the booking's guest",
    );

    // Accepted with escrow, payment not locked.
    accept_escrow(&w, &request, &service).await;
    w.sync().await;
    assert_eq!(
        w.arrival(GUEST, &request).await.eligibility.eligibility,
        SharingEligibility::AwaitingPayment
    );
    assert!(w.deliver(&request).await.delivered_now.is_empty());
    w.event(GUEST, &request, authorised()).await;
    w.sync().await;
    assert_eq!(
        w.arrival(GUEST, &request).await.eligibility.eligibility,
        SharingEligibility::AwaitingPayment
    );
    assert!(w.deliver(&request).await.delivered_now.is_empty());

    // The executor locks the funds: confirmed. The guest asks the host's conductor directly.
    w.event(EXEC, &request, locked()).await;
    w.sync().await;
    let asked: AskHostResult = w
        .call(GUEST, "ask_host_for_arrival_info", request.clone())
        .await;
    match asked {
        AskHostResult::Answered { outcome } => {
            assert_eq!(
                outcome.eligibility.eligibility,
                SharingEligibility::Eligible
            );
            assert_eq!(
                outcome.delivered_now,
                vec![rentals_integrity::ArrivalInfoKind::Address]
            );
        }
        other => panic!("host should answer: {other:?}"),
    }
    // Idempotent: nothing new on a second pass.
    let again = w.deliver(&request).await;
    assert!(again.delivered_now.is_empty(), "{again:?}");
    assert!(matches!(again.access, HostItemStatus::Scheduled { .. }));
    w.sync().await;

    let info = w.arrival(GUEST, &request).await;
    assert_eq!(info.eligibility.eligibility, SharingEligibility::Eligible);
    let address = delivered_address(&info);
    assert_eq!(address.street_address, STREET);
    assert_eq!(address.exact_location, HOME);
    assert!(matches!(info.access, GuestItemState::Pending { .. }));

    // Peers, including the executor, hold only ciphertext (and do hold the booking's records).
    for (who, name) in [(OTHER, "unrelated peer"), (EXEC, "executor")] {
        let bytes = held_bytes(&w, who).await;
        assert!(
            contains(&bytes, b"Escrow flat"),
            "{name}: the scan sees the listing"
        );
        assert_no_private_data(&bytes, name);
    }

    // The host's remote entry point: the capability admits anyone, the provenance check does
    // not. A caller that is not the booking's guest is refused; private functions are not
    // callable remotely at all.
    let host_zome = w.z(HOST);
    let other_agent = w.agent(OTHER);
    let remote = w
        .c(HOST)
        .sweet_handle()
        .call_from_fallible::<_, rentals::arrival::RemoteArrivalOutcome>(
            &other_agent,
            None,
            &host_zome,
            "request_arrival_info",
            request.clone(),
        )
        .await;
    assert!(
        format!("{remote:?}").contains("Only the booking's guest"),
        "an unrelated caller must be refused by the provenance check: {remote:?}"
    );
    let private = w
        .c(HOST)
        .sweet_handle()
        .call_from_fallible::<_, Option<HostPrivateDetails>>(
            &other_agent,
            None,
            &host_zome,
            "get_my_private_property_details",
            listing.clone(),
        )
        .await;
    assert!(
        format!("{private:?}").contains("Unauthorized"),
        "private functions are not remotely callable (no capability): {private:?}"
    );

    // Access codes: the host moves their release earlier; now due.
    let _: rentals::arrival::HostAccessDetails = w
        .call(
            HOST,
            "set_access_details",
            rentals::arrival::SetAccessDetailsInput {
                listing_hash: listing.clone(),
                details: AccessDetailsInput {
                    access_instructions: ACCESS_CODE.into(),
                    release_hours_before_check_in: 24 * 11,
                },
            },
        )
        .await;
    let status = w.deliver(&request).await;
    assert_eq!(status.delivered_now.len(), 1);
    w.sync().await;
    match w.arrival(GUEST, &request).await.access {
        GuestItemState::Delivered { info, .. } => assert_eq!(info.access_instructions, ACCESS_CODE),
        other => panic!("access not delivered: {other:?}"),
    }

    // A correction within the public area: re-delivered as version 2; the guest must acknowledge.
    let corrected = GeoPoint {
        lat: HOME.lat + 0.001,
        lng: HOME.lng,
    };
    assert!(
        geo_utils::is_within_public_area(corrected, public_area(HOME, 7).unwrap().cell).unwrap()
    );
    let _: HostPrivateDetails = w
        .call(
            HOST,
            "set_private_property_details",
            SetPrivateDetailsInput {
                listing_hash: listing.clone(),
                exact_location: Some(corrected),
                details: details("Leighton Road-Corrected"),
            },
        )
        .await;
    let status = w.deliver(&request).await;
    assert!(
        matches!(
            status.address,
            HostItemStatus::AwaitingGuestAcknowledgement { .. }
        ),
        "{status:?}"
    );
    w.sync().await;
    let info = w.arrival(GUEST, &request).await;
    let delivery_hash = match &info.address {
        GuestItemState::Delivered {
            version,
            changes,
            needs_acknowledgement,
            delivery_hash,
            info,
            ..
        } => {
            assert_eq!(*version, 2);
            assert_eq!(info.street_address, "Leighton Road-Corrected");
            assert!(*needs_acknowledgement);
            assert!(changes.iter().any(|c| c.contains("moved")), "{changes:?}");
            assert!(changes.iter().any(|c| c.contains("Street")), "{changes:?}");
            delivery_hash.clone()
        }
        other => panic!("{other:?}"),
    };
    let _: ActionHash = w
        .call(GUEST, "acknowledge_arrival_info", delivery_hash)
        .await;
    w.sync().await;
    match w.arrival(GUEST, &request).await.address {
        GuestItemState::Delivered {
            needs_acknowledgement,
            ..
        } => assert!(!needs_acknowledgement),
        other => panic!("{other:?}"),
    }
}

/// A booking accepted without escrow is confirmed by acceptance; a cancelled booking stops
/// receiving details and withdraws what was delivered; an expired one never receives any.
#[cfg(feature = "legacy-alpha-1-3-tests")]
#[tokio::test(flavor = "multi_thread")]
async fn non_escrow_cancelled_and_expired_bookings() {
    let w = World::new(4).await;
    let listing = create(&w, "Plain flat", HOME, None).await;
    let service = publish_service(&w).await;
    w.sync().await;

    // Accepted without escrow: delivered.
    let plain = request_booking(w.c(GUEST), &w.cells[GUEST], &listing, 10, 12).await;
    w.sync().await;
    let _: Record = w
        .call(
            HOST,
            "respond_to_booking",
            response_input(&plain, BookingDecision::Accepted),
        )
        .await;
    w.sync().await;
    let status = w.deliver(&plain).await;
    assert_eq!(status.eligibility.eligibility, SharingEligibility::Eligible);
    assert_eq!(status.delivered_now.len(), 1);
    assert!(matches!(status.access, HostItemStatus::NotProvided));
    w.sync().await;
    assert_eq!(
        delivered_address(&w.arrival(GUEST, &plain).await).street_address,
        STREET
    );

    // Cancelled: the host's next pass withdraws the delivery; the guest's client stops showing it.
    let _: Record = w
        .call(
            GUEST,
            "cancel_booking",
            CancelBookingInput {
                booking_request_hash: plain.clone(),
                reason: None,
            },
        )
        .await;
    w.sync().await;
    let status = w.deliver(&plain).await;
    assert_eq!(
        status.eligibility.eligibility,
        SharingEligibility::Cancelled
    );
    assert_eq!(status.withdrawn_now, 1);
    w.sync().await;
    let info = w.arrival(GUEST, &plain).await;
    assert!(
        matches!(info.address, GuestItemState::NoLongerAvailable { .. }),
        "{:?}",
        info.address
    );

    // Expired: accepted with escrow but never paid before its deadline (stay in the past).
    let stale = request_booking(w.c(GUEST), &w.cells[GUEST], &listing, -5, -2).await;
    w.sync().await;
    accept_escrow(&w, &stale, &service).await;
    w.sync().await;
    let status = w.deliver(&stale).await;
    assert_eq!(status.eligibility.eligibility, SharingEligibility::Expired);
    assert!(status.delivered_now.is_empty());
    assert!(matches!(
        w.arrival(GUEST, &stale).await.address,
        GuestItemState::NoLongerAvailable {
            was_delivered: false,
            ..
        }
    ));

    // Declined.
    let declined = request_booking(w.c(OTHER), &w.cells[OTHER], &listing, 30, 32).await;
    w.sync().await;
    let _: Record = w
        .call(
            HOST,
            "respond_to_booking",
            response_input(&declined, BookingDecision::Declined),
        )
        .await;
    w.sync().await;
    assert!(w.deliver(&declined).await.delivered_now.is_empty());
    assert_eq!(
        w.arrival(OTHER, &declined).await.eligibility.eligibility,
        SharingEligibility::Declined
    );
}

/// Deliveries reach a guest who was offline, and are readable while the host is offline, after
/// restarts. A replacement listing in another area leaves an existing booking's details intact.
#[tokio::test(flavor = "multi_thread")]
async fn offline_participants_restarts_and_replacement_listings() {
    let mut w = World::new(3).await;
    let listing = create(&w, "Offline flat", HOME, None).await;
    w.sync().await;
    let request = request_booking(w.c(GUEST), &w.cells[GUEST], &listing, 10, 12).await;
    w.sync().await;
    let _: Record = w
        .call(
            HOST,
            "respond_to_booking",
            response_input(&request, BookingDecision::Accepted),
        )
        .await;
    w.sync().await;

    // Guest offline when the host delivers.
    w.conductors[GUEST].shutdown().await;
    let status = w.deliver(&request).await;
    assert_eq!(status.delivered_now.len(), 1);
    let online = [w.cells[HOST].clone(), w.cells[2].clone()];
    await_consistency(&online).await.unwrap();

    // Host offline when the guest comes back: the third node serves the sealed delivery.
    w.conductors[HOST].shutdown().await;
    w.conductors[GUEST].startup().await;
    let guest_and_peer = [w.cells[GUEST].clone(), w.cells[2].clone()];
    await_consistency(&guest_and_peer).await.unwrap();
    let info = w.arrival(GUEST, &request).await;
    assert_eq!(delivered_address(&info).street_address, STREET);
    // Asking an offline host is reported, not an error.
    let asked: AskHostResult = w
        .call(GUEST, "ask_host_for_arrival_info", request.clone())
        .await;
    assert!(
        matches!(asked, AskHostResult::HostUnreachable { .. }),
        "{asked:?}"
    );

    // The host restarts: its private details are still on its chain; nothing is re-sent.
    w.conductors[HOST].startup().await;
    w.sync().await;
    let again = w.deliver(&request).await;
    assert!(again.delivered_now.is_empty(), "{again:?}");
    let mine: Option<HostPrivateDetails> = w
        .call(HOST, "get_my_private_property_details", listing.clone())
        .await;
    assert_eq!(mine.unwrap().street_address, STREET);

    // Moving to another area: a replacement listing (the old one archived). The existing
    // booking keeps its listing, terms and delivered details.
    let elsewhere = GeoPoint {
        lat: 51.4613,
        lng: -0.1156,
    };
    let replacement = create(&w, "Offline flat (moved)", elsewhere, None).await;
    w.sync().await;
    let replacement_record: Option<Record> = w.call(GUEST, "get_listing", replacement).await;
    let replacement_listing: Listing = replacement_record
        .unwrap()
        .entry()
        .to_app_option()
        .unwrap()
        .unwrap();
    assert_ne!(
        replacement_listing.h3_cell,
        public_area(HOME, 7).unwrap().cell.to_string()
    );
    let info = w.arrival(GUEST, &request).await;
    assert_eq!(delivered_address(&info).exact_location, HOME);
}
