# Communication privacy

What every party can learn from HoloHomes communication on the experimental private-messaging DNA (branch
`feat/private-messaging`). The design is in [PRIVATE_MESSAGING.md](PRIVATE_MESSAGING.md); property and arrival data
are in [PROPERTY_PRIVACY.md](PROPERTY_PRIVACY.md).

## Inventory of communication paths

| # | Path | Alpha 1 | This branch |
|---|---|---|---|
| 1 | `BookingMessage.body` (P2P messages) | Public plaintext entry, readable by every peer, permanent | **Removed.** Replaced by sealed `PrivateMessage` |
| 2 | `BookingRequest.message` (request note) | Public plaintext | Must be empty (validated); sealed as `BookingRequestNote` |
| 3 | `BookingResponse.note` (accept, decline, withdraw, cancel) | Public plaintext | Must be empty; sealed as the matching note kind |
| 4 | `BookingEvent.note` | Public plaintext | Must be empty; any note is sealed. The executor cannot send one |
| 5 | `DisputeOpened.reason` | Public free text | A fixed category; details sealed as `DisputeDetails` |
| 6 | Unyt parked data for escrow instructions | Carried the cancel or dispute reason, public on the Unyt network | Carries only the instruction kind and the booking reference |
| 7 | Remote signals | None | Hash-only hints (`conversation_id`, `message_hash`, sender) to the other participant's conductor |
| 8 | Local signals to the UI | Committed records | Unchanged; a sender's own `PrivateMessage` record holds ciphertext only |
| 9 | UI toasts | "New message from <name> on <listing> …" | "You have a new message about your stay/listing." |
| 10 | Browser storage | Live adapter: last-read timestamps per booking. Mock: every message in `localStorage` | Live: booking statuses only. Mock: conversations in memory, never persisted |
| 11 | Diagnostics (`unyt/devnet/diagnose.ts`) | Redacted message text | Unchanged; it never fetches conversations |
| 12 | Executor process and logs | Read booking records (with their notes) | Reads booking records, which hold no free text; cannot open conversations |
| 13 | Sweettest and live test logs | Printed message bodies | Tests print hashes and counts. Assertions name fictional markers only |

### Remaining plaintext (not changed by this branch)

| Path | Why it stays | Advice |
|---|---|---|
| `HostDateBlock.note` | The host's own calendar note, public on the DHT | Do not write personal details; a future DNA could make it private |
| `ExecutionFailed.reason` | The executor's technical error text (no participant input) | Keep the executor's messages technical |
| Listing title, description, photos and captions, host name, neighbourhood, reviews | Public by purpose | See [PROPERTY_PRIVACY.md](PROPERTY_PRIVACY.md) L6 |
| Photon geocoding queries (`photon.komoot.io`) | A third-party service | See [PROPERTY_PRIVACY.md](PROPERTY_PRIVACY.md) L7 |
| Alpha 1 network history | Permanent on that network | See [MESSAGING_MIGRATION.md](MESSAGING_MIGRATION.md) |

## Who can see what

| Data | The two participants | The escrow executor | Any other peer, and network operators | Validators |
|---|---|---|---|---|
| Message text, kind, composed time | Yes | No | No | No |
| That a message exists, its conversation id, sender (author), recipient, context (listing + guest, or booking request), publish time, ciphertext size | Yes | Yes | Yes | Yes |
| Delivery receipts (who acknowledged which messages, when) | Yes | Yes | Yes | Yes |
| Read receipts | Only if the reader opted in, then public | Same | Same | Same |
| Read markers (what I have read) | Only the owner (private entry) | No | No | Author only |
| Unread counts, previews | Only the owner's conductor and UI | No | No | — |
| Signals | The two conductors (hashes only) | No | No | — |

### Metadata visible to participants

Both see the full conversation, including:

- each message's kind and composed time;
- receipts;
- the related enquiry.

### Metadata visible to unrelated peers

Everything in the second row above, which is a lot:

- **who talks to whom**: the sender is the action author and the recipient is in the entry and the link base;
- **about which listing or booking**;
- **how often and when**;
- **roughly how long each message is**: the ciphertext length leaks the size of the plaintext. Messages are not padded;
- **whether and when the recipient's conductor opened each message**, from the delivery receipts.

These are inherent to a public DHT that validates participants deterministically. Hiding them would need private
entries plus a different delivery channel (for example `send_remote_signal` only, losing offline delivery) or
mixing, which Holochain 0.7.1 does not provide.

## What validation, the coordinator and the conductor each check

| Concern | Where |
|---|---|
| Participants come from the listing and booking request records, never from the caller | Integrity (deterministic) and the coordinator |
| The author is a participant and the recipient is the other one | Integrity |
| A host's first enquiry reply cites the guest's message | Integrity |
| Size limits, envelope version, receipt rules, no updates or deletes | Integrity |
| Booking time window (one year, against the author's timestamp) | Integrity |
| Shorter send window (180 days, longer while the stay is in dispute, cancellation or settlement) | Coordinator |
| Read access (refusing a non-participant) | Coordinator (anyone can still fetch the ciphertext from the DHT) |
| Decrypted content matches its envelope, author and commitment | The recipient's conductor, on every open |

**Confidentiality comes from encryption alone.** Coordinator checks only stop a conductor from doing work for a
non-participant; they are not what keeps the content secret. Validation proves who may write; it cannot read.

## Key compromise

- **Compromised keystore.** If an agent's lair keystore and its passphrase are compromised, the attacker can decrypt
  **every** message that agent ever sent or received, from ciphertexts any peer serves. They can also sign new
  messages as that agent.
  - There is **no forward secrecy**: `crypto_box` keys are static per agent pair.
  - There is **no post-compromise security**: nothing heals after the compromise.
  - The only remedy is a new agent key. This is a new identity on the network; Flowsta linking can connect the
    identities publicly. Past ciphertexts stay exposed.
- **Escrow executor compromise.** The executor's key exposes no conversations, because the executor is never a
  participant.
- **Network operators** (bootstrap and relay servers) see transport metadata (IP addresses, timing) and no content.
  DHT peers see what the table above says.

## Device loss

- **Lost device, keystore intact.** If the keystore is passphrase-protected and the passphrase is strong, the
  ciphertexts on the lost device are as safe as the network's copies.
- **Unlocked keystore.** The finder can read everything, as with a key compromise.
- **No backup, no recovery.** A participant who loses their only keystore cannot read their past conversations again
  on a new device. The messages remain on the DHT, but only the old key opens them; there is no key backup or
  multi-device sync. The other participant still has the full history.
- **The browser holds no keys and no decrypted text.** A lost browser profile exposes only booking statuses.

## Tests that check privacy

- **Sweettests** (`tests/private_messaging.rs`):
  - scan every conductor's full cell state for a fictional message marker, phone number and address;
  - as a positive control, find the sealed ciphertext and the commitment in an unrelated agent's state.
- **Live test 16** (`unyt/test/live/16-private-messaging.test.ts`) does the same over independent conductors:
  - it scans the unrelated peer's full state;
  - it scans every app signal any client received;
  - it checks the public booking records for the request note and the cancellation reason.
- **Live test 16, MSG 8** (Alpha 1.1, integrated): five parties (host, guest, second guest, unrelated peer, executor)
  around a private listing, a paid booking with arrival information delivered, a hidden property and a dispute. The
  executor, the second guest and the unrelated peer are refused `get_arrival_info`, and their full HoloHomes and
  Unyt states contain no street address, arrival instructions, door code, coordinates (as text or as encoded
  floats), dispute detail or message text. The public dispute event names only the category. Positive controls: the
  host's own state holds its private data, and the scanned parties hold the sealed ciphertext.
- **Browser** (`e2e/tests/mock-private-messaging.spec.ts`): an identity switch closes the open conversation, leaves
  no decrypted message on the page or in browser storage, and shows the new identity's (empty) inbox.
- **UI unit tests** check that nothing is written to `localStorage` or `sessionStorage`, that a new identity gets an
  empty store, and that notices contain no content.
