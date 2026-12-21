//! Complete accommodation pricing and immutable booking terms (hh-pricing-v2), on real conductors:
//! the guest's quote, a price change before acceptance, the terms and itemised quote the host
//! signs, a price change after acceptance that must not touch them, and independent verification
//! of the quote against the listing revision it names. No Unyt network runs here; the agreement
//! side is covered by `unyt/test/live/12-pricing.test.ts`.

use std::collections::BTreeMap;

use geo_utils::GeoPoint;
use holochain::prelude::*;
use holochain::sweettest::*;
use rentals::booking::{BookingView, RequestBookingInput};
use rentals::listing::{CreateListingInput, UpdateListingInput};
use rentals::payment::{
    AcceptWithEscrowInput, AcceptWithEscrowOutput, BookingPaymentView, PaymentQuote, QuoteInput,
    QuoteVerification,
};
use rentals::pricing::{DiscountKind, PricingTerms};
use rentals_integrity::{
    CancellationPolicy, EscrowService, ListingDiscounts, ListingStatus, SpecialOffer,
};

mod common;
use common::*;

const HOST: usize = 0;
const GUEST: usize = 1;
const EXEC: usize = 2;

struct World {
    conductors: SweetConductorBatch,
    cells: Vec<SweetCell>,
}

impl World {
    fn c(&self, i: usize) -> &SweetConductor {
        self.conductors.get(i).unwrap()
    }
    async fn call<I, O>(&self, who: usize, f: &str, input: I) -> O
    where
        I: serde::Serialize + std::fmt::Debug,
        O: serde::de::DeserializeOwned + std::fmt::Debug,
    {
        self.c(who)
            .call(&self.cells[who].zome("rentals"), f, input)
            .await
    }
    async fn sync(&self) {
        await_consistency(&self.cells).await.unwrap();
    }
}

fn b64ish(prefix: &str, n: u8) -> String {
    format!("{prefix}{}", (b'A' + n % 26) as char) + &"A".repeat(53 - prefix.len() - 1)
}

/// The next Wednesday at UTC midnight at least three weeks from now (1970-01-01 was a Thursday).
fn wednesday_in_three_weeks() -> Timestamp {
    let day = Timestamp::now().as_micros() / DAY_MICROS + 21;
    let wednesday = day + (3 - (day + 4).rem_euclid(7)).rem_euclid(7);
    Timestamp::from_micros(wednesday * DAY_MICROS)
}

fn listing_input(cleaning_fee: f64) -> CreateListingInput {
    CreateListingInput {
        title: "Priced cottage".into(),
        description: "Weekend rates, a cleaning fee and a promotion".into(),
        exact_location: GeoPoint {
            lat: 51.5072,
            lng: -0.1276,
        },
        public_area_resolution: None,
        private_details: None,
        access_details: None,
        max_guests: 4,
        nightly_price: 100.0,
        currency: "GBP".into(),
        cleaning_fee,
        weekend_multiplier: Some(1.2),
        custom_day_prices: BTreeMap::new(),
        accepts_holofuel: false,
        nightly_price_hf: None,
        discounts: Some(ListingDiscounts {
            weekly_percent: Some(5),
            monthly_percent: None,
            special_offer: Some(SpecialOffer {
                label: "Winter".into(),
                percent: 10,
                valid_from: None,
                valid_to: None,
            }),
        }),
        property_type: "Cottage".into(),
        bedrooms: 1,
        beds: 1,
        bathrooms: 1.0,
        amenities: vec![],
        category: "Countryside".into(),
        cancellation_policy: CancellationPolicy::Flexible,
        host_name: None,
        neighborhood: None,
    }
}

fn update(
    listing: &ActionHash,
    previous: &ActionHash,
    nightly: f64,
    cleaning: f64,
) -> UpdateListingInput {
    UpdateListingInput {
        original_listing_hash: listing.clone(),
        previous_listing_hash: previous.clone(),
        title: "Priced cottage".into(),
        description: "Weekend rates, a cleaning fee and a promotion".into(),
        max_guests: 4,
        status: ListingStatus::Active,
        nightly_price: Some(nightly),
        currency: None,
        cleaning_fee: Some(cleaning),
        weekend_multiplier: None,
        custom_day_prices: None,
        accepts_holofuel: None,
        nightly_price_hf: None,
        discounts: None,
        property_type: None,
        bedrooms: None,
        beds: None,
        bathrooms: None,
        amenities: None,
        category: None,
        cancellation_policy: None,
        host_name: None,
        neighborhood: None,
    }
}

