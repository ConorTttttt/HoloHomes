//! Private messaging between guests and hosts, on real conductors (docs/PRIVATE_MESSAGING.md).
//!
//! Each agent runs its own conductor. Agents vary per test and are named by constants. As in
//! `private_locations.rs`, the escrow executor records its Unyt outcomes on HoloHomes directly;
//! no Unyt network runs here (the live suite `16-private-messaging` runs real Unyt escrow).
//! Run one test per process (memory): `cargo test --test private_messaging <name>`.

use holochain::prelude::*;
use holochain::sweettest::*;
use rentals::booking::{BookingView, CancelBookingInput, RequestBookingInput};
use rentals::message::{
    ConversationPage, ConversationSummary, ConversationTarget, DeliveryState,
    GetConversationMessagesInput, GetConversationsInput, MarkReadInput, MessageCursor,
    MessageState, PrivateMessageView, SendPrivateMessageInput, SyncOutcome,
};
use rentals::payment::{AcceptWithEscrowInput, AcceptWithEscrowOutput, RecordBookingEventInput};
use rentals_integrity::{
    BookingDecision, BookingEventKind, ConversationContext, EscrowService, MessageKind,
    PrivateMessage,
};

mod common;
use common::*;

/// Plaintext markers: fictional message content, a telephone number and an address.
const ENQUIRY_A: &str = "MARKER-ENQUIRY-ALPHA is the loft quiet at night?";
const ENQUIRY_B: &str = "MARKER-ENQUIRY-BRAVO do you allow dogs?";
const PHONE: &str = "+44 7700 900123";
const ADDRESS: &str = "221B Marker Street";
const REQUEST_NOTE: &str = "MARKER-REQUEST-NOTE arriving late, call +44 7700 900123";
const ACCEPT_NOTE: &str = "MARKER-ACCEPT-NOTE the key is with the neighbour at 221B Marker Street";
/// The code is distinctive on purpose: a bare number such as "4711" also occurs in the decimal
/// timestamps of the JSON dump the scan searches, which made the scan fail by chance.
const BOILER_CODE: &str = "QZ-4711-XK";
const STAY_MESSAGE: &str = "MARKER-STAY the boiler code is QZ-4711-XK";
const DISPUTE_DETAILS: &str = "MARKER-DISPUTE the window was already broken on arrival";
const CANCEL_REASON: &str = "MARKER-CANCEL my mother is in hospital";
const OFFLINE_MESSAGE: &str = "MARKER-OFFLINE sent while you were away";
const OFFLINE_REPLY: &str = "MARKER-OFFLINE-REPLY answered while you were away";

