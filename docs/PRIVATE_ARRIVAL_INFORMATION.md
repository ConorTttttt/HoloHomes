# Private arrival information

Status: **experimental**, branch `feat/private-property-locations`, on a new DNA (see
[LOCATION_MIGRATION.md](LOCATION_MIGRATION.md)). Code:

- `dnas/rentals/zomes/integrity/rentals/src/private_property.rs` (entries and validation);
- `dnas/rentals/zomes/coordinator/rentals/src/arrival.rs` (sharing);
- `ui/src/adapters/privateLocation.ts` (TypeScript types).

The public side is described in [PROPERTY_PRIVACY.md](PROPERTY_PRIVACY.md).

## What is shared, and when

Two items are shared separately:

| Item | Holds | Default release |
|---|---|---|
| **Address** | exact point, street, number, unit, postcode, locality, country, arrival instructions, parking, directions | When the booking is confirmed (`ReleaseRule::OnConfirmation`), or N hours before check-in (`HoursBeforeCheckIn(N)`, N ≤ 720) |
| **Access** | door or key-safe codes and smart-lock instructions | 48 hours before check-in (host-configurable, 0–720) |

A guest receives an item when **all** of these hold:

1. The booking's canonical lifecycle (`lifecycle.rs`, the same derivation the booking screens use) is `Confirmed`,
   `CheckedIn` or `AcceptedNoEscrow`.
   - Escrow bookings are `Confirmed` only once the executor's `locked` outcome is recorded.
   - Non-escrow bookings are confirmed by the host's acceptance.
2. The escrow applicability is known (not `Unknown`).
3. It is no later than 24 hours after check-out.
4. The item's release time has passed.
5. The evidence is visible to the host's conductor: the host's `Accepted` response, plus, for escrow, the executor's
   `locked` event.

| Lifecycle | Eligibility | Effect |
|---|---|---|
| Requested | `PendingRequest` | nothing shared |
| AwaitingPayment | `AwaitingPayment` | nothing shared (an authorised but not yet locked payment included) |
| Synchronising, or escrow `Unknown` | `Synchronising` | nothing shared until the records arrive |
| Confirmed, CheckedIn, AcceptedNoEscrow | `Eligible` | shared on schedule |
| Declined, Withdrawn, Cancelled, CancellationPending, Expired | closed | nothing new; deliveries withdrawn (see below) |
| Disputed | `Disputed` | nothing new; existing deliveries stay |
| CheckedOut, SettlementPending, Completed, or more than 24 h after check-out | `StayEnded` | nothing new |

## Architecture

```text
host conductor                                DHT                              guest conductor
──────────────                                ───                              ───────────────
PropertyPrivateDetails  (private entry)
PropertyAccessDetails   (private entry)
        │ deliver_for(request):
        │  - lifecycle → eligibility
        │  - schedule → due?
        │  - evidence (acceptance, lock)
        ▼
seal(host → guest, payload) ───────► ArrivalInfoDelivery (ciphertext)  ◄─── get_arrival_info(request):
                                     link BookingRequest → delivery           - provenance = booking's guest
                                                                              - open(guest ← host)
                                     ArrivalInfoAcknowledgement  ◄──────────  - check point ∈ booked area
                                     link BookingRequest → ack                - compare with previous version
```

### Sealing

- `ed_25519_x_salsa20_poly1305_encrypt(host, guest, payload)` is a crypto_box from the host's agent key to the guest's
  agent key. Lair performs the Ed25519 → X25519 conversion internally, and the private keys never leave the keystore.
- The payload names the booking request and the private entry action it was sealed from. A delivery copied to another
  booking is detected and shown as `Unavailable`.
- The DHT stores ciphertext only. Validators, the executor and unrelated peers cannot read it. The Sweettests check
  this by scanning every op each peer holds for the plaintext.

### Who may do what

