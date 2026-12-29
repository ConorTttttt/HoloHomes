//! Private conversations between a guest and a listing's host (docs/PRIVATE_MESSAGING.md).
//!
//! Every message is sealed on the sender's conductor from the sender's agent key to the
//! recipient's (crypto_box through lair; private keys never leave the keystore) and published as
//! a `PrivateMessage` holding ciphertext. The DHT is the mailbox: a recipient who was offline
//! fetches the message when it returns, from any peer holding it, and neither party needs to be
//! online at the same time as the other. A remote signal tells an online recipient to look now;
//! it carries hashes only, and nothing depends on it arriving.
//!
//! Who may take part is never taken from the caller: the host is the listing's author, the
//! guest is the booking request's author (booking conversations) or the authenticated author of
//! the enquiry's first message (enquiries). Integrity validation enforces the same rules
//! (`rentals_integrity::message`); this module adds the checks validation cannot make (time
//! windows from the lifecycle, read access).

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use hdk::prelude::*;
use rentals_integrity::*;

use crate::lifecycle::LifecycleStatus;
use crate::{guest_error, must_get_record, records_for_links};

/// New messages may be written in a booking's conversation until this long after check-out
/// (longer while a dispute, cancellation or settlement is open; validation allows a year).
pub const SEND_WINDOW_DAYS_AFTER_CHECKOUT: i64 = 180;
const MICROS_PER_DAY: i64 = 86_400_000_000;
pub const DEFAULT_PAGE_SIZE: usize = 50;
pub const MAX_PAGE_SIZE: usize = 200;
pub(crate) const RECV_REMOTE_SIGNAL_FN: &str = "recv_remote_signal";

// ── Inputs and views ──────────────────────────────────────────────────────────────────────

