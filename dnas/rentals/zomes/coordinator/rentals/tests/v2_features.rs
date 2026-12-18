use std::collections::BTreeMap;

use geo_utils::GeoPoint;
use holochain::prelude::*;
use holochain::sweettest::*;
use rentals::booking::{BlockDatesInput, BusyRange, CancelBookingInput, UnblockDatesInput};
use rentals::listing::{CreateListingInput, UpdateListingInput};
use rentals::message::{
    ConversationSummary, ConversationTarget, GetConversationsInput, MessageState,
    PrivateMessageView, SendPrivateMessageInput,
};
use rentals::review::CreateReviewInput;
use rentals::search::{SearchListingsInput, SearchListingsOutput, SearchMethod};
use rentals_integrity::{
    BookingDecision, CancellationPolicy, Listing, ListingDiscounts, ListingStatus, MessageKind,
    SpecialOffer,
};

mod common;
use common::*;

const LISBON_CENTER: GeoPoint = GeoPoint {
    lat: 38.7110,
    lng: -9.1390,
};

#[tokio::test(flavor = "multi_thread")]
async fn v2_listing_fields_sync_across_peers_and_validate() {
    let (conductors, cells) = setup(2).await;
    let (host, guest) = (conductors.get(0).unwrap(), conductors.get(1).unwrap());
    let (host_zome, guest_zome) = (cells[0].zome("rentals"), cells[1].zome("rentals"));

    let mut custom_day_prices = BTreeMap::new();
    custom_day_prices.insert("2026-12-24".to_string(), 195.0);
    custom_day_prices.insert("2026-12-31".to_string(), 240.0);

    let discounts = ListingDiscounts {
        weekly_percent: Some(10),
        monthly_percent: Some(25),
        special_offer: Some(SpecialOffer {
            label: "Winter Solstice".into(),
            percent: 15,
            valid_from: Some("2026-12-15".into()),
            valid_to: Some("2027-01-10".into()),
        }),
    };

    let created: Record = host
        .call(
            &host_zome,
            "create_listing",
            CreateListingInput {
                title: "Chiado Penthouse".into(),
                description: "Sunlit duplex overlooking the Tagus".into(),
                exact_location: LISBON_CENTER,
                public_area_resolution: None,
                private_details: None,
                access_details: None,
                max_guests: 6,
                nightly_price: 145.0,
                currency: "EUR".into(),
                cleaning_fee: 35.0,
                weekend_multiplier: Some(1.25),
                custom_day_prices: custom_day_prices.clone(),
                accepts_holofuel: true,
                nightly_price_hf: Some(420.0),
                discounts: Some(discounts.clone()),
                property_type: "Entire loft".into(),
                bedrooms: 3,
                beds: 4,
                bathrooms: 2.5,
                amenities: vec!["Fast Wi-Fi".into(), "Terrace".into(), "Workspace".into()],
                category: "City Loft".into(),
                cancellation_policy: CancellationPolicy::Moderate,
                host_name: Some("Sofia".into()),
                neighborhood: Some("Chiado, Lisbon".into()),
            },
        )
        .await;
    let listing_hash = created.action_address().clone();
    await_consistency(&cells).await.unwrap();

    // Agent B reads the v2 listing via get_listing and sees every field accurately.
    let fetched: Record = guest
        .call::<_, Option<Record>>(&guest_zome, "get_listing", listing_hash.clone())
        .await
        .expect("listing not found");
    let listing: Listing = fetched.entry().to_app_option().unwrap().unwrap();
    assert_eq!(listing.nightly_price, 145.0);
    assert_eq!(listing.currency, "EUR");
    assert_eq!(listing.cleaning_fee, 35.0);
    assert_eq!(listing.weekend_multiplier, Some(1.25));
    assert_eq!(listing.custom_day_prices, custom_day_prices);
    assert!(listing.accepts_holofuel);
    assert_eq!(listing.nightly_price_hf, Some(420.0));
    assert_eq!(listing.discounts, Some(discounts));
    assert_eq!(listing.property_type, "Entire loft");
    assert_eq!(listing.bedrooms, 3);
    assert_eq!(listing.beds, 4);
    assert_eq!(listing.bathrooms, 2.5);
    assert_eq!(
        listing.amenities,
        vec!["Fast Wi-Fi", "Terrace", "Workspace"]
    );
    assert_eq!(listing.category, "City Loft");
    assert_eq!(listing.cancellation_policy, CancellationPolicy::Moderate);
    assert_eq!(listing.host_name.as_deref(), Some("Sofia"));
    assert_eq!(listing.neighborhood.as_deref(), Some("Chiado, Lisbon"));

    // Agent A updates v2 fields and Agent B reads the updated version.
    let updated_discounts = ListingDiscounts {
        weekly_percent: Some(12),
        monthly_percent: Some(30),
        special_offer: None,
    };
    let _: Record = host
        .call(
            &host_zome,
            "update_listing",
            UpdateListingInput {
                original_listing_hash: listing_hash.clone(),
                previous_listing_hash: listing_hash.clone(),
                title: "Chiado Penthouse (Updated)".into(),
                description: "Freshly renovated".into(),
                max_guests: 6,
                status: ListingStatus::Active,
                nightly_price: Some(160.0),
                currency: Some("GBP".into()),
                cleaning_fee: Some(40.0),
                weekend_multiplier: Some(1.3),
                custom_day_prices: None,
                accepts_holofuel: Some(true),
                nightly_price_hf: Some(460.0),
                discounts: Some(updated_discounts.clone()),
                property_type: None,
                bedrooms: Some(3),
                beds: Some(5),
                bathrooms: Some(2.5),
                amenities: Some(vec!["Fast Wi-Fi".into(), "AC".into()]),
                category: None,
                cancellation_policy: Some(CancellationPolicy::Strict),
                host_name: None,
                neighborhood: None,
            },
        )
        .await;
    await_consistency(&cells).await.unwrap();

    let fetched_updated: Record = guest
        .call::<_, Option<Record>>(&guest_zome, "get_listing", listing_hash)
        .await
        .expect("updated listing not found");
    let updated: Listing = fetched_updated.entry().to_app_option().unwrap().unwrap();
    assert_eq!(updated.nightly_price, 160.0);
    assert_eq!(updated.currency, "GBP");
    assert_eq!(updated.cleaning_fee, 40.0);
    assert_eq!(updated.weekend_multiplier, Some(1.3));
    assert_eq!(updated.nightly_price_hf, Some(460.0));
    assert_eq!(updated.discounts, Some(updated_discounts));
    assert_eq!(updated.beds, 5);
    assert_eq!(updated.amenities, vec!["Fast Wi-Fi", "AC"]);
    assert_eq!(updated.cancellation_policy, CancellationPolicy::Strict);

    // Integrity validation rejects invalid currency and >90% discount.
    assert_error_contains(
        host.call_fallible::<_, Record>(
            &host_zome,
            "create_listing",
            CreateListingInput {
                title: "Bad Currency".into(),
                description: "Invalid".into(),
                exact_location: LISBON_CENTER,
                public_area_resolution: None,
                private_details: None,
                access_details: None,
                max_guests: 2,
                nightly_price: 100.0,
                currency: "BTC".into(),
                cleaning_fee: 0.0,
                weekend_multiplier: None,
                custom_day_prices: BTreeMap::new(),
                accepts_holofuel: false,
                nightly_price_hf: None,
                discounts: None,
                property_type: "Room".into(),
                bedrooms: 1,
                beds: 1,
                bathrooms: 1.0,
                amenities: vec![],
                category: "Unique".into(),
                cancellation_policy: CancellationPolicy::Flexible,
                host_name: None,
                neighborhood: None,
            },
        )
        .await,
        "currency must be one of",
    );

    assert_error_contains(
        host.call_fallible::<_, Record>(
            &host_zome,
            "create_listing",
            CreateListingInput {
                title: "Bad Discount".into(),
                description: "Invalid".into(),
                exact_location: LISBON_CENTER,
                public_area_resolution: None,
                private_details: None,
                access_details: None,
                max_guests: 2,
                nightly_price: 100.0,
                currency: "GBP".into(),
                cleaning_fee: 0.0,
                weekend_multiplier: None,
                custom_day_prices: BTreeMap::new(),
                accepts_holofuel: false,
                nightly_price_hf: None,
                discounts: Some(ListingDiscounts {
                    weekly_percent: Some(95),
                    monthly_percent: None,
                    special_offer: None,
                }),
                property_type: "Room".into(),
                bedrooms: 1,
                beds: 1,
                bathrooms: 1.0,
                amenities: vec![],
                category: "Unique".into(),
                cancellation_policy: CancellationPolicy::Flexible,
                host_name: None,
                neighborhood: None,
            },
        )
        .await,
        "weekly_percent must be between 0 and 90",
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn guest_can_withdraw_pending_booking_but_not_accepted_or_by_host() {
    let (conductors, cells) = setup(2).await;
    let (host, guest) = (conductors.get(0).unwrap(), conductors.get(1).unwrap());
    let (host_zome, guest_zome) = (cells[0].zome("rentals"), cells[1].zome("rentals"));

    let listing = create_listing(host, &cells[0], "Principe Real Flat", 38.7160, -9.1480).await;
    await_consistency(&cells).await.unwrap();

    let pending_req = request_booking(guest, &cells[1], &listing, 10, 13).await;
    let accepted_req = request_booking(guest, &cells[1], &listing, 20, 23).await;
    await_consistency(&cells).await.unwrap();

    // Host (non-guest) cannot withdraw the guest's booking request.
    assert_error_contains(
        host.call_fallible::<_, Record>(
            &host_zome,
            "withdraw_booking_request",
            pending_req.clone(),
        )
        .await,
        "Only the guest",
    );

    // Host accepts the second request.
    let _: Record = host
        .call(
            &host_zome,
            "respond_to_booking",
            response_input(&accepted_req, BookingDecision::Accepted),
        )
        .await;
    await_consistency(&cells).await.unwrap();

    // Guest cannot withdraw an already Accepted booking.
    assert_error_contains(
        guest
            .call_fallible::<_, Record>(
                &guest_zome,
                "withdraw_booking_request",
                accepted_req.clone(),
            )
            .await,
        "already been accepted",
    );

    // Guest withdraws their Pending booking cleanly.
    let _: Record = guest
        .call(&guest_zome, "withdraw_booking_request", pending_req.clone())
        .await;
    await_consistency(&cells).await.unwrap();

    // Host sees the booking as Withdrawn and cannot accept it afterwards.
    let host_view = get_booking(host, &host_zome, &pending_req).await;
    assert_eq!(
        host_view.response.as_ref().map(|r| r.decision),
        Some(BookingDecision::Withdrawn)
    );
    assert_error_contains(
        host.call_fallible::<_, Record>(
            &host_zome,
            "respond_to_booking",
            response_input(&pending_req, BookingDecision::Accepted),
        )
        .await,
        "withdrawn",
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn host_manual_date_blocks_sync_to_busy_ranges_and_search() {
    let (conductors, cells) = setup(2).await;
    let (host, guest) = (conductors.get(0).unwrap(), conductors.get(1).unwrap());
    let (host_zome, guest_zome) = (cells[0].zome("rentals"), cells[1].zome("rentals"));

    let listing = create_listing(host, &cells[0], "Santos Studio", 38.7070, -9.1520).await;
    await_consistency(&cells).await.unwrap();

    let block_start = days_from_now(30);
    let block_end = days_from_now(36);

    // Guest (non-host) cannot block dates on the host's listing.
    assert_error_contains(
        guest
            .call_fallible::<_, Record>(
                &guest_zome,
                "block_dates",
                BlockDatesInput {
                    listing_hash: listing.clone(),
                    check_in: block_start,
                    check_out: block_end,
                    note: "Unauthorized".into(),
                },
            )
            .await,
        "Only the listing's host",
    );

    // Host blocks days 30..36.
    let _: Record = host
        .call(
            &host_zome,
            "block_dates",
            BlockDatesInput {
                listing_hash: listing.clone(),
                check_in: block_start,
                check_out: block_end,
                note: "Family visit".into(),
            },
        )
        .await;
    await_consistency(&cells).await.unwrap();

    // Agent B sees the blocked range in get_busy_ranges_for_listing & get_host_blocked_ranges.
    let busy: Vec<BusyRange> = guest
        .call(&guest_zome, "get_busy_ranges_for_listing", listing.clone())
        .await;
    assert_eq!(busy.len(), 1);
    assert_eq!(busy[0].check_in, block_start);
    assert_eq!(busy[0].check_out, block_end);

    let blocked_only: Vec<BusyRange> = guest
        .call(&guest_zome, "get_host_blocked_ranges", listing.clone())
        .await;
    assert_eq!(blocked_only.len(), 1);

    // Agent B's search_listings excludes the listing for overlapping dates (days 32..34)...
    let mid_start = days_from_now(32);
    let mid_end = days_from_now(34);
    let blocked_search: SearchListingsOutput = guest
        .call(
            &guest_zome,
            "search_listings",
            SearchListingsInput {
                center: GeoPoint {
                    lat: 38.7070,
                    lng: -9.1520,
                },
                radius_km: 5.0,
                method: SearchMethod::Both,
                limit: None,
                local_only: false,
                min_guests: None,
                max_guests: None,
                available_check_in: Some(mid_start),
                available_check_out: Some(mid_end),
            },
        )
        .await;
    assert!(blocked_search.matches.is_empty());

    // ...and includes it for non-overlapping dates (days 5..8).
    let open_search: SearchListingsOutput = guest
        .call(
            &guest_zome,
            "search_listings",
            SearchListingsInput {
                center: GeoPoint {
                    lat: 38.7070,
                    lng: -9.1520,
                },
                radius_km: 5.0,
                method: SearchMethod::Both,
                limit: None,
                local_only: false,
                min_guests: None,
                max_guests: None,
                available_check_in: Some(days_from_now(5)),
                available_check_out: Some(days_from_now(8)),
            },
        )
        .await;
    assert_eq!(open_search.matches.len(), 1);
    assert_eq!(open_search.matches[0].listing.title, "Santos Studio");

    // Host unblocks the middle window (days 32..34), splitting into [30..32) and [34..36).
    let remaining: Vec<BusyRange> = host
        .call(
            &host_zome,
            "unblock_dates",
            UnblockDatesInput {
                listing_hash: listing.clone(),
                check_in: mid_start,
                check_out: mid_end,
            },
        )
        .await;
    assert_eq!(remaining.len(), 2);
    await_consistency(&cells).await.unwrap();

    // Now days 32..34 are searchable again for Agent B!
    let reopened_search: SearchListingsOutput = guest
        .call(
            &guest_zome,
            "search_listings",
            SearchListingsInput {
                center: GeoPoint {
                    lat: 38.7070,
                    lng: -9.1520,
                },
                radius_km: 5.0,
                method: SearchMethod::Both,
                limit: None,
                local_only: false,
                min_guests: None,
                max_guests: None,
                available_check_in: Some(mid_start),
                available_check_out: Some(mid_end),
            },
        )
        .await;
    assert_eq!(reopened_search.matches.len(), 1);

    // Host unblocks the entire span [30..36) -> zero blocked ranges left.
    let after_clear: Vec<BusyRange> = host
        .call(
            &host_zome,
            "unblock_dates",
            UnblockDatesInput {
                listing_hash: listing.clone(),
                check_in: block_start,
                check_out: block_end,
            },
        )
        .await;
    assert!(after_clear.is_empty());
    await_consistency(&cells).await.unwrap();

    let guest_busy_after: Vec<BusyRange> = guest
        .call(&guest_zome, "get_busy_ranges_for_listing", listing)
        .await;
    assert!(guest_busy_after.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn p2p_messages_sync_across_peers_even_on_declined_requests() {
    let (conductors, cells) = setup(3).await;
    let (host, guest, bystander) = (
        conductors.get(0).unwrap(),
        conductors.get(1).unwrap(),
        conductors.get(2).unwrap(),
    );
    let (host_zome, guest_zome, bystander_zome) = (
        cells[0].zome("rentals"),
        cells[1].zome("rentals"),
        cells[2].zome("rentals"),
    );

    let listing = create_listing(host, &cells[0], "Bica Terrace", 38.7095, -9.1465).await;
    await_consistency(&cells).await.unwrap();

    let req = request_booking(guest, &cells[1], &listing, 14, 17).await;
    await_consistency(&cells).await.unwrap();

    // Host declines the booking request.
    let _: Record = host
        .call(
            &host_zome,
            "respond_to_booking",
            response_input(&req, BookingDecision::Declined),
        )
        .await;
    await_consistency(&cells).await.unwrap();

    // Guest sends a follow-up message on the declined request, privately.
    let target = ConversationTarget::Booking {
        request_hash: req.clone(),
    };
    let sent: PrivateMessageView = guest
        .call(
            &guest_zome,
            "send_private_message",
            SendPrivateMessageInput {
                target: target.clone(),
                body: "Thanks! Are the following weekend dates open instead?".into(),
                message_id: None,
            },
        )
        .await;
    assert!(sent.from_me);
    assert_eq!(sent.recipient, cells[0].agent_pubkey().clone());
    await_consistency(&cells).await.unwrap();

    // Third party cannot post into, or read, the host–guest booking conversation.
    assert_error_contains(
        bystander
            .call_fallible::<_, PrivateMessageView>(
                &bystander_zome,
                "send_private_message",
                SendPrivateMessageInput {
                    target: target.clone(),
                    body: "Intruding message".into(),
                    message_id: None,
                },
            )
            .await,
        "Only the listing's host and this conversation's guest",
    );

    // Host reads the request note (sent privately with the request) and the follow-up, by
    // booking and through its conversation list.
    let by_booking = booking_conversation(host, &host_zome, &req).await;
    assert_eq!(
        bodies(&by_booking.messages),
        vec![
            "Hello!".to_string(),
            "Thanks! Are the following weekend dates open instead?".to_string()
        ]
    );
    assert!(matches!(
        by_booking.messages[0].content,
        MessageState::Readable {
            kind: MessageKind::BookingRequestNote,
            ..
        }
    ));
    assert_eq!(by_booking.unread_count, 2);
    let inbox: Vec<ConversationSummary> = host
        .call(
            &host_zome,
            "get_private_conversations",
            GetConversationsInput::default(),
        )
        .await;
    assert_eq!(inbox.len(), 1);
    assert_eq!((inbox[0].message_count, inbox[0].unread_count), (2, 2));

    // Host replies and Guest reads the full 3-message conversation.
    let _: PrivateMessageView = host
        .call(
            &host_zome,
            "send_private_message",
            SendPrivateMessageInput {
                target: target.clone(),
                body: "Yes! Feel free to request next Friday to Sunday.".into(),
                message_id: None,
            },
        )
        .await;
    await_consistency(&cells).await.unwrap();

    let guest_thread = booking_conversation(guest, &guest_zome, &req).await;
    assert_eq!(guest_thread.messages.len(), 3);
    assert_eq!(
        bodies(&guest_thread.messages)[2],
        "Yes! Feel free to request next Friday to Sunday."
    );
    // The public request carries no note.
    assert_eq!(
        get_booking(bystander, &bystander_zome, &req)
            .await
            .request
            .message,
        ""
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn reviews_rejected_before_check_out_and_accepted_after_check_out() {
    let (conductors, cells) = setup(2).await;
    let (host, guest) = (conductors.get(0).unwrap(), conductors.get(1).unwrap());
    let (host_zome, guest_zome) = (cells[0].zome("rentals"), cells[1].zome("rentals"));

    let listing = create_listing(host, &cells[0], "Lapa Courtyard", 38.7120, -9.1600).await;
    await_consistency(&cells).await.unwrap();

    let future_req = request_booking(guest, &cells[1], &listing, 3, 6).await;
    let past_req = request_booking(guest, &cells[1], &listing, -5, -2).await;
    await_consistency(&cells).await.unwrap();

    let _: Record = host
        .call(
            &host_zome,
            "respond_to_booking",
            response_input(&future_req, BookingDecision::Accepted),
        )
        .await;
    let _: Record = host
        .call(
            &host_zome,
            "respond_to_booking",
            response_input(&past_req, BookingDecision::Accepted),
        )
        .await;
    await_consistency(&cells).await.unwrap();

    // Reviewing before check-out is rejected.
    assert_error_contains(
        guest
            .call_fallible::<_, Record>(
                &guest_zome,
                "create_review",
                CreateReviewInput {
                    booking_request_hash: future_req,
                    rating: 5,
                    text: "Too early".into(),
                },
            )
            .await,
        "checked out",
    );

    // Reviewing after check-out succeeds.
    let _: Record = guest
        .call(
            &guest_zome,
            "create_review",
            CreateReviewInput {
                booking_request_hash: past_req,
                rating: 5,
                text: "Wonderful stay!".into(),
            },
        )
        .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_upcoming_accepted_booking_frees_dates_and_rejects_third_parties() {
    let (conductors, cells) = setup(3).await;
    let (host, guest, other) = (
        conductors.get(0).unwrap(),
        conductors.get(1).unwrap(),
        conductors.get(2).unwrap(),
    );
    let (host_zome, guest_zome, other_zome) = (
        cells[0].zome("rentals"),
        cells[1].zome("rentals"),
        cells[2].zome("rentals"),
    );

    let listing = create_listing(host, &cells[0], "Estrela Garden Flat", 38.7145, -9.1585).await;
    await_consistency(&cells).await.unwrap();

    let req = request_booking(guest, &cells[1], &listing, 15, 20).await;
    await_consistency(&cells).await.unwrap();
    let _: Record = host
        .call(
            &host_zome,
            "respond_to_booking",
            response_input(&req, BookingDecision::Accepted),
        )
        .await;
    await_consistency(&cells).await.unwrap();

    // Dates are currently blocked for other guests.
    let busy_before: Vec<BusyRange> = other
        .call(&other_zome, "get_busy_ranges_for_listing", listing.clone())
        .await;
    assert_eq!(busy_before.len(), 1);

    let blocked_search: SearchListingsOutput = other
        .call(
            &other_zome,
            "search_listings",
            SearchListingsInput {
                center: GeoPoint {
                    lat: 38.7145,
                    lng: -9.1585,
                },
                radius_km: 5.0,
                method: SearchMethod::Both,
                limit: None,
                local_only: false,
                min_guests: None,
                max_guests: None,
                available_check_in: Some(days_from_now(16)),
                available_check_out: Some(days_from_now(18)),
            },
        )
        .await;
    assert!(blocked_search.matches.is_empty());

    // Third party cannot cancel someone else's booking.
    assert_error_contains(
        other
            .call_fallible::<_, Record>(
                &other_zome,
                "cancel_booking",
                CancelBookingInput {
                    booking_request_hash: req.clone(),
                    reason: Some("Not my booking".into()),
                },
            )
            .await,
        "Only the booking guest or listing host",
    );

    // Guest cancels the upcoming accepted booking.
    let _: Record = guest
        .call(
            &guest_zome,
            "cancel_booking",
            CancelBookingInput {
                booking_request_hash: req.clone(),
                reason: Some("Flight rescheduled".into()),
            },
        )
        .await;
    await_consistency(&cells).await.unwrap();

    // Host sees the booking as Cancelled. The reason is not on the public response: it reached
    // the host in the booking's private conversation.
    let host_view = get_booking(host, &host_zome, &req).await;
    assert_eq!(
        host_view.response.as_ref().map(|r| r.decision),
        Some(BookingDecision::Cancelled)
    );
    assert_eq!(
        host_view.response.as_ref().map(|r| r.note.as_str()),
        Some("")
    );
    let conversation = booking_conversation(host, &host_zome, &req).await;
    let reason = conversation.messages.last().unwrap();
    assert!(
        matches!(&reason.content, MessageState::Readable { kind: MessageKind::CancellationReason, body, .. } if body == "Flight rescheduled"),
        "{reason:?}"
    );
    let outsider = get_booking(other, &other_zome, &req).await;
    assert!(!format!("{outsider:?}").contains("Flight rescheduled"));

    // Dates are immediately released in both get_busy_ranges_for_listing and search_listings.
    let busy_after: Vec<BusyRange> = other
        .call(&other_zome, "get_busy_ranges_for_listing", listing.clone())
        .await;
    assert!(busy_after.is_empty());

    let reopened_search: SearchListingsOutput = other
        .call(
            &other_zome,
            "search_listings",
            SearchListingsInput {
                center: GeoPoint {
                    lat: 38.7145,
                    lng: -9.1585,
                },
                radius_km: 5.0,
                method: SearchMethod::Both,
                limit: None,
                local_only: false,
                min_guests: None,
                max_guests: None,
                available_check_in: Some(days_from_now(16)),
                available_check_out: Some(days_from_now(18)),
            },
        )
        .await;
    assert_eq!(reopened_search.matches.len(), 1);

    // Host can now accept a new booking on those exact same dates.
    let replacement = request_booking(other, &cells[2], &listing, 15, 20).await;
    await_consistency(&cells).await.unwrap();
    let _: Record = host
        .call(
            &host_zome,
            "respond_to_booking",
            response_input(&replacement, BookingDecision::Accepted),
        )
        .await;
}
