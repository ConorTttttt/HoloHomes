# Private messaging

Status: **experimental**, branch `feat/private-messaging` (based on `feat/private-property-locations`). The branch
changes the rentals integrity zome, so it is a **new DNA** (a new network). See
[MESSAGING_MIGRATION.md](MESSAGING_MIGRATION.md) for what this means for Alpha 1. For the full list of what each party
and the network can see, read [COMMUNICATION_PRIVACY.md](COMMUNICATION_PRIVACY.md).

## Summary

- Guests and hosts talk in **private conversations**:
  - an **enquiry**, one per guest per listing, before or without a booking;
  - a **booking conversation**, one per booking request, kept through the whole lifecycle (request, acceptance,
    awaiting payment, confirmation, check-in, check-out, settlement, cancellation, dispute).
- Every message is **end-to-end encrypted** on the sender's conductor. It is sealed from the sender's agent key to the
  recipient's with libsodium `crypto_box` (X25519 + XSalsa20-Poly1305), through the conductor's keystore (lair). It
  is published as ciphertext. The sender and the recipient can open it; nobody else can: other peers, the escrow
  executor and network operators cannot.
- Free text that Alpha 1 published on booking records now travels only as private messages. This covers request
  notes, acceptance and decline notes, cancellation reasons and dispute details. **Integrity validation refuses any
  text in those public fields.**
- The DHT is the mailbox: neither party needs to be online at the same time as the other. Remote signals only make
  an online recipient look sooner.
- **Delivered** means the recipient's conductor fetched, verified and opened the message, and published a receipt
  saying so. **Read** receipts are opt-in.

## Conversations

| Context | Participants (from authoritative records) | `conversation_id` |
|---|---|---|
| `Enquiry { listing_hash, guest }` | host = the listing's author; guest = the agent named in the context, who must write first | `hash_entry(ConversationKey { "holohomes.private-conversation.v1", context })` |
| `Booking { request_hash }` | host = the author of the request's listing; guest = the request's author | same formula |

- **Stable identifiers.** The id is computed in the same way by every conductor and by validation. It never changes,
  and it is the base of the conversation's index links.
- **Enquiry first.** A host cannot open an enquiry cold. The host's first reply must cite (`opened_by`) a message the
  guest wrote in the same context, and validation checks it. A host cannot enquire about their own listing.
- **Continuity.** A booking conversation's `related_enquiry` names that guest's enquiry about the same listing, so
  the UI can show "the enquiry before this booking". The two conversations stay separate: several bookings by the
  same guest each get their own conversation and are never merged.
- **Message kinds.** `Text`, `BookingRequestNote`, `AcceptanceNote`, `DeclineNote`, `CancellationReason`,
  `DisputeDetails`. The booking externs write the note kinds in the same call as the public record. If the note
  cannot be sealed, the whole call fails, so no plaintext fallback exists.
- **Access after the stay.** A booking conversation stays readable for ever. It accepts new messages until 180 days
  after check-out, or longer while a dispute, cancellation or settlement is open. That check is in the coordinator;
  validation allows one year, checked against the author's timestamp. An enquiry has no time limit.

## Data model (integrity zome `rentals`, `message.rs`)

| Entry / link | Visibility | Content |
|---|---|---|
| `PrivateMessage` | public | See the field list below |
| `PrivateMessageReceipt` | public | `context`, `kind` (`Delivered` or `Read`), the acknowledged message hashes (at most 32), authored by the recipient |
| `ConversationReadMarker` | **private** | Which incoming messages this agent has read, plus a random salt |
| `ConversationToPrivateMessages` | public link | `conversation_id` → message |
| `AgentToPrivateMessages` | public link | Sender's agent → message, and recipient's agent → message; the tag is the msgpack `ConversationContext` |
| `ConversationToReceipts` | public link | `conversation_id` → receipt |

`PrivateMessage` fields:

- `envelope_version` (1);
- `context`;
- `recipient`;
- `message_id` (16 random bytes chosen by the client);
- `opened_by` (a host's first reply in an enquiry);
- `content_commitment`;
- `sealed` (the ciphertext, at most 16 KiB).

The sealed plaintext is `SealedMessage { content, salt }`. `content` is a `MessageContent`:

- `envelope_version`;
- `conversation_id`;
- `message_id`;
- `sender`;
- `recipient`;
- `kind`;
- `body` (1–2000 characters);
- `composed_at`.

`salt` is 32 random bytes.

**Validation** (deterministic, in integrity). It checks:

- the participants, resolved from the listing and booking request records;
- the author is a participant and the recipient is the other one;
- the envelope version and the size limits;
- `opened_by` for hosts' enquiry replies;
- the booking time window;
- receipts: only the recipient of every acknowledged message may write one;
- no updates to messages and receipts, and no deletes of messages, receipts or conversation links.

Validation **cannot** read the ciphertext. Validators therefore cannot check that the body matches its envelope.

**The recipient's conductor checks** after decrypting:

- the decrypted `MessageContent` names this conversation, this message id, its author as sender and this agent as
  recipient;
- `hash_entry(SealedMessage)` equals the public `content_commitment`.

A message that fails either check shows as **Undecryptable** and is never displayed as text.

## Encryption

- **Algorithm:** `ed_25519_x_salsa20_poly1305_encrypt` / `_decrypt` (HDK 0.7.1). This is libsodium `crypto_box`
  between the two agents' keys, converted from Ed25519 to X25519 inside lair. No custom cryptography; no key is
  derived from public identifiers; private keys never leave the keystore. The browser never holds a key.
- **Sender can re-read.** `crypto_box` uses one shared key per agent pair. The sender opens its own messages with the
  same call, without storing a plaintext copy.
- **Binding.**
  - The sealed content names its conversation, message id, sender and recipient.
  - The salted commitment ties the ciphertext's plaintext to the author's signed action.
  - Copying a ciphertext into another conversation, or claiming another sender, fails the recipient's checks.
- **Authenticity.**
  - The action is signed by the sender's agent key and validated.
  - `crypto_box` authenticates the sender's key to the recipient.
  - The recipient checks that the decrypted `sender` is the action's author.
- **No forward secrecy.** The box key is static per agent pair. Anyone who obtains either participant's agent private
  key (the lair keystore and its passphrase) can decrypt **every** message between that pair, past and future, from
  the ciphertexts on the DHT. There is no ratchet. Holochain 0.7.1 offers no ephemeral key agreement that a zome
  could use without inventing protocol. See [COMMUNICATION_PRIVACY.md](COMMUNICATION_PRIVACY.md#key-compromise).
- **No post-compromise security, no deniability.** Messages are signed actions, so their authorship is provable to
  anyone, although their content is not.

## Delivery

```text
sender                                 DHT                              recipient
send_private_message
  seal → create PrivateMessage  ───────►  message + 3 links
  post_commit: remote signal (hashes) ─────────────────────────────────►  hint → UI refreshes (optional)
                                                                          sync_private_messages (poll, or on the hint)
                                                                            get_links(me, AgentToPrivateMessages, Network)
                                                                            fetch, open, verify
                                       ◄───────  PrivateMessageReceipt(Delivered) + link
get_conversation_messages: sees the receipt → "Delivered"
```

- **Offline recipient.** The message waits on the DHT. When the recipient's conductor next runs
  `sync_private_messages` (the UI polls every 5 s, and on start-up), it fetches everything it has not receipted.
- **Restart recovery.** Everything is on the source chains and the DHT, and nothing lives in memory only. The UI's
  in-memory state is rebuilt from `get_conversation_messages`.
- **Idempotent sends.** The client picks a 16-byte `message_id` when the message is composed. A retry with the same id
  finds the message already on the sender's chain and returns it, so it is never written twice. The UI keeps the id
  across retries.
- **Bounded retries.** The UI retries automatically only errors that wrote nothing (head moved, missing
  dependency), at most four attempts. Anything else (timeout, closed socket) is shown as **Not sent** with a Retry
  button that reuses the id, so even an uncertain outcome cannot duplicate.
- **Background writes.** Syncing writes receipts and read markers on the agent's own chain while the person may be
  booking or paying. A write that loses that race is refused with "source chain head has moved", meaning nothing was
  written. Every HoloHomes call from the UI and from `HoloHomesClient` retries it (`isRetryableHoloHomesWrite`).
- **Deduplication and ordering.** Messages are keyed by action hash. They are ordered by the index link's timestamp,
  then by hash, which gives the same order on every conductor. Concurrent sends from both sides are both kept.
- **States.** **Sending** (local), **Sent** (published, no evidence from the recipient), **Delivered** (the
  recipient's receipt), **Read** (an opt-in receipt), **Not sent** (failed; retryable or final). Publication is never
  shown as delivery.
- **Write lanes.** The UI sends all of a page's writes to one cell through one lane: a send waits for at most the
  one write already running, background syncs and read markers are queued behind it and coalesced
  ([ARCHITECTURE.md](ARCHITECTURE.md#writes-payouts-and-the-network-alpha-11)).
- **Sync status in the inbox.** The inbox shows "Checked for new messages at HH:MM" (the last completed sync), a
  **Check now** button (one sync at a time) and, when the last check is older than 60 s or one is running, a
  *catching up* notice. How long catching up takes after a participant was offline is measured in
  [NETWORK_RELIABILITY.md](NETWORK_RELIABILITY.md).
- **Signals.** `recv_remote_signal` accepts a hint only from an authenticated caller. The conductor's unrestricted
  grant covers only this function. The hint is re-emitted locally as
  `PrivateMessageHint { conversation_id, message_hash, from }`. It carries hashes only, and nothing depends on it
  arriving.

## History and storage

- `get_conversation_messages { target, before, after, limit }` pages by cursor (index link timestamp + message
  hash). The latest page is the default (50, at most 200). `before` scrolls back; `after` is incremental sync.
- `get_private_conversations` lists the conversations with unread counts and the last activity. A preview is
  decrypted only when asked for, and the UI never asks.
- **Unread state** is the private `ConversationReadMarker`. It is correct after reloads, restarts and identity
  switches, and it tells nobody anything.
- **Each page decrypts only its own messages.** A page decrypts the messages it returns and nothing else, so paging
  never re-decrypts a whole history.
- **Browser.**
  - Decrypted text lives only in an in-memory store (`ui/src/lib/messaging/conversationStore.ts`).
  - It is never written to `localStorage`, `sessionStorage` or IndexedDB.
  - It is discarded when the identity changes.
  - The per-identity notification state in `localStorage` holds booking statuses only.
- **Limits.** 2000 characters of plaintext, 16 KiB of ciphertext, 32 messages per receipt and 200 per read marker.
  Validation enforces the limits; the recipient enforces them again when opening.

## Notifications

- **What the toast says.** Toasts are generic: "You have a new message about your stay." or "You have a new message
  about your listing.". They never contain a body, a sender name or a listing title.
- **Where toasts come from.** They are built from `sync_private_messages`, which reports each new incoming message
  once (the receipt marks it as reported). A per-session set of announced hashes guards against overlapping polls.
- **Never in other channels.** Signals, logs, the executor and diagnostics never carry message text.

## Booking notes

| Was public on Alpha 1 | Now |
|---|---|
| `BookingRequest.message` | Must be `""` (validated); sent as `BookingRequestNote` |
| `BookingResponse.note` (accept, decline, cancel) | Must be `""`; sent as `AcceptanceNote`, `DeclineNote`, `CancellationReason` |
| `BookingEvent.note` | Must be `""`; any note is sent privately (`Text`; `DisputeDetails` for a dispute). The executor has no conversation, so its notes are refused |
| `DisputeOpened.reason` | Must be one of `not_as_described`, `damage`, `access`, `cleanliness`, `safety`, `payment`, `cancellation`, `other`; free text becomes `other` + a private `DisputeDetails` message |
| Unyt parked data for escrow instructions | No longer carries the reason ([`sendEscrowSignal`](../unyt/lib/escrow.ts)) |

## Limitations

- **Metadata is public.** Who writes to whom, about which listing or booking, when, how large each message is, and
  when the recipient's conductor opened it. See [COMMUNICATION_PRIVACY.md](COMMUNICATION_PRIVACY.md).
- **No forward secrecy, no key backup, no multi-device.** A compromised keystore exposes the whole history of that
  agent's conversations. A lost keystore loses the agent's own copy.
- **Messages are permanent.** They cannot be edited or deleted; validation refuses both. A sender who regrets a
  message can only send another.
- **Catch-up after a freeze varies.** A conductor that drops off the network without a clean disconnect (suspended
  laptop, SIGSTOP in the tests) keeps a stale view of data it is itself an authority for, and catches up only by
  gossip. In live test 16 this took 0.4 s in one run and more than 300 s in another; a restart catches up at once,
  in 0.1–0.4 s. The UI keeps polling, so the message appears when gossip delivers it.
- **The send window is a coordinator rule.** Validation allows one year after check-out, against the author's own
  timestamp, which the author controls.
- **Read receipts are opt-in and public when given.** The UI does not offer them yet; it marks read privately.

## Future dispute evidence (not implemented)

The design prepares for **selective disclosure** without giving anyone, the executor included, access to
conversations:

- **What a participant would disclose:** one message's `SealedMessage` (the plaintext and its salt) plus the message's
  action hash.
- **What anyone can then check:**
  - the action is signed by the claimed sender and validated;
  - `hash_entry(SealedMessage)` equals the public `content_commitment`;
  - the context names the disputed booking.
- **What this does not prove:**
  - **Completeness.** A participant chooses which messages to disclose. The other party can disclose others, but
    nobody can prove a set is complete. The index links show how many messages exist and when, which bounds the gaps.
  - **Context.** One message can be misleading without the messages around it.
  - **Truth.** Authorship and integrity, not that the content is true.
  - **Timing beyond the author's claim.** Action timestamps are the author's own.

An arbitration flow would add an extern that verifies a disclosed message. It would not add one that reads
conversations.

## Frontend

- **Adapter.** `PrivateMessagingAdapter` (`ui/src/adapters/privateMessaging.ts`), implemented by `HolochainAdapter` and
  `MockHolochainAdapter`. The mock keeps conversations in memory only and seeds the demo notes there. The plaintext
  `getBookingMessages`, `getMyMessages` and `sendBookingMessage` calls are gone.
- **`PrivateConversationDrawer`** is shared by Trips, Hosting, the Messages inbox and Contact host. It shows:
  - the states synchronising, empty, unavailable, undecryptable and not-yet-on-this-device;
  - cannot-send, with the reason;
  - "delivered when the host is next online";
  - Retry;
  - load earlier;
  - the link to the related enquiry;
  - a private indicator.
- **Messages view.** A header item (desktop) and an icon (mobile) open the inbox. It lists conversations with context
  and unread counts, never message text.
- **Contact host** on a listing opens the guest's enquiry.
- **Disputes** pick a public category; the details go privately. The wallet shows the category label.

## Tests

| Layer | Where | What |
|---|---|---|
| Integrity unit | `integrity/rentals/src/message.rs` | Participants, envelope, opened-message checks, tags |
| Sweettests (one conductor, several agents) | `coordinator/rentals/tests/private_messaging.rs`, `v2_features.rs` | Enquiries, booking conversations, executor exclusion, offline delivery and restarts, cancellation, empty notes, DHT marker scan with a positive control |
| UI unit | `ui/src/lib/messaging/*.test.ts`, `ui/src/adapters/mockMessaging.test.ts` | Store, dedupe, ordering, retries, identity switch, no browser storage, notices |
| Live, independent conductors | `unyt/test/live/16-private-messaging.test.ts` (`npm run test:network`) | Scenarios 1–14 and 16–20 with real Unyt escrow, five conductors, an executor process, restarts, SIGSTOP, signals scan and the unrelated peer's full-state scan |