const ALL_MARKERS: [&str; 13] = [
    ENQUIRY_A,
    ENQUIRY_B,
    PHONE,
    ADDRESS,
    REQUEST_NOTE,
    ACCEPT_NOTE,
    STAY_MESSAGE,
    DISPUTE_DETAILS,
    CANCEL_REASON,
    OFFLINE_MESSAGE,
    OFFLINE_REPLY,
    "MARKER-",
    BOILER_CODE,
];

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
    async fn sync_online(&self, online: &[usize]) {
        let cells: Vec<SweetCell> = online.iter().map(|i| self.cells[*i].clone()).collect();
        await_consistency(&cells).await.unwrap();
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
    async fn send(
        &self,
        who: usize,
        target: &ConversationTarget,
        body: &str,
    ) -> PrivateMessageView {
        self.send_with_id(who, target, body, None).await
    }
    async fn send_with_id(
        &self,
        who: usize,
        target: &ConversationTarget,
        body: &str,
        message_id: Option<Vec<u8>>,
    ) -> PrivateMessageView {
        self.call(
            who,
            "send_private_message",
            SendPrivateMessageInput {
                target: target.clone(),
                body: body.into(),
                message_id,
            },
        )
        .await
    }
    async fn page(&self, who: usize, target: &ConversationTarget) -> ConversationPage {
        self.page_with(who, target, None, None, None).await
    }
    async fn page_with(
        &self,
        who: usize,
        target: &ConversationTarget,
        before: Option<MessageCursor>,
        after: Option<MessageCursor>,
        limit: Option<u32>,
    ) -> ConversationPage {
        self.call(
            who,
            "get_conversation_messages",
            GetConversationMessagesInput {
                target: target.clone(),
                before,
                after,
                limit,
            },
        )
        .await
    }
    async fn inbox(&self, who: usize) -> Vec<ConversationSummary> {
        self.call(
            who,
            "get_private_conversations",
            GetConversationsInput {
                include_preview: true,
            },
        )
        .await
    }
    async fn sync_messages(&self, who: usize) -> SyncOutcome {
        self.call(who, "sync_private_messages", ()).await
    }
    async fn listing(&self, host: usize, title: &str) -> ActionHash {
        create_listing(self.c(host), &self.cells[host], title, 51.5507, -0.1404).await
    }
    async fn request(
        &self,
        guest: usize,
        listing: &ActionHash,
        from: i64,
        to: i64,
        note: &str,
    ) -> ActionHash {
        let record: Record = self
            .call(
                guest,
                "request_booking",
                RequestBookingInput {
                    message: note.into(),
                    ..booking_input(listing, from, to)
                },
            )
            .await;
        record.action_address().clone()
    }
    async fn booking(&self, who: usize, request: &ActionHash) -> BookingView {
        self.call::<_, Option<BookingView>>(who, "get_booking", request.clone())
            .await
            .expect("booking not found")
    }
    async fn event(
        &self,
        who: usize,
        request: &ActionHash,
        kind: BookingEventKind,
        note: &str,
    ) -> Record {
        self.call(
            who,
            "record_booking_event",
            RecordBookingEventInput {
                request_hash: request.clone(),
                kind,
                note: note.into(),
            },
        )
        .await
    }
}

fn enquiry(listing: &ActionHash, guest: Option<AgentPubKey>) -> ConversationTarget {
    ConversationTarget::Enquiry {
        listing_hash: listing.clone(),
        guest,
    }
}

fn booking(request: &ActionHash) -> ConversationTarget {
    ConversationTarget::Booking {
        request_hash: request.clone(),
    }
}

fn kinds(page: &ConversationPage) -> Vec<MessageKind> {
    page.messages
        .iter()
        .filter_map(|m| match &m.content {
            MessageState::Readable { kind, .. } => Some(*kind),
            _ => None,
        })
        .collect()
}

fn b64ish(prefix: &str, n: u8) -> String {
    format!("{prefix}{}", (b'A' + n % 26) as char) + &"A".repeat(53 - prefix.len() - 1)
}

async fn publish_service(w: &World, exec: usize) -> ActionHash {
    let record: Record = w
        .call(
            exec,
            "publish_escrow_service",
            EscrowService {
                name: "Test executor HHT-GBP".into(),
                unyt_dna_hash: b64ish("uhC0k", 1),
                code_template: b64ish("uhCkk", 2),
                global_definition: b64ish("uhCkk", 3),
                currency: "HHT-GBP".into(),
                unit_index: 0,
                fee_receiver: w.agent(exec),
                service_fee: "5".into(),
                deposit_nights: 1,
                test_network: true,
                escrow_version: 0,
            },
        )
        .await;
    record.action_address().clone()
}

fn executed(outcome: &str, n: u8) -> BookingEventKind {
    BookingEventKind::EscrowExecuted {
        unyt_rave: b64ish("uhCkk", n),
        outcome: outcome.into(),
        paid_host: "0".into(),
        paid_guest: "0".into(),
        paid_fee: "0".into(),
        locked: "155".into(),
    }
}

/// Everything a node holds for the DNA (its own chain and every DHT op it integrated), as bytes.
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

