# The booking lifecycle

A HoloHomes booking is a handful of signed records:
- the guest's request;
- the host's answer, or a later cancellation;
- for escrow bookings, the host's payment terms and the signed booking events that mirror the Unyt escrow.

Before this change, each screen worked out from those records where a booking stood, and each got a different
answer. Trips sorted by the host's decision alone, so a booking that was accepted but never paid showed as "Confirmed
by host". The escrow panel read the escrow state. Notifications diffed the decision. Reviews only checked "accepted
and past check-out". So an unpaid, expired reservation could be reviewed, and an accepted escrow booking could be
cancelled the ordinary way after it was paid.

Now the rentals coordinator derives one **lifecycle** for every booking, for the agent asking, at the time it is
asked. Every screen and every coordinator check reads that lifecycle.

| Where | What |
|---|---|
| `dnas/rentals/zomes/coordinator/rentals/src/lifecycle.rs` | `derive_lifecycle`: pure; the state mapping, the permitted actions, the cancellation estimate and review eligibility |
| `…/coordinator/rentals/src/booking.rs` | `resolve_booking`: one link query and one batched fetch per booking. `LifecycleCtx`: whether escrow applies and who the host is. It also holds the externs. |
| `…/coordinator/rentals/src/payment.rs` | `derive_state`: the escrow state machine, unchanged and reused |
| `ui/src/lib/bookingLifecycle.ts` | Mirrored types and presentation only: badges, explanations, groupings and notification text |
| `ui/src/components/CancelBookingDialog.tsx` | The one cancellation dialog, for guests and hosts |

## Architecture

```
signed records (DHT)                    coordinator (per call, per agent)                  React
─────────────────────                   ─────────────────────────────────                  ─────
BookingRequest           ─┐
BookingResponse(s)        ├─ resolve_booking ─┬─ derive_state (escrow fold) ─┐
PaymentTerms              │   (1 get_links,   │                               ├─ derive_lifecycle ─► BookingView.lifecycle
BookingEvent(s)          ─┘    1 batched get) └─ escrow applicability ───────┘        │                 │
                                                                                       │                 ├ badges, groups, toasts
                                                         cancel_booking ◄──────────────┤                 ├ buttons (actions.*)
                                                         record_escrow_cancellation ◄──┤                 └ cancel dialog (cancellation)
                                                         create_review ◄───────────────┤
                                                         respond_to_booking (overlap) ◄┤
                                                         booking_busy_ranges ◄─────────┘ (holds_dates)
```

The lifecycle follows these rules:
- **Nothing is stored.** No mutable status record exists; the lifecycle is recomputed on every read. No new
  integrity types or on-chain events were added. The DNA hash is unchanged, because only the coordinator zome
  changed.
- **One state machine.** `derive_lifecycle` does not refold the escrow events. It takes `derive_state`'s
  `BookingStatus` and `PaymentStatus` and maps them, together with the booking decision.
- **Booking status and money status stay separate.** `status` says where the stay is. `payment_status` is the
  escrow's own `PaymentStatus` (`null` when no escrow applies).
- **Per agent.** `viewer` (Guest, Host, Executor or Other) decides `actions`, so the same booking offers the guest
  "Pay" and the host nothing.
- **Deterministic.** The same records and the same `now` give the same lifecycle. A unit test checks this.

## States

```mermaid
stateDiagram-v2
    [*] --> Requested
    Requested --> Withdrawn: guest withdraws
    Requested --> Declined: host declines
    Requested --> AcceptedNoEscrow: host accepts (plain)
    Requested --> Synchronising: accepted, terms not visible yet
    Synchronising --> AwaitingPayment: terms arrive
    Synchronising --> AcceptedNoEscrow: proven / grace passed: no terms
    Requested --> AwaitingPayment: host accepts with escrow

    AcceptedNoEscrow --> Cancelled: cancel_booking
    AcceptedNoEscrow --> Completed: check-out passes

    AwaitingPayment --> Cancelled: cancel_booking (unpaid)
    AwaitingPayment --> Expired: deadline passes unpaid
    AwaitingPayment --> Confirmed: executor locks funds
    AwaitingPayment --> CancellationPending: escrow cancel while payment parked
    AwaitingPayment --> Expired: deadline passes, executor returns parked payment

    Confirmed --> CheckedIn: CheckedIn event
    Confirmed --> CancellationPending: escrow cancel
    CheckedIn --> CancellationPending: escrow cancel
    Confirmed --> CheckedOut: host checkout, grace not over
    CheckedIn --> CheckedOut: host checkout, grace not over
    Confirmed --> SettlementPending: guest checkout
    CheckedIn --> SettlementPending: guest checkout
    CheckedOut --> SettlementPending: guest checkout or grace over
    SettlementPending --> Completed: executor settles

    Confirmed --> Disputed: dispute opened
    CheckedIn --> Disputed
    CheckedOut --> Disputed
    SettlementPending --> Disputed
    Disputed --> Completed: executor resolves (dispute_resolved)

    CancellationPending --> Cancelled: executor refunds per policy
```

