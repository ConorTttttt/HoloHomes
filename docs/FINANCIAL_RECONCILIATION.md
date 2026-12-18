# Financial reconciliation

How HoloHomes decides that an escrow booking's money has *arrived*, why a browser test once saw an
EUR guest balance of −185 where −125 was expected, and how concurrency is handled so that every
financial operation happens at most once and every legitimate one eventually reconciles.

Applies to the Alpha 1.1 integration candidate (`integration/alpha-1.1`). HHT units are test
credits only.

## 1. Three different things that are all called "paid"

An escrow run (a Unyt RAVE executed by the booking's executor) *allocates* money to receivers.
On the pinned Unyt runtime an allocation is not yet in the receiver's ledger: the receiver's own
client must write a **receipt** for that RAVE (`create_receipt_from_rave`). Only the receiver can.

For one receiver and one RAVE there are therefore three states, and code must never confuse them:

| State | Evidence | Where it is read |
|---|---|---|
| `not_yet_visible` | a verified RAVE of the booking's agreement pays this receiver, but the receiver's conductor does not list it as incoming yet | agreement history (`get_raves_for_smart_agreement`) vs the receiver's `get_incoming_raves` |
| `awaiting_receipt` | the RAVE is listed as incoming: valid, collectable, not collected | the receiver's `get_incoming_raves` |
| `collected` | a `Receipt` whose source is the RAVE (`details.Receipt.source.ExecutionInstance`) is on the receiver's **own** Unyt chain | the receiver's `get_history` (local: authoritative) |

The HoloHomes booking record (`payment_status: Settled`, lifecycle `Completed`) says what the
*agreement* did. It says nothing about whether each receiver has collected. A missing incoming
entry is **not** "nothing owed": the verified history says what is owed, the receiver's chain
says what was collected.

Implemented in `unyt/lib/recovery.ts` (`reconcilePayouts`, `classifyPayouts`, `collectedRaves`,
`receiptRave`), unit-tested in `unyt/test/unit/payout-reconciliation.test.ts`.

## 2. The EUR −185 discrepancy (browser scenario J & K)

### What was observed

`e2e/tests/live-02-scenarios.spec.ts`, scenario J & K: a GBP and an EUR escrow booking are locked
at the same time, the guest checks out of both, the host collects its payouts in the Wallet, then
the test asserts every ledger delta. One run saw the guest's EUR delta at **−185** instead of
**−125**. 185 = 120 accommodation + 60 deposit + 5 fee, the whole authorised total: the guest's
60 deposit return had not reached the guest's ledger.

### Order of operations in the test (before the fix)

1. payment authorised (guest), escrow locked (executor) — GBP, then EUR;
2. guest checks out of GBP, waits for "Stay complete" in Past; same for EUR;
3. executor runs the settlement RAVEs (host: accommodation, guest: deposit, ops: fee) and records
   `EscrowExecuted` on HoloHomes;
4. **host** collects in the Wallet; the test loops until the **host's** ledger shows +100 / +120;
5. the test reads the **guest's** ledger and asserts −105 / −125.

Nothing between 3 and 5 waited for the guest's receipts. The guest's deposit return is collected
by the guest's own client (the Trips escrow panel), independently of the host.

### What the experiments show

`unyt/test/live/17-financial-reconciliation.test.ts` runs the same shape on independent conductors
(guest, host, executor processes) and timestamps, per receiver, when the HoloHomes record says
Settled, when the settlement RAVE is readable, when it is incoming (collectable) and when it is
collected. Results (two runs, 12 bookings in REC 1, report files kept under
`/mnt/holochain/hh-tmp/live-a11/reports/`):

- The guest's conductor showed **Settled before its own deposit was collectable in 7 of 12
  bookings** (2/2 in the first run, 5/10 in the second). The window ranged from about 0.01 s to
  **8.3 s** (first run: Settled at 2.9 s, deposit incoming at 11.3 s).
- In every booking, once every receiver had collected, the ledgers moved by exactly the terms:
  guest +60 (deposit back after the lock), host +120, fee receiver +5, each with **exactly one**
  receipt per receiver. No missing distribution, no double receipt, no accounting difference.
- With the guest's collection delayed by 20 s (REC 2) the deposit stayed `awaiting_receipt` and
  the guest's ledger stayed at −185 for those 20 s, then reconciled exactly: −185 is precisely the
  "valid distribution awaiting a receipt" state.
- With the guest's conductor frozen through the whole settlement (REC 3) the deposit became
  collectable 0.6 s after it resumed and was collected once.

### The defect in the UI

`ui/src/unyt/EscrowPanel.tsx` collected a booking's payouts when it saw them incoming, and stopped
polling once the booking was settled with nothing visible to collect (`settled && !active`,
`active` = awaiting the executor or a *visible* payout). In the window measured above the panel
could see Settled while the deposit was `not_yet_visible`: it then stopped polling and did not
collect the deposit until it was remounted or the tab became visible again. In scenario J & K the
EUR booking is the last one checked out, so its panel is mounted once and is the one exposed.

The panel's headline also said "Your … deposit was returned to your balance" from the verified
RAVE alone, before any receipt existed.

### Root cause, and what remains unproven

Confirmed:
- the browser test checked the guest's balances without waiting for the guest's receipts (a
  premature check; it waited only for the host's);
- the guest can see Settled before its deposit is collectable (measured, 7 of 12);
- the escrow panel could stop polling in that window and leave the deposit uncollected (code
  path, exercised by the measured window);
- the accounting itself is correct: every distribution existed and reconciled exactly once
  collected.

Not proven: the logs of the original failing browser run were not retained with ledger
diagnostics, so which of the two (a still-running collection read too early, or a panel that had
stopped polling) produced that particular −185 cannot be shown after the fact. Both are fixed. A
failed receipt write was also considered: on the pinned runtime the guest's receipt writes to the
guest's *Unyt* chain, which the messaging receipts (on the *HoloHomes* chain) never touch; two
escrow panels collecting on the same Unyt chain at once can refuse one write with "head moved",
which the panel retries on its next refresh because the payout is still incoming.

### Fixes

- **Authoritative wait in the browser tests.** `e2e/helpers/holohomes.ts`
  `waitForSettlementReconciled(requestHashes)` reads, from each receiver's own conductor, the
  booking's verified RAVEs, its incoming list and its own receipts, and waits until every
  receiver (guest, host, fee receiver) has collected every payout. On timeout it fails with
  structured diagnostics: booking (shortened hash), unit, authorised total, execution outcome,
  locked amount, expected and outstanding amounts per receiver, claim states, whether the receipt
  scan was complete. No message text, secrets or arrival information. Used in live-01, live-02
  (J & K) and live-03 before guest balances are read. The expected values are unchanged and the
  timeouts are not longer than before.
- **The escrow panel keeps polling while anything is owed.** It computes what is owed from the
  verified runs and what was collected from the receiver's own chain (`reconcilePayouts`), shows
  "on its way to your balance" for the outstanding amount (including `not_yet_visible`), and keeps
  polling until it is collected. "…returned to your balance" is shown only once it has been.
- **The wallet shows released-but-not-arrived money.** A new figure per currency,
  `releasedNotArrived` ("Released, arriving"), lists verified payouts to you that your conductor
  cannot see yet; their activity entries are marked pending, never completed. "Ready to collect"
  still lists only what can be collected now.

## 3. Concurrency and idempotency

### Writes and what may be retried

A zome call commits all its writes atomically when it returns. Two calls writing to one source
chain at once race for its head; the loser is refused with "source chain head has moved" and
**nothing it wrote was committed**. The same holds for "could not be completed but may be
retried" (`DepMissingFromDht`). Only these two are retried automatically
(`isRetryableUnytWrite`, `isRetryableHoloHomesWrite`, `retryTransientCommit`, bounded to 30 s;
5 s for background writes). Timeouts, closed connections and every other error are surfaced, never
retried blindly: their outcome is uncertain.

The audit of every HoloHomes coordinator extern (24 write, 30 read) confirmed that no write extern
acts outside its own chain before committing, except through `post_commit` (signals) — so a
refused commit has no side effects. `ask_host_for_arrival_info` makes a remote call but writes
nothing itself; the host side (`request_arrival_info`) writes on the host's chain and its own
refusal is reported to the guest as "host unreachable", which the guest may retry: deliveries are
idempotent.

| Operation | Chain | Retried automatically | Why at most once |
|---|---|---|---|
| Booking request, acceptance, cancellation, check-out signal | HoloHomes (and Unyt for escrow signals) | refused commits only | nothing committed on refusal; an uncertain outcome (timeout, closed connection) is shown to the person, who sees the current state before acting again |
| Payment authorisation (parked spend) | Unyt | refused commits only | the agreement is looked up first (`findOwnAgreement`); an orphaned parked spend is found and recorded (`findOrphanPayment`), never paid again |
| `PaymentAuthorised` record | HoloHomes | refused commits only | if it cannot be recorded, `PaymentNotRecordedError` says the money is parked: never pay again |
| Private message | HoloHomes | refused commits only, same `message_id` | the coordinator returns the existing message for a known `message_id` |
| Delivery receipts / read markers | HoloHomes | next sync | one receipt per message per reader |
| Arrival information delivery | host's HoloHomes | next pass / scheduler | `deliver_for` delivers only what is not yet delivered |
| Escrow execution | executor's Unyt | executor's bounded retry with RAVE check first | the agreement's RAVEs are read before running again (`docs/ESCROW_RECOVERY.md`) |
| Payout receipt (guest deposit, host payout, fee) | receiver's Unyt | next refresh while still incoming | offered only while incoming; a failed write counts as collected only if a fresh read shows it no longer incoming; concurrent attempts in one page share one write |

### Write lanes (per cell)

`unyt/lib/writeLane.ts`. Since private messaging the UI writes in the background (conversation
sync writes delivery receipts; escrow panels write Unyt receipts) while the person acts. Instead
of many independent retry loops racing each other, the UI now sends every write it makes to one
chain through one **write lane**:

- one write per chain at a time from this page;
- a person's write goes ahead of queued background writes and waits at most for the one write
  already running (background work cannot delay a person's action beyond one call);
- identical queued background writes (two syncs) run once;
- reads never wait;
- different cells (HoloHomes and Unyt, or two agents) are independent and run concurrently.

The lane does not replace the retry: the conductor's own scheduled arrival deliveries, a remote
call handled by this agent's conductor, and another tab or device on the same agent still write
to the chain outside the page. Background and person classification is per extern
(`HOLOHOMES_WRITES`, `HOLOHOMES_BACKGROUND_WRITES`, `UNYT_WRITES`, `UNYT_BACKGROUND_WRITES`),
unit-tested in `unyt/test/unit/write-lane.test.ts`. Node tools and the executor do not use lanes.
Known gap: `agent_linking` (Flowsta identity) writes are not routed through the lane; they are
rare, person-initiated, and still covered by the retry.

### Regression tests

`unyt/test/live/17-financial-reconciliation.test.ts`, independent conductors:

- **REC 1** simultaneous GBP and EUR bookings (scenario J & K), repeated `REC_TRIALS` times;
- **REC 2** delayed guest collection (20 s), private messages and delivery receipts written all
  through the settlement, two concurrent collection attempts by the host;
- **REC 3** the guest's conductor frozen through the whole settlement;
- **REC 4** all at once, with write lanes as the UI uses them: private messages both ways with
  syncs, the guest checking out of one booking while the host accepts another, the host updating
  arrival information and delivering it, the guest authorising payment for the second booking,
  and both collecting payouts (the host twice concurrently). Asserts one lock and one settlement
  RAVE, one `EscrowExecuted` per RAVE, one `PaymentAuthorised` and one lock for the second
  booking, one receipt per receiver, exact ledger deltas, every message delivered exactly once,
  and arrival information closing with the stay.

Results: see `docs/ALPHA_1_1_INTEGRATION_REPORT.md`.
