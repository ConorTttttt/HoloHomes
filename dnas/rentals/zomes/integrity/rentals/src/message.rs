//! Private, participant-only conversations between a guest and a listing's host
//! (docs/PRIVATE_MESSAGING.md).
//!
//! - `PrivateMessage` is a **public entry holding only ciphertext**. The sender's conductor seals
//!   a `SealedMessage` with libsodium crypto_box (`ed_25519_x_salsa20_poly1305_encrypt`, via lair)
//!   from the sender's agent key to the recipient's. Either party, and nobody else, can open it.
//!   Validators see who wrote to whom, in which conversation, when, and roughly how much; never
//!   the text.
//! - `content_commitment` is the hash of the sealed plaintext, which carries 32 random bytes of
//!   salt. It binds the content to the sender's signed action without revealing it: the
//!   recipient checks what it decrypted against it, and a participant can later disclose one
//!   message (plaintext + salt) for anyone to check against the signed public record.
//! - `PrivateMessageReceipt` is the recipient's public statement that its conductor fetched and
//!   opened specific messages (`Delivered`) or, only when the participant chooses, that they
//!   were read (`Read`).
//! - `ConversationReadMarker` is a **private entry**: which incoming messages this agent has
//!   read, so unread counts survive reloads and restarts without telling anyone.
//!
//! Conversations are identified by `conversation_id`: the entry hash of a `ConversationKey`,
//! computed the same way by every conductor and by validation, from records that name the
//! participants: the listing's author is the host; the booking request's author, or the
//! authenticated author of the enquiry's first message, is the guest.

use hdi::prelude::*;

use crate::{must_get_booking_request, must_get_listing, must_get_rentals_entry, EntryTypes};

/// Plaintext limit, unchanged from the Alpha 1 public messages.
pub const MAX_THREAD_MESSAGE_CHARS: usize = 2000;
/// The envelope format this DNA writes and reads.
pub const MESSAGE_ENVELOPE_VERSION: u8 = 1;
/// Upper bound on one sealed message: 2000 characters of UTF-8 (at most 8000 bytes), the
/// identifiers, salt and encoding overhead, and the 16-byte MAC.
pub const MAX_PRIVATE_MESSAGE_SEALED_BYTES: usize = 16 * 1024;
/// The logical message id (random, chosen once per composed message and kept across retries).
pub const MESSAGE_ID_BYTES: usize = 16;
pub const MESSAGE_SALT_BYTES: usize = 32;
/// How many messages one receipt may acknowledge.
pub const MAX_RECEIPT_MESSAGES: usize = 32;
/// How many messages one read marker may record.
pub const MAX_READ_MARKER_MESSAGES: usize = 200;
/// A booking conversation stays writable this long after check-out (support and disputes).
/// Checked against the author's own timestamp; the coordinator applies shorter limits.
pub const BOOKING_CONVERSATION_DAYS_AFTER_CHECKOUT: i64 = 365;
const MICROS_PER_DAY: i64 = 86_400_000_000;
const CONVERSATION_NAMESPACE: &str = "holohomes.private-conversation.v1";

/// Which conversation a message belongs to. Public (validation needs it), so it names only
/// records that are already public: a listing and its prospective guest, or a booking request.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug, Hash, PartialOrd, Ord)]
#[serde(tag = "type")]
pub enum ConversationContext {
    /// A prospective guest's private enquiry about a listing, before (or without) booking.
    /// One conversation per (listing, guest): guests never share one.
    Enquiry {
        /// The listing's original create action.
        listing_hash: ActionHash,
        guest: AgentPubKey,
    },
    /// The conversation of one booking request, kept through its whole lifecycle.
    Booking { request_hash: ActionHash },
}

/// The input of `conversation_id`. Never stored; only hashed.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct ConversationKey {
    pub namespace: String,
    pub context: ConversationContext,
}

/// The stable identifier of a conversation: the same on every conductor and in validation.
/// It is also the base of the conversation's links. It is derived from public records, so it
/// is metadata, not a secret.
pub fn conversation_id(context: &ConversationContext) -> ExternResult<EntryHash> {
    hash_entry(ConversationKey {
        namespace: CONVERSATION_NAMESPACE.into(),
        context: context.clone(),
    })
}