| Status | Meaning | Holds dates |
|---|---|---|
| Requested | The guest asked and the host has not answered | no |
| Withdrawn | The guest withdrew before an answer | no |
| Declined | The host declined | no |
| AcceptedNoEscrow | Accepted with no payment terms. Payment is arranged directly; HoloHomes moves no money | yes |
| Synchronising | Accepted, but this reader cannot yet see whether payment terms exist. No actions are offered | yes |
| AwaitingPayment | Escrow terms exist and the stay is **not** confirmed. This covers Unpaid, AuthorisationPending (paid, not yet locked) and PaymentFailed | yes |
| Confirmed | Funds are locked in escrow | yes |
| CheckedIn | Funds are locked and a `CheckedIn` event is recorded | yes |
| CheckedOut | The host recorded checkout and the guest has not; settlement waits for the guest or the grace period | yes |
| SettlementPending | Checkout is complete; waiting for the executor to pay out | yes |
| Completed | Settled. Also covers a resolved dispute and a non-escrow stay after check-out | yes (history) |
| CancellationPending | Cancelled on HoloHomes while the escrow still holds money; waiting for the executor | yes |
| Cancelled | Cancelled, and any escrow outcome recorded | no |
| Expired | The payment deadline passed with nothing locked | no |
| Disputed | A dispute is open; funds are held | yes |

### Mapping from the escrow state machine (escrow bookings)

| `derive_state` booking status | `payment_status` | HoloHomes cancellation recorded? | Lifecycle status |
|---|---|---|---|
| AwaitingPayment | Unpaid | yes | Cancelled (released, no money) |
| AwaitingPayment | AuthorisationPending / PaymentFailed | yes | CancellationPending |
| AwaitingPayment | any | no | AwaitingPayment |
| Expired | Unpaid | yes | Cancelled |
| Expired | any other | — | Expired |
| Confirmed / CheckedIn / SettlementPending | FundsLocked / SettlementPending | yes | CancellationPending |
| Confirmed | FundsLocked | no | Confirmed |
| CheckedIn | FundsLocked | no | CheckedIn |
| SettlementPending | SettlementPending, only host checked out, before `host_settle_after` | no | CheckedOut |
| SettlementPending | SettlementPending | no | SettlementPending |
| Completed | Settled | — | Completed |
| Cancelled | Refunded / PartiallyRefunded | — | Cancelled |
| Disputed | Disputed | — | Disputed |

### Non-escrow bookings and unknown applicability

| Decision | Escrow | Lifecycle status |
|---|---|---|
| none | — | Requested |
| Withdrawn / Declined | — | Withdrawn / Declined |
| Accepted, before check-out | NotApplicable | AcceptedNoEscrow |
| Accepted, after check-out | NotApplicable | Completed |
| Cancelled | NotApplicable | Cancelled |
| Accepted | Unknown | Synchronising (holds dates, no actions) |
| Cancelled | Unknown | Cancelled (synchronising) |

## Booking status vs payment status

`status` answers "is the stay on?" and `payment_status` answers "where is the money?". They are deliberately
separate, so the UI never mistakes one for the other:
- `AwaitingPayment` with `AuthorisationPending`: the guest has paid into the agreement, and the stay is still not
  confirmed.
- `CancellationPending` with `FundsLocked`: the stay is off, and the money is still held.
- `Cancelled` with `Refunded`, with `PartiallyRefunded`, or with `Unpaid`. These are three different stories, and the
  UI tells all three.