fn assert_no_plaintext(bytes: &[u8], who: &str) {
    for marker in ALL_MARKERS {
        assert!(
            !contains(bytes, marker.as_bytes()),
            "{who}: plaintext {marker:?} found in held records"
        );
    }
}

/// Positive control: the node does hold the public encrypted record of `message` (its exact
/// ciphertext), so the scan above looked at the right data.
async fn assert_holds_ciphertext(w: &World, who: usize, message: &ActionHash) {
    // `get_listing` falls back to a plain `get` for a hash with no listing updates, so it
    // fetches any record. Decode it as a message.
    let record: Option<Record> = w.call(who, "get_listing", message.clone()).await;
    let record = record.expect("the message record is retrievable by an unrelated peer");
    let envelope: PrivateMessage = record.entry().to_app_option().unwrap().unwrap();
    let ciphertext = envelope.sealed.as_encrypted_data_ref();
    assert!(ciphertext.len() > 16);
    let held = held_bytes(w, who).await;
    assert!(
        contains(&held, ciphertext),
        "positive control: the scan must see the stored ciphertext"
    );
    assert!(
        contains(&held, envelope.content_commitment.get_raw_39()),
        "positive control: the scan must see the public commitment"
    );
}

// ── 1. Enquiries ────────────────────────────────────────────────────────────────────────────