| Call | Who | Enforced by |
|---|---|---|
| `get_my_private_property_details`, `set_private_property_details`, `get_my_access_details`, `set_access_details` | the listing's author | coordinator: the listing's author must be the caller's agent. The data lives only on the host's chain anyway |
| `get_arrival_sharing_status`, `deliver_arrival_info`, `deliver_due_arrival_info`, `enable_arrival_scheduler` | the listing's host | coordinator, as above |
| `ArrivalInfoDelivery` commit | the booked listing's host | **integrity**: the author is the listing's author; the acceptance is the host's `Accepted` response for this request; a lock event, when given, is `EscrowExecuted { outcome: "locked" }` for this request and this acceptance, by the executor named in its terms; versions chain through `supersedes`; size ≤ 48 KiB |
| `request_arrival_info` (remote) | the booking's guest | a capability grant (unrestricted, for this one function only), plus `call_info().provenance` must be the request's author. It returns eligibility only, never private data |
| `get_arrival_info`, `ask_host_for_arrival_info`, `acknowledge_arrival_info` | the booking's guest | coordinator (the caller is the request's author), plus cryptography: only the guest's key opens a delivery |
| `ArrivalInfoAcknowledgement` commit | the booking's guest | integrity |

Client claims are never trusted:

- The host's conductor recomputes eligibility from the signed records (`get_booking` → lifecycle) every time.
- The remote call carries only a request hash. The guest's identity is the call's provenance, which the conductor
  checks.

What integrity **cannot** enforce:

- **That a booking is not cancelled.** Validation cannot prove that something is absent. A host who delivers after a
  cancellation has breached only coordinator rules, and this is the same trust the host already holds over their own
  address.
- **That an escrow booking was locked.** The acceptance does not name its terms, so a delivery without
  `escrow_lock_event` cannot be shown to need one. The host's coordinator always waits for the lock.
- **That the private address is inside the public area.** The private entry is never published. The guest's conductor
  checks it after decrypting.

### Delivery triggers (host online, or not)

Only the host's conductor can deliver, because only it holds the private entries. Delivery runs when:

1. **The app opens.** The UI calls `deliver_due_arrival_info`.
   - It checks every booking of every listing the host has.
   - It returns the bookings where something was delivered or withdrawn.
   - It skips bookings whose records cannot be read yet; the next pass retries them.
   - Each pass reads every booking ever made on the host's listings, including finished ones. That is fine for Alpha
     hosts. A busy host would need an index of open bookings.
2. **The scheduler fires.** `enable_arrival_scheduler` makes the conductor run `deliver_due_arrival_info` every 15
   minutes (an ephemeral schedule) while the conductor runs, including after a restart, once the UI enables it again.
3. **The guest asks.** `ask_host_for_arrival_info` makes a `call_remote` to the host's `request_arrival_info`. If the
   host is offline the guest gets `HostUnreachable` and nothing else happens.
4. **The host acts explicitly.** `deliver_arrival_info(request)` delivers for one booking.

Once delivered, the ciphertext is on the DHT. **The guest can read it while the host is offline**, and a guest who was
offline at delivery time receives it when they reconnect. The DHT is the mailbox, and neither side needs to be online
at the same time as the other. The Sweettest `offline_participants_restarts_and_replacement_listings` covers this.

The schedule is computed from the booking's check-in time. The UI sees the release time as
`HostItemStatus::Scheduled { release_at }` and the guest as `Pending`.

### Corrections

- **Within the same public area.** `set_private_property_details` updates the private entry, and the exact point must
  stay inside the listing's H3 cell. No public entry or index changes, so there is no reindexing.
  - At its next delivery pass, the host's conductor publishes a new version that supersedes the old one.
  - If the change is material, the guest sees the change list and `needs_acknowledgement`. Material means the point
    moved more than 30 m, or the street, number, unit, postcode, locality or country changed.
  - `acknowledge_arrival_info` records the guest's acknowledgement on the DHT, where the host can see it as
    `Delivered` (instead of `AwaitingGuestAcknowledgement`).
  - Instruction-only changes are delivered without needing acknowledgement.
- **To another area.** Not allowed in place. The host archives the listing and creates a replacement. Existing bookings
  keep:
  - the original listing;
  - their payment terms;
  - their reviews and history;
  - their delivered address.

  If the host cannot host them at the old address, the booking must be cancelled (refunded under its terms) and
  rebooked. A guest is never silently moved.
- **Booking terms are untouched.** The public area is part of the listing the guest booked, and the payment terms hash
  covers pricing, not the address. A correction never alters payment or lifecycle records.

### What cannot be withdrawn

