#![allow(dead_code)]

use std::path::Path;

use geo_utils::GeoPoint;
use holochain::prelude::*;
use holochain::sweettest::*;
use rentals::booking::{BookingInbox, BookingView, RequestBookingInput, RespondToBookingInput};
use rentals::listing::CreateListingInput;
use rentals_integrity::BookingDecision;

pub const DAY_MICROS: i64 = 86_400_000_000;
pub const TEST_ADDRESS: &str = "12 Example Street, second floor";


/// One conductor per agent, each running the packed rentals DNA.
pub async fn setup(agents: usize) -> (SweetConductorBatch, Vec<SweetCell>) {
    let mut conductors = SweetConductorBatch::standard(agents).await;
    let dna_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../workdir/rentals.dna");
    let dna_file = SweetDnaFile::from_bundle(&dna_path).await.unwrap();
    let apps = conductors
        .setup_app("holo-airbnb", &[dna_file])
        .await
        .unwrap();
    let cells = apps.cells_flattened();
    (conductors, cells)
}

pub fn days_from_now(days: i64) -> Timestamp {
    Timestamp::from_micros(Timestamp::now().as_micros() + days * DAY_MICROS)
}

pub async fn create_listing(
    conductor: &SweetConductor,
    cell: &SweetCell,
    title: &str,
    lat: f64,
    lng: f64,
) -> ActionHash {
    create_listing_with_guests(conductor, cell, title, lat, lng, 4).await
}

pub async fn create_listing_with_guests(
    conductor: &SweetConductor,
    cell: &SweetCell,
    title: &str,
    lat: f64,
    lng: f64,
    max_guests: u32,
) -> ActionHash {
    let record: Record = conductor
        .call(
            &cell.zome("rentals"),
            "create_listing",
            CreateListingInput {
                title: title.into(),
                description: format!("{title}, a test listing"),
                location: GeoPoint { lat, lng },
                address: TEST_ADDRESS.into(),
                max_guests,
            },
        )
        .await;
    record.action_address().clone()
}

pub fn booking_input(listing_hash: &ActionHash, check_in_days: i64, check_out_days: i64) -> RequestBookingInput {
    RequestBookingInput {
        listing_hash: listing_hash.clone(),
        check_in: days_from_now(check_in_days),
        check_out: days_from_now(check_out_days),
        guests: 2,
        message: "Hello!".into(),
    }
}

pub async fn request_booking(
    conductor: &SweetConductor,
    cell: &SweetCell,
    listing_hash: &ActionHash,
    check_in_days: i64,
    check_out_days: i64,
) -> ActionHash {
    let record: Record = conductor
        .call(
            &cell.zome("rentals"),
            "request_booking",
            booking_input(listing_hash, check_in_days, check_out_days),
        )
        .await;
    record.action_address().clone()
}

/// Requests a one-night stay that ends in a minute, the soonest a host may still accept: long
/// enough for the request and answer to reach everyone. Returns the request and its check-out.
pub async fn request_booking_ending_soon(
    conductor: &SweetConductor,
    cell: &SweetCell,
    listing_hash: &ActionHash,
) -> (ActionHash, Timestamp) {
    let check_out = Timestamp::from_micros(Timestamp::now().as_micros() + 60_000_000);
    let input = RequestBookingInput {
        check_in: Timestamp::from_micros(check_out.as_micros() - DAY_MICROS),
        check_out,
        ..booking_input(listing_hash, 0, 0)
    };
    let record: Record = conductor
        .call(&cell.zome("rentals"), "request_booking", input)
        .await;
    (record.action_address().clone(), check_out)
}

pub async fn wait_until(time: Timestamp) {
    let micros = time.as_micros() - Timestamp::now().as_micros();
    tokio::time::sleep(std::time::Duration::from_micros(micros.max(0) as u64)).await;
}

/// The smallest thing validation accepts as a photo: headers for one grey pixel.
pub fn tiny_jpeg() -> Vec<u8> {
    vec![
        0xFF, 0xD8, 0xFF, 0xC0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0, 0xFF, 0xDA, 0, 8, 1, 1, 0, 0,
        63, 0, 0xFF, 0xD9,
    ]
}

pub async fn get_inbox(
    conductor: &SweetConductor,
    zome: &SweetZome,
    listing_hash: &ActionHash,
) -> BookingInbox {
    conductor
        .call(zome, "get_booking_requests_for_listing", listing_hash.clone())
        .await
}

pub async fn get_booking(
    conductor: &SweetConductor,
    zome: &SweetZome,
    request_hash: &ActionHash,
) -> BookingView {
    conductor
        .call::<_, Option<BookingView>>(zome, "get_booking", request_hash.clone())
        .await
        .expect("booking not found")
}

pub fn response_input(request_hash: &ActionHash, decision: BookingDecision) -> RespondToBookingInput {
    RespondToBookingInput {
        request_hash: request_hash.clone(),
        decision,
        note: String::new(),
    }
}

/// Asserts a fallible zome call failed with an error mentioning `expected`.
pub fn assert_error_contains<T: std::fmt::Debug>(
    result: holochain::conductor::api::error::ConductorApiResult<T>,
    expected: &str,
) {
    let error = format!("{:?}", result.expect_err("expected the zome call to fail"));
    assert!(
        error.contains(expected),
        "expected an error containing {expected:?}, got: {error}"
    );
}