Refund wording ("refunded", "partly refunded") appears only when `payment_status` is `Refunded` or
`PartiallyRefunded`, which means a signed `EscrowExecuted` outcome is recorded. Sending a cancellation never claims
a refund.

`stay_confirmed` is true from Confirmed onwards, and for AcceptedNoEscrow. `stay_completed` is true when a stay
evidently took place:
- Completed by settlement;
- Completed by a resolved dispute, when a `CheckedIn` or `CheckedOut` event exists or the dispute was opened at or
  after check-in;
- a late cancellation after a recorded check-in or checkout.

## Permissions

`actions` are derived for the viewer. At most one cancellation route is ever offered. The unit tests assert this.

| Action | Who | When |
|---|---|---|
| `can_withdraw` | guest | Requested |
| `can_respond` | host | Requested |
| `can_cancel` (ordinary) | guest, host | AcceptedNoEscrow; or AwaitingPayment + Unpaid before the payment deadline. Always before check-out |
| `can_escrow_cancel` | guest, host | Confirmed / CheckedIn with FundsLocked, before check-out. Also AwaitingPayment with AuthorisationPending or PaymentFailed, before the deadline. In CancellationPending, only the party who cancelled may re-send. |
| `can_pay` | guest | AwaitingPayment with Unpaid or PaymentFailed, before the deadline |
| `can_check_in` | guest, host | Confirmed, not yet checked in by this party |
| `can_check_out` | guest, host | Confirmed / CheckedIn / CheckedOut / SettlementPending, not yet checked out by this party |
| `can_dispute` | guest, host | funds locked or settlement pending, not cancelled |
| `can_review` | guest | see *Reviews* |

The coordinator enforces `can_cancel`, `can_escrow_cancel` and `can_review` in `cancel_booking`,
`record_escrow_cancellation` and `create_review`. The other actions are enforced where they always were: by
integrity validation (who may author what), by `record_booking_event` and by the Unyt agreement.

## Calendar

`booking_busy_ranges_for_listing` returns a booking's dates exactly when `lifecycle.holds_dates`:
- AwaitingPayment holds them until the payment deadline;
- Synchronising holds them, because it is safer to over-block for a moment than to double-book;
- Expired, Cancelled, Withdrawn and Declined release them.

`respond_to_booking` refuses to accept a request that overlaps another booking the host has accepted *and that still
holds its dates*. It reads the host's own chain for accepted responses, then the lifecycle of each overlapping one.
So an expired or cancelled booking no longer blocks a replacement. The host calendar labels each held range with its
lifecycle badge ("Awaiting guest payment", "Confirmed · funds locked", "Dispute open", …).

## Reviews

`create_review` builds the lifecycle and accepts a review only when `review.eligible` is true. It then checks the
network for an existing review by this agent, and it still links a Flowsta identity attestation when there is one.
The reasons, in the order they are checked:

| Situation | Message (substring is stable) |
|---|---|
| Caller is not the guest | "You can only review your own bookings" |
| Requested | "The host has not responded to this booking yet" |
| Withdrawn / Declined | "Only accepted bookings can be reviewed" |
| Already reviewed | "You have already reviewed this booking" |
| Synchronising | "…still synchronising…" |
| Expired | "This reservation expired before it was confirmed…" |
| AwaitingPayment | "…never confirmed…" (or "…checked out…" before check-out) |
| Cancelled with no stay | "This booking was cancelled before a stay took place" |
| CancellationPending | the cancellation is still being processed |
| Disputed | "Reviews open once the dispute … is resolved" |
| Before check-out | "You can only leave a review after your stay has checked out." |
| Confirmed / CheckedIn after check-out | "Check out first…" |
| CheckedOut / SettlementPending | "Reviews open once the escrow settles this stay" |
| Completed by a dispute with no stay | "…dispute was resolved without a stay" |
| **Eligible** | Completed (settled, or non-escrow after check-out); a resolved dispute with evidence of a stay; a late cancellation after check-in |

**After a dispute is resolved.** The booking becomes Completed with `last_outcome = "dispute_resolved"`. Whether it
can be reviewed depends on evidence that the guest stayed:
- a `CheckedIn` or `CheckedOut` event, or a dispute opened at or after check-in, makes it reviewable;
- a dispute opened before check-in with no check-in event means it is not reviewable.