/// Scenarios 1, 2, 3, 10, 11, 12, 17 and the DHT scan: private enquiries from two guests,
/// replies, isolation between guests, idempotent retries, concurrent sends, an unrelated peer,
/// notifications without content, read state and delivery evidence.
#[tokio::test(flavor = "multi_thread")]
async fn enquiries_are_private_per_guest_with_delivery_evidence() {
    const HOST: usize = 0;
    const GUEST_A: usize = 1;
    const GUEST_B: usize = 2;
    const OTHER: usize = 3;
    let w = World::new(4).await;
    let listing = w.listing(HOST, "Quiet loft").await;
    w.sync().await;

    // 1. Guests write before any booking.
    let a1 = w.send(GUEST_A, &enquiry(&listing, None), ENQUIRY_A).await;
    let b1 = w.send(GUEST_B, &enquiry(&listing, None), ENQUIRY_B).await;
    assert_eq!(a1.delivery, Some(DeliveryState::Sent));
    assert_eq!(a1.recipient, w.agent(HOST));
    w.sync().await;

    // 2. The host sees two separate conversations, each unread, and replies to A.
    let inbox = w.inbox(HOST).await;
    assert_eq!(inbox.len(), 2);
    assert!(inbox
        .iter()
        .all(|c| c.unread_count == 1 && c.message_count == 1));
    let previews: Vec<_> = inbox.iter().filter_map(|c| c.preview.clone()).collect();
    assert!(previews.contains(&ENQUIRY_A.to_string()) && previews.contains(&ENQUIRY_B.to_string()));
    let to_a = enquiry(&listing, Some(w.agent(GUEST_A)));
    let host_page = w.page(HOST, &to_a).await;
    assert_eq!(bodies(&host_page.messages), vec![ENQUIRY_A.to_string()]);
    let reply = w
        .send(HOST, &to_a, &format!("Very quiet. Call me on {PHONE}"))
        .await;
    // A host cannot open an enquiry with an agent who never wrote.
    let cold = w
        .try_call::<_, PrivateMessageView>(
            HOST,
            "send_private_message",
            SendPrivateMessageInput {
                target: enquiry(&listing, Some(w.agent(OTHER))),
                body: "Unsolicited".into(),
                message_id: None,
            },
        )
        .await;
    assert_error_contains(cold, "once this guest has written");
    w.sync().await;

    // Delivery is evidence of the recipient's conductor, not of publication: Sent until A syncs.
    let before = w.page(HOST, &to_a).await;
    assert_eq!(
        before.messages.last().unwrap().delivery,
        Some(DeliveryState::Sent)
    );
    let outcome = w.sync_messages(GUEST_A).await;
    assert_eq!(outcome.new_messages.len(), 1);
    assert_eq!(outcome.new_messages[0].message_hash, reply.message_hash);
    // 17. Notifications carry no content.
    let notice = format!("{outcome:?}");
    for marker in ALL_MARKERS {
        assert!(!notice.contains(marker), "notification contains {marker:?}");
    }
    // A second sync (as after a reload) reports nothing new: no repeated notification.
    assert!(w.sync_messages(GUEST_A).await.new_messages.is_empty());
    w.sync().await;
    let after = w.page(HOST, &to_a).await;
    assert!(matches!(
        after.messages.last().unwrap().delivery,
        Some(DeliveryState::Delivered { .. })
    ));

    let a_page = w.page(GUEST_A, &enquiry(&listing, None)).await;
    assert_eq!(a_page.messages.len(), 2);
    assert!(bodies(&a_page.messages)[1].contains(PHONE));
    assert_eq!(a_page.unread_count, 1);

    // 3. Guests cannot read each other's enquiries, by any route.
    assert_error_contains(
        w.try_call::<_, ConversationPage>(
            GUEST_A,
            "get_conversation_messages",
            GetConversationMessagesInput {
                target: enquiry(&listing, Some(w.agent(GUEST_B))),
                before: None,
                after: None,
                limit: None,
            },
        )
        .await,
        "Only the listing's host and this conversation's guest",
    );
    let b_page = w.page(GUEST_B, &enquiry(&listing, None)).await;
    assert_eq!(bodies(&b_page.messages), vec![ENQUIRY_B.to_string()]);
    let a_inbox = w.inbox(GUEST_A).await;
    assert_eq!(a_inbox.len(), 1);
    assert!(!format!("{a_inbox:?}").contains("BRAVO"));
    assert!(w.sync_messages(GUEST_B).await.new_messages.is_empty());

    // 10. A retry with the same logical id returns the same message; nothing is duplicated.
    let id = vec![42u8; 16];
    let first = w
        .send_with_id(
            GUEST_A,
            &enquiry(&listing, None),
            "Second question",
            Some(id.clone()),
        )
        .await;
    let retried = w
        .send_with_id(
            GUEST_A,
            &enquiry(&listing, None),
            "Second question",
            Some(id),
        )
        .await;
    assert_eq!(first.message_hash, retried.message_hash);

    // 11. Concurrent sends from both sides are both kept.
    let as_guest = enquiry(&listing, None);
    let (x, y) = tokio::join!(
        w.send(GUEST_A, &as_guest, "Concurrent from guest"),
        w.send(HOST, &to_a, "Concurrent from host"),
    );
    assert_ne!(x.message_hash, y.message_hash);
    w.sync().await;
    let both = w.page(HOST, &to_a).await;
    let texts = bodies(&both.messages);
    assert_eq!(texts.len(), 5, "{texts:?}");
    assert_eq!(texts.iter().filter(|t| *t == "Second question").count(), 1);
    assert!(
        texts.contains(&"Concurrent from guest".into())
            && texts.contains(&"Concurrent from host".into())
    );
    // Ordering is deterministic: both sides see the same order.
    let a_order: Vec<_> = w
        .page(GUEST_A, &enquiry(&listing, None))
        .await
        .messages
        .iter()
        .map(|m| m.message_hash.clone())
        .collect();
    let h_order: Vec<_> = both
        .messages
        .iter()
        .map(|m| m.message_hash.clone())
        .collect();
    assert_eq!(a_order, h_order);

    // Paging: the latest two, then the rest before them, then forward from the first page.
    let latest = w.page_with(HOST, &to_a, None, None, Some(2)).await;
    assert_eq!(latest.messages.len(), 2);
    assert!(latest.has_more_before && !latest.has_more_after);
    let older = w
        .page_with(
            HOST,
            &to_a,
            Some(latest.messages[0].cursor.clone()),
            None,
            Some(10),
        )
        .await;
    assert_eq!(older.messages.len(), 3);
    assert!(!older.has_more_before);
    let forward = w
        .page_with(
            HOST,
            &to_a,
            None,
            Some(older.messages[2].cursor.clone()),
            Some(10),
        )
        .await;
    assert_eq!(forward.messages.len(), 2);

    // Read state is private and survives a fresh read.
    let unread: Vec<ActionHash> = both
        .messages
        .iter()
        .filter(|m| !m.from_me)
        .map(|m| m.message_hash.clone())
        .collect();
    let marked: u32 = w
        .call(
            HOST,
            "mark_conversation_read",
            MarkReadInput {
                target: to_a.clone(),
                messages: unread,
                send_read_receipt: false,
            },
        )
        .await;
    assert_eq!(marked, 3);
    assert_eq!(w.page(HOST, &to_a).await.unread_count, 0);
    let host_inbox = w.inbox(HOST).await;
    let a_summary = host_inbox
        .iter()
        .find(|c| c.counterpart == Some(w.agent(GUEST_A)))
        .unwrap();
    assert_eq!(a_summary.unread_count, 0);
    // Without a read receipt, the guest's messages show Delivered at most, never Read.
    w.sync_messages(HOST).await;
    w.sync().await;
    let guest_view = w.page(GUEST_A, &enquiry(&listing, None)).await;
    assert!(guest_view
        .messages
        .iter()
        .filter(|m| m.from_me)
        .all(|m| !matches!(m.delivery, Some(DeliveryState::Read { .. }))));

    // 12. An unrelated agent can neither read nor write, and holds only ciphertext.
    assert_error_contains(
        w.try_call::<_, ConversationPage>(
            OTHER,
            "get_conversation_messages",
            GetConversationMessagesInput {
                target: to_a.clone(),
                before: None,
                after: None,
                limit: None,
            },
        )
        .await,
        "Only the listing's host and this conversation's guest",
    );
    assert!(w.inbox(OTHER).await.is_empty());
    for who in [HOST, GUEST_A, GUEST_B, OTHER] {
        assert_no_plaintext(&held_bytes(&w, who).await, &format!("agent {who}"));
    }
    assert_holds_ciphertext(&w, OTHER, &a1.message_hash).await;
    assert_holds_ciphertext(&w, OTHER, &b1.message_hash).await;
}

