//! The canonical booking lifecycle across agents, on real conductors.
//!
//! The escrow executor here is a fourth agent that records its outcomes on HoloHomes, exactly
//! as the real executor does after running the Unyt agreement. No Unyt network runs in these
//! tests: they check what HoloHomes derives from the signed records (the Unyt side is covered
//! by `unyt/test/live`). Dates in the past give deterministic deadlines without a fake clock.

use std::collections::BTreeMap;
use std::time::Duration;

use geo_utils::GeoPoint;
use holochain::prelude::*;
use holochain::sweettest::*;
use rentals::booking::{BookingView, BusyRange, CancelBookingInput, RequestBookingInput};
use rentals::lifecycle::{
    BookingLifecycle, CancellationRoute, EscrowApplicability, LifecycleStatus, Party,
};
use rentals::listing::CreateListingInput;
use rentals::payment::{
    AcceptWithEscrowInput, AcceptWithEscrowOutput, PaymentStatus, RecordBookingEventInput,
};
use rentals::review::CreateReviewInput;
use rentals_integrity::{BookingDecision, BookingEventKind, CancellationPolicy, EscrowService};

mod common;
use common::*;

struct World {
    conductors: SweetConductorBatch,
    cells: Vec<SweetCell>,
}

impl World {
    async fn new() -> Self {
        let (conductors, cells) = setup(4).await;
        Self { conductors, cells }
    }
    fn c(&self, i: usize) -> &SweetConductor {
        self.conductors.get(i).unwrap()
    }
    fn z(&self, i: usize) -> SweetZome {
        self.cells[i].zome("rentals")
    }
    async fn sync(&self) {
        await_consistency(&self.cells).await.unwrap();
    }
    async fn call<I, O>(&self, who: usize, f: &str, input: I) -> O
    where
        I: serde::Serialize + std::fmt::Debug,
        O: serde::de::DeserializeOwned + std::fmt::Debug,
    {
        self.c(who).call(&self.z(who), f, input).await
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
    async fn view(&self, who: usize, request: &ActionHash) -> BookingView {
        self.call::<_, Option<BookingView>>(who, "get_booking", request.clone())
            .await
            .expect("booking not found")
    }
    async fn lc(&self, who: usize, request: &ActionHash) -> BookingLifecycle {
        self.view(who, request)
            .await
            .lifecycle
            .expect("a lifecycle")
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
    async fn busy(&self, who: usize, listing: &ActionHash) -> Vec<BusyRange> {
        self.call(who, "get_booking_busy_ranges_for_listing", listing.clone())
            .await
    }
}

const HOST: usize = 0;
const GUEST: usize = 1;
const EXEC: usize = 2;
const OTHER: usize = 3;

fn b64ish(prefix: &str, n: u8) -> String {
    format!("{prefix}{}", (b'A' + n % 26) as char).repeat(1) + &"A".repeat(53 - prefix.len() - 1)
}

async fn publish_service(w: &World, currency: &str, unit_index: u8) -> ActionHash {
    let record: Record = w
        .call(
            EXEC,
            "publish_escrow_service",
            EscrowService {
                name: format!("Test executor {currency}"),
                unyt_dna_hash: b64ish("uhC0k", 1),
                code_template: b64ish("uhCkk", 2),
                global_definition: b64ish("uhCkk", 3),
                currency: currency.into(),
                unit_index,
                fee_receiver: w.cells[EXEC].agent_pubkey().clone(),
                service_fee: "5".into(),
                deposit_nights: 1,
                test_network: true,
                escrow_version: 0,
            },
        )
        .await;
    record.action_address().clone()
}

async fn listing_in(w: &World, title: &str, currency: &str) -> ActionHash {
    let record: Record = w
        .call(
            HOST,
            "create_listing",
            CreateListingInput {
                title: title.into(),
                description: format!("{title}, a lifecycle test listing"),
                exact_location: GeoPoint {
                    lat: 51.5072,
                    lng: -0.1276,
                },
                public_area_resolution: None,
                private_details: None,
                access_details: None,
                max_guests: 4,
                nightly_price: 50.0,
                currency: currency.into(),
                cleaning_fee: 0.0,
                weekend_multiplier: None,
                custom_day_prices: BTreeMap::new(),
                accepts_holofuel: false,
                nightly_price_hf: None,
                discounts: None,
                property_type: "Cottage".into(),
                bedrooms: 1,
                beds: 1,
                bathrooms: 1.0,
                amenities: vec![],
                category: "Countryside".into(),
                cancellation_policy: CancellationPolicy::Flexible,
                host_name: None,
                neighborhood: None,
            },
        )
        .await;
    record.action_address().clone()
}

async fn request_at(
    w: &World,
    who: usize,
    listing: &ActionHash,
    check_in: Timestamp,
    check_out: Timestamp,
) -> ActionHash {
    let record: Record = w
        .call(
            who,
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

fn authorised() -> BookingEventKind {
    BookingEventKind::PaymentAuthorised {
        unyt_agreement: b64ish("uhCkk", 7),
        unyt_spend: b64ish("uhCkk", 8),
    }
}

fn executed(
    outcome: &str,
    rave: u8,
    host: &str,
    guest: &str,
    fee: &str,
    locked: &str,
) -> BookingEventKind {
    BookingEventKind::EscrowExecuted {
        unyt_rave: b64ish("uhCkk", rave),
        outcome: outcome.into(),
        paid_host: host.into(),
        paid_guest: guest.into(),
        paid_fee: fee.into(),
        locked: locked.into(),
    }
}

fn review(request: &ActionHash) -> CreateReviewInput {
    CreateReviewInput {
        booking_request_hash: request.clone(),
        rating: 5,
        text: "Lovely".into(),
    }
}

fn ts_in(secs: i64) -> Timestamp {
    Timestamp::from_micros(Timestamp::now().as_micros() + secs * 1_000_000)
}

/// Scenario A (successful escrow booking), J (a fresh client reconstructs the state) and
/// G's HoloHomes half (an executor that has not run yet never reads as confirmed or settled).
#[cfg(feature = "legacy-alpha-1-3-tests")]
#[tokio::test(flavor = "multi_thread")]
async fn escrow_booking_from_request_to_settlement_and_review() {
    let w = World::new().await;
    let listing = listing_in(&w, "Lifecycle cottage", "GBP").await;
    let service = publish_service(&w, "HHT-GBP", 0).await;
    w.sync().await;

    // Upcoming stay, 10 days out.
    let upcoming = request_booking(w.c(GUEST), &w.cells[GUEST], &listing, 10, 13).await;
    w.sync().await;
    assert_eq!(
        w.lc(GUEST, &upcoming).await.status,
        LifecycleStatus::Requested
    );
    assert!(w.lc(HOST, &upcoming).await.actions.can_respond);

    let accepted = accept_escrow(&w, &upcoming, &service).await;
    assert_eq!(accepted.terms.total, "205");
    w.sync().await;
    for who in [GUEST, HOST] {
        let lc = w.lc(who, &upcoming).await;
        assert_eq!(lc.status, LifecycleStatus::AwaitingPayment, "agent {who}");
        assert_eq!(lc.escrow, EscrowApplicability::Escrow);
        assert_eq!(lc.payment_status, Some(PaymentStatus::Unpaid));
        assert!(lc.payment_required && !lc.stay_confirmed && lc.holds_dates);
        assert_eq!(
            lc.deadlines.payment_deadline,
            Some(accepted.terms.payment_deadline)
        );
    }
    assert!(w.lc(GUEST, &upcoming).await.actions.can_pay);

    // Payment parked; the executor has not run (or is offline): not confirmed, not settled.
    w.event(GUEST, &upcoming, authorised()).await;
    w.sync().await;
    for who in [GUEST, HOST, OTHER] {
        let lc = w.lc(who, &upcoming).await;
        assert_eq!(lc.status, LifecycleStatus::AwaitingPayment, "agent {who}");
        assert_eq!(lc.payment_status, Some(PaymentStatus::AuthorisationPending));
        assert!(lc.awaiting_executor && !lc.stay_confirmed);
    }

    // The executor locks the funds. A reconciliation pass re-recording the same RAVE is a no-op.
    let lock = executed("locked", 20, "0", "0", "0", "205");
    let first = w.event(EXEC, &upcoming, lock.clone()).await;
    let again = w.event(EXEC, &upcoming, lock).await;
    assert_eq!(
        first.action_address(),
        again.action_address(),
        "one event per RAVE"
    );
    w.sync().await;
    for who in [GUEST, HOST] {
        let lc = w.lc(who, &upcoming).await;
        assert_eq!(lc.status, LifecycleStatus::Confirmed, "agent {who}");
        assert_eq!(lc.payment_status, Some(PaymentStatus::FundsLocked));
        assert!(lc.stay_confirmed && lc.actions.can_escrow_cancel && !lc.actions.can_cancel);
    }
    // An ordinary cancellation cannot bypass the locked escrow.
    assert_error_contains(
        w.try_call::<_, Record>(
            GUEST,
            "cancel_booking",
            CancelBookingInput {
                booking_request_hash: upcoming.clone(),
                reason: None,
            },
        )
        .await,
        "escrow",
    );

    w.event(GUEST, &upcoming, BookingEventKind::CheckedIn).await;
    w.sync().await;
    assert_eq!(
        w.lc(HOST, &upcoming).await.status,
        LifecycleStatus::CheckedIn
    );
    w.event(GUEST, &upcoming, BookingEventKind::CheckedOut)
        .await;
    w.sync().await;
    let pending = w.lc(HOST, &upcoming).await;
    assert_eq!(pending.status, LifecycleStatus::SettlementPending);
    assert_eq!(
        pending.payment_status,
        Some(PaymentStatus::SettlementPending),
        "not shown as settled"
    );
    w.event(
        EXEC,
        &upcoming,
        executed("settled", 21, "150", "50", "5", "0"),
    )
    .await;
    w.sync().await;
    let done = w.lc(GUEST, &upcoming).await;
    assert_eq!(done.status, LifecycleStatus::Completed);
    assert_eq!(done.payment_status, Some(PaymentStatus::Settled));
    // Settled early, but check-out is still in the future: no review yet.
    assert!(!done.review.eligible);
    assert_error_contains(
        w.try_call::<_, Record>(GUEST, "create_review", review(&upcoming))
            .await,
        "checked out",
    );

    // J: a third agent with nothing cached rebuilds the same state from the records.
    let fresh = w.view(OTHER, &upcoming).await;
    assert_eq!(
        fresh.lifecycle.as_ref().unwrap().status,
        LifecycleStatus::Completed
    );
    assert_eq!(
        fresh
            .payment
            .as_ref()
            .unwrap()
            .state
            .last_outcome
            .as_deref(),
        Some("settled")
    );
    assert_eq!(fresh.payment.as_ref().unwrap().events.len(), 5);

    // A past stay that went through the same steps can be reviewed, once.
    let past = request_booking(w.c(GUEST), &w.cells[GUEST], &listing, -6, -3).await;
    w.sync().await;
    accept_escrow(&w, &past, &service).await;
    w.sync().await;
    w.event(GUEST, &past, authorised()).await;
    w.event(EXEC, &past, executed("locked", 22, "0", "0", "0", "205"))
        .await;
    w.sync().await;
    w.event(GUEST, &past, BookingEventKind::CheckedOut).await;
    w.sync().await;
    // Settlement pending is not yet a reviewable completed stay.
    assert_error_contains(
        w.try_call::<_, Record>(GUEST, "create_review", review(&past))
            .await,
        "settles",
    );
    w.event(EXEC, &past, executed("settled", 23, "150", "50", "5", "0"))
        .await;
    w.sync().await;
    assert!(w.lc(GUEST, &past).await.review.eligible);
    let _: Record = w.call(GUEST, "create_review", review(&past)).await;
    w.sync().await;
    let after = w.view(GUEST, &past).await;
    assert!(after.review_hash.is_some());
    assert!(after.lifecycle.unwrap().review.already_reviewed);
    assert_error_contains(
        w.try_call::<_, Record>(GUEST, "create_review", review(&past))
            .await,
        "already reviewed",
    );
}

/// Scenarios B (unpaid expiry), K (coordinator refuses the review) and L (overlap, released
/// dates booked again).
#[cfg(feature = "legacy-alpha-1-3-tests")]
#[tokio::test(flavor = "multi_thread")]
async fn unpaid_reservations_expire_release_dates_and_cannot_be_reviewed() {
    let w = World::new().await;
    let listing = listing_in(&w, "Expiry cottage", "GBP").await;
    let service = publish_service(&w, "HHT-GBP", 0).await;
    w.sync().await;

    // L: an unpaid escrow hold blocks a conflicting acceptance.
    let held = request_booking(w.c(GUEST), &w.cells[GUEST], &listing, 20, 23).await;
    let rival = request_booking(w.c(OTHER), &w.cells[OTHER], &listing, 21, 24).await;
    w.sync().await;
    accept_escrow(&w, &held, &service).await;
    w.sync().await;
    assert_eq!(
        w.busy(OTHER, &listing).await.len(),
        1,
        "awaiting payment holds the dates"
    );
    assert_error_contains(
        w.try_call::<_, Record>(
            HOST,
            "respond_to_booking",
            response_input(&rival, BookingDecision::Accepted),
        )
        .await,
        "overlap",
    );

    // B: a reservation whose payment deadline has passed (check-in already past) expires.
    let stale = request_booking(w.c(GUEST), &w.cells[GUEST], &listing, -5, -2).await;
    w.sync().await;
    accept_escrow(&w, &stale, &service).await;
    w.sync().await;
    for who in [GUEST, HOST] {
        let lc = w.lc(who, &stale).await;
        assert_eq!(lc.status, LifecycleStatus::Expired, "agent {who}");
        assert!(!lc.holds_dates && !lc.stay_confirmed && !lc.actions.can_pay);
    }
    let busy = w.busy(OTHER, &listing).await;
    let stale_check_in = w.view(GUEST, &stale).await.request.check_in;
    assert!(
        !busy.iter().any(|r| r.check_in == stale_check_in),
        "expired dates are released"
    );
    // K: the coordinator refuses to review an expired, never-confirmed stay.
    assert_error_contains(
        w.try_call::<_, Record>(GUEST, "create_review", review(&stale))
            .await,
        "expired",
    );
    // Nor can it be cancelled the ordinary way any more.
    assert_error_contains(
        w.try_call::<_, Record>(
            GUEST,
            "cancel_booking",
            CancelBookingInput {
                booking_request_hash: stale.clone(),
                reason: None,
            },
        )
        .await,
        "check-out",
    );

    // L: the released dates take a replacement booking.
    let replacement = request_booking(w.c(OTHER), &w.cells[OTHER], &listing, -5, -2).await;
    w.sync().await;
    let _: Record = w
        .call(
            HOST,
            "respond_to_booking",
            response_input(&replacement, BookingDecision::Accepted),
        )
        .await;
}

/// Scenarios C (guest cancels before paying), D (guest cancels after paying, through the
/// escrow), E (host cancels a paid booking), H (no-escrow bookings) and K (a cancelled stay
/// cannot be reviewed).
#[cfg(feature = "legacy-alpha-1-3-tests")]
#[tokio::test(flavor = "multi_thread")]
async fn cancellations_route_by_payment_state() {
    let w = World::new().await;
    let listing = listing_in(&w, "Cancellation cottage", "GBP").await;
    let service = publish_service(&w, "HHT-GBP", 0).await;
    w.sync().await;

    // H: a booking accepted without escrow is read as such by the guest straight away.
    let plain = request_booking(w.c(GUEST), &w.cells[GUEST], &listing, 40, 42).await;
    w.sync().await;
    let _: Record = w
        .call(
            HOST,
            "respond_to_booking",
            response_input(&plain, BookingDecision::Accepted),
        )
        .await;
    w.sync().await;
    let lc = w.lc(GUEST, &plain).await;
    assert_eq!(lc.status, LifecycleStatus::AcceptedNoEscrow);
    assert_eq!(lc.escrow, EscrowApplicability::NotApplicable);
    assert!(lc.actions.can_cancel && !lc.actions.can_escrow_cancel);
    assert_error_contains(
        w.try_call::<_, Record>(
            GUEST,
            "record_escrow_cancellation",
            CancelBookingInput {
                booking_request_hash: plain.clone(),
                reason: None,
            },
        )
        .await,
        "no escrow",
    );
    let _: Record = w
        .call(
            GUEST,
            "cancel_booking",
            CancelBookingInput {
                booking_request_hash: plain.clone(),
                reason: Some("plans".into()),
            },
        )
        .await;
    w.sync().await;
    let lc = w.lc(HOST, &plain).await;
    assert_eq!(
        (lc.status, lc.cancelled_by),
        (LifecycleStatus::Cancelled, Some(Party::Guest))
    );

    // C: escrow accepted, cancelled before paying: released, and no refund is claimed.
    let unpaid = request_booking(w.c(GUEST), &w.cells[GUEST], &listing, 30, 33).await;
    w.sync().await;
    accept_escrow(&w, &unpaid, &service).await;
    w.sync().await;
    let est = w.lc(GUEST, &unpaid).await.cancellation.unwrap();
    assert!(est.route == CancellationRoute::Ordinary && !est.money_moves);
    assert_error_contains(
        w.try_call::<_, Record>(
            GUEST,
            "record_escrow_cancellation",
            CancelBookingInput {
                booking_request_hash: unpaid.clone(),
                reason: None,
            },
        )
        .await,
        "No payment",
    );
    let _: Record = w
        .call(
            GUEST,
            "cancel_booking",
            CancelBookingInput {
                booking_request_hash: unpaid.clone(),
                reason: None,
            },
        )
        .await;
    w.sync().await;
    let lc = w.lc(HOST, &unpaid).await;
    assert_eq!(lc.status, LifecycleStatus::Cancelled);
    assert_eq!(lc.payment_status, Some(PaymentStatus::Unpaid));
    assert_eq!(lc.last_outcome, None);
    assert!(!lc.holds_dates);

    // E: the host cancels a paid booking. Pending until the executor refunds; dates still held.
    let paid = request_booking(w.c(GUEST), &w.cells[GUEST], &listing, 50, 53).await;
    w.sync().await;
    accept_escrow(&w, &paid, &service).await;
    w.sync().await;
    w.event(GUEST, &paid, authorised()).await;
    w.event(EXEC, &paid, executed("locked", 30, "0", "0", "0", "205"))
        .await;
    w.sync().await;
    let est = w.lc(HOST, &paid).await.cancellation.unwrap();
    assert_eq!(
        (est.route, est.guest_refund.as_deref(), est.late),
        (CancellationRoute::Escrow, Some("205"), false)
    );
    let _: Record = w
        .call(
            HOST,
            "record_escrow_cancellation",
            CancelBookingInput {
                booking_request_hash: paid.clone(),
                reason: Some("burst pipe".into()),
            },
        )
        .await;
    w.sync().await;
    for who in [GUEST, HOST] {
        let lc = w.lc(who, &paid).await;
        assert_eq!(
            lc.status,
            LifecycleStatus::CancellationPending,
            "agent {who}"
        );
        assert_eq!(
            lc.payment_status,
            Some(PaymentStatus::FundsLocked),
            "no refund before the executor runs"
        );
        assert!(lc.holds_dates && lc.awaiting_executor);
    }
    assert_eq!(w.busy(OTHER, &listing).await.len(), 1);
    w.event(
        EXEC,
        &paid,
        executed("host_cancelled_full_refund", 31, "0", "205", "0", "0"),
    )
    .await;
    w.sync().await;
    let lc = w.lc(GUEST, &paid).await;
    assert_eq!(
        (lc.status, lc.payment_status),
        (LifecycleStatus::Cancelled, Some(PaymentStatus::Refunded))
    );
    assert!(w.busy(OTHER, &listing).await.is_empty());

    // D + K: the guest cancels late, mid-booking window, before any check-in. The policy share
    // goes to the host; once check-out passes, the cancelled stay still cannot be reviewed.
    let check_out = ts_in(75);
    let check_in = Timestamp::from_micros(check_out.as_micros() - DAY_MICROS);
    let late = request_at(&w, GUEST, &listing, check_in, check_out).await;
    w.sync().await;
    accept_escrow(&w, &late, &service).await;
    w.sync().await;
    w.event(GUEST, &late, authorised()).await;
    w.event(EXEC, &late, executed("locked", 40, "0", "0", "0", "105"))
        .await;
    w.sync().await;
    let est = w.lc(GUEST, &late).await.cancellation.unwrap();
    assert!(est.late, "the free-cancellation deadline has passed");
    assert_eq!(est.held.as_deref(), Some("105"));
    assert_eq!(est.host_amount.as_deref(), Some("25"));
    assert_eq!(est.fee_amount.as_deref(), Some("5"));
    assert_eq!(est.guest_refund.as_deref(), Some("75"));
    let _: Record = w
        .call(
            GUEST,
            "record_escrow_cancellation",
            CancelBookingInput {
                booking_request_hash: late.clone(),
                reason: None,
            },
        )
        .await;
    // Idempotent: a retry returns the same cancellation.
    let _: Record = w
        .call(
            GUEST,
            "record_escrow_cancellation",
            CancelBookingInput {
                booking_request_hash: late.clone(),
                reason: None,
            },
        )
        .await;
    w.sync().await;
    assert_eq!(
        w.lc(HOST, &late).await.status,
        LifecycleStatus::CancellationPending
    );
    w.event(
        EXEC,
        &late,
        executed("guest_cancelled_late", 41, "25", "75", "5", "0"),
    )
    .await;
    w.sync().await;
    let lc = w.lc(HOST, &late).await;
    assert_eq!(
        (lc.status, lc.payment_status),
        (
            LifecycleStatus::Cancelled,
            Some(PaymentStatus::PartiallyRefunded)
        )
    );
    while Timestamp::now() < check_out {
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
    assert_error_contains(
        w.try_call::<_, Record>(GUEST, "create_review", review(&late))
            .await,
        "cancelled before a stay",
    );
}

/// Scenarios F (dispute) and I (currencies).
#[cfg(feature = "legacy-alpha-1-3-tests")]
#[tokio::test(flavor = "multi_thread")]
async fn disputes_and_currencies() {
    let w = World::new().await;
    let eur = listing_in(&w, "Euro apartment", "EUR").await;
    let usd = listing_in(&w, "Dollar loft", "USD").await;
    let gbp_service = publish_service(&w, "HHT-GBP", 0).await;
    let eur_service = publish_service(&w, "HHT-EUR", 1).await;
    let usd_service = publish_service(&w, "HHT-USD", 2).await;
    w.sync().await;

    // I: each listing's escrow is in its own unit; a service in another currency is refused.
    let euro_stay = request_booking(w.c(GUEST), &w.cells[GUEST], &eur, -6, -3).await;
    let dollar_stay = request_booking(w.c(GUEST), &w.cells[GUEST], &usd, 10, 12).await;
    w.sync().await;
    assert_error_contains(
        w.try_call::<_, AcceptWithEscrowOutput>(
            HOST,
            "accept_booking_with_escrow",
            AcceptWithEscrowInput {
                request_hash: dollar_stay.clone(),
                escrow_service_hash: gbp_service.clone(),
                note: String::new(),
                price: None,
            },
        )
        .await,
        "HHT-USD",
    );
    let euro = accept_escrow(&w, &euro_stay, &eur_service).await;
    let dollar = accept_escrow(&w, &dollar_stay, &usd_service).await;
    assert_eq!(
        (euro.terms.currency.as_str(), euro.terms.unit_index),
        ("HHT-EUR", 1)
    );
    assert_eq!(
        (dollar.terms.currency.as_str(), dollar.terms.unit_index),
        ("HHT-USD", 2)
    );
    assert_eq!(dollar.terms.total, "155"); // 2 × 50 + 50 deposit + 5 fee, exact
    w.sync().await;
    let est = w.lc(GUEST, &dollar_stay).await.cancellation.unwrap();
    assert_eq!(est.currency.as_deref(), Some("HHT-USD"));

    // F: a dispute on the EUR stay is visible to both and never reads as settled.
    w.event(GUEST, &euro_stay, authorised()).await;
    w.event(
        EXEC,
        &euro_stay,
        executed("locked", 50, "0", "0", "0", "205"),
    )
    .await;
    w.sync().await;
    w.event(GUEST, &euro_stay, BookingEventKind::CheckedIn)
        .await;
    w.sync().await;
    w.event(
        HOST,
        &euro_stay,
        BookingEventKind::DisputeOpened {
            reason: "broken window".into(),
        },
    )
    .await;
    w.sync().await;
    for who in [GUEST, HOST, OTHER] {
        let lc = w.lc(who, &euro_stay).await;
        assert_eq!(lc.status, LifecycleStatus::Disputed, "agent {who}");
        assert_eq!(lc.payment_status, Some(PaymentStatus::Disputed));
        assert!(lc.holds_dates && !lc.review.eligible);
    }
    let lc = w.lc(GUEST, &euro_stay).await;
    assert!(!lc.actions.can_check_out && !lc.actions.can_escrow_cancel);
    assert_error_contains(
        w.try_call::<_, Record>(GUEST, "create_review", review(&euro_stay))
            .await,
        "dispute",
    );

    w.event(
        EXEC,
        &euro_stay,
        executed("dispute_resolved", 51, "100", "100", "5", "0"),
    )
    .await;
    w.sync().await;
    let lc = w.lc(GUEST, &euro_stay).await;
    assert_eq!(
        (lc.status, lc.payment_status),
        (LifecycleStatus::Completed, Some(PaymentStatus::Settled))
    );
    assert_eq!(lc.last_outcome.as_deref(), Some("dispute_resolved"));
    // The guest checked in, so a stay took place and can be reviewed.
    assert!(lc.stay_completed && lc.review.eligible);
    let _: Record = w.call(GUEST, "create_review", review(&euro_stay)).await;
}