/// What a message is for. Booking notes that Alpha 1 published as plaintext on booking
/// records now travel as private messages of these kinds.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum MessageKind {
    Text,
    /// The guest's note sent with a booking request.
    BookingRequestNote,
    /// The host's note with an acceptance.
    AcceptanceNote,
    /// The host's note with a decline.
    DeclineNote,
    /// Why the guest or host cancelled.
    CancellationReason,
    /// The details behind a dispute (its public record holds only a category).
    DisputeDetails,
    /// v2: a host's private offer, signed for this guest (body: `hh.offer.v1:` + base64 msgpack).
    SpecialOffer,
    /// v2: the details behind a deposit claim (its public record holds only a category).
    DepositClaimDetails,
    /// v2: the host proposes changed terms; the guest reconfirms or not.
    TermsProposal,
}

/// The plaintext of a message. Every field is checked by the reader after decrypting.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct MessageContent {
    pub envelope_version: u8,
    pub conversation_id: EntryHash,
    pub message_id: Vec<u8>,
    pub sender: AgentPubKey,
    pub recipient: AgentPubKey,
    pub kind: MessageKind,
    pub body: String,
    /// When the sender composed it (the sender's clock).
    pub composed_at: Timestamp,
}

/// What is sealed: the content plus a random salt. `hash_entry(SealedMessage)` is the public
/// `content_commitment`.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct SealedMessage {
    pub content: MessageContent,
    pub salt: Vec<u8>,
}

/// The commitment published with a message.
pub fn content_commitment(sealed: &SealedMessage) -> ExternResult<EntryHash> {
    hash_entry(sealed.clone())
}

/// One private message: public metadata and ciphertext.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct PrivateMessage {
    pub envelope_version: u8,
    pub context: ConversationContext,
    pub recipient: AgentPubKey,
    /// Random, chosen when the message is composed and kept across retries: the message's
    /// logical identity (a retried send returns the existing record).
    pub message_id: Vec<u8>,
    /// For the host's messages in an enquiry: a message of the guest in this conversation, which
    /// proves that the guest opened it. A host cannot open an enquiry to an arbitrary agent.
    pub opened_by: Option<ActionHash>,
    /// `hash_entry` of the `SealedMessage` that was sealed.
    pub content_commitment: EntryHash,
    /// `SealedMessage`, sealed from the author's agent key to `recipient`'s.
    pub sealed: XSalsa20Poly1305EncryptedData,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum ReceiptKind {
    /// The recipient's conductor fetched the messages, and they opened and verified.
    Delivered,
    /// The recipient chose to tell the sender that they read them.
    Read,
}

/// The recipient's public receipt for messages addressed to it.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct PrivateMessageReceipt {
    pub context: ConversationContext,
    pub kind: ReceiptKind,
    pub messages: Vec<ActionHash>,
}

/// Private: which incoming messages of a conversation this agent has read.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct ConversationReadMarker {
    pub conversation_id: EntryHash,
    pub read: Vec<ActionHash>,
    /// Random, so the entry hash published with the action reveals nothing.
    pub salt: Vec<u8>,
}

/// The host and guest of a conversation, from authoritative records.
#[derive(Clone, Debug, PartialEq)]
pub struct ConversationParties {
    pub host: AgentPubKey,
    pub guest: AgentPubKey,
    pub listing_hash: ActionHash,
    /// Booking conversations: the booking's check-out.
    pub check_out: Option<Timestamp>,
}

impl ConversationParties {
    pub fn is_participant(&self, agent: &AgentPubKey) -> bool {
        agent == &self.host || agent == &self.guest
    }
    /// The other participant, when `agent` is one.
    pub fn other(&self, agent: &AgentPubKey) -> Option<AgentPubKey> {
        if agent == &self.host {
            Some(self.guest.clone())
        } else if agent == &self.guest {
            Some(self.host.clone())
        } else {
            None
        }
    }
}

/// Resolves a conversation's participants from the listing and booking records. The inner
/// `Err` is a reason to reject.
pub fn conversation_parties(
    context: &ConversationContext,
) -> ExternResult<Result<ConversationParties, String>> {
    match context {
        ConversationContext::Enquiry {
            listing_hash,
            guest,
        } => {
            let (listing_record, _) = match must_get_listing(listing_hash)? {
                Ok(found) => found,
                Err(reason) => return Ok(Err(reason)),
            };
            if !matches!(listing_record.action().data, ActionData::Create(_)) {
                return Ok(Err(
                    "An enquiry names the listing's original create action".into()
                ));
            }
            let host = listing_record.action().author().clone();
            if &host == guest {
                return Ok(Err("A host cannot enquire about their own listing".into()));
            }
            Ok(Ok(ConversationParties {
                host,
                guest: guest.clone(),
                listing_hash: listing_hash.clone(),
                check_out: None,
            }))
        }
        ConversationContext::Booking { request_hash } => {
            let (request_record, request) = match must_get_booking_request(request_hash)? {
                Ok(found) => found,
                Err(reason) => return Ok(Err(reason)),
            };
            let (listing_record, _) = match must_get_listing(&request.listing_hash)? {
                Ok(found) => found,
                Err(reason) => return Ok(Err(reason)),
            };
            Ok(Ok(ConversationParties {
                host: listing_record.action().author().clone(),
                guest: request_record.action().author().clone(),
                listing_hash: request.listing_hash,
                check_out: Some(request.check_out),
            }))
        }
    }
}

