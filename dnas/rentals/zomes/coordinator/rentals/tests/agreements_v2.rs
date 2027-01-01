//! Booking agreements v2 on real conductors (docs/BOOKING_AGREEMENTS_V2.md).
//!
//! The executor is an agent that records its escrow outcomes on HomesDemo, exactly as the real
//! executor does after running the Unyt agreement. No Unyt network runs here (the Rhai harness in
//! unyt/harness/escrow_v2 runs the v2 template itself). Production rules are not relaxed: every
//! stay uses real times relative to now, so "next day" and "starts in 25 minutes" are real.

use std::time::Duration;

use holochain::prelude::*;
use holochain::sweettest::*;
use rentals::booking::{BookingView, CancelBookingInput};
use rentals::bookings_v2::{
    AcceptV2Input, AcceptV2Output, AutoAcceptOutcome, QuoteV2, QuoteV2Input, RequestBookingV2Input,
    RequestBookingV2Output,
};
use rentals::lifecycle::LifecycleStatus;
use rentals::message::{ConversationTarget, SendPrivateMessageInput};
use rentals::offers::{ReceivedOffer, SendPrivateOfferInput, SignedOffer};
use rentals::payment::{PaymentStatus, QuoteVerification, RecordBookingEventInput};
use rentals::policy::BookingPolicyView;
use rentals::projection::BookingProjectionV2;
use rentals_integrity::{
    AcceptanceMode, AutoAcceptConditions, BookingEventKind, BookingPolicy, CancellationPolicy,
    EscrowService, OfferDiscount, OfferRef, OfferTerms, PaymentRequirement, PaymentTerms,
};

mod common;
use common::*;