// ── 2. Bookings ─────────────────────────────────────────────────────────────────────────────

/// Scenarios 4, 5, 13, 14, 18 and continuity: an enquiry followed by a booking, notes moved off
/// the public records, messages through an escrow lifecycle and a dispute, a second booking by the
/// same guest, an unrelated booking, and an executor that sees nothing.
#[cfg(feature = "legacy-alpha-1-3-tests")]
#[tokio::test(flavor = "multi_thread")]
async fn booking_conversations_follow_the_lifecycle_and_exclude_the_executor() {
    const HOST: usize = 0;
    const GUEST: usize = 1;
    const EXEC: usize = 2;
    const OTHER: usize = 3;
    let w = World::new(4).await;
    let listing = w.listing(HOST, "Escrow cottage").await;
    let service = publish_service(&w, EXEC).await;
    w.sync().await;

    w.send(GUEST, &enquiry(&listing, None), ENQUIRY_A).await;
    w.sync().await;

    // 4. The request's note goes into the booking's private conversation.
    let request = w.request(GUEST, &listing, 10, 13, REQUEST_NOTE).await;
    w.sync().await;
    let public = w.booking(OTHER, &request).await;
    assert_eq!(
        public.request.message, "",
        "the public request carries no note"
    );
    let host_page = w.page(HOST, &booking(&request)).await;
    assert_eq!(bodies(&host_page.messages), vec![REQUEST_NOTE.to_string()]);
    assert_eq!(kinds(&host_page), vec![MessageKind::BookingRequestNote]);
    // Continuity: the earlier enquiry is offered, not merged.
    assert!(
        matches!(&host_page.related_enquiry, Some(ConversationContext::Enquiry { guest, .. }) if guest == &w.agent(GUEST))
    );
    assert!(!bodies(&host_page.messages).contains(&ENQUIRY_A.to_string()));

    // The host accepts with escrow; the acceptance note travels privately too.
    let _: AcceptWithEscrowOutput = w
        .call(
            HOST,
            "accept_booking_with_escrow",
            AcceptWithEscrowInput {
                request_hash: request.clone(),
                escrow_service_hash: service.clone(),
                note: ACCEPT_NOTE.into(),
                price: None,
            },
        )
        .await;
    w.sync().await;
    assert_eq!(w.booking(OTHER, &request).await.response.unwrap().note, "");
    w.send(GUEST, &booking(&request), "Paying now").await;

    // The executor locks the payment; 5. messages continue during the confirmed stay.
    w.event(
        GUEST,
        &request,
        BookingEventKind::PaymentAuthorised {
            unyt_agreement: b64ish("uhCkk", 7),
            unyt_spend: b64ish("uhCkk", 8),
        },
        "",
    )
    .await;
    w.sync().await;
    w.event(EXEC, &request, executed("locked", 20), "").await;
    w.sync().await;
    let payment_before = format!("{:?}", w.booking(HOST, &request).await.payment);
    w.event(GUEST, &request, BookingEventKind::CheckedIn, "")
        .await;
    w.send(HOST, &booking(&request), STAY_MESSAGE).await;
    w.send(GUEST, &booking(&request), "Thanks, all good").await;
    w.sync().await;

    // A dispute publishes a category; the details go to the host privately.
    w.event(
        GUEST,
        &request,
        BookingEventKind::DisputeOpened {
            reason: DISPUTE_DETAILS.into(),
        },
        "",
    )
    .await;
    w.sync().await;
    let disputed = w.booking(OTHER, &request).await;
    let public_events = format!("{:?}", disputed.payment);
    assert!(
        public_events.contains("DisputeOpened { reason: \"other\" }"),
        "{public_events}"
    );
    let guest_page = w.page(GUEST, &booking(&request)).await;
    assert_eq!(
        kinds(&guest_page),
        vec![
            MessageKind::BookingRequestNote,
            MessageKind::AcceptanceNote,
            MessageKind::Text,
            MessageKind::Text,
            MessageKind::Text,
            MessageKind::DisputeDetails,
        ]
    );
    assert!(guest_page.can_send, "{:?}", guest_page.cannot_send_reason);

    // 18. Messaging moved no money: the payment state is what the escrow events made it.
    let payment_after = format!("{:?}", w.booking(HOST, &request).await.payment);
    assert_eq!(
        payment_before.matches("EscrowExecuted").count(),
        payment_after.matches("EscrowExecuted").count()
    );
    assert!(!payment_after.contains("MARKER-"));

    // 13. The executor is not a participant: it cannot read, write, or put a note anywhere.
    assert_error_contains(
        w.try_call::<_, ConversationPage>(
            EXEC,
            "get_conversation_messages",
            GetConversationMessagesInput {
                target: booking(&request),
                before: None,
                after: None,
                limit: None,
            },
        )
        .await,
        "Only the listing's host and this conversation's guest",
    );
    assert_error_contains(
        w.try_call::<_, Record>(
            EXEC,
            "record_booking_event",
            RecordBookingEventInput {
                request_hash: request.clone(),
                kind: executed("held", 21),
                note: "executor's commentary".into(),
            },
        )
        .await,
        "Only the listing's host and this conversation's guest",
    );
    assert!(w.inbox(EXEC).await.is_empty());

    // Multiple bookings by the same guest: separate conversations, never merged.
    let second = w.request(GUEST, &listing, 40, 42, "Second stay note").await;
    w.sync().await;
    let second_page = w.page(HOST, &booking(&second)).await;
    assert_eq!(
        bodies(&second_page.messages),
        vec!["Second stay note".to_string()]
    );
    assert_ne!(second_page.conversation_id, host_page.conversation_id);
    assert_eq!(w.page(HOST, &booking(&request)).await.messages.len(), 6);

    // 14. Another guest's booking gives no access to this conversation, and vice versa.
    let other_request = w
        .request(OTHER, &listing, 60, 62, "Other guest's note")
        .await;
    w.sync().await;
    assert_error_contains(
        w.try_call::<_, ConversationPage>(
            OTHER,
            "get_conversation_messages",
            GetConversationMessagesInput {
                target: booking(&request),
                before: None,
                after: None,
                limit: None,
            },
        )
        .await,
        "Only the listing's host and this conversation's guest",
    );
    assert_error_contains(
        w.try_call::<_, ConversationPage>(
            GUEST,
            "get_conversation_messages",
            GetConversationMessagesInput {
                target: booking(&other_request),
                before: None,
                after: None,
                limit: None,
            },
        )
        .await,
        "Only the listing's host and this conversation's guest",
    );

    for who in [HOST, GUEST, EXEC, OTHER] {
        assert_no_plaintext(&held_bytes(&w, who).await, &format!("agent {who}"));
    }
    let first_message = guest_page.messages[0].message_hash.clone();
    assert_holds_ciphertext(&w, EXEC, &first_message).await;
}