- When a booking becomes closed (declined, withdrawn, cancelled or expired), the host's next delivery pass **deletes**
  its deliveries (`withdrawn_now`), and the guest's client shows `NoLongerAvailable`.
- This is a courtesy, not a guarantee:
  - A deleted entry's ciphertext may stay in peers' caches and in DHT history.
  - A guest who opened it has read the plaintext and may have copied it.
- **Once delivered, an address is known to that guest.** Hosts with access codes should change them after the stay.
  That is why access codes are separate and released late by default.

## Devices, backup and recovery

- **The host's private details exist only on the host's conductor** (source chain, private entries). If that device is
  lost without a backup, they are gone.
  - The public listing survives, but nothing can be delivered until the host re-enters the details on a new agent.
  - A new agent cannot edit the old listing. That means a new listing, on a new agent, with the old bookings left
    behind.
  - **Hosts must back up their conductor** (the same requirement as for their Unyt keys; see
    [ESCROW_RECOVERY.md](ESCROW_RECOVERY.md)).
- **Multiple devices:**
  - Holochain 0.7 has no multi-device agent. A second device is a second agent, which can neither read the host's
    private entries nor open deliveries sealed to another agent.
  - A guest must read their arrival information from the conductor that made the booking. A copy of a delivered address
    held elsewhere is the guest's own business.
  - The agent-linking zome (Flowsta identity) links identities, not keys, so it does not help here.
- **Guest device replacement:** a restored conductor (same agent key) reopens every delivery. A new agent cannot.
- **Restart:** private entries and deliveries persist across conductor restarts. After a restart the UI enables the
  scheduler again, as it does each time the app opens. This is covered by the offline Sweettest.

## Cryptographic notes

- crypto_box (X25519 + XSalsa20-Poly1305), derived from the Ed25519 agent keys, gives **no forward secrecy**. Anyone
  who later obtains the guest's or the host's agent private key can open every delivery between them still held on the
  DHT.
- Deliveries reveal metadata publicly:
  - that a host delivered arrival information for a booking, and when;
  - its version count;
  - its approximate size, and that the guest acknowledged a correction.
- Each private entry carries a 32-byte random salt, so its public entry hash cannot be matched against guessed
  addresses.

## Frontend integration

The types are in `ui/src/adapters/privateLocation.ts`. Both adapters implement `PrivateLocationAdapter`. The mock
follows the same eligibility table, without encryption.

| Screen | Calls |
|---|---|
| App start (any agent) | `enableArrivalScheduler()`, then `deliverDueArrivalInfo()` (already wired in `App.tsx`; a no-op for agents with no listings) |
| Host: listing settings, "Private address & arrival" | `getMyPrivatePropertyDetails`, `setPrivatePropertyDetails` (a correction outside the area is refused with a message to create a new listing) |
| Host: listing settings, "Access codes" | `getMyAccessDetails`, `setAccessDetails` |
| Host: a booking | `getArrivalSharingStatus(request)`: show `address` and `access` states (`NotProvided`, `NotEligible`, `Scheduled{release_at}`, `Delivered`, `AwaitingGuestAcknowledgement`); a "Send now" button → `deliverArrivalInfo(request)` |
| Guest: a booking | `getArrivalInfo(request)`: per item `NotEligible{reason}`, `Pending{reason}` (with a "Ask the host" → `askHostForArrivalInfo`, showing `HostUnreachable` as "the host is offline; it will arrive when they are back"), `Delivered{info, changes, needs_acknowledgement}` (with an "I have seen the new address" button → `acknowledgeArrivalInfo(delivery_hash)`), `NoLongerAvailable`, `Unavailable{reason}` |

Rules for the frontend:

- **Keep public and private retrieval separate.** Listing, search and map components receive only `Listing` and
  `ListingMatch`, never the private types. Private calls belong only in the host's settings and in the guest's own
  booking page.
- **Do not cache private details in `localStorage`, `sessionStorage` or IndexedDB.** The conductor is the store. The
  mock adapter stores them in `localStorage` because it has no conductor.
- **Show the exact point only to the host and to the delivered guest.** For the guest, use the `Delivered` address's
  `exact_location`, with a link out to a map app.
- **Explain irrevocability** to hosts in the access-code form: codes cannot be recalled once shared, so change them
  after each stay.