/// The deterministic rules about who may write a message to whom, and when. Shared with the
/// coordinator, so it refuses what validation would refuse.
pub fn message_parties_problem(
    parties: &ConversationParties,
    author: &AgentPubKey,
    recipient: &AgentPubKey,
    written_at: Timestamp,
) -> Option<String> {
    if author == recipient {
        return Some("A message needs a recipient other than its sender".into());
    }
    if !parties.is_participant(author) {
        return Some("Only the listing's host or the conversation's guest can write in it".into());
    }
    if parties.other(author).as_ref() != Some(recipient) {
        return Some("A message's recipient must be the other participant".into());
    }
    if let Some(check_out) = parties.check_out {
        let closes = check_out
            .as_micros()
            .saturating_add(BOOKING_CONVERSATION_DAYS_AFTER_CHECKOUT * MICROS_PER_DAY);
        if written_at.as_micros() > closes {
            return Some(format!(
                "This booking's conversation closed {BOOKING_CONVERSATION_DAYS_AFTER_CHECKOUT} days after check-out"
            ));
        }
    }
    None
}

/// Shape rules every envelope must satisfy.
pub fn envelope_problem(message: &PrivateMessage) -> Option<String> {
    if message.envelope_version != MESSAGE_ENVELOPE_VERSION {
        return Some(format!(
            "Unsupported message envelope version {}",
            message.envelope_version
        ));
    }
    if message.message_id.len() != MESSAGE_ID_BYTES {
        return Some(format!("message_id must be {MESSAGE_ID_BYTES} bytes"));
    }
    let size = message.sealed.as_encrypted_data_ref().len();
    if size > MAX_PRIVATE_MESSAGE_SEALED_BYTES {
        return Some(format!(
            "A sealed message is limited to {MAX_PRIVATE_MESSAGE_SEALED_BYTES} bytes"
        ));
    }
    // The MAC alone is 16 bytes: anything this short cannot hold a message.
    if size <= 16 {
        return Some("A sealed message cannot be empty".into());
    }
    None
}

/// The rules a decrypted message must satisfy, checked by the reader (validators cannot see
/// inside). `envelope` and `author` are what the signed public record says.
pub fn opened_message_problem(
    sealed: &SealedMessage,
    recomputed_commitment: &EntryHash,
    expected_conversation: &EntryHash,
    envelope: &PrivateMessage,
    author: &AgentPubKey,
) -> Option<String> {
    let c = &sealed.content;
    if recomputed_commitment != &envelope.content_commitment {
        return Some("The message does not match its signed commitment".into());
    }
    if sealed.salt.len() != MESSAGE_SALT_BYTES {
        return Some("The message's salt is malformed".into());
    }
    if c.envelope_version != envelope.envelope_version {
        return Some("The message's version does not match its envelope".into());
    }
    if &c.conversation_id != expected_conversation {
        return Some("The message belongs to another conversation".into());
    }
    if c.message_id != envelope.message_id {
        return Some("The message's id does not match its envelope".into());
    }
    if &c.sender != author || c.recipient != envelope.recipient {
        return Some("The message's sender or recipient does not match its signed record".into());
    }
    if c.body.trim().is_empty() {
        return Some("The message is empty".into());
    }
    if c.body.chars().count() > MAX_THREAD_MESSAGE_CHARS {
        return Some(format!(
            "The message exceeds {MAX_THREAD_MESSAGE_CHARS} characters"
        ));
    }
    None
}

fn invalid_result(reason: &str) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Invalid(reason.into()))
}