The executor's award does not decide this, because it says how the money was split, not whether the stay happened.

**Integrity vs coordinator.** Integrity validation still enforces the review rules: the guest authors it, the booking
was accepted, the timestamp is after check-out, and the rating is 1–5. Integrity cannot enforce the escrow-aware rules
(not expired, not cancelled before a stay, settled). The reasons:
1. Validation must be deterministic and can only fetch dependencies named in the entry.
2. A `Review` names the request and the `Accepted` response, but nothing names the `PaymentTerms`.
3. An `Accepted` response carries no marker saying escrow applies, so validation cannot tell "no terms" from "terms
   it was not told about".
4. Validation must never read Unyt.

Enforcing these rules on the network needs a schema change, for example a `BookingResponse.escrow_terms` marker,
or `Review` naming the settling `EscrowExecuted` event. That changes the integrity zome and so **the DNA hash**,
which means a new network and a data migration. This change does not do it. Today these rules are enforced by
every honest coordinator, and a modified client could still write such a review. It would be valid on the network,
but every honest client can see from the lifecycle that the booking was never settled.

## Cancellation

There are two routes, and the lifecycle decides which one applies. It never offers both.

| Route | When | What happens |
|---|---|---|
| **Ordinary** (`cancel_booking`) | AcceptedNoEscrow, or escrow AwaitingPayment + Unpaid | Writes `BookingResponse::Cancelled`. Dates are released at once and no money moves. |
| **Escrow** (`sendEscrowSignal(…, 'cancel')` then `record_escrow_cancellation`) | escrow money is parked or locked | 1. The cancel signal is parked in the Unyt agreement: that is the instruction. 2. HoloHomes records `Cancelled` (idempotent), and the booking shows CancellationPending. 3. The executor runs the agreement under the cancellation policy, and the booking becomes Cancelled with `Refunded` or `PartiallyRefunded`. |

`cancel_booking` refuses a paid escrow booking: "…is in Unyt escrow: cancel it through the escrow so the refund
follows the cancellation policy". `record_escrow_cancellation` refuses a booking with no escrow payment, with "use
cancel_booking". Neither cancels after check-out.

The dialog (`CancelBookingDialog`) shows the dates, nights, currency, amount held, deposit, policy, and the estimated
split from `lifecycle.cancellation`:
- **host cancel:** a full refund;
- **guest cancel before `free_cancellation_until`:** a full refund;
- **guest cancel after that deadline:** the policy's host share and the fee are kept, and the rest is refunded;
- **payment parked but not locked:** everything is returned.

It says the figures are an estimate, and that the money moves only when the trusted test executor runs
(`requires_executor`). The confirm button is disabled while the call is in flight, and no refund toast is shown.

