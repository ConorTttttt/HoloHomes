//! Attacks by peers running a modified app. Each one worked against an earlier version.

use geo_utils::GeoPoint;
use hostile_peer::{RawEntry, RawLink, RawSeal};
use holochain::prelude::*;
use holochain::sweettest::*;
use rentals::booking::{BookingInbox, BookingView, MAX_PENDING_PER_GUEST};
use rentals::photo::{GetListingPhotosInput, ListingPhotos};
use rentals::review::{CreateReviewInput, ListingReviews};
use rentals_integrity::*;

mod common;
use common::*;

/// Adds the hostile coordinator to one node. The DNA hash, and so the network, is unchanged.
async fn turn_hostile(conductor: &SweetConductor, cell: &SweetCell) -> SweetZome {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../../../target/wasm32-unknown-unknown/release/hostile_peer.wasm"
    );
    let wasm: DnaWasm = std::fs::read(path)
        .expect("run `npm run build:happ` first")
        .into();
    let wasm = DnaWasmHashed::from_content(wasm).await;
    let zome: CoordinatorZomeDef = ZomeDef::Wasm(WasmZomeDef {
        wasm_hash: wasm.hash.clone(),
        dependencies: vec!["rentals_integrity".into()],
    })
    .into();
    conductor
        .raw_handle()
        .update_coordinators(
            cell.cell_id().clone(),
            vec![("hostile_peer".into(), zome)],
            vec![wasm],
        )
        .await
        .unwrap();
    cell.zome("hostile_peer")
}

fn encode<T>(value: T) -> Vec<u8>
where
    SerializedBytes: TryFrom<T, Error = SerializedBytesError>,
{
    SerializedBytes::try_from(value).unwrap().bytes().clone()
}

fn raw_entry<T>(entry_type: UnitEntryTypes, entry: T) -> RawEntry
where
    SerializedBytes: TryFrom<T, Error = SerializedBytesError>,
{
    RawEntry {
        entry_index: entry_type as u8,
        bytes: encode(entry),
    }
}

fn raw_link(base: &ActionHash, target: &ActionHash, link_type: LinkTypes, tag: Vec<u8>) -> RawLink {
    RawLink {
        base: base.clone().into(),
        target: target.clone().into(),
        link_type: link_type as u8,
        tag,
        times: 1,
    }
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|window| window == needle)
}

#[tokio::test(flavor = "multi_thread")]
async fn only_the_host_can_read_a_booking_request() {
    let (conductors, cells) = setup(3).await;
    let [host, guest, eve] = [0, 1, 2].map(|i| conductors.get(i).unwrap());
    let [host_zome, guest_zome, eve_zome] = [0, 1, 2].map(|i| cells[i].zome("rentals"));

    let listing = create_listing(host, &cells[0], "Alfama flat", 38.7139, -9.1300).await;
    await_consistency(&cells).await.unwrap();
    let mut input = booking_input(&listing, 10, 14);
    input.message = "travelling with my kids".into();
    let request: Record = guest.call(&guest_zome, "request_booking", input).await;
    let request_hash = request.action_address().clone();
    await_consistency(&cells).await.unwrap();

    // What the network stores does not contain the message.
    let stored = encode(request.entry().as_option().unwrap().clone());
    assert!(!contains(&stored, b"kids"));

    // Eve can find the request but not open it, and is refused the host's inbox.
    let seen_by_eve = get_booking(eve, &eve_zome, &request_hash).await;
    assert_eq!(seen_by_eve.details, None);
    assert_error_contains(
        eve.call_fallible::<_, BookingInbox>(
            &eve_zome,
            "get_booking_requests_for_listing",
            listing.clone(),
        )
        .await,
        "Only the host",
    );

    // The guest and the host can.
    let seen_by_guest = get_booking(guest, &guest_zome, &request_hash).await;
    assert_eq!(seen_by_guest.details.unwrap().message, "travelling with my kids");
    let inbox = get_inbox(host, &host_zome, &listing).await;
    let details = inbox.bookings[0].details.clone().unwrap();
    assert_eq!(details.message, "travelling with my kids");

    // Nor can Eve read the address the host sends back.
    let mut answer = response_input(&request_hash, BookingDecision::Accepted);
    answer.note = "key is with the neighbour".into();
    let response: Record = host.call(&host_zome, "respond_to_booking", answer).await;
    await_consistency(&cells).await.unwrap();
    let stored = encode(response.entry().as_option().unwrap().clone());
    assert!(!contains(&stored, b"neighbour") && !contains(&stored, TEST_ADDRESS.as_bytes()));
    assert_eq!(get_booking(eve, &eve_zome, &request_hash).await.reply, None);
    let reply = get_booking(guest, &guest_zome, &request_hash).await.reply.unwrap();
    assert_eq!(reply.note, "key is with the neighbour");
    let address = reply.address.unwrap();
    assert_eq!(address.address, TEST_ADDRESS);
    assert_eq!(address.location, GeoPoint { lat: 38.7139, lng: -9.1300 });
}