// ── 3. Offline, restarts, cancellation ──────────────────────────────────────────────────────

/// Scenarios 6, 7, 8, 9, 16 and 19: the DHT is the mailbox. Each side writes while the other is
/// offline; both restart and recover history; a cancellation keeps the conversation.
#[tokio::test(flavor = "multi_thread")]
async fn offline_delivery_restarts_and_cancellation_keep_history() {
    const HOST: usize = 0;
    const GUEST: usize = 1;
    const PEER: usize = 2;
    let mut w = World::new(3).await;
    let listing = w.listing(HOST, "Offline flat").await;
    w.sync().await;
    let request = w.request(GUEST, &listing, 10, 12, "").await;
    w.sync().await;
    let _: Record = w
        .call(
            HOST,
            "respond_to_booking",
            response_input(&request, BookingDecision::Accepted),
        )
        .await;
    w.sync().await;

    // 6. The guest writes while the host is offline.
    w.conductors[HOST].shutdown().await;
    let sent = w.send(GUEST, &booking(&request), OFFLINE_MESSAGE).await;
    w.sync_online(&[GUEST, PEER]).await;
    assert_eq!(sent.delivery, Some(DeliveryState::Sent));

    // 7. The host returns (the guest now offline): the peer serves the sealed message.
    w.conductors[GUEST].shutdown().await;
    w.conductors[HOST].startup().await;
    w.sync_online(&[HOST, PEER]).await;
    let outcome = w.sync_messages(HOST).await;
    assert_eq!(outcome.new_messages.len(), 1, "{outcome:?}");
    assert_eq!(
        bodies(&w.page(HOST, &booking(&request)).await.messages),
        vec![OFFLINE_MESSAGE.to_string()]
    );

    // 8. The host replies while the guest is offline.
    let reply = w.send(HOST, &booking(&request), OFFLINE_REPLY).await;
    w.sync_online(&[HOST, PEER]).await;

    // 19. The guest reconnects with the host gone: both directions converge through the peer.
    w.conductors[HOST].shutdown().await;
    w.conductors[GUEST].startup().await;
    w.sync_online(&[GUEST, PEER]).await;
    let outcome = w.sync_messages(GUEST).await;
    assert_eq!(
        outcome
            .new_messages
            .iter()
            .map(|n| n.message_hash.clone())
            .collect::<Vec<_>>(),
        vec![reply.message_hash.clone()]
    );
    let guest_page = w.page(GUEST, &booking(&request)).await;
    assert_eq!(
        bodies(&guest_page.messages),
        vec![OFFLINE_MESSAGE.to_string(), OFFLINE_REPLY.to_string()]
    );
    // The host's receipt (written when it synced) reached the guest: Delivered.
    assert!(matches!(
        guest_page.messages[0].delivery,
        Some(DeliveryState::Delivered { .. })
    ));

    // 9. Both restart and recover everything from their own chains and the DHT.
    w.conductors[HOST].startup().await;
    w.sync().await;
    for who in [HOST, GUEST] {
        w.conductors[who].shutdown().await;
        w.conductors[who].startup().await;
    }
    w.sync().await;
    for who in [HOST, GUEST] {
        let page = w.page(who, &booking(&request)).await;
        assert_eq!(
            bodies(&page.messages),
            vec![OFFLINE_MESSAGE.to_string(), OFFLINE_REPLY.to_string()],
            "agent {who}"
        );
        // Already receipted: nothing is reported as new again after a restart.
        assert!(
            w.sync_messages(who).await.new_messages.is_empty(),
            "agent {who}"
        );
    }
    // The host's reply was receipted by the guest before the restart; it is still Delivered.
    let host_page = w.page(HOST, &booking(&request)).await;
    assert!(matches!(
        host_page.messages[1].delivery,
        Some(DeliveryState::Delivered { .. })
    ));

    // 16. Cancellation: the reason is private and the conversation stays readable and writable.
    let _: Record = w
        .call(
            GUEST,
            "cancel_booking",
            CancelBookingInput {
                booking_request_hash: request.clone(),
                reason: Some(CANCEL_REASON.into()),
            },
        )
        .await;
    w.sync().await;
    let cancelled = w.booking(PEER, &request).await;
    assert_eq!(
        cancelled.response.as_ref().map(|r| r.note.as_str()),
        Some("")
    );
    let host_page = w.page(HOST, &booking(&request)).await;
    assert_eq!(
        kinds(&host_page).last(),
        Some(&MessageKind::CancellationReason)
    );
    assert!(host_page.can_send);
    w.send(
        HOST,
        &booking(&request),
        "Sorry to hear that. Refund on its way.",
    )
    .await;
    w.sync().await;
    assert_eq!(w.page(GUEST, &booking(&request)).await.messages.len(), 4);

    for who in [HOST, GUEST, PEER] {
        assert_no_plaintext(&held_bytes(&w, who).await, &format!("agent {who}"));
    }
    assert_holds_ciphertext(&w, PEER, &sent.message_hash).await;
}

/// Booking notes are optional: an empty note writes no message. A host cannot enquire about
/// their own listing.
#[tokio::test(flavor = "multi_thread")]
async fn empty_notes_write_nothing_and_hosts_cannot_enquire_about_their_own_listing() {
    let w = World::new(2).await;
    let listing = w.listing(0, "No notes").await;
    w.sync().await;
    let request = w.request(1, &listing, 5, 7, "   ").await;
    w.sync().await;
    let _: Record = w
        .call(
            0,
            "respond_to_booking",
            response_input(&request, BookingDecision::Declined),
        )
        .await;
    w.sync().await;
    let page = w.page(1, &booking(&request)).await;
    assert!(page.messages.is_empty());
    assert!(page.can_send);
    // A host cannot enquire about their own listing.
    assert_error_contains(
        w.try_call::<_, PrivateMessageView>(
            0,
            "send_private_message",
            SendPrivateMessageInput {
                target: enquiry(&listing, None),
                body: "Self".into(),
                message_id: None,
            },
        )
        .await,
        "cannot enquire about their own listing",
    );
}