The escrow signal is parked before the HoloHomes record is written. If the HoloHomes write fails (for example, this
agent's view lags the escrow), the escrow still acts on the signal. The dialog reports this, and the cancelling
party can re-send from CancellationPending: `record_escrow_cancellation` is idempotent.

## Eventual consistency

The rules here are mostly about not reading "I can't see it yet" as "it doesn't exist".

- **Which payment mode an acceptance has.** The host's link from the request to its acceptance
  (`BookingRequestToResponse`) carries the payment mode as its tag, written in the same commit as the response and
  signed by the host: `hh.accept.v1:no-escrow` (`respond_to_booking`) or `hh.accept.v1:escrow`
  (`accept_booking_with_escrow`, which writes the response at sequence `n`, the link at `n+1` and the terms at `n+2`).
  Integrity does not constrain link tags, so this needed no DNA change. A reader that sees the acceptance but not the
  terms decides with `escrow_applicability` (lifecycle.rs, pure and unit-tested):
  1. Visible terms always mean Escrow.
  2. The host reads its own chain, which is authoritative.
  3. If the reader recorded booking events for this request itself, escrow is certain: Unknown, never "no escrow".
  4. **Tagged no-escrow** → NotApplicable at once. (Terms the host adds later with `set_payment_terms` take over as
     soon as they are visible.)
  5. **Tagged escrow** (or links that disagree) → the terms are owed. Single-booking reads look for them at `n+2` on
     the host's chain; until they are found the answer is Unknown, **however long it takes**. It never becomes
     "no escrow".
  6. **Untagged** (an acceptance written by a coordinator older than the tags) keeps the earlier rules: after
     `TERMS_SYNC_GRACE_MICROS` (10 min) NotApplicable; before that, single-booking reads ask the host's agent
     activity for the action at `n+2` (PaymentTerms → Escrow; another action, or none while the chain head is `n+1`
     → NotApplicable; anything else → Unknown). When the network read reports nothing at all (`ChainStatus::Empty`:
     no remote authority answered), the reader's own store is asked for the same action, and only a positive find
     counts.
  7. List reads skip the host-chain lookups to stay cheap.

  Synchronising holds the dates and offers no actions, so nothing can bypass an escrow that is about to appear.

  Why the tag (defect 11): on Holochain 0.7.1 a network-strategy `get_agent_activity` that finds no remote peer
  (`NoPeersForLocation`) returns an empty answer and does not fall back to the local store, even when this node is an
  authority holding the data. With every agent on one conductor (the devnet, the live tests) and on small or partly
  offline networks, step 6 could not prove "no terms", and a guest saw a booking accepted without escrow as
  Synchronising for the full 10 minutes (measured: 602 s). With the tag it is read at once (measured: 20 ms). The
  Sweettests, with one conductor per agent, always had a remote authority, which is why they passed.
- **Stale responses in the UI.** Every booking fetch in `App` takes a generation number. A slow background poll that
  finishes after a newer refresh is dropped. The escrow panel does the same for its own fetches.
- **Reconciliation after a mutation.** Every mutation calls the app-wide refresh: trips, host requests, busy ranges,
  reviews and counts. Background polling is bounded and visibility-aware:
  - the app polls every 5 s and the escrow panel every 4 s, only while the tab is visible;
  - the escrow panel slows to 30 s when nothing is awaited, and stops for settled bookings.
- **Fresh client.** A new device has no local state. The lifecycle is derived from the DHT, so it gets the same
  answer as soon as the records reach it.
- **Notifications.** Statuses stored by the previous version (`Pending`, `Accepted`, …) are migrated:
  - `Accepted` is dropped, so the booking is seen afresh without a toast;
  - the others map directly.

## Executor outage

While an executor step is awaited, `awaiting_executor` is true and `awaiting_executor_since` says since when. Awaited
steps are:
- locking a parked payment;
- returning a payment parked after the deadline;
- settling;
- refunding a cancellation;
- resolving a dispute.

After `EXECUTOR_DELAY_MICROS` (2 min), `executor_delayed` is true. The UI then says "The escrow executor has not acted
for a while and may be offline; nothing has been released or refunded yet". Nothing else changes:
- the booking stays in its pending state;
- the dates stay held, except for an Expired booking whose payment is still being returned;
- no money is claimed.

When the executor returns, its next pass first records any RAVEs that already ran, then runs the agreement only if
something is due, and the lifecycle moves on.

A separate **recovery status** is derived on the client from the lifecycle, the verified Unyt record and the viewer's
pending receipts (`assessRecovery` in `unyt/lib/recovery.ts`). It is never stored, and it is not a second state
machine. It can say, for example:
- `Synchronising`: Unyt already shows the outcome;
- `ReceiptPending`: a payout is waiting for your client to collect it;
- `ExecutorUnavailable`: the executor is needed, and nobody else can act.

See [ESCROW_RECOVERY.md](ESCROW_RECOVERY.md#the-recovery-status). The executor delay also raises one notification
per episode (`executorDelayMessage`).

A late `PaymentAuthorised` from a guest whose client stopped mid-payment is accepted when the booking does not yet
name an agreement. It only names the agreement and never changes a money state. This is a coordinator change, so the
DNA hash is unchanged. Expired bookings with a parked payment show in "Upcoming & active" until the return is
recorded, so money in motion is never hidden in "Cancelled".

## Guarantees

| Guarantee | Enforced by |
|---|---|
| Only the host answers; only the guest withdraws; only guest or host cancels | integrity validation |
| Responses, terms, events and reviews are immutable | integrity validation |
| Terms match the request (dates, currency, amounts derive from the listing) | integrity validation |
| Escrow events are authored by the right party (executor outcomes by the executor) | integrity validation |
| A review is by the guest, for an accepted booking, after check-out, rating 1–5 | integrity validation |
| No ordinary cancellation of a paid escrow booking | coordinator (`cancel_booking`) |
| No review of an expired, unpaid, cancelled-before-stay, unsettled or disputed booking | coordinator (`create_review`) |
| No acceptance overlapping a booking that still holds dates | coordinator (`respond_to_booking`, host's own chain) |
| One review per booking | coordinator (best effort: two devices racing could both pass) |
| Money moves only per the agreement and policy | Unyt Smart Agreement, run by the trusted test executor |

## Reproducing the tests

These steps assume:
- holochain **0.7.1** (`HOLOCHAIN_BIN`);
- temp and build directories on a disk with room.

```sh
# Coordinator unit tests for derive_lifecycle (pure, fast)
cargo test -p rentals --lib

# Multi-agent Sweettests: host, guest, executor and a third party on one conductor network.
#   tests/lifecycle.rs covers:
#     A  escrow request → pay → lock → check-in → checkout → settle → review (once)
#     B  an unpaid reservation expires
#     C  guest cancels before payment
#     D  guest cancels late, with the policy estimate
#     E  host cancels a paid booking: pending, then refunded
#     F  dispute, then resolution, then review
#     G  a duplicate RAVE is a no-op
#     H  non-escrow regression (the guest reads it at once)
#     I  GBP/EUR/USD terms and units
#     J  ordinary cancel of a paid booking refused
#     K  review rejection by the coordinator
#     L  overlap and released dates
npm run build:happ
cargo test -p rentals

# UI: presentation helpers, mock lifecycle, notifications
npm run test -w ui
npm run build -w ui

# Unyt: unit tests, then the live tests on an isolated local network with HHT test credits
npm run test -w unyt
HOLOCHAIN_BIN=/path/to/holochain-0.7.1 npm run test:live -w unyt
```

For a manual check on the local devnet:
1. Run `npm run devnet -w unyt`.
2. Run `npm run dev -w ui`.
3. Open three tabs: `?devnet=host`, `?devnet=guest` and `?devnet=holohomes-ops`.

## Known limitations

- **Integrity cannot enforce the escrow-aware review rules.** A schema change would be needed; see *Reviews*.
- **`set_payment_terms` after a plain accept.** The acceptance says "no escrow", so a reader that cannot see the later
  terms yet treats the booking as non-escrow (no payment offered) until they arrive. `accept_booking_with_escrow`
  (which the UI uses) does not have this problem.
- **Acceptances from older coordinators** (no tag) still rely on the host's chain or the 10-minute grace period; see
  *Eventual consistency*.
- **An expired booking can briefly look Expired before a lagging lock event arrives.** The escrow's own expiry rules
  are the same, and the executor returns a late lock as `late_payment_returned`.
- **Cancellation order.** The Unyt signal is parked before the HoloHomes record. If the record fails, the cancellation
  is in effect at the escrow but shows on HoloHomes only after a re-send.
- **Executor outcomes are simulated in the coordinator Sweettests.** The test executor agent authors the
  `EscrowExecuted` events. The real agreement runs in the Unyt live tests.
- **One review per booking is best-effort.** Two devices racing could both write one, as before.

## Notes and the booking's conversation (private-messaging DNA)

- **Public records carry no free text.** On the `feat/private-messaging` DNA, booking records carry no free text.
  `BookingRequest.message`, `BookingResponse.note` and `BookingEvent.note` must be empty, and `DisputeOpened.reason`
  is a category.
- **Notes go to the conversation.** The text a guest or host types with a request, an acceptance or decline, a
  cancellation or a dispute goes into the booking's private conversation, in the same zome call, as a message of the
  matching kind.
- **Through the whole lifecycle.** The conversation exists from the request onwards and stays readable after
  cancellation, completion and settlement. It stays writable until 180 days after check-out, longer while a dispute,
  cancellation or settlement is open.
- **The lifecycle itself is unchanged.** See [PRIVATE_MESSAGING.md](PRIVATE_MESSAGING.md).
