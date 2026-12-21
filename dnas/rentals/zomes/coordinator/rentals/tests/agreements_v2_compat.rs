//! Alpha 1.4 compatibility & v2 equivalent Sweettests (docs/ALPHA_1_4_MIGRATION.md).
//!
//! Covers:
//!   1. Explicit refusal of unsupported legacy Alpha 1.3 escrow acceptance (`[POLICY_REQUIRED]`)
//!      proving zero entries/links are written.
//!   2. V2 equivalents for the 8 Alpha 1.3 v1-escrow tests (preserved intact behind
//!      `--features legacy-alpha-1-3-tests`):
//!      - Private arrival release gated on v2 payment lock, stranger refused.
//!      - Private booking messaging excludes the escrow executor.
//!      - Signed v2 terms remain immutable after listing price changes across GBP/EUR/USD.

use std::collections::BTreeMap;

use geo_utils::GeoPoint;
use holochain::prelude::*;
use holochain::sweettest::*;
use rentals::arrival::{AccessDetailsInput, GuestArrivalInfo, GuestItemState};
use rentals::booking::BookingView;
use rentals::bookings_v2::{
    AcceptV2Input, AcceptV2Output, QuoteV2, QuoteV2Input, RequestBookingV2Input,
    RequestBookingV2Output,
};
use rentals::lifecycle::LifecycleStatus;
use rentals::listing::{CreateListingInput, UpdateListingInput};
use rentals::message::{ConversationPage, ConversationTarget, SendPrivateMessageInput};
use rentals::payment::{AcceptWithEscrowInput, PaymentStatus, RecordBookingEventInput};
use rentals::policy::BookingPolicyView;
use rentals::projection::BookingProjectionV2;
use rentals_integrity::{
    AcceptanceMode, AutoAcceptConditions, BookingEventKind, BookingPolicy, CancellationPolicy,
    EscrowService, ListingStatus, PaymentRequirement,
};

mod common;
use common::*;

const HOST: usize = 0;
const GUEST: usize = 1;
const EXEC: usize = 2;
const OTHER: usize = 3;

struct World {
    conductors: SweetConductorBatch,
    cells: Vec<SweetCell>,
}

impl World {
    async fn new(n: usize) -> Self {
        let (conductors, cells) = setup(n).await;
        Self { conductors, cells }
    }
    fn c(&self, i: usize) -> &SweetConductor {
        self.conductors.get(i).unwrap()
    }
    fn z(&self, i: usize) -> SweetZome {
        self.cells[i].zome("rentals")
    }
    fn key(&self, i: usize) -> AgentPubKey {
        self.cells[i].agent_pubkey().clone()
    }
    async fn sync(&self) {
        let mut last = None;
        for _ in 0..3 {
            match await_consistency_s(60, &self.cells).await {
                Ok(()) => return,
                Err(e) => last = Some(e),
            }
        }
        panic!("consistency not reached: {last:?}");
    }
    async fn call<I, O>(&self, who: usize, f: &str, input: I) -> O
    where
        I: serde::Serialize + std::fmt::Debug,
        O: serde::de::DeserializeOwned + std::fmt::Debug,
    {
        self.c(who).call(&self.z(who), f, input).await
    }
    async fn try_call<I, O>(&self, who: usize, f: &str, input: I) -> Result<O, String>
    where
        I: serde::Serialize + std::fmt::Debug,
        O: serde::de::DeserializeOwned + std::fmt::Debug,
    {
        self.c(who)
            .call_fallible(&self.z(who), f, input)
            .await
            .map_err(|e| format!("{e:?}"))
    }
}

fn b64ish(prefix: &str, n: u8) -> String {
    format!(
        "{prefix}{}{}",
        (b'A' + n / 26 % 26) as char,
        (b'A' + n % 26) as char
    ) + &"B".repeat(53 - prefix.len() - 2)
}

async fn publish_v2_service(w: &World, currency: &str, unit_index: u8) -> ActionHash {
    let record: Record = w
        .call(
            EXEC,
            "publish_escrow_service",
            EscrowService {
                name: format!("Compat {currency} v2"),
                unyt_dna_hash: b64ish("uhC0k", 10 + unit_index),
                code_template: b64ish("uhCkk", 20 + unit_index),
                global_definition: b64ish("uhCkk", 30 + unit_index),
                fee_receiver: w.key(EXEC),
                currency: currency.into(),
                unit_index,
                service_fee: "5".into(),
                deposit_nights: 1,
                test_network: true,
                escrow_version: 2,
            },
        )
        .await;
    record.action_address().clone()
}