#[cfg(feature = "legacy-alpha-1-3-tests")]
#[tokio::test(flavor = "multi_thread")]
async fn itemised_terms_are_fixed_at_acceptance_and_verifiable() {
    let (conductors, cells) = setup(3).await;
    let w = World { conductors, cells };

    let service: Record = w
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
                fee_receiver: w.cells[EXEC].agent_pubkey().clone(),
                service_fee: "15".into(),
                deposit_nights: 1,
                test_network: true,
                escrow_version: 0,
            },
        )
        .await;
    let service = service.action_address().clone();
    let created: Record = w.call(HOST, "create_listing", listing_input(40.0)).await;
    let listing = created.action_address().clone();
    w.sync().await;

    // Wednesday to Monday: Wed, Thu and Sun at 100, Fri and Sat at 120; 10% promotion; cleaning 40.
    let check_in = wednesday_in_three_weeks();
    let check_out = Timestamp::from_micros(check_in.as_micros() + 5 * DAY_MICROS);
    let quote_input = QuoteInput {
        listing_hash: listing.clone(),
        check_in,
        check_out,
        escrow_service_hash: service.clone(),
    };
    let shown: PaymentQuote = w
        .call(GUEST, "quote_booking_payment", quote_input.clone())
        .await;
    let b = &shown.breakdown;
    assert_eq!((b.standard_nights, b.weekend_nights), (3, 2));
    assert_eq!(b.accommodation_subtotal, "540");
    assert_eq!(
        b.discount.as_ref().map(|d| (d.kind, d.amount.as_str())),
        Some((DiscountKind::Promotion, "54"))
    );
    assert_eq!(
        (
            b.cleaning_fee.as_str(),
            b.deposit.as_str(),
            b.service_fee.as_str()
        ),
        ("40", "100", "15")
    );
    assert_eq!(
        (shown.accommodation.as_str(), shown.total.as_str()),
        ("526", "641")
    );
    assert_eq!(shown.listing_revision, listing);

    let request: Record = w
        .call(
            GUEST,
            "request_booking",
            RequestBookingInput {
                listing_hash: listing.clone(),
                check_in,
                check_out,
                guests: 2,
                message: String::new(),
            },
        )
        .await;
    let request = request.action_address().clone();

    // The host raises the cleaning fee before accepting: the terms follow the new price, and the
    // guest's client can see that it differs from what was shown.
    let revised: Record = w
        .call(
            HOST,
            "update_listing",
            update(&listing, &listing, 100.0, 50.0),
        )
        .await;
    let revision = revised.action_address().clone();
    w.sync().await;
    let accepted: AcceptWithEscrowOutput = w
        .call(
            HOST,
            "accept_booking_with_escrow",
            AcceptWithEscrowInput {
                request_hash: request.clone(),
                escrow_service_hash: service.clone(),
                note: String::new(),
                price: None,
            },
        )
        .await;
    assert_eq!(
        (
            accepted.terms.accommodation.as_str(),
            accepted.terms.total.as_str()
        ),
        ("536", "651")
    );
    assert_eq!(
        accepted.terms.late_cancel_host_amount, "268",
        "integrity: half of accommodation"
    );
    w.sync().await;

    let check = |view: &BookingPaymentView| {
        assert_eq!(
            view.pricing,
            PricingTerms::Itemised,
            "{:?}",
            view.quote_problems
        );
        let q = view.agreed_quote.as_ref().expect("an agreed quote");
        assert_eq!(q.listing_hash, listing);
        assert_eq!(q.listing_revision, revision);
        assert_eq!(q.breakdown.cleaning_fee, "50");
        assert_eq!(q.breakdown.host_accommodation, view.terms.accommodation);
        assert_eq!(q.breakdown.total, "651");
        // The escrow pays the host half the discounted nights on a late cancellation, never
        // any of the cleaning fee: 486 / 2 = 243, below the signed 268.
        assert_eq!(view.late_cancel_host_payout.as_deref(), Some("243"));
    };
    for who in [GUEST, HOST, EXEC] {
        let view: Option<BookingPaymentView> =
            w.call(who, "get_booking_payment", request.clone()).await;
        check(&view.expect("terms visible"));
    }
    let verified: QuoteVerification = w.call(GUEST, "verify_booking_quote", request.clone()).await;
    assert!(verified.problems.is_empty(), "{:?}", verified.problems);
    assert_eq!(verified.pricing, PricingTerms::Itemised);
    let guest_view: BookingView = w
        .call::<_, Option<BookingView>>(GUEST, "get_booking", request.clone())
        .await
        .unwrap();
    assert!(guest_view.lifecycle.unwrap().actions.can_pay);

    // After acceptance the host doubles the price and drops the cleaning fee. New quotes follow
    // the listing; the accepted booking's terms and quote do not move, and still verify.
    let _: Record = w
        .call(
            HOST,
            "update_listing",
            update(&listing, &revision, 200.0, 0.0),
        )
        .await;
    w.sync().await;
    let fresh: PaymentQuote = w.call(GUEST, "quote_booking_payment", quote_input).await;
    assert_ne!(fresh.total, "651");
    assert_eq!(fresh.breakdown.cleaning_fee, "0");
    let after: Option<BookingPaymentView> =
        w.call(GUEST, "get_booking_payment", request.clone()).await;
    let after = after.unwrap();
    assert_eq!(after.terms, accepted.terms, "signed terms never change");
    assert_eq!(after.terms_hash, accepted.terms_hash);
    check(&after);
    let verified: QuoteVerification = w.call(GUEST, "verify_booking_quote", request).await;
    assert!(verified.problems.is_empty(), "{:?}", verified.problems);

    // A price beyond the supported maximum is refused when the listing is written.
    let mut too_big = listing_input(0.0);
    too_big.nightly_price = 2_000_000_000.0;
    assert_error_contains(
        w.c(HOST)
            .call_fallible::<_, Record>(&w.cells[HOST].zome("rentals"), "create_listing", too_big)
            .await,
        "at most",
    );
}