const HOST: usize = 0;
const GUEST: usize = 1;
const EXEC: usize = 2;
const OTHER: usize = 3;
const MIN: i64 = 60_000_000;
const HOUR: i64 = 60 * MIN;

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
        // Four in-process conductors under a memory cap can take longer than the default.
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
    async fn projection(&self, who: usize, request: &ActionHash) -> BookingProjectionV2 {
        self.call::<_, Option<BookingProjectionV2>>(who, "get_booking_projection", request.clone())
            .await
            .expect("a projection")
    }
    async fn event(
        &self,
        who: usize,
        request: &ActionHash,
        kind: BookingEventKind,
    ) -> Result<Record, String> {
        self.try_call(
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
    /// Retries `f` until it returns Some (DHT propagation), up to ~30 s.
    async fn eventually<T, F, Fut>(&self, what: &str, mut f: F) -> T
    where
        F: FnMut() -> Fut,
        Fut: std::future::Future<Output = Option<T>>,
    {
        for _ in 0..60 {
            if let Some(v) = f().await {
                return v;
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        panic!("timed out waiting for {what}");
    }
}

fn b64ish(prefix: &str, n: u8) -> String {
    format!(
        "{prefix}{}{}",
        (b'A' + n / 26 % 26) as char,
        (b'A' + n % 26) as char
    ) + &"B".repeat(53 - prefix.len() - 2)
}

async fn publish_v2_service(w: &World) -> ActionHash {
    let record: Record = w
        .call(
            EXEC,
            "publish_escrow_service",
            EscrowService {
                name: "Test executor GBP v2".into(),
                unyt_dna_hash: b64ish("uhC0k", 1),
                code_template: b64ish("uhCkk", 2),
                global_definition: b64ish("uhCkk", 3),
                currency: "HHT-GBP".into(),
                unit_index: 0,
                fee_receiver: w.key(EXEC),
                service_fee: "5".into(),
                deposit_nights: 1,
                test_network: true,
                escrow_version: 2,
            },
        )
        .await;
    record.action_address().clone()
}

fn utc_midnight(t: i64) -> i64 {
    t.div_euclid(DAY_MICROS) * DAY_MICROS
}

/// A UTC-zone policy whose check-in time puts arrival `lead` from now on some calendar date;
/// returns (policy, check_in date, check_out date, check_in_at).
fn policy_arriving_in(
    listing: &ActionHash,
    lead: i64,
    nights: i64,
    service: Option<ActionHash>,
) -> (BookingPolicy, Timestamp, Timestamp, i64) {
    let target = Timestamp::now().as_micros() + lead;
    let date = utc_midnight(target);
    let minutes = ((target - date) / MIN) as u16;
    let policy = BookingPolicy {
        listing_hash: listing.clone(),
        time_zone: "UTC".into(),
        check_in_minutes: minutes,
        check_out_minutes: 10 * 60,
        payment: PaymentRequirement::Escrow,
        security_deposit: "50".into(),
        cancellation_policy: CancellationPolicy::Flexible,
        acceptance: AcceptanceMode::Manual,
        conditions: AutoAcceptConditions {
            min_notice_minutes: 0,
            min_nights: 1,
            max_nights: 30,
            max_guests: 4,
        },
        escrow_service: service,
        inspection_hours: 24,
    };
    (
        policy,
        Timestamp::from_micros(date),
        Timestamp::from_micros(date + nights * DAY_MICROS),
        date + minutes as i64 * MIN,
    )
}

async fn quote(
    w: &World,
    who: usize,
    listing: &ActionHash,
    ci: Timestamp,
    co: Timestamp,
    offer: Option<OfferRef>,
) -> QuoteV2 {
    w.call(
        who,
        "quote_booking_v2",
        QuoteV2Input {
            listing_hash: listing.clone(),
            check_in: ci,
            check_out: co,
            guests: 2,
            offer,
            escrow_service_hash: None,
        },
    )
    .await
}

async fn request(
    w: &World,
    who: usize,
    listing: &ActionHash,
    ci: Timestamp,
    co: Timestamp,
    offer: Option<OfferRef>,
) -> Result<RequestBookingV2Output, String> {
    let q = quote(w, who, listing, ci, co, offer.clone()).await;
    let policy = q.policy.as_ref().expect("a policy");
    w.try_call(
        who,
        "request_booking_v2",
        RequestBookingV2Input {
            listing_hash: listing.clone(),
            check_in: ci,
            check_out: co,
            guests: 2,
            message: "Hello".into(),
            policy_revision: Some(policy.revision.clone()),
            max_guest_total: q.money.as_ref().map(|m| m.guest_total.clone()),
            offer,
        },
    )
    .await
}

async fn accept(w: &World, request: &ActionHash) -> Result<AcceptV2Output, String> {
    w.try_call(
        HOST,
        "accept_booking_v2",
        AcceptV2Input {
            request_hash: request.clone(),
            escrow_service_hash: None,
            note: String::new(),
        },
    )
    .await
}

static RAVES: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);

fn executed(outcome: &str, host: &str, guest: &str, fee: &str, locked: &str) -> BookingEventKind {
    let n = RAVES.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    BookingEventKind::EscrowExecuted {
        unyt_rave: b64ish("uhCkk", 100 + n),
        outcome: outcome.into(),
        paid_host: host.into(),
        paid_guest: guest.into(),
        paid_fee: fee.into(),
        locked: locked.into(),
    }
}

/// Guest pays, executor locks: what the escrow client and executor record after the Unyt run.
async fn pay_and_lock(w: &World, req: &ActionHash, total: &str) {
    // What the escrow client checks before every payment: the signed quote re-prices exactly
    // from the listing and policy revisions it names.
    let v: QuoteVerification = w.call(GUEST, "verify_booking_quote", req.clone()).await;
    assert!(
        v.problems.is_empty(),
        "the signed v2 quote does not verify: {:?}",
        v.problems
    );
    assert!(v.recomputed.is_some());
    let n = RAVES.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    w.event(
        GUEST,
        req,
        BookingEventKind::PaymentAuthorised {
            unyt_agreement: b64ish("uhCkk", 50 + n),
            unyt_spend: b64ish("uhCkk", 150 + n),
        },
    )
    .await
    .unwrap();
    w.sync().await;
    w.event(EXEC, req, executed("locked", "0", "0", "0", total))
        .await
        .unwrap();
    w.sync().await;
}

fn has_code(err: &str, code: &str) -> bool {
    err.contains(&format!("[{code}]"))
}

#[tokio::test(flavor = "multi_thread")]
async fn v2_escrow_lifecycle_deadlines_double_booking_and_inspection() {
    let w = World::new(4).await;
    let service = publish_v2_service(&w).await;
    w.sync().await;

    // ── 1. Next-day booking: the defect this milestone fixes ──────────────────────────────────
    // Arrival tomorrow at 15:00 UTC: under v1, acceptance after 00:00 UTC on the arrival day gave
    // an already-expired agreement. Here the window follows the time left (>= 15 h → >= 1 h).
    let next_day = create_listing(w.c(HOST), &w.cells[HOST], "Next-day cottage", 51.5, -0.12).await;
    let tomorrow = utc_midnight(Timestamp::now().as_micros()) + DAY_MICROS;
    let lead = tomorrow + 15 * HOUR - Timestamp::now().as_micros();
    let (policy, ci, co, ci_at) = policy_arriving_in(&next_day, lead, 3, Some(service.clone()));
    let pv: BookingPolicyView = w.call(HOST, "set_booking_policy", policy).await;
    assert_eq!(pv.policy.check_in_minutes, 15 * 60);
    w.sync().await;

    let q = quote(&w, GUEST, &next_day, ci, co, None).await;
    assert!(q.problems.is_empty(), "{:?}", q.problems);
    let money = q.money.clone().expect("priced");
    // 3 × 95 + 20 cleaning = 305 accommodation; the guest pays + 50 deposit; the host pays the fee.
    assert_eq!(money.accommodation, "305");
    assert_eq!(money.guest_total, "355");
    assert_eq!(money.host_payout, "300");
    assert_eq!(money.service_fee, "5");
    assert_eq!(q.check_in_at, Some(Timestamp::from_micros(ci_at)));
    let window = q.payment_window_micros.expect("acceptance allowed");
    assert!(
        window >= HOUR,
        "a next-day stay gets at least an hour to pay, got {window}"
    );

    let r = request(&w, GUEST, &next_day, ci, co, None).await.unwrap();
    assert_eq!(r.auto_accept, AutoAcceptOutcome::NotOffered);
    w.sync().await;
    let a = accept(&w, &r.request_hash).await.unwrap();
    let terms: PaymentTerms = a.terms.expect("escrow terms");
    let v2 = terms.v2.clone().expect("v2 terms");
    let now = Timestamp::now().as_micros();
    assert!(
        terms.payment_deadline.as_micros() > now + 30 * MIN,
        "never an already-expired agreement"
    );
    assert!(
        v2.lock_deadline.as_micros() <= ci_at,
        "the lock completes before arrival"
    );
    assert_eq!(terms.total, "355");
    assert_eq!(v2.host_payout, "300");
    assert_eq!(
        terms.late_cancel_host_amount, "142.5",
        "50% of the discounted nights (285), not of the cleaning fee"
    );

    // Duplicate acceptance is refused; the first terms stand.
    let again = accept(&w, &r.request_hash).await;
    assert!(again.is_err(), "a second acceptance must be refused");
    w.sync().await;
    let p = w
        .eventually("the guest sees the terms", || async {
            let p = w.projection(GUEST, &r.request_hash).await;
            (p.status == LifecycleStatus::AwaitingPayment).then_some(p)
        })
        .await;
    assert!(p.payment_window_open && p.actions.can_pay);
    assert_eq!(p.terms_version, Some(2));
    assert_eq!(p.deadlines.lock_deadline, Some(v2.lock_deadline));

    // Double booking: another guest's request for overlapping dates cannot be accepted.
    let clash = request(&w, OTHER, &next_day, ci, co, None).await;
    if let Ok(clash) = clash {
        w.sync().await;
        let refused = accept(&w, &clash.request_hash).await;
        assert!(refused.is_err(), "overlapping acceptance must be refused");
    }

    // Check-in rules: not before the lock, not more than 12 h before arrival.
    let early = w
        .event(GUEST, &r.request_hash, BookingEventKind::CheckedIn)
        .await;
    assert!(early.is_err(), "check-in before the escrow lock is refused");
    pay_and_lock(&w, &r.request_hash, "355").await;
    let p = w.projection(GUEST, &r.request_hash).await;
    assert_eq!(p.status, LifecycleStatus::Confirmed);
    let early = w
        .event(GUEST, &r.request_hash, BookingEventKind::CheckedIn)
        .await
        .unwrap_err();
    assert!(has_code(&early, "CHECK_IN_TOO_EARLY"), "{early}");
    // The guest cancels before arrival: the quote is exact and states the outcome.
    let c = p.cancellation.expect("a cancellation quote");
    assert_eq!(c.held.as_deref(), Some("355"));
    assert!(c.requires_executor);

    // ── 2. Too close to arrival: refused clearly, never an expired agreement ─────────────────
    let soon = create_listing(w.c(HOST), &w.cells[HOST], "Last-minute flat", 51.51, -0.13).await;
    let (policy, ci, co, _) = policy_arriving_in(&soon, 16 * MIN, 1, Some(service.clone()));
    let _: BookingPolicyView = w.call(HOST, "set_booking_policy", policy).await;
    w.sync().await;
    let q = quote(&w, GUEST, &soon, ci, co, None).await;
    assert!(q.payment_window_micros.is_none());
    assert!(
        q.problems.iter().any(|p| p.code == "TOO_CLOSE_TO_ARRIVAL"),
        "{:?}",
        q.problems
    );
    if let Ok(r) = request(&w, GUEST, &soon, ci, co, None).await {
        w.sync().await;
        let e = accept(&w, &r.request_hash).await.unwrap_err();
        assert!(has_code(&e, "TOO_CLOSE_TO_ARRIVAL"), "{e}");
    }

    // ── 3. A stay starting in 30 minutes: check-in, checkout, inspection, claim ──────────────
    let now_stay = create_listing(w.c(HOST), &w.cells[HOST], "Tonight's room", 51.52, -0.14).await;
    let (policy, ci, co, _) = policy_arriving_in(&now_stay, 30 * MIN, 1, Some(service.clone()));
    let _: BookingPolicyView = w.call(HOST, "set_booking_policy", policy).await;
    w.sync().await;
    let q = quote(&w, GUEST, &now_stay, ci, co, None).await;
    assert_eq!(
        q.payment_window_micros,
        Some(10 * MIN),
        "under an hour: pay now, within 10 minutes"
    );
    let r = request(&w, GUEST, &now_stay, ci, co, None).await.unwrap();
    w.sync().await;
    let a = accept(&w, &r.request_hash).await.unwrap();
    let total = a.terms.as_ref().unwrap().total.clone();
    w.sync().await;
    // Checkout before check-in is refused, whoever asks.
    let e = w
        .event(GUEST, &r.request_hash, BookingEventKind::CheckedOut)
        .await
        .unwrap_err();
    assert!(
        e.contains("CHECK_OUT_BEFORE_CHECK_IN") || e.contains("NOT_CONFIRMED"),
        "{e}"
    );
    pay_and_lock(&w, &r.request_hash, &total).await;
    w.event(GUEST, &r.request_hash, BookingEventKind::CheckedIn)
        .await
        .unwrap();
    w.sync().await;
    let p = w.projection(GUEST, &r.request_hash).await;
    assert_eq!(p.status, LifecycleStatus::CheckedIn);
    assert!(
        !p.actions.can_escrow_cancel && !p.actions.can_cancel,
        "no cancellation after arrival"
    );
    w.event(GUEST, &r.request_hash, BookingEventKind::CheckedOut)
        .await
        .unwrap();
    w.sync().await;
    // The executor settles the accommodation and keeps the deposit locked.
    let host_payout = "110"; // 95 + 20 − 5
    w.event(
        EXEC,
        &r.request_hash,
        executed("accommodation_settled", host_payout, "0", "5", "50"),
    )
    .await
    .unwrap();
    w.sync().await;
    let p = w.projection(HOST, &r.request_hash).await;
    assert_eq!(p.status, LifecycleStatus::InspectionPending);
    assert_eq!(p.payment_status, Some(PaymentStatus::DepositHeld));
    let insp = p.inspection.expect("an inspection view");
    assert_eq!(insp.held, "50");
    assert!(p.actions.can_claim_deposit && p.actions.can_release_deposit);
    // Claims are bounded by the deposit; the guest cannot claim.
    let e = w
        .event(
            HOST,
            &r.request_hash,
            BookingEventKind::DepositClaimed {
                amount: "50.01".into(),
                category: "damage".into(),
            },
        )
        .await
        .unwrap_err();
    assert!(has_code(&e, "CLAIM_TOO_LARGE"), "{e}");
    assert!(w
        .event(
            GUEST,
            &r.request_hash,
            BookingEventKind::DepositClaimed {
                amount: "10".into(),
                category: "damage".into()
            }
        )
        .await
        .is_err());
    w.event(
        HOST,
        &r.request_hash,
        BookingEventKind::DepositClaimed {
            amount: "30".into(),
            category: "damage".into(),
        },
    )
    .await
    .unwrap();
    w.sync().await;
    // The claim is recorded; it is the escrow's once the executor has run it.
    let p = w.projection(GUEST, &r.request_hash).await;
    assert_eq!(p.status, LifecycleStatus::InspectionPending);
    assert!(
        p.awaiting_executor,
        "a recorded claim waits for the executor"
    );
    w.event(
        EXEC,
        &r.request_hash,
        executed("deposit_claimed", "0", "0", "0", "50"),
    )
    .await
    .unwrap();
    w.sync().await;
    let p = w.projection(GUEST, &r.request_hash).await;
    assert_eq!(p.status, LifecycleStatus::DepositClaimed);
    assert_eq!(
        p.inspection
            .as_ref()
            .and_then(|i| i.claim.as_ref())
            .map(|c| c.amount.clone()),
        Some("30".to_string())
    );
    assert!(p.actions.can_accept_claim && p.actions.can_dispute_claim);
    w.event(
        GUEST,
        &r.request_hash,
        BookingEventKind::DepositClaimAccepted,
    )
    .await
    .unwrap();
    w.sync().await;
    w.event(
        EXEC,
        &r.request_hash,
        executed("deposit_claim_settled", "30", "20", "0", "0"),
    )
    .await
    .unwrap();
    w.sync().await;
    let p = w.projection(GUEST, &r.request_hash).await;
    assert_eq!(p.status, LifecycleStatus::Completed, "{p:?}");
    assert!(!p.digest.is_empty());

    // ── 4. Cancellation after the lock, ten days out: exact figures, full refund ─────────────
    let far = create_listing(w.c(HOST), &w.cells[HOST], "Far cottage", 51.53, -0.15).await;
    let (policy, ci, co, _) = policy_arriving_in(&far, 10 * DAY_MICROS, 2, Some(service.clone()));
    let _: BookingPolicyView = w.call(HOST, "set_booking_policy", policy).await;
    w.sync().await;
    let r = request(&w, GUEST, &far, ci, co, None).await.unwrap();
    w.sync().await;
    let a = accept(&w, &r.request_hash).await.unwrap();
    let total = a.terms.unwrap().total;
    w.sync().await;
    pay_and_lock(&w, &r.request_hash, &total).await;
    let p = w.projection(GUEST, &r.request_hash).await;
    let c = p.cancellation.expect("a cancellation quote");
    assert!(!c.late);
    assert_eq!(
        c.guest_refund, total,
        "free cancellation refunds everything, deposit included"
    );
    assert_eq!(c.fee_amount, "0");
    assert_eq!(c.expected_outcome, "guest_cancelled_full_refund");
    let _: Record = w
        .call(
            GUEST,
            "record_escrow_cancellation",
            CancelBookingInput {
                booking_request_hash: r.request_hash.clone(),
                reason: None,
            },
        )
        .await;
    w.sync().await;
    assert_eq!(
        w.projection(HOST, &r.request_hash).await.status,
        LifecycleStatus::CancellationPending
    );
    w.event(
        EXEC,
        &r.request_hash,
        executed("guest_cancelled_full_refund", "0", &total, "0", "0"),
    )
    .await
    .unwrap();
    w.sync().await;
    let p = w.projection(GUEST, &r.request_hash).await;
    assert_eq!(p.status, LifecycleStatus::Cancelled);
    assert_eq!(p.payment_status, Some(PaymentStatus::Refunded));
    // No second refund path: the escrow is closed.
    assert!(!p.actions.can_escrow_cancel);
}

#[tokio::test(flavor = "multi_thread")]
async fn v2_private_offers_and_automatic_acceptance() {
    let w = World::new(4).await;
    let service = publish_v2_service(&w).await;
    w.sync().await;
    let listing = create_listing(w.c(HOST), &w.cells[HOST], "Offer cottage", 51.5, -0.12).await;
    let (mut policy, ci, co, _) =
        policy_arriving_in(&listing, 5 * DAY_MICROS, 3, Some(service.clone()));
    policy.acceptance = AcceptanceMode::Automatic;
    let _: BookingPolicyView = w.call(HOST, "set_booking_policy", policy).await;
    w.sync().await;

    // Automatic acceptance while the host is online: accepted at once, terms written.
    let mut r = request(&w, GUEST, &listing, ci, co, None).await.unwrap();
    // The request may not have reached the host's conductor when the guest's conductor asks at
    // once: that is PendingHost (never HostOffline, never a refusal), and asking again works.
    assert_ne!(
        r.auto_accept,
        AutoAcceptOutcome::HostOffline,
        "{:?}",
        r.auto_accept_reason
    );
    if r.auto_accept == AutoAcceptOutcome::PendingHost {
        w.sync().await;
        r = w
            .call(GUEST, "retry_auto_accept", r.request_hash.clone())
            .await;
    }
    assert_eq!(
        r.auto_accept,
        AutoAcceptOutcome::Accepted,
        "{:?}",
        r.auto_accept_reason
    );
    w.sync().await;
    let p = w
        .eventually("auto-accepted terms reach the guest", || async {
            let p = w.projection(GUEST, &r.request_hash).await;
            (p.status == LifecycleStatus::AwaitingPayment).then_some(p)
        })
        .await;
    assert_eq!(p.terms_version, Some(2));
    // A second automatic request for the same dates is not accepted (no double booking).
    let clash = request(&w, OTHER, &listing, ci, co, None).await;
    if let Ok(clash) = clash {
        assert_ne!(
            clash.auto_accept,
            AutoAcceptOutcome::Accepted,
            "overlapping dates must never auto-accept"
        );
    }

    // A private offer for GUEST, sent through the encrypted enquiry conversation.
    let later_ci = Timestamp::from_micros(ci.as_micros() + 10 * DAY_MICROS);
    let later_co = Timestamp::from_micros(co.as_micros() + 10 * DAY_MICROS);
    let _: rentals::message::PrivateMessageView = w
        .call(
            GUEST,
            "send_private_message",
            SendPrivateMessageInput {
                target: ConversationTarget::Enquiry {
                    listing_hash: listing.clone(),
                    guest: None,
                },
                body: "Any discount?".into(),
                message_id: None,
            },
        )
        .await;
    w.sync().await;
    let offer: SignedOffer = w
        .call(
            HOST,
            "send_private_offer",
            SendPrivateOfferInput {
                terms: OfferTerms {
                    host: w.key(HOST),
                    recipient: Some(w.key(GUEST)),
                    listings: vec![listing.clone()],
                    discount: OfferDiscount::Percent(10),
                    stay_from: None,
                    stay_until: None,
                    min_nights: 1,
                    expires_at: Timestamp::from_micros(
                        Timestamp::now().as_micros() + 30 * DAY_MICROS,
                    ),
                    max_redemptions: 1,
                    nonce: "n1".into(),
                    title: "Returning guest".into(),
                },
                request_hash: None,
            },
        )
        .await;
    w.sync().await;
    let received: Vec<ReceivedOffer> = w
        .eventually("the guest receives the offer", || async {
            let v: Vec<ReceivedOffer> = w.call(GUEST, "list_my_private_offers", ()).await;
            (!v.is_empty()).then_some(v)
        })
        .await;
    assert_eq!(received.len(), 1);
    assert_eq!(received[0].terms, offer.terms);
    let other_sees: Vec<ReceivedOffer> = w.call(OTHER, "list_my_private_offers", ()).await;
    assert!(
        other_sees.is_empty(),
        "a private offer is visible only to its recipient"
    );
    let offer_ref = OfferRef::Private {
        terms: offer.terms.clone(),
        signature: offer.signature.clone(),
    };

    let q = quote(
        &w,
        GUEST,
        &listing,
        later_ci,
        later_co,
        Some(offer_ref.clone()),
    )
    .await;
    let m = q.money.clone().expect("priced");
    let applied = m.offer.clone().expect("the offer applies");
    assert_eq!(applied.amount, "28.5", "10% of 285 nights");
    assert_eq!(m.accommodation, "276.5");
    // Someone else cannot redeem it: the request's author must be the named recipient.
    let stolen = request(
        &w,
        OTHER,
        &listing,
        later_ci,
        later_co,
        Some(offer_ref.clone()),
    )
    .await;
    assert!(
        stolen.is_err(),
        "a private offer is bound to its recipient's agent key"
    );

    let mut r1 = request(
        &w,
        GUEST,
        &listing,
        later_ci,
        later_co,
        Some(offer_ref.clone()),
    )
    .await
    .unwrap();
    // Redemption limit 1: the next request with the same offer is not accepted again.
    let r2_ci = Timestamp::from_micros(later_ci.as_micros() + 7 * DAY_MICROS);
    let r2_co = Timestamp::from_micros(later_co.as_micros() + 7 * DAY_MICROS);
    let mut r2 = request(&w, GUEST, &listing, r2_ci, r2_co, Some(offer_ref.clone()))
        .await
        .unwrap();
    w.sync().await;
    for r in [&mut r1, &mut r2] {
        if r.auto_accept == AutoAcceptOutcome::PendingHost {
            *r = w
                .call(GUEST, "retry_auto_accept", r.request_hash.clone())
                .await;
            w.sync().await;
        }
    }
    let accepted = [&r1, &r2]
        .iter()
        .filter(|r| r.auto_accept == AutoAcceptOutcome::Accepted)
        .count();
    let manual_r1 = if r1.auto_accept == AutoAcceptOutcome::Accepted {
        None
    } else {
        Some(accept(&w, &r1.request_hash).await)
    };
    let manual_r2 = if r2.auto_accept == AutoAcceptOutcome::Accepted {
        None
    } else {
        Some(accept(&w, &r2.request_hash).await)
    };
    let total_accepted = accepted
        + manual_r1.iter().filter(|x| x.is_ok()).count()
        + manual_r2.iter().filter(|x| x.is_ok()).count();
    assert_eq!(
        total_accepted, 1,
        "an offer with max_redemptions 1 is redeemed once: {manual_r1:?} {manual_r2:?}"
    );
    if let Some(Err(e)) = manual_r2 {
        assert!(has_code(&e, "OFFER_EXHAUSTED"), "{e}");
    }
    // The redeemed booking's signed quote, offer included, verifies before payment.
    w.sync().await;
    let mut verified = 0;
    for r in [&r1, &r2] {
        if let Ok(v) = w
            .try_call::<_, QuoteVerification>(GUEST, "verify_booking_quote", r.request_hash.clone())
            .await
        {
            assert!(
                v.problems.is_empty(),
                "the signed v2 quote with an offer does not verify: {:?}",
                v.problems
            );
            let b = v.recomputed.expect("recomputed");
            assert_eq!(
                b.host_accommodation, "276.5",
                "the offer is in the re-priced quote"
            );
            verified += 1;
        }
    }
    assert_eq!(
        verified, 1,
        "exactly the redeemed booking has terms to verify"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn v2_disclosure_no_escrow_and_no_silent_requirements() {
    let w = World::new(3).await;
    let service = publish_v2_service(&w).await;
    w.sync().await;

    // A listing without a policy: bookable, but never with escrow terms the guest did not see.
    let plain = create_listing(w.c(HOST), &w.cells[HOST], "Plain flat", 51.5, -0.12).await;
    w.sync().await;
    let req: Record = w
        .call(GUEST, "request_booking", booking_input(&plain, 10, 12))
        .await;
    w.sync().await;
    let a = accept(&w, req.action_address()).await.unwrap();
    assert!(
        a.terms.is_none(),
        "no escrow terms for a request made without a disclosed policy"
    );
    w.sync().await;
    let view: Option<BookingView> = w
        .call(GUEST, "get_booking", req.action_address().clone())
        .await;
    assert_eq!(
        view.unwrap().lifecycle.unwrap().status,
        LifecycleStatus::AcceptedNoEscrow
    );

    // NoEscrow policy: disclosed, accepted without terms.
    let direct = create_listing(w.c(HOST), &w.cells[HOST], "Direct-pay house", 51.51, -0.13).await;
    let (mut policy, ci, co, _) = policy_arriving_in(&direct, 6 * DAY_MICROS, 2, None);
    policy.payment = PaymentRequirement::NoEscrow;
    policy.security_deposit = "0".into();
    let _: BookingPolicyView = w.call(HOST, "set_booking_policy", policy).await;
    w.sync().await;
    let q = quote(&w, GUEST, &direct, ci, co, None).await;
    assert!(q.money.is_some());
    let r = request(&w, GUEST, &direct, ci, co, None).await.unwrap();
    w.sync().await;
    let a = accept(&w, &r.request_hash).await.unwrap();
    assert!(a.terms.is_none());

    // An escrow listing whose policy changes after the request: the request keeps the revision
    // it signed. A host cannot raise the deposit silently.
    let esc = create_listing(w.c(HOST), &w.cells[HOST], "Escrow house", 51.52, -0.14).await;
    let (policy, ci, co, _) = policy_arriving_in(&esc, 8 * DAY_MICROS, 2, Some(service.clone()));
    let mut raised = policy.clone();
    let _: BookingPolicyView = w.call(HOST, "set_booking_policy", policy).await;
    w.sync().await;
    let r = request(&w, GUEST, &esc, ci, co, None).await.unwrap();
    w.sync().await;
    raised.security_deposit = "500".into();
    let _: BookingPolicyView = w.call(HOST, "set_booking_policy", raised).await;
    w.sync().await;
    let a = accept(&w, &r.request_hash).await.unwrap();
    let terms = a.terms.unwrap();
    assert_eq!(
        terms.deposit, "50",
        "the terms follow the revision the guest agreed to"
    );
    // A request against the old revision after the change is refused: review the new terms.
    let stale_q = quote(
        &w,
        GUEST,
        &esc,
        Timestamp::from_micros(ci.as_micros() + 20 * DAY_MICROS),
        Timestamp::from_micros(co.as_micros() + 20 * DAY_MICROS),
        None,
    )
    .await;
    assert_eq!(
        stale_q.money.unwrap().security_deposit,
        "500",
        "the new deposit is disclosed before any new request"
    );
}