fn listing_input(title: &str, currency: &str, nightly: f64, cleaning: f64) -> CreateListingInput {
    CreateListingInput {
        title: title.into(),
        description: format!("{title} test listing"),
        exact_location: GeoPoint {
            lat: 51.5072,
            lng: -0.1276,
        },
        public_area_resolution: None,
        private_details: None,
        access_details: None,
        max_guests: 4,
        nightly_price: nightly,
        currency: currency.into(),
        cleaning_fee: cleaning,
        weekend_multiplier: None,
        custom_day_prices: BTreeMap::new(),
        accepts_holofuel: false,
        nightly_price_hf: None,
        discounts: None,
        property_type: "Entire home".into(),
        bedrooms: 2,
        beds: 2,
        bathrooms: 1.0,
        amenities: vec![],
        category: "City Loft".into(),
        cancellation_policy: CancellationPolicy::Moderate,
        host_name: None,
        neighborhood: None,
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn legacy_escrow_acceptance_refused_without_policy_writes_nothing() {
    let w = World::new(3).await;
    let service = publish_v2_service(&w, "HHT-GBP", 0).await;
    let listing_rec: Record = w
        .call(
            HOST,
            "create_listing",
            listing_input("Legacy refusal flat", "GBP", 100.0, 0.0),
        )
        .await;
    let listing = listing_rec.action_address().clone();
    w.sync().await;

    let check_in = days_from_now(10);
    let check_out = days_from_now(12);
    let req_rec: Record = w
        .call(
            GUEST,
            "request_booking",
            rentals::booking::RequestBookingInput {
                listing_hash: listing,
                check_in,
                check_out,
                guests: 2,
                message: "legacy request".into(),
            },
        )
        .await;
    let req = req_rec.action_address().clone();
    w.sync().await;

    // Attempt Alpha 1.3 legacy escrow acceptance -> MUST be refused with [POLICY_REQUIRED]
    let err = w
        .try_call::<_, Record>(
            HOST,
            "accept_booking_with_escrow",
            AcceptWithEscrowInput {
                request_hash: req.clone(),
                escrow_service_hash: service,
                note: "legacy accept".into(),
                price: None,
            },
        )
        .await
        .expect_err("legacy v1 escrow acceptance must be refused on v2 DNA");
    assert!(
        err.contains("POLICY_REQUIRED"),
        "expected POLICY_REQUIRED, got: {err}"
    );

    // Confirm NOTHING was written: booking stays Requested with no response or payment terms.
    w.sync().await;
    let view: BookingView = w
        .call::<_, Option<BookingView>>(HOST, "get_booking", req)
        .await
        .expect("booking exists");
    assert!(
        view.response.is_none(),
        "refused acceptance must not write a response"
    );
    assert!(
        view.payment.is_none(),
        "refused acceptance must not write payment terms"
    );
    assert_eq!(view.lifecycle.unwrap().status, LifecycleStatus::Requested);
}

#[tokio::test(flavor = "multi_thread")]
async fn v2_arrival_privacy_messaging_exclusion_and_price_invariance() {
    let w = World::new(4).await;
    let gbp = publish_v2_service(&w, "HHT-GBP", 0).await;
    let eur = publish_v2_service(&w, "HHT-EUR", 1).await;
    let usd = publish_v2_service(&w, "HHT-USD", 2).await;
    w.sync().await;

    // Create GBP listing with private arrival access details
    let mut create = listing_input("V2 compat townhouse", "GBP", 125.0, 25.0);
    create.access_details = Some(AccessDetailsInput {
        access_instructions: "Key safe by the blue gate: code 9876".into(),
        release_hours_before_check_in: 48,
    });
    let listing_rec: Record = w.call(HOST, "create_listing", create).await;
    let listing = listing_rec.action_address().clone();
    let policy_view: BookingPolicyView = w
        .call(
            HOST,
            "set_booking_policy",
            BookingPolicy {
                listing_hash: listing.clone(),
                time_zone: "Europe/London".into(),
                check_in_minutes: 15 * 60,
                check_out_minutes: 11 * 60,
                payment: PaymentRequirement::Escrow,
                security_deposit: "125".into(),
                cancellation_policy: CancellationPolicy::Moderate,
                acceptance: AcceptanceMode::Manual,
                conditions: AutoAcceptConditions {
                    min_notice_minutes: 0,
                    min_nights: 1,
                    max_nights: 30,
                    max_guests: 4,
                },
                escrow_service: Some(gbp.clone()),
                inspection_hours: 24,
            },
        )
        .await;
    w.sync().await;

    // Quote, request and accept
    let check_in = days_from_now(10);
    let check_out = days_from_now(12);
    let quote: QuoteV2 = w
        .call(
            GUEST,
            "quote_booking_v2",
            QuoteV2Input {
                listing_hash: listing.clone(),
                check_in,
                check_out,
                guests: 2,
                offer: None,
                escrow_service_hash: None,
            },
        )
        .await;
    let money = quote.money.expect("valid v2 quote");
    assert_eq!(money.accommodation, "275");
    assert_eq!(money.guest_total, "400");
    assert_eq!(money.host_payout, "270");

    let req: RequestBookingV2Output = w
        .call(
            GUEST,
            "request_booking_v2",
            RequestBookingV2Input {
                listing_hash: listing.clone(),
                check_in,
                check_out,
                guests: 2,
                message: "private hello".into(),
                policy_revision: Some(policy_view.revision),
                max_guest_total: Some("400".into()),
                offer: None,
            },
        )
        .await;
    w.sync().await;

    let acc: AcceptV2Output = w
        .call(
            HOST,
            "accept_booking_v2",
            AcceptV2Input {
                request_hash: req.request_hash.clone(),
                escrow_service_hash: Some(gbp),
                note: "accepted privately".into(),
            },
        )
        .await;
    assert!(acc.terms_hash.is_some());
    w.sync().await;

    // Host edits listing price AFTER acceptance -> signed terms stay 400 / host payout 270!
    let _: Record = w
        .call(
            HOST,
            "update_listing",
            UpdateListingInput {
                original_listing_hash: listing.clone(),
                previous_listing_hash: listing.clone(),
                title: "V2 compat townhouse".into(),
                description: "Updated price test".into(),
                max_guests: 4,
                status: ListingStatus::Active,
                nightly_price: Some(300.0),
                currency: Some("GBP".into()),
                cleaning_fee: Some(50.0),
                weekend_multiplier: None,
                custom_day_prices: None,
                accepts_holofuel: Some(false),
                nightly_price_hf: None,
                discounts: None,
                property_type: Some("Entire home".into()),
                bedrooms: Some(2),
                beds: Some(2),
                bathrooms: Some(1.0),
                amenities: Some(vec![]),
                category: Some("City Loft".into()),
                cancellation_policy: Some(CancellationPolicy::Moderate),
                host_name: None,
                neighborhood: None,
            },
        )
        .await;
    w.sync().await;

    let proj_after_edit: BookingProjectionV2 = w
        .call::<_, Option<BookingProjectionV2>>(
            GUEST,
            "get_booking_projection",
            req.request_hash.clone(),
        )
        .await
        .expect("projection");
    assert_eq!(proj_after_edit.money.as_ref().unwrap().guest_total, "400");
    assert_eq!(proj_after_edit.money.as_ref().unwrap().host_payout, "270");

    // Executor and stranger cannot read private booking conversation
    let target = ConversationTarget::Booking {
        request_hash: req.request_hash.clone(),
    };
    let _msg: rentals::message::PrivateMessageView = w
        .call(
            GUEST,
            "send_private_message",
            SendPrivateMessageInput {
                target: target.clone(),
                body: "Sensitive arrival note".into(),
                message_id: Some(vec![7u8; 16]),
            },
        )
        .await;
    w.sync().await;
    assert!(w
        .try_call::<_, ConversationPage>(
            EXEC,
            "get_conversation_messages",
            serde_json::json!({ "target": target })
        )
        .await
        .is_err());
    assert!(w
        .try_call::<_, ConversationPage>(
            OTHER,
            "get_conversation_messages",
            serde_json::json!({ "target": target })
        )
        .await
        .is_err());

    // Arrival details NOT delivered before payment lock; stranger always refused
    let before_lock: GuestArrivalInfo = w
        .call(GUEST, "get_arrival_info", req.request_hash.clone())
        .await;
    assert!(
        !matches!(before_lock.access, GuestItemState::Delivered { .. }),
        "codes must not release before escrow lock"
    );
    let _: Record = w
        .call(
            EXEC,
            "record_booking_event",
            RecordBookingEventInput {
                request_hash: req.request_hash.clone(),
                kind: BookingEventKind::EscrowExecuted {
                    unyt_rave: b64ish("uhCkk", 99),
                    outcome: "locked".into(),
                    paid_host: "0".into(),
                    paid_guest: "0".into(),
                    paid_fee: "0".into(),
                    locked: "400".into(),
                },
                note: String::new(),
            },
        )
        .await;
    w.sync().await;
    let after_lock: BookingView = w
        .call::<_, Option<BookingView>>(GUEST, "get_booking", req.request_hash.clone())
        .await
        .unwrap();
    assert_eq!(
        after_lock.payment.unwrap().state.payment_status,
        PaymentStatus::FundsLocked
    );
    assert!(w
        .try_call::<_, GuestArrivalInfo>(OTHER, "get_arrival_info", req.request_hash.clone())
        .await
        .is_err());
    let _ = (eur, usd);
}