#[tokio::test(flavor = "multi_thread")]
async fn a_hostile_guest_cannot_break_or_block_the_host() {
    let (conductors, cells) = setup(3).await;
    let [host, evil, honest] = [0, 1, 2].map(|i| conductors.get(i).unwrap());
    let host_zome = cells[0].zome("rentals");
    let host_key = cells[0].agent_pubkey().clone();

    let listing = create_listing(host, &cells[0], "Baixa loft", 38.7110, -9.1390).await;
    await_consistency(&cells).await.unwrap();
    let accepted = request_booking(evil, &cells[1], &listing, 10, 12).await;
    await_consistency(&cells).await.unwrap();
    let _: Record = host
        .call(&host_zome, "respond_to_booking", response_input(&accepted, BookingDecision::Accepted))
        .await;
    await_consistency(&cells).await.unwrap();

    // Deleting an accepted request used to stop the host accepting anyone else, ever.
    let hostile = turn_hostile(evil, &cells[1]).await;
    assert_error_contains(
        evil.call_fallible::<_, ActionHash>(&hostile, "raw_delete", accepted).await,
        "permanent",
    );

    // One request with an undisplayable date used to take down the host's whole inbox. Now
    // validation cannot see the date, so the host has to cope with that and with plain garbage.
    let extreme = 9_000_000_000_000_000_000;
    let details = BookingDetails {
        stay: Stay {
            check_in: Timestamp::from_micros(extreme),
            check_out: Timestamp::from_micros(extreme + 2 * DAY_MICROS),
        },
        guests: 2,
        message: "x".into(),
    };
    let extreme_box: SealedBox = evil
        .call(&hostile, "raw_seal", RawSeal { recipient: host_key.clone(), bytes: encode(details) })
        .await;
    let not_details: SealedBox = evil
        .call(&hostile, "raw_seal", RawSeal { recipient: host_key, bytes: vec![0xC1; 40] })
        .await;
    let garbage = |length| SealedBox::new([7; 24].into(), vec![0; length]);
    let mut poison = Vec::new();
    for sealed_details in [extreme_box, not_details, garbage(100), garbage(0)] {
        let request = BookingRequest { listing_hash: listing.clone(), sealed_details };
        let hash: ActionHash = evil
            .call(&hostile, "raw_create", raw_entry(UnitEntryTypes::BookingRequest, request))
            .await;
        let link = raw_link(&listing, &hash, LinkTypes::ListingToBookingRequests, vec![]);
        // Linking it repeatedly must not multiply it either.
        let _: () = evil.call(&hostile, "raw_link", RawLink { times: 3, ..link }).await;
        poison.push(hash);
    }
    // Encrypted data cannot be used to store arbitrary amounts.
    let oversized = BookingRequest {
        listing_hash: listing.clone(),
        sealed_details: garbage(MAX_SEALED_BYTES + 1),
    };
    assert_error_contains(
        evil.call_fallible::<_, ActionHash>(
            &hostile,
            "raw_create",
            raw_entry(UnitEntryTypes::BookingRequest, oversized),
        )
        .await,
        "Encrypted data is limited",
    );

    let honest_request = request_booking(honest, &cells[2], &listing, 20, 22).await;
    await_consistency(&cells).await.unwrap();

    let inbox = get_inbox(host, &host_zome, &listing).await;
    assert_eq!(inbox.bookings.len(), 4 + 1 + 1, "poison, honest, already accepted");
    let find = |hash: &ActionHash| -> &BookingView {
        inbox.bookings.iter().find(|view| &view.request_hash == hash).unwrap()
    };
    for hash in &poison {
        assert_eq!(find(hash).details, None);
    }
    assert!(find(&honest_request).details.is_some());

    assert_error_contains(
        host.call_fallible::<_, Record>(
            &host_zome,
            "respond_to_booking",
            response_input(&poison[2], BookingDecision::Accepted),
        )
        .await,
        "cannot be read",
    );
    let _: Record = host
        .call(&host_zome, "respond_to_booking", response_input(&poison[2], BookingDecision::Declined))
        .await;
    let _: Record = host
        .call(&host_zome, "respond_to_booking", response_input(&honest_request, BookingDecision::Accepted))
        .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn one_guest_cannot_flood_a_hosts_inbox() {
    let (conductors, cells) = setup(3).await;
    let [host, evil, honest] = [0, 1, 2].map(|i| conductors.get(i).unwrap());
    let host_zome = cells[0].zome("rentals");
    let listing = create_listing(host, &cells[0], "Baixa loft", 38.7110, -9.1390).await;
    await_consistency(&cells).await.unwrap();

    let flood = MAX_PENDING_PER_GUEST as i64 + 4;
    for day in 0..flood {
        request_booking(evil, &cells[1], &listing, 10 + day, 11 + day).await;
    }
    let honest_request = request_booking(honest, &cells[2], &listing, 5, 7).await;
    await_consistency(&cells).await.unwrap();

    let inbox = get_inbox(host, &host_zome, &listing).await;
    assert_eq!(inbox.bookings.len(), MAX_PENDING_PER_GUEST + 1);
    assert_eq!(inbox.hidden_pending, 4);
    assert!(inbox.bookings.iter().any(|view| view.request_hash == honest_request));

    // Answering one lets the next through.
    let _: Record = host
        .call(
            &host_zome,
            "respond_to_booking",
            response_input(&inbox.bookings[0].request_hash, BookingDecision::Declined),
        )
        .await;
    await_consistency(&cells).await.unwrap();
    assert_eq!(get_inbox(host, &host_zome, &listing).await.hidden_pending, 3);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_guest_gets_one_review_per_stay() {
    let (conductors, cells) = setup(2).await;
    let [host, evil] = [0, 1].map(|i| conductors.get(i).unwrap());
    let host_zome = cells[0].zome("rentals");
    let listing = create_listing(host, &cells[0], "Good place", 38.7110, -9.1390).await;
    await_consistency(&cells).await.unwrap();

    let (stay, check_out) = request_booking_ending_soon(evil, &cells[1], &listing).await;
    await_consistency(&cells).await.unwrap();
    let _: Record = host
        .call(&host_zome, "respond_to_booking", response_input(&stay, BookingDecision::Accepted))
        .await;
    await_consistency(&cells).await.unwrap();
    wait_until(check_out).await;
    let review: Record = evil
        .call(
            &cells[1].zome("rentals"),
            "create_review",
            CreateReviewInput { booking_request_hash: stay.clone(), rating: 3, text: "ok".into() },
        )
        .await;

    // Link the same review over and over, then write another one for the same stay.
    let hostile = turn_hostile(evil, &cells[1]).await;
    let tag = |rating| encode(ReviewTag { booking_request_hash: stay.clone(), rating });
    let link = |hash: &ActionHash, tag| raw_link(&listing, hash, LinkTypes::ListingToReviews, tag);
    let _: () = evil
        .call(&hostile, "raw_link", RawLink { times: 40, ..link(review.action_address(), tag(3)) })
        .await;
    let mut second: Review = review.entry().to_app_option().unwrap().unwrap();
    second.rating = 1;
    let second: ActionHash = evil
        .call(&hostile, "raw_create", raw_entry(UnitEntryTypes::Review, second))
        .await;
    let _: () = evil.call(&hostile, "raw_link", link(&second, tag(1))).await;

    // The tag is what readers count, so it cannot disagree with the review.
    let other_booking = ReviewTag { booking_request_hash: listing.clone(), rating: 1 };
    for lie in [tag(5), encode(other_booking), vec![]] {
        assert_error_contains(
            evil.call_fallible::<_, ()>(&hostile, "raw_link", link(&second, lie)).await,
            "review link tag must carry",
        );
    }
    await_consistency(&cells).await.unwrap();

    let reviews: ListingReviews = host.call(&host_zome, "get_reviews_for_listing", listing).await;
    assert_eq!(reviews.summary.review_count, 1);
    assert_eq!(reviews.summary.average_rating, Some(3.0));
    assert_eq!(reviews.reviews.len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_hostile_host_is_held_to_the_rules() {
    let (conductors, cells) = setup(2).await;
    let [evil, guest] = [0, 1].map(|i| conductors.get(i).unwrap());
    let lisbon = create_listing(evil, &cells[0], "Lisbon flat", 38.7110, -9.1390).await;
    let oslo = create_listing(evil, &cells[0], "Oslo flat", 59.9139, 10.7522).await;
    await_consistency(&cells).await.unwrap();
    let request = request_booking(guest, &cells[1], &lisbon, 10, 12).await;
    await_consistency(&cells).await.unwrap();

    let listing_record: Option<Record> = guest
        .call(&cells[1].zome("rentals"), "get_listing", lisbon.clone())
        .await;
    let published: Listing = listing_record.unwrap().entry().to_app_option().unwrap().unwrap();

    let hostile = turn_hostile(evil, &cells[0]).await;

    // Swapping one listing for another in a different city.
    assert_error_contains(
        evil.call_fallible::<_, ()>(
            &hostile,
            "raw_link",
            raw_link(&lisbon, &oslo, LinkTypes::ListingUpdates, vec![]),
        )
        .await,
        "update of that same listing",
    );

    // Publishing an exact location, as an old or modified app would.
    let exact = Listing { location: GeoPoint { lat: 38.7110, lng: -9.1390 }, ..published };
    assert_error_contains(
        evil.call_fallible::<_, ActionHash>(
            &hostile,
            "raw_create",
            raw_entry(UnitEntryTypes::Listing, exact),
        )
        .await,
        "not its exact location",
    );

    // A photo that is really a link to the host's own server.
    let beacon = ListingPhoto {
        listing_hash: lisbon.clone(),
        jpeg: b"https://attacker.example/pixel.png".to_vec(),
        caption: String::new(),
        sort_order: 0,
    };
    assert_error_contains(
        evil.call_fallible::<_, ActionHash>(
            &hostile,
            "raw_create",
            raw_entry(UnitEntryTypes::ListingPhoto, beacon),
        )
        .await,
        "must be JPEG",
    );

    // Accepting a stay that is already over, to review it straight away.
    let stay = |from, to| Stay { check_in: days_from_now(from), check_out: days_from_now(to) };
    let response = |stay| BookingResponse {
        request_hash: request.clone(),
        listing_hash: lisbon.clone(),
        decision: BookingDecision::Accepted,
        stay,
        sealed_reply: SealedBox::new([0; 24].into(), vec![]),
    };
    for (stay, reason) in [(Some(stay(-4, -2)), "in the past"), (None, "carries a stay exactly when")] {
        assert_error_contains(
            evil.call_fallible::<_, ActionHash>(
                &hostile,
                "raw_create",
                raw_entry(UnitEntryTypes::BookingResponse, response(stay)),
            )
            .await,
            reason,
        );
    }

    // Accepting other nights than the guest asked for is valid, but the guest can tell.
    let other_nights = stay(20, 22);
    let accepted = response(Some(other_nights));
    let tag = encode(other_nights);
    let accepted: ActionHash = evil
        .call(&hostile, "raw_create", raw_entry(UnitEntryTypes::BookingResponse, accepted))
        .await;
    let _: () = evil
        .call(
            &hostile,
            "raw_link",
            raw_link(&request, &accepted, LinkTypes::BookingRequestToResponse, vec![]),
        )
        .await;
    await_consistency(&cells).await.unwrap();
    let view = get_booking(guest, &cells[1].zome("rentals"), &request).await;
    assert_eq!(view.stay, Some(other_nights));
    assert!(!view.details.unwrap().stay.overlaps(&other_nights));

    // Nobody but the host can fill up a listing's calendar.
    let hostile_guest = turn_hostile(guest, &cells[1]).await;
    assert_error_contains(
        guest
            .call_fallible::<_, ()>(
                &hostile_guest,
                "raw_link",
                raw_link(&lisbon, &accepted, LinkTypes::ListingToStays, tag),
            )
            .await,
        "Only the host can add stays",
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn photos_reach_other_peers_one_per_slot() {
    let (conductors, cells) = setup(2).await;
    let [host, guest] = [0, 1].map(|i| conductors.get(i).unwrap());
    let listing = create_listing(host, &cells[0], "Baixa loft", 38.7110, -9.1390).await;
    for (sort_order, caption) in [(1, "kitchen"), (0, "old cover"), (0, "cover")] {
        let _: ActionHash = host
            .call(
                &cells[0].zome("rentals"),
                "add_listing_photo",
                rentals::photo::AddListingPhotoInput {
                    listing_hash: listing.clone(),
                    jpeg: tiny_jpeg(),
                    caption: caption.into(),
                    sort_order,
                },
            )
            .await;
    }
    await_consistency(&cells).await.unwrap();

    let get = |limit| GetListingPhotosInput { listing_hash: listing.clone(), limit };
    let captions = |found: &ListingPhotos| -> Vec<String> {
        found.photos.iter().map(|photo| photo.caption.clone()).collect()
    };
    let guest_zome = cells[1].zome("rentals");
    let all: ListingPhotos = guest.call(&guest_zome, "get_listing_photos", get(None)).await;
    assert_eq!(captions(&all), ["cover", "kitchen"]);
    assert_eq!(all.photos[0].jpeg, tiny_jpeg());
    let cover: ListingPhotos = guest.call(&guest_zome, "get_listing_photos", get(Some(1))).await;
    assert_eq!((captions(&cover), cover.total), (vec!["cover".to_string()], 2));
}