pub fn validate_private_message(
    action: &TypedAction<EntryCreationData>,
    message: &PrivateMessage,
) -> ExternResult<ValidateCallbackResult> {
    if let Some(problem) = envelope_problem(message) {
        return Ok(ValidateCallbackResult::Invalid(problem));
    }
    let parties = check!(conversation_parties(&message.context)?);
    if let Some(problem) = message_parties_problem(
        &parties,
        action.author(),
        &message.recipient,
        action.timestamp(),
    ) {
        return Ok(ValidateCallbackResult::Invalid(problem));
    }
    let host_in_enquiry = matches!(message.context, ConversationContext::Enquiry { .. })
        && action.author() == &parties.host;
    match (&message.opened_by, host_in_enquiry) {
        (None, false) => {}
        (Some(_), false) => {
            return invalid_result("Only a host's enquiry reply cites the guest's message")
        }
        (None, true) => {
            return invalid_result(
                "A host can write in an enquiry only after the guest has written in it",
            )
        }
        (Some(opened_by), true) => {
            let (opener_record, opener) = match must_get_rentals_entry(opened_by)? {
                Ok((record, EntryTypes::PrivateMessage(m))) => (record, m),
                Ok(_) => return invalid_result("opened_by must be a private message"),
                Err(reason) => return Ok(ValidateCallbackResult::Invalid(reason)),
            };
            reject_if!(
                opener.context != message.context
                    || opener_record.action().author() != &parties.guest,
                "opened_by must be the guest's message in this enquiry"
            );
        }
    }
    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_private_message_receipt(
    action: &TypedAction<EntryCreationData>,
    receipt: &PrivateMessageReceipt,
) -> ExternResult<ValidateCallbackResult> {
    reject_if!(
        receipt.messages.is_empty() || receipt.messages.len() > MAX_RECEIPT_MESSAGES,
        "A receipt covers between 1 and {MAX_RECEIPT_MESSAGES} messages"
    );
    let parties = check!(conversation_parties(&receipt.context)?);
    reject_if!(
        !parties.is_participant(action.author()),
        "Only a participant can acknowledge messages in this conversation"
    );
    for hash in &receipt.messages {
        let message = match must_get_rentals_entry(hash)? {
            Ok((_, EntryTypes::PrivateMessage(m))) => m,
            Ok(_) => return invalid_result("A receipt can only acknowledge private messages"),
            Err(reason) => return Ok(ValidateCallbackResult::Invalid(reason)),
        };
        reject_if!(
            message.context != receipt.context || &message.recipient != action.author(),
            "A receipt acknowledges only messages addressed to its author in this conversation"
        );
    }
    Ok(ValidateCallbackResult::Valid)
}

/// Private entry: these rules bind the author's own conductor only.
pub fn validate_conversation_read_marker(
    marker: &ConversationReadMarker,
) -> ExternResult<ValidateCallbackResult> {
    reject_if!(
        marker.salt.len() != MESSAGE_SALT_BYTES,
        "salt must be {MESSAGE_SALT_BYTES} random bytes"
    );
    reject_if!(
        marker.read.is_empty() || marker.read.len() > MAX_READ_MARKER_MESSAGES,
        "A read marker records between 1 and {MAX_READ_MARKER_MESSAGES} messages"
    );
    Ok(ValidateCallbackResult::Valid)
}

/// Link tag of `AgentToPrivateMessages`: the message's conversation, so an agent's
/// conversations can be listed from its links alone. It repeats public entry data.
pub fn conversation_tag(context: &ConversationContext) -> ExternResult<LinkTag> {
    let bytes = holochain_serialized_bytes::encode(context).map_err(|e| wasm_error!(e))?;
    Ok(LinkTag::new(bytes))
}

pub fn context_from_tag(tag: &LinkTag) -> Option<ConversationContext> {
    holochain_serialized_bytes::decode(&tag.0).ok()
}

// ── Booking free text ─────────────────────────────────────────────────────────────────────

/// Public dispute categories. The details travel privately (`MessageKind::DisputeDetails`).
pub const DISPUTE_CATEGORIES: [&str; 8] = [
    "not_as_described",
    "damage",
    "access",
    "cleanliness",
    "safety",
    "payment",
    "cancellation",
    "other",
];

pub const PRIVATE_TEXT_ONLY: &str =
    "Free text is not published on booking records: send it in the booking's private conversation";

#[cfg(test)]
mod tests {
    use super::*;

    fn agent(n: u8) -> AgentPubKey {
        AgentPubKey::from_raw_36(vec![n; 36])
    }

    fn booking_parties(check_out: i64) -> ConversationParties {
        ConversationParties {
            host: agent(1),
            guest: agent(2),
            listing_hash: ActionHash::from_raw_36(vec![9; 36]),
            check_out: Some(Timestamp::from_micros(check_out)),
        }
    }

    #[test]
    fn only_the_two_participants_write_to_each_other() {
        let p = booking_parties(0);
        let now = Timestamp::from_micros(0);
        assert_eq!(message_parties_problem(&p, &agent(1), &agent(2), now), None);
        assert_eq!(message_parties_problem(&p, &agent(2), &agent(1), now), None);
        // A stranger (or the escrow executor) can neither write nor be addressed.
        assert!(message_parties_problem(&p, &agent(3), &agent(1), now).is_some());
        assert!(message_parties_problem(&p, &agent(1), &agent(3), now).is_some());
        assert!(message_parties_problem(&p, &agent(1), &agent(1), now).is_some());
    }

    #[test]
    fn booking_conversations_close_a_year_after_check_out() {
        let p = booking_parties(0);
        let limit = BOOKING_CONVERSATION_DAYS_AFTER_CHECKOUT * MICROS_PER_DAY;
        assert_eq!(
            message_parties_problem(&p, &agent(1), &agent(2), Timestamp::from_micros(limit)),
            None
        );
        assert!(message_parties_problem(
            &p,
            &agent(1),
            &agent(2),
            Timestamp::from_micros(limit + 1)
        )
        .unwrap()
        .contains("closed"));
    }

    fn envelope(size: usize) -> PrivateMessage {
        PrivateMessage {
            envelope_version: MESSAGE_ENVELOPE_VERSION,
            context: ConversationContext::Booking {
                request_hash: ActionHash::from_raw_36(vec![4; 36]),
            },
            recipient: agent(2),
            message_id: vec![5; MESSAGE_ID_BYTES],
            opened_by: None,
            content_commitment: EntryHash::from_raw_36(vec![6; 36]),
            sealed: XSalsa20Poly1305EncryptedData::new([0; 24].into(), vec![0; size]),
        }
    }

    #[test]
    fn envelopes_are_bounded() {
        assert_eq!(envelope_problem(&envelope(100)), None);
        assert!(envelope_problem(&envelope(MAX_PRIVATE_MESSAGE_SEALED_BYTES + 1)).is_some());
        assert!(envelope_problem(&envelope(16)).is_some());
        let mut e = envelope(100);
        e.message_id = vec![1; 3];
        assert!(envelope_problem(&e).is_some());
        let mut e = envelope(100);
        e.envelope_version = 2;
        assert!(envelope_problem(&e).unwrap().contains("version"));
    }

    fn opened(body: &str) -> (SealedMessage, PrivateMessage) {
        let e = envelope(100);
        let sealed = SealedMessage {
            content: MessageContent {
                envelope_version: MESSAGE_ENVELOPE_VERSION,
                conversation_id: EntryHash::from_raw_36(vec![7; 36]),
                message_id: e.message_id.clone(),
                sender: agent(1),
                recipient: agent(2),
                kind: MessageKind::Text,
                body: body.into(),
                composed_at: Timestamp::from_micros(1),
            },
            salt: vec![8; MESSAGE_SALT_BYTES],
        };
        (sealed, e)
    }

    #[test]
    fn readers_reject_damaged_or_misbound_content() {
        let commitment = EntryHash::from_raw_36(vec![6; 36]);
        let conv = EntryHash::from_raw_36(vec![7; 36]);
        let (s, e) = opened("Hello");
        assert_eq!(
            opened_message_problem(&s, &commitment, &conv, &e, &agent(1)),
            None
        );
        // A commitment mismatch: the content is not what the sender signed.
        let other = EntryHash::from_raw_36(vec![1; 36]);
        assert!(opened_message_problem(&s, &other, &conv, &e, &agent(1))
            .unwrap()
            .contains("commitment"));
        // Copied into another conversation.
        assert!(
            opened_message_problem(&s, &commitment, &other, &e, &agent(1))
                .unwrap()
                .contains("another conversation")
        );
        // Claimed by someone other than the signed author.
        assert!(opened_message_problem(&s, &commitment, &conv, &e, &agent(3)).is_some());
        // Oversized or empty bodies.
        let (big, e) = opened(&"x".repeat(MAX_THREAD_MESSAGE_CHARS + 1));
        assert!(opened_message_problem(&big, &commitment, &conv, &e, &agent(1)).is_some());
        let (empty, e) = opened("  ");
        assert!(opened_message_problem(&empty, &commitment, &conv, &e, &agent(1)).is_some());
        // A different message id inside than outside.
        let (mut s, e) = opened("Hello");
        s.content.message_id = vec![0; MESSAGE_ID_BYTES];
        assert!(opened_message_problem(&s, &commitment, &conv, &e, &agent(1)).is_some());
    }

    #[test]
    fn conversation_tags_round_trip() {
        let ctx = ConversationContext::Enquiry {
            listing_hash: ActionHash::from_raw_36(vec![3; 36]),
            guest: agent(2),
        };
        let tag = conversation_tag(&ctx).unwrap();
        assert!(tag.0.len() < 400);
        assert_eq!(context_from_tag(&tag), Some(ctx));
        assert_eq!(context_from_tag(&LinkTag::new(vec![1, 2, 3])), None);
    }
}