/// Which conversation a call is about. Participants are always resolved from the records it
/// names, never from the caller's claims.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(tag = "type")]
pub enum ConversationTarget {
    /// A listing enquiry. The guest omits `guest` (it is the caller); the host names the guest
    /// who wrote to them.
    Enquiry {
        listing_hash: ActionHash,
        #[serde(default)]
        guest: Option<AgentPubKey>,
    },
    /// A booking's conversation.
    Booking { request_hash: ActionHash },
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SendPrivateMessageInput {
    pub target: ConversationTarget,
    pub body: String,
    /// 16 random bytes the client chose when the message was composed. Retrying with the same id
    /// returns the message already written instead of writing it twice. Generated when absent.
    #[serde(default)]
    pub message_id: Option<Vec<u8>>,
}

/// Position in a conversation, for paging: the index link's time and the message's hash.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct MessageCursor {
    pub timestamp: Timestamp,
    pub message_hash: ActionHash,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct GetConversationMessagesInput {
    pub target: ConversationTarget,
    /// Older messages than this (scrolling back). Omit both for the latest page.
    #[serde(default)]
    pub before: Option<MessageCursor>,
    /// Newer messages than this (incremental sync).
    #[serde(default)]
    pub after: Option<MessageCursor>,
    #[serde(default)]
    pub limit: Option<u32>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(tag = "state")]
pub enum MessageState {
    /// Decrypted on this conductor and checked against its signed record.
    Readable {
        kind: MessageKind,
        body: String,
        composed_at: Timestamp,
    },
    /// Fetched, but it did not open or did not verify. Nothing from it is shown.
    Undecryptable { reason: String },
    /// Indexed, but the record has not reached this conductor yet.
    Unavailable { reason: String },
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(tag = "status")]
pub enum DeliveryState {
    /// Written to the sender's chain and being published. Not evidence of delivery.
    Sent,
    /// The recipient's conductor published a receipt: it fetched and opened the message.
    Delivered { at: Timestamp },
    /// The recipient chose to send a read receipt.
    Read { at: Timestamp },
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct PrivateMessageView {
    pub message_hash: ActionHash,
    pub message_id: Vec<u8>,
    pub conversation_id: EntryHash,
    pub sender: AgentPubKey,
    pub recipient: AgentPubKey,
    /// The signed record's time (the sender's clock).
    pub sent_at: Timestamp,
    pub from_me: bool,
    pub content: MessageState,
    /// Outgoing messages only.
    pub delivery: Option<DeliveryState>,
    /// Incoming messages only: whether this agent has marked it read (private).
    pub read: bool,
    /// The message's position in its conversation's index, for `before` / `after`. Use the
    /// cursors of messages returned by `get_conversation_messages`.
    pub cursor: MessageCursor,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub enum ConversationRole {
    Host,
    Guest,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ConversationPage {
    pub conversation_id: EntryHash,
    pub context: ConversationContext,
    pub listing_hash: ActionHash,
    pub host: AgentPubKey,
    pub guest: AgentPubKey,
    pub my_role: ConversationRole,
    /// Oldest first.
    pub messages: Vec<PrivateMessageView>,
    pub has_more_before: bool,
    pub has_more_after: bool,
    pub unread_count: u32,
    /// A booking conversation: the same guest's earlier enquiry about this listing, when there
    /// is one. Opened only on request; never merged into the booking's messages.
    pub related_enquiry: Option<ConversationContext>,
    /// Whether this agent may write in it now, and why not.
    pub can_send: bool,
    pub cannot_send_reason: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub struct GetConversationsInput {
    /// Decrypt each conversation's latest message for a preview (on this conductor only).
    #[serde(default)]
    pub include_preview: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ConversationSummary {
    pub conversation_id: EntryHash,
    pub context: ConversationContext,
    pub listing_hash: Option<ActionHash>,
    pub counterpart: Option<AgentPubKey>,
    pub my_role: Option<ConversationRole>,
    pub message_count: u32,
    pub unread_count: u32,
    pub last_activity: Timestamp,
    pub last_message_hash: ActionHash,
    pub last_from_me: bool,
    pub preview: Option<String>,
}

/// A newly delivered incoming message: no content, so it may go into notifications.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct NewMessageNotice {
    pub conversation_id: EntryHash,
    pub context: ConversationContext,
    pub message_hash: ActionHash,
    pub sender: AgentPubKey,
    pub sent_at: Timestamp,
}

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub struct SyncOutcome {
    /// Incoming messages this conductor fetched and opened for the first time. Each is reported
    /// once: a `Delivered` receipt records it, so a later sync (after a reload or restart) does
    /// not report it again.
    pub new_messages: Vec<NewMessageNotice>,
    pub receipts_written: u32,
    /// Indexed, but not yet fetchable from the network; retried on the next sync.
    pub pending: u32,
    /// Fetched but failed to open or verify; never receipted, never shown as content.
    pub unopenable: u32,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct MarkReadInput {
    pub target: ConversationTarget,
    /// The incoming messages the person has seen. Others are ignored.
    pub messages: Vec<ActionHash>,
    /// Also tell the sender (a public `Read` receipt). Off unless the participant chooses it.
    #[serde(default)]
    pub send_read_receipt: bool,
}

/// Sent to the other participant's conductor as a hint to sync now. Hashes only.
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(tag = "type")]
pub enum MessagingRemoteSignal {
    NewPrivateMessage {
        conversation_id: EntryHash,
        message_hash: ActionHash,
    },
    NewReceipt {
        conversation_id: EntryHash,
    },
}

/// Emitted to this agent's own UI. Hashes only; never message content.
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(tag = "type")]
pub enum MessagingLocalSignal {
    PrivateMessageHint {
        conversation_id: EntryHash,
        message_hash: Option<ActionHash>,
        /// The remote caller, as the conductor authenticated it.
        from: AgentPubKey,
    },
}

// ── Resolving a conversation ─────────────────────────────────────────────────────────────

pub(crate) struct Conversation {
    pub id: EntryHash,
    pub context: ConversationContext,
    pub parties: ConversationParties,
}

fn me() -> ExternResult<AgentPubKey> {
    Ok(agent_info()?.agent_initial_pubkey)
}

fn parties_of(context: &ConversationContext) -> ExternResult<ConversationParties> {
    conversation_parties(context)?.map_err(|reason| {
        guest_error(format!(
            "This conversation's listing or booking could not be read ({reason})"
        ))
    })
}

/// Resolves a target and checks that the caller takes part in it.
pub(crate) fn resolve(target: &ConversationTarget, me: &AgentPubKey) -> ExternResult<Conversation> {
    let context = match target {
        ConversationTarget::Enquiry {
            listing_hash,
            guest,
        } => ConversationContext::Enquiry {
            listing_hash: listing_hash.clone(),
            guest: guest.clone().unwrap_or_else(|| me.clone()),
        },
        ConversationTarget::Booking { request_hash } => ConversationContext::Booking {
            request_hash: request_hash.clone(),
        },
    };
    let parties = parties_of(&context)?;
    if !parties.is_participant(me) {
        return Err(guest_error(
            "Only the listing's host and this conversation's guest can use it",
        ));
    }
    Ok(Conversation {
        id: conversation_id(&context)?,
        context,
        parties,
    })
}

fn conversation_links(id: &EntryHash) -> ExternResult<Vec<Link>> {
    let mut links = get_links(
        LinkQuery::try_new(id.clone(), LinkTypes::ConversationToPrivateMessages)?,
        GetStrategy::Network,
    )?;
    links.sort_by(|a, b| cursor_of(a).cmp(&cursor_of(b)));
    Ok(links)
}

fn cursor_of(link: &Link) -> MessageCursor {
    MessageCursor {
        timestamp: link.timestamp,
        message_hash: link
            .target
            .clone()
            .into_action_hash()
            .unwrap_or_else(|| ActionHash::from_raw_36(vec![0; 36])),
    }
}

fn my_records_of(unit: UnitEntryTypes) -> ExternResult<Vec<Record>> {
    query(
        ChainQueryFilter::new()
            .entry_type(unit.try_into()?)
            .include_entries(true),
    )
}

/// Incoming messages this agent has marked read (its private markers).
fn my_read_set() -> ExternResult<HashSet<ActionHash>> {
    let mut read = HashSet::new();
    for record in my_records_of(UnitEntryTypes::ConversationReadMarker)? {
        if let Ok(Some(marker)) = record.entry().to_app_option::<ConversationReadMarker>() {
            read.extend(marker.read);
        }
    }
    Ok(read)
}

/// Incoming messages this agent has already receipted (so already reported as new).
fn my_receipted_set() -> ExternResult<HashSet<ActionHash>> {
    let mut done = HashSet::new();
    for record in my_records_of(UnitEntryTypes::PrivateMessageReceipt)? {
        if let Ok(Some(receipt)) = record.entry().to_app_option::<PrivateMessageReceipt>() {
            done.extend(receipt.messages);
        }
    }
    Ok(done)
}

// ── Sealing and opening ─────────────────────────────────────────────────────────────────

fn seal(
    sender: &AgentPubKey,
    recipient: &AgentPubKey,
    sealed: &SealedMessage,
) -> ExternResult<XSalsa20Poly1305EncryptedData> {
    let bytes = ExternIO::encode(sealed).map_err(|e| wasm_error!(e))?;
    ed_25519_x_salsa20_poly1305_encrypt(
        sender.clone(),
        recipient.clone(),
        XSalsa20Poly1305Data::from(bytes.0),
    )
}

/// Opens a message addressed to or sent by `me`, and checks it against its signed record.
/// Errors are reasons to show nothing.
pub(crate) fn open_message(
    me: &AgentPubKey,
    author: &AgentPubKey,
    message: &PrivateMessage,
) -> ExternResult<Result<SealedMessage, String>> {
    let other = if author == me {
        message.recipient.clone()
    } else if &message.recipient == me {
        author.clone()
    } else {
        return Ok(Err("This message is not addressed to you".into()));
    };
    let data = match ed_25519_x_salsa20_poly1305_decrypt(me.clone(), other, message.sealed.clone())
    {
        Ok(data) => data,
        Err(_) => return Ok(Err("The message could not be decrypted".into())),
    };
    let sealed: SealedMessage = match ExternIO(data.as_ref().to_vec()).decode() {
        Ok(sealed) => sealed,
        Err(_) => return Ok(Err("The decrypted message is malformed".into())),
    };
    let recomputed = content_commitment(&sealed)?;
    let expected_conversation = conversation_id(&message.context)?;
    Ok(
        match opened_message_problem(
            &sealed,
            &recomputed,
            &expected_conversation,
            message,
            author,
        ) {
            Some(problem) => Err(problem),
            None => Ok(sealed),
        },
    )
}

// ── Sending ──────────────────────────────────────────────────────────────────────────────

/// Why this agent cannot write in this conversation now, if it cannot. Coordinator rules on
/// top of validation's: a booking conversation closes `SEND_WINDOW_DAYS_AFTER_CHECKOUT` days
/// after check-out unless a dispute, cancellation or settlement is still open.
fn send_problem(
    conv: &Conversation,
    me: &AgentPubKey,
    now: Timestamp,
) -> ExternResult<Option<String>> {
    let Some(other) = conv.parties.other(me) else {
        return Ok(Some("You are not part of this conversation".into()));
    };
    if let Some(problem) = message_parties_problem(&conv.parties, me, &other, now) {
        return Ok(Some(problem));
    }
    if let (ConversationContext::Booking { request_hash }, Some(check_out)) =
        (&conv.context, conv.parties.check_out)
    {
        let closes = check_out
            .as_micros()
            .saturating_add(SEND_WINDOW_DAYS_AFTER_CHECKOUT * MICROS_PER_DAY);
        if now.as_micros() > closes {
            let open_matter = crate::booking::get_booking(request_hash.clone())?
                .and_then(|view| view.lifecycle)
                .map(|lc| {
                    matches!(
                        lc.status,
                        LifecycleStatus::Disputed
                            | LifecycleStatus::CancellationPending
                            | LifecycleStatus::SettlementPending
                            | LifecycleStatus::InspectionPending
                            | LifecycleStatus::DepositClaimed
                            | LifecycleStatus::DepositDisputed
                    )
                })
                .unwrap_or(false);
            if !open_matter {
                return Ok(Some(format!(
                    "This booking's conversation closed {SEND_WINDOW_DAYS_AFTER_CHECKOUT} days after check-out"
                )));
            }
        }
    }
    if matches!(conv.context, ConversationContext::Enquiry { .. }) && me == &conv.parties.host {
        if guest_opener(conv)?.is_none() {
            return Ok(Some(
                "You can reply once this guest has written to you about this listing".into(),
            ));
        }
    }
    Ok(None)
}

/// The guest's earliest message in an enquiry: what a host's reply must cite.
fn guest_opener(conv: &Conversation) -> ExternResult<Option<ActionHash>> {
    Ok(conversation_links(&conv.id)?
        .into_iter()
        .find(|l| l.author == conv.parties.guest)
        .and_then(|l| l.target.into_action_hash()))
}

fn existing_with_id(
    context: &ConversationContext,
    message_id: &[u8],
) -> ExternResult<Option<Record>> {
    for record in my_records_of(UnitEntryTypes::PrivateMessage)? {
        if let Ok(Some(m)) = record.entry().to_app_option::<PrivateMessage>() {
            if m.message_id == message_id && &m.context == context {
                return Ok(Some(record));
            }
        }
    }
    Ok(None)
}

/// Seals and publishes one message. Idempotent on `message_id`.
pub(crate) fn send_in(
    conv: &Conversation,
    kind: MessageKind,
    body: &str,
    message_id: Option<Vec<u8>>,
) -> ExternResult<PrivateMessageView> {
    let me = me()?;
    let body = body.trim();
    if body.is_empty() {
        return Err(guest_error("Message body cannot be empty"));
    }
    if body.chars().count() > MAX_THREAD_MESSAGE_CHARS {
        return Err(guest_error(format!(
            "Messages are limited to {MAX_THREAD_MESSAGE_CHARS} characters"
        )));
    }
    let message_id = match message_id {
        Some(id) if id.len() == MESSAGE_ID_BYTES => id,
        Some(_) => {
            return Err(guest_error(format!(
                "message_id must be {MESSAGE_ID_BYTES} bytes"
            )))
        }
        None => random_bytes(MESSAGE_ID_BYTES as u32)?.into_vec(),
    };
    // A retry of a send whose outcome the client could not see: return what was written.
    if let Some(record) = existing_with_id(&conv.context, &message_id)? {
        return view_of(&me, conv, &record, &HashSet::new(), &HashMap::new());
    }
    let now = sys_time()?;
    if let Some(problem) = send_problem(conv, &me, now)? {
        return Err(guest_error(problem));
    }
    let recipient = conv
        .parties
        .other(&me)
        .ok_or_else(|| guest_error("You are not part of this conversation"))?;
    let opened_by = match (&conv.context, me == conv.parties.host) {
        (ConversationContext::Enquiry { .. }, true) => guest_opener(conv)?,
        _ => None,
    };
    let sealed = SealedMessage {
        content: MessageContent {
            envelope_version: MESSAGE_ENVELOPE_VERSION,
            conversation_id: conv.id.clone(),
            message_id: message_id.clone(),
            sender: me.clone(),
            recipient: recipient.clone(),
            kind,
            body: body.to_string(),
            composed_at: now,
        },
        salt: random_bytes(MESSAGE_SALT_BYTES as u32)?.into_vec(),
    };
    let message = PrivateMessage {
        envelope_version: MESSAGE_ENVELOPE_VERSION,
        context: conv.context.clone(),
        recipient: recipient.clone(),
        message_id,
        opened_by,
        content_commitment: content_commitment(&sealed)?,
        sealed: seal(&me, &recipient, &sealed)?,
    };
    if let Some(problem) = envelope_problem(&message) {
        return Err(guest_error(problem));
    }
    let hash = create_entry(&EntryTypes::PrivateMessage(message))?;
    create_link(
        conv.id.clone(),
        hash.clone(),
        LinkTypes::ConversationToPrivateMessages,
        (),
    )?;
    let tag = conversation_tag(&conv.context)?;
    create_link(
        me.clone(),
        hash.clone(),
        LinkTypes::AgentToPrivateMessages,
        tag.clone(),
    )?;
    create_link(
        recipient,
        hash.clone(),
        LinkTypes::AgentToPrivateMessages,
        tag,
    )?;
    let record = must_get_record(hash, true)?;
    view_of(&me, conv, &record, &HashSet::new(), &HashMap::new())
}

/// Sends a booking note (request note, acceptance or decline note, cancellation reason,
/// dispute details) into the booking's private conversation. Used by the booking functions so
/// that this text is never published on the booking records themselves.
pub(crate) fn send_booking_note(
    request_hash: &ActionHash,
    kind: MessageKind,
    body: &str,
) -> ExternResult<Option<PrivateMessageView>> {
    if body.trim().is_empty() {
        return Ok(None);
    }
    let me = me()?;
    let conv = resolve(
        &ConversationTarget::Booking {
            request_hash: request_hash.clone(),
        },
        &me,
    )?;
    send_in(&conv, kind, body, None).map(Some)
}

#[hdk_extern]
pub fn send_private_message(input: SendPrivateMessageInput) -> ExternResult<PrivateMessageView> {
    let me = me()?;
    let conv = resolve(&input.target, &me)?;
    send_in(&conv, MessageKind::Text, &input.body, input.message_id)
}

// ── Reading ──────────────────────────────────────────────────────────────────────────────

/// Delivery evidence for outgoing messages: the counterpart's receipts in this conversation.
fn receipts_from(
    conv_id: &EntryHash,
    counterpart: &AgentPubKey,
) -> ExternResult<HashMap<ActionHash, DeliveryState>> {
    let links = get_links(
        LinkQuery::try_new(conv_id.clone(), LinkTypes::ConversationToReceipts)?,
        GetStrategy::Network,
    )?
    .into_iter()
    .filter(|l| &l.author == counterpart)
    .collect::<Vec<_>>();
    let mut states: HashMap<ActionHash, DeliveryState> = HashMap::new();
    for record in records_for_links(links, false)? {
        if record.action().author() != counterpart {
            continue;
        }
        let Ok(Some(receipt)) = record.entry().to_app_option::<PrivateMessageReceipt>() else {
            continue;
        };
        let at = record.action().timestamp();
        for hash in receipt.messages {
            let next = match receipt.kind {
                ReceiptKind::Delivered => DeliveryState::Delivered { at },
                ReceiptKind::Read => DeliveryState::Read { at },
            };
            let keep = match (states.get(&hash), &next) {
                (None, _) => true,
                (Some(DeliveryState::Read { .. }), _) => false,
                (Some(_), DeliveryState::Read { .. }) => true,
                (
                    Some(DeliveryState::Delivered { at: old }),
                    DeliveryState::Delivered { at: new },
                ) => new < old,
                _ => false,
            };
            if keep {
                states.insert(hash, next);
            }
        }
    }
    Ok(states)
}

fn view_of(
    me: &AgentPubKey,
    conv: &Conversation,
    record: &Record,
    read: &HashSet<ActionHash>,
    receipts: &HashMap<ActionHash, DeliveryState>,
) -> ExternResult<PrivateMessageView> {
    let hash = record.action_address().clone();
    let author = record.action().author().clone();
    let cursor = MessageCursor {
        timestamp: record.action().timestamp(),
        message_hash: hash.clone(),
    };
    let message: PrivateMessage = match record.entry().to_app_option::<PrivateMessage>() {
        Ok(Some(m)) => m,
        _ => {
            return Ok(PrivateMessageView {
                message_hash: hash,
                message_id: vec![],
                conversation_id: conv.id.clone(),
                recipient: conv.parties.other(&author).unwrap_or_else(|| me.clone()),
                sender: author.clone(),
                sent_at: cursor.timestamp,
                from_me: &author == me,
                content: MessageState::Undecryptable {
                    reason: "Not a private message".into(),
                },
                delivery: None,
                read: false,
                cursor,
            })
        }
    };
    let from_me = &author == me;
    let content = if message.context != conv.context {
        MessageState::Undecryptable {
            reason: "The message belongs to another conversation".into(),
        }
    } else {
        match open_message(me, &author, &message)? {
            Ok(sealed) => MessageState::Readable {
                kind: sealed.content.kind,
                body: sealed.content.body,
                composed_at: sealed.content.composed_at,
            },
            Err(reason) => MessageState::Undecryptable { reason },
        }
    };
    Ok(PrivateMessageView {
        delivery: from_me.then(|| receipts.get(&hash).cloned().unwrap_or(DeliveryState::Sent)),
        read: !from_me && read.contains(&hash),
        message_hash: hash,
        message_id: message.message_id,
        conversation_id: conv.id.clone(),
        sender: author,
        recipient: message.recipient,
        sent_at: cursor.timestamp,
        from_me,
        content,
        cursor,
    })
}

#[hdk_extern]
pub fn get_conversation_messages(
    input: GetConversationMessagesInput,
) -> ExternResult<ConversationPage> {
    let me = me()?;
    let conv = resolve(&input.target, &me)?;
    let limit = input
        .limit
        .map(|l| (l as usize).clamp(1, MAX_PAGE_SIZE))
        .unwrap_or(DEFAULT_PAGE_SIZE);
    let links = conversation_links(&conv.id)?;
    let other = conv.parties.other(&me);
    let read = my_read_set()?;
    let unread_count = links
        .iter()
        .filter(|l| Some(&l.author) == other.as_ref())
        .filter_map(|l| l.target.clone().into_action_hash())
        .filter(|h| !read.contains(h))
        .count() as u32;

    let in_range: Vec<&Link> = links
        .iter()
        .filter(|l| input.before.as_ref().is_none_or(|b| &cursor_of(l) < b))
        .filter(|l| input.after.as_ref().is_none_or(|a| &cursor_of(l) > a))
        .collect();
    // Syncing forward: the oldest `limit` after the cursor. Otherwise (the latest page, or
    // scrolling back): the newest `limit`.
    let page: Vec<&Link> = if input.after.is_some() && input.before.is_none() {
        in_range.iter().take(limit).copied().collect()
    } else {
        in_range[in_range.len().saturating_sub(limit)..].to_vec()
    };
    let has_more_before = page
        .first()
        .is_some_and(|first| links.iter().any(|l| cursor_of(l) < cursor_of(first)));
    let has_more_after = page
        .last()
        .is_some_and(|last| links.iter().any(|l| cursor_of(l) > cursor_of(last)));

    let receipts = match &other {
        Some(o) => receipts_from(&conv.id, o)?,
        None => HashMap::new(),
    };
    let fetched: HashMap<ActionHash, Record> =
        records_for_links(page.iter().map(|l| (*l).clone()).collect(), false)?
            .into_iter()
            .map(|r| (r.action_address().clone(), r))
            .collect();
    let mut seen_ids: BTreeSet<Vec<u8>> = BTreeSet::new();
    let mut messages = Vec::new();
    for link in page {
        let cursor = cursor_of(link);
        let Some(record) = fetched.get(&cursor.message_hash) else {
            messages.push(PrivateMessageView {
                message_hash: cursor.message_hash.clone(),
                message_id: vec![],
                conversation_id: conv.id.clone(),
                sender: link.author.clone(),
                recipient: conv
                    .parties
                    .other(&link.author)
                    .unwrap_or_else(|| me.clone()),
                sent_at: link.timestamp,
                from_me: link.author == me,
                content: MessageState::Unavailable {
                    reason: "This message has not reached this device yet".into(),
                },
                delivery: None,
                read: false,
                cursor,
            });
            continue;
        };
        if record.action().author() != &link.author {
            continue;
        }
        let mut view = view_of(&me, &conv, record, &read, &receipts)?;
        // Paging positions are index positions, so a cursor from a page always splits pages
        // exactly where that page ended.
        view.cursor = cursor;
        // One logical message is shown once, even if it was written twice.
        if !view.message_id.is_empty() && !seen_ids.insert(view.message_id.clone()) {
            continue;
        }
        messages.push(view);
    }
    messages.sort_by(|a, b| a.cursor.cmp(&b.cursor));

    let related_enquiry = match &conv.context {
        ConversationContext::Booking { .. } => {
            let enquiry = ConversationContext::Enquiry {
                listing_hash: conv.parties.listing_hash.clone(),
                guest: conv.parties.guest.clone(),
            };
            let exists = !get_links(
                LinkQuery::try_new(
                    conversation_id(&enquiry)?,
                    LinkTypes::ConversationToPrivateMessages,
                )?,
                GetStrategy::Network,
            )?
            .is_empty();
            exists.then_some(enquiry)
        }
        ConversationContext::Enquiry { .. } => None,
    };
    let cannot_send_reason = send_problem(&conv, &me, sys_time()?)?;
    Ok(ConversationPage {
        conversation_id: conv.id.clone(),
        context: conv.context.clone(),
        listing_hash: conv.parties.listing_hash.clone(),
        host: conv.parties.host.clone(),
        guest: conv.parties.guest.clone(),
        my_role: if me == conv.parties.host {
            ConversationRole::Host
        } else {
            ConversationRole::Guest
        },
        messages,
        has_more_before,
        has_more_after,
        unread_count,
        related_enquiry,
        can_send: cannot_send_reason.is_none(),
        cannot_send_reason,
    })
}

/// This agent's conversations, newest activity first, from its index links alone (plus one
/// optional decryption per conversation for the preview).
#[hdk_extern]
pub fn get_private_conversations(
    input: GetConversationsInput,
) -> ExternResult<Vec<ConversationSummary>> {
    let me = me()?;
    let links = get_links(
        LinkQuery::try_new(me.clone(), LinkTypes::AgentToPrivateMessages)?,
        GetStrategy::Network,
    )?;
    let read = my_read_set()?;
    let mut grouped: BTreeMap<ConversationContext, Vec<Link>> = BTreeMap::new();
    for link in links {
        if let Some(context) = context_from_tag(&link.tag) {
            grouped.entry(context).or_default().push(link);
        }
    }
    let mut out = Vec::new();
    for (context, mut links) in grouped {
        links.sort_by(|a, b| cursor_of(a).cmp(&cursor_of(b)));
        let mut seen = HashSet::new();
        links.retain(|l| seen.insert(l.target.clone()));
        let Some(last) = links.last().cloned() else {
            continue;
        };
        let parties = conversation_parties(&context)?.ok();
        let unread_count = links
            .iter()
            .filter(|l| l.author != me)
            .filter_map(|l| l.target.clone().into_action_hash())
            .filter(|h| !read.contains(h))
            .count() as u32;
        let last_hash = cursor_of(&last).message_hash;
        let preview = if input.include_preview {
            match must_get_record(last_hash.clone(), false)
                .ok()
                .and_then(|r| {
                    r.entry()
                        .to_app_option::<PrivateMessage>()
                        .ok()
                        .flatten()
                        .map(|m| (r, m))
                }) {
                Some((record, message)) => {
                    match open_message(&me, record.action().author(), &message)? {
                        Ok(sealed) => Some(sealed.content.body.chars().take(140).collect()),
                        Err(_) => None,
                    }
                }
                None => None,
            }
        } else {
            None
        };
        out.push(ConversationSummary {
            conversation_id: conversation_id(&context)?,
            listing_hash: parties.as_ref().map(|p| p.listing_hash.clone()),
            counterpart: parties.as_ref().and_then(|p| p.other(&me)),
            my_role: parties.as_ref().map(|p| {
                if p.host == me {
                    ConversationRole::Host
                } else {
                    ConversationRole::Guest
                }
            }),
            context,
            message_count: links.len() as u32,
            unread_count,
            last_activity: last.timestamp,
            last_message_hash: last_hash,
            last_from_me: last.author == me,
            preview,
        });
    }
    out.sort_by(|a, b| b.last_activity.cmp(&a.last_activity));
    Ok(out)
}

/// Fetches incoming messages not yet delivered to this conductor, opens and verifies them, and
/// publishes `Delivered` receipts. Returns each newly delivered message once, without content.
/// Safe to call often and after restarts; messages not yet fetchable are retried next time.
#[hdk_extern]
pub fn sync_private_messages(_: ()) -> ExternResult<SyncOutcome> {
    let me = me()?;
    let links = get_links(
        LinkQuery::try_new(me.clone(), LinkTypes::AgentToPrivateMessages)?,
        GetStrategy::Network,
    )?;
    let receipted = my_receipted_set()?;
    let mut fresh: Vec<Link> = Vec::new();
    let mut seen = HashSet::new();
    for link in links {
        if link.author == me {
            continue;
        }
        let Some(hash) = link.target.clone().into_action_hash() else {
            continue;
        };
        if receipted.contains(&hash) || !seen.insert(hash) {
            continue;
        }
        fresh.push(link);
    }
    let mut outcome = SyncOutcome::default();
    if fresh.is_empty() {
        return Ok(outcome);
    }
    let fetched: HashMap<ActionHash, Record> = records_for_links(fresh.clone(), false)?
        .into_iter()
        .map(|r| (r.action_address().clone(), r))
        .collect();
    let mut by_conversation: BTreeMap<ConversationContext, Vec<(ActionHash, Timestamp)>> =
        BTreeMap::new();
    for link in &fresh {
        let cursor = cursor_of(link);
        let Some(record) = fetched.get(&cursor.message_hash) else {
            outcome.pending += 1;
            continue;
        };
        let Ok(Some(message)) = record.entry().to_app_option::<PrivateMessage>() else {
            outcome.unopenable += 1;
            continue;
        };
        if message.recipient != me || record.action().author() != &link.author {
            outcome.unopenable += 1;
            continue;
        }
        match open_message(&me, record.action().author(), &message)? {
            Ok(_) => {
                outcome.new_messages.push(NewMessageNotice {
                    conversation_id: conversation_id(&message.context)?,
                    context: message.context.clone(),
                    message_hash: cursor.message_hash.clone(),
                    sender: record.action().author().clone(),
                    sent_at: record.action().timestamp(),
                });
                by_conversation
                    .entry(message.context)
                    .or_default()
                    .push((cursor.message_hash, record.action().timestamp()));
            }
            Err(_) => outcome.unopenable += 1,
        }
    }
    for (context, mut messages) in by_conversation {
        messages.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
        let id = conversation_id(&context)?;
        for chunk in messages.chunks(MAX_RECEIPT_MESSAGES) {
            write_receipt(
                &id,
                &context,
                ReceiptKind::Delivered,
                chunk.iter().map(|m| m.0.clone()).collect(),
            )?;
            outcome.receipts_written += 1;
        }
    }
    outcome.new_messages.sort_by(|a, b| {
        a.sent_at
            .cmp(&b.sent_at)
            .then_with(|| a.message_hash.cmp(&b.message_hash))
    });
    Ok(outcome)
}

fn write_receipt(
    id: &EntryHash,
    context: &ConversationContext,
    kind: ReceiptKind,
    messages: Vec<ActionHash>,
) -> ExternResult<ActionHash> {
    let hash = create_entry(&EntryTypes::PrivateMessageReceipt(PrivateMessageReceipt {
        context: context.clone(),
        kind,
        messages,
    }))?;
    create_link(
        id.clone(),
        hash.clone(),
        LinkTypes::ConversationToReceipts,
        (),
    )?;
    Ok(hash)
}

/// Records, privately, that the person has seen these incoming messages (unread counts survive
/// reloads and restarts), and optionally tells the sender with a `Read` receipt.
#[hdk_extern]
pub fn mark_conversation_read(input: MarkReadInput) -> ExternResult<u32> {
    let me = me()?;
    let conv = resolve(&input.target, &me)?;
    let Some(other) = conv.parties.other(&me) else {
        return Ok(0);
    };
    let incoming: HashSet<ActionHash> = conversation_links(&conv.id)?
        .into_iter()
        .filter(|l| l.author == other)
        .filter_map(|l| l.target.into_action_hash())
        .collect();
    let read = my_read_set()?;
    let mut newly: Vec<ActionHash> = input
        .messages
        .into_iter()
        .filter(|h| incoming.contains(h) && !read.contains(h))
        .collect();
    newly.sort();
    newly.dedup();
    if newly.is_empty() {
        return Ok(0);
    }
    for chunk in newly.chunks(MAX_READ_MARKER_MESSAGES) {
        create_entry(&EntryTypes::ConversationReadMarker(
            ConversationReadMarker {
                conversation_id: conv.id.clone(),
                read: chunk.to_vec(),
                salt: random_bytes(MESSAGE_SALT_BYTES as u32)?.into_vec(),
            },
        ))?;
    }
    if input.send_read_receipt {
        for chunk in newly.chunks(MAX_RECEIPT_MESSAGES) {
            write_receipt(&conv.id, &conv.context, ReceiptKind::Read, chunk.to_vec())?;
        }
    }
    Ok(newly.len() as u32)
}

// ── Signals ──────────────────────────────────────────────────────────────────────────────

/// A remote participant's hint that something new is in a conversation. It is forwarded to this
/// agent's UI with the authenticated sender; the UI then syncs. Nothing is trusted from it.
/// The conductor hands over the payload already decoded as this extern's input (a payload of
/// any other shape fails to deserialize and is dropped).
#[hdk_extern]
pub fn recv_remote_signal(signal: MessagingRemoteSignal) -> ExternResult<()> {
    let from = call_info()?.provenance;
    let (conversation_id, message_hash) = match signal {
        MessagingRemoteSignal::NewPrivateMessage {
            conversation_id,
            message_hash,
        } => (conversation_id, Some(message_hash)),
        MessagingRemoteSignal::NewReceipt { conversation_id } => (conversation_id, None),
    };
    emit_signal(MessagingLocalSignal::PrivateMessageHint {
        conversation_id,
        message_hash,
        from,
    })
}

/// Called from `post_commit` for this agent's own committed entries: hint the other participant.
/// Best effort: delivery never depends on it.
pub(crate) fn hint_counterpart(
    action: &SignedActionHashed,
    entry: &EntryTypes,
) -> ExternResult<()> {
    match entry {
        EntryTypes::PrivateMessage(message) => send_remote_signal(
            MessagingRemoteSignal::NewPrivateMessage {
                conversation_id: conversation_id(&message.context)?,
                message_hash: action.hashed.hash.clone(),
            },
            vec![message.recipient.clone()],
        ),
        EntryTypes::PrivateMessageReceipt(receipt) => {
            let Ok(parties) = conversation_parties(&receipt.context)? else {
                return Ok(());
            };
            let Some(other) = parties.other(action.hashed.content.author()) else {
                return Ok(());
            };
            send_remote_signal(
                MessagingRemoteSignal::NewReceipt {
                    conversation_id: conversation_id(&receipt.context)?,
                },
                vec![other],
            )
        }
        _ => Ok(()),
    }
}

/// Lets any agent send this conductor a messaging hint (`recv_remote_signal` checks nothing
/// it does not need: it forwards hashes and the authenticated caller). Called from `init`.
pub(crate) fn grant_remote_signals() -> ExternResult<()> {
    let mut functions = HashSet::new();
    functions.insert((zome_info()?.name, FunctionName::from(RECV_REMOTE_SIGNAL_FN)));
    create_cap_grant(CapGrant::new_zome_call_grant(
        "private-message-hints".into(),
        GrantConstraint::Unrestricted,
        GrantedFunctions::Listed(functions),
    ))?;
    Ok(())
}
