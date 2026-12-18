# Messaging migration

This document is about Alpha 1's public messages and the experimental private-messaging DNA.

## What changes

The private-messaging branch changes the rentals integrity zome:

- new entry and link types;
- the old `BookingMessage` entry and its links are removed;
- free text in booking records is refused.

It therefore produces a **new DNA hash**: a separate network. Recorded identity:
[`release/experimental/private-messaging-dna-identity.json`](../release/experimental/private-messaging-dna-identity.json).

| | Alpha 1 (`uhC0k18eo63w…`) | Private locations (`uhC0kUoqXkQd…`) | Private messaging (this branch) |
|---|---|---|---|
| Messages | Public `BookingMessage` entries | Same as Alpha 1 | Sealed `PrivateMessage` entries |
| Booking notes and reasons | Public | Public | Empty on public records; sealed in conversations |
| Dispute reason | Free text | Free text | Category; details sealed |
| Enquiries before booking | Listing-level public messages | Same | Private enquiry per guest per listing |

The networks cannot talk to each other. A conductor runs one DNA per cell; an app on the new DNA sees none of the
old network's data.

## Alpha 1 messages stay public

- **Everything sent on Alpha 1 stays public.** That covers every message, request note, response note and dispute
  reason, and it is stored by any peer that held it. Holochain has no deletion that removes content from other
  peers. A delete is a tombstone; the original remains in their stores and in the author's chain history.
- **It cannot be made confidential afterwards.** Encrypting a copy elsewhere does not remove the public original.
- **Nothing is migrated automatically.** This branch has no import from Alpha 1:
  - re-publishing historic plaintext into the new network, even encrypted, would copy data that participants wrote
    under different expectations, without their consent;
  - it would pretend that the copy is the record;
  - it would need both participants' keys on the new network.

### Advice for Alpha 1 participants

- Treat everything written on Alpha 1 as public.
- Do not repeat sensitive details that are already there.
- Anyone who must contact an Alpha 1 counterpart about a historic booking should do so on the network that holds the
  booking (Alpha 1), knowing it is public, or start a new conversation on the new network if both moved.

## No plaintext fallback

- **Messages need the new DNA.** The new DNA has no plaintext message type, so a client cannot fall back to one.
- **The UI reports a send that cannot be sealed and published.** Examples: no keystore, a non-participant, a closed
  conversation, the network unreachable. The message shows **Not sent**, with the reason, and with Retry where a retry
  can succeed. The text stays in the local outbox until the person dismisses it. It is never published in the clear.
- **Booking notes go with their record or not at all.** The request, response, cancellation and dispute calls seal
  their notes in the same zome call. If sealing fails, the whole call fails and nothing is recorded.
- **An old client cannot write plaintext here.** A client built for Alpha 1 calls `send_message` or
  `get_messages_for_booking`; those externs no longer exist. If it sends a booking note in the public field, the
  coordinator moves the note into the private conversation. Even if a modified coordinator published the note,
  validation rejects it.

## Moving to the new DNA

- **Participants start fresh.** Listings, bookings, escrow agreements, reviews and identity links are not carried
  over. This is the same position as the private-locations DNA; see [LOCATION_MIGRATION.md](LOCATION_MIGRATION.md) for
  the operator procedure and the Unyt side, which is unchanged.
- **Unyt (escrow) is a separate network and is unaffected.** One exception: new escrow instructions no longer carry a
  free-text reason. Agreements created by older clients may already hold one, and that stays public on the Unyt
  network.
- **The Alpha 1 release is untouched.** `release/dna-identity.json`, its artefacts and the packaging script are
  unchanged. `scripts/package-alpha.sh` refuses to package while `release/experimental/ACTIVE` exists.

## Compatibility of this DNA with the private-locations DNA

- **Changed:** `rentals_integrity`.
  - Every private-location type and rule is kept: public area, private details, sealed arrival information.
  - The messaging types are new.
  - The booking free-text rules are tightened.
- **Unchanged:** `agent_linking_integrity`, byte-identical.
- **A different network.** It is not compatible with the private-locations network: a client for one cannot join
  the other.
