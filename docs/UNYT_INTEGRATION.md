# HoloHomes × Unyt: booking payments through Smart Agreements

HoloHomes bookings can be paid in **HHT** (HoloHomes Test Credits) on a private **HoloHomes Test** Unyt
network. There is one HHT unit per listing currency (**HHT-GBP**, **HHT-EUR**, **HHT-USD**), and a booking is paid
in the unit of its listing's currency. The guest's payment is held by a **Unyt Smart Agreement**. That agreement locks the money, then settles,
refunds or holds it for a dispute, according to terms the host signed on HoloHomes.

> **Test network only.** HHT has no real monetary value. The escrow is run by a **trusted test
> executor**, not by a trustless protocol. The cancellation policies are demo policies.

## What is real and what is not

| Claim | Status | Evidence |
|---|---|---|
| The released Unyt hApp runs, unmodified, next to HoloHomes on each participant's conductor. Each participant uses the same agent key in both. | **Verified live** | every test in `unyt/test/live` |
| Guest, host and executor work on **independent conductors** (own process, storage, keystore, keys and apps) over a private network: quote, terms, payment, lock, settlement, receipts, refunds and reconciliation | **Verified live** | `13`, `14`; [MULTI_CONDUCTOR_TESTING.md](MULTI_CONDUCTOR_TESTING.md) |
| A participant offline, crashed or cut off recovers from its persisted data and converges; nothing runs twice and value is conserved | **Verified live** | `14` |
| HHT-GBP, HHT-EUR and HHT-USD are real Unyt mutual-credit units, each with its own 1,000 credit limit per participant and zero fees | **Verified live** | `unyt/devnet/phase-a-smoke.ts`; `07` credit limits; reconciliation test |
| A booking locks and settles only in its listing currency's unit; balances in other units never move | **Verified live** | `07` EUR booking (GBP balances unchanged) |
| A payment parked in another unit is refused by the escrow script | **Enforced by the agreement** | `07` wrong-unit payment |
| The guest's 205 HHT leaves their ledger and is held in a Unyt `locked` balance, enforced by Unyt's RAVE validation and conservation rules | **Verified live** | `02` host-cancel test (guest at −205 while locked); the lock RAVE carries `locked: 205` |
| Settlement, refunds, partial refunds, dispute awards and deposit returns are Unyt RAVEs that receivers collect into their ledgers | **Verified live** | tests `01`–`05` check exact ledger deltas |
| Only the named executor can run the agreement. Only the guest can pay into it or signal for the guest. Only the host can signal for the host. | **Enforced by Unyt** | `04` unauthorised settlement |
| Who may write terms and events; terms are immutable and match the listing's policy | **Enforced by HoloHomes validation** | `04`; Rust unit tests in the integrity zome |
| The agreement's terms equal the host-signed HoloHomes terms | **Checked by clients and the executor, not by Unyt.** Unyt cannot read HoloHomes data. | `04` tamper test; `verifyEscrowAgreement` |
| When the agreement runs, and the award in a dispute | **Trusted executor** | see the trust model below |
| Executor replacement or failover, migrating an open lock, production key management | **Not possible on the pinned Unyt release**: one `AuthorizedExecutor` per agreement, fixed at creation | [UNYT_RECOVERY_CAPABILITIES.md](UNYT_RECOVERY_CAPABILITIES.md) |
| After a crash or outage, the executor records what already ran and runs only what is due, exactly once | **Verified live** | `09` TESTs 1–8, 15 |
| Guest and host can verify the money outcome on Unyt without the executor, and collect their own payouts | **Verified live** | `09` TESTs 2, 6 |
| Only the network's named pricing oracle can publish conversion sheets | **Enforced by Unyt** | `06` (host and progenitor refused) |
| The HoloFuel reference price shown at booking | **DEMO ONLY: HOT from CoinGecko, not HoloFuel.** Must be replaced before release. | see "Demo pricing oracle" |

Unit tests in `unyt/test/unit` use fixtures and say so. They are not evidence of the integration; the live tests are.

## Architecture

```
  each participant's conductor (devnet and suites 01-12: one conductor for every agent;
  suites 13-14 and network-node.ts: one conductor per participant)
  ┌───────────────────────────────────────────────────────────────────┐
  │ HoloHomes hApp (rentals DNA)       Unyt hApp (alliance DNA, as released)
  │  Listing, BookingRequest/Response   HHT-GBP/EUR/USD units, credit limits, fees
  │  EscrowService  (executor's offer)  template holohomes_booking_escrow
  │  PaymentTerms   (host-signed)       one Smart Agreement per booking
  │  BookingEvent   (timeline)          parked spends/signals, RAVEs, ledgers
  └───────────────────────────────────────────────────────────────────┘
     same agent key in both cells: a HoloHomes host *is* the Unyt receiver
```

There is no server, database, custodial wallet or blockchain. Each participant signs their own actions on their own
chain. The executor is an ordinary agent; the devnet calls it `holohomes-ops`.

**Why a separate hApp instead of a bridge DNA:**
- Unyt's DNA is used exactly as released, so HoloHomes inherits its validation unchanged.
- HoloHomes refers to Unyt objects by hash (`unyt_agreement`, `unyt_rave`).

The cost is that neither DNA's validation can read the other. The checks that span both are done by clients and
the executor (see below).

### HoloHomes data model (`dnas/rentals/zomes/integrity/rentals/src/payment.rs`)

| Entry | Author | Purpose |
|---|---|---|
| `EscrowService` | executor | An offer to execute escrows in one currency. Fields: the Unyt DNA, template and global definition; the currency (`HHT-GBP`, `HHT-EUR` or `HHT-USD`) and its Unyt `unit_index`; the fee receiver; the service fee (in that currency); deposit nights; `test_network`. The devnet executor publishes one per currency. |
| `PaymentTerms` | host | The booking's money terms, written in the same commit as `Accepted`, and immutable. Fields: currency and `unit_index` (the service's), amounts, the policy and the deadlines derived from it, executor and fee receiver. Validation recomputes every derived value. |
| `BookingEvent` | guest, host or executor, by kind | `PaymentAuthorised`, `CheckedIn`, `CheckedOut`, `DisputeOpened`, `EscrowExecuted` (executor only, references the RAVE), `ExecutionFailed` (executor only). Events can't be updated or deleted. |

Amounts are strings with up to 6 decimals, handled as integer micro-units: `i128` in Rust and `bigint` in
TypeScript. They are never floats.

The listing's prices (nightly, weekend multiplier, custom day prices, cleaning fee) are the only floats in
the path. The quote reads each once into micro-units and prices the stay with the integer rules of
`hh-pricing-v2` ([PRICING.md](PRICING.md)), at **1 HHT-GBP = 1 GBP, 1 HHT-EUR = 1 EUR, 1 HHT-USD = 1 USD**.

### Currencies

Each listing currency has its own Unyt unit, so value in one currency can never pass for another:

| Listing currency | Escrow currency | Unyt unit index |
|---|---|---|
| GBP | HHT-GBP | `"0"` (the network's base unit) |
| EUR | HHT-EUR | `"1"` |
| USD | HHT-USD | `"2"` |
| HF | none: escrow is not offered | |

- **Choosing the service.** The host's client picks the executor's service whose currency matches the listing's
  (`escrowServiceForBooking` in `unyt/lib/escrow.ts`, via the zome's `get_booking_currency`).
- **Coordinator check.** `quote_booking_payment` and `accept_booking_with_escrow` refuse a service in another currency.
- **Integrity check.** Validation requires the terms' currency and `unit_index` to equal the service's, and a price
  reference to be in the fiat currency of that unit.
- **On Unyt.** The agreement's Fixed `terms.unit` carries the index. The script refuses a parked spend in any other
  unit, and pays and locks only in `terms.unit`.
- **Clients.** `verifyExecution` flags a RAVE that pays in any other unit.
- **No conversion between units.** A guest with HHT-GBP credit cannot pay a EUR booking with it.

Booking and payment status are derived, never stored, by folding the events (`derive_state`):
- **Booking status:** `AwaitingPayment → Confirmed → CheckedIn → SettlementPending → Completed`, or `Cancelled`,
  `Expired`, `Disputed`.
- **Payment status:** `Unpaid → AuthorisationPending → FundsLocked → SettlementPending → Settled`, or `Refunded`,
  `PartiallyRefunded`, `PaymentFailed`, `Disputed`.
- Only executor-authored events move money states.

An unpaid reservation becomes `Expired` at its payment deadline without anyone acting. Cancelled and expired bookings
release their dates.

### Unyt side

The test network is set up by its progenitor (`unyt/lib/network.ts`):
- the HHT-GBP, HHT-EUR and HHT-USD units (precision 6), in that order, so their unit indices are 0, 1 and 2;
- a credit-limit agreement with a fixed 1,000 limit in each unit;
- a fee agreement with no unit fees, so payments carry no fees.

The escrow is one template, `unyt/templates/holohomes_booking_escrow` (Rhai). Its README has the full behaviour
table. The spec's four logical agreements (Booking, Settlement, Refund and Dispute v1) are execution paths of this
one stateful agreement. With one lock per booking, nothing ever needs moving between agreements.

Per booking, the **guest's client** creates the Smart Agreement (`buildEscrowAgreement` in `unyt/lib/escrow.ts`):
- the host-signed terms, as a `Fixed` input;
- the executor, as `AuthorizedExecutor`;
- three roles, each limited to one participant: `guest_spender`, `guest_signal` and `host_signal`.

The client re-reads the stored agreement and refuses to pay into it unless it matches. It then parks the total.

The template is authored by the executor agent, not by the network's progenitor. Unyt only lets the progenitor create
agreements from templates the progenitor authored.

## Booking lifecycle

The coordinator combines these escrow states with the booking decision into one lifecycle, which every
screen reads. It is never stored. [BOOKING_LIFECYCLE.md](BOOKING_LIFECYCLE.md) has the states, the mapping
from the escrow state machine, permissions and eventual-consistency rules. The steps below are the escrow
side of that lifecycle.

1. **Quote.** `quote_booking_payment` returns the itemised `hh-pricing-v2` price, e.g. 3 × 50 + 50 deposit + 5 fee =
   205 HHT-GBP for a GBP listing with no extra rules. The host's terms are written from the same function, and the
   quote with its listing revision is recorded beside them ([PRICING.md](PRICING.md#immutable-booking-terms)).
2. **Request.** The guest sends a request.
3. **Accept with escrow.** The host's `accept_booking_with_escrow` writes `Accepted` and `PaymentTerms` in one commit.
   - The dates are held provisionally until the payment deadline: `min(accepted + 48 h, check-in)`.
   - A second overlapping acceptance is refused.
4. **Authorise.** The guest calls `authorisePayment`: create the agreement → verify it → park 205 HHT → record
   `PaymentAuthorised`.
5. **Lock.** The executor runs the agreement, and the RAVE locks 205 HHT; the guest's ledger is now −205. The
   executor records `EscrowExecuted(locked)`, and the booking is `Confirmed / FundsLocked`.
6. **Check-in.** Guest and host may record `CheckedIn`. This is informational.
7. **Checkout.** The guest parks a `checkout` signal. A host checkout releases money only after check-out + 24 h.
8. **Settle.** The executor runs the agreement: host 150 (the host accommodation: discounted nights and any cleaning
   fee), guest 50 (deposit), fee receiver 5. On Unyt each
   receiver's own client must write a receipt for a payout before it counts in their ledger. The UI does this
   automatically for the booking's payouts, and the executor loop does it for the fee.

Cancellation, disputes and failures:
- **Before payment.** The ordinary `cancel_booking` works, the dates are released and no money moves.
- **After payment.** `cancel_booking` is refused, and the cancellation goes through the escrow so the policy applies.
  `sendEscrowSignal(…, 'cancel')` first parks the signal in the agreement. It then mirrors it on HoloHomes with
  `record_escrow_cancellation`, which is idempotent and can be re-sent by the cancelling party. From then until
  the executor's outcome is recorded, the booking is **Cancellation pending**: the money is still locked, the
  dates are still held, and nothing is shown as refunded. The executor applies the policy:
  - host cancel: full refund;
  - guest cancel before the deadline: full refund;
  - guest cancel after the deadline: the host keeps the policy share and the fee is paid.
- **Dispute.** Either party can open one. The lock is held until the executor supplies an award between 0 and
  accommodation + deposit. The script enforces that bound.
- **Under-payment.** Refused, and recorded as `ExecutionFailed` (`PaymentFailed`). Topping up locks the total and
  returns the excess.
- **Duplicate payment.** Returned at once.
- **Late payment after expiry.** Returned in full.

### Demo cancellation policies

| HoloHomes policy | Escrow policy | Free cancellation until | Late guest cancellation |
|---|---|---|---|
| Flexible | `flexible_v1` | 1 day before check-in | host keeps 50% of the nights |
| Moderate | `moderate_v1` | 5 days before | host keeps 50% |
| Strict | `strict_v1` | 7 days before | host keeps 100% |

The share is of the (discounted) nights only: a cleaning fee is refunded whenever a stay is cancelled before it
begins (itemised terms; legacy terms have no cleaning fee). The security deposit is always returned unless a dispute
award says otherwise. The service fee is kept when a confirmed booking is cancelled late, and refunded on full
refunds. The full matrix is in [PRICING.md](PRICING.md#cancellation-and-refund-policy-matrix).

## Trust model: the executor

The executor is the HoloHomes test service, named in the `EscrowService` and in every agreement's
`AuthorizedExecutor`.

**It can:**
- decide when an agreement runs, which means it could delay or withhold a run;
- choose the award in a dispute, within the script's bounds;
- record outcomes on HoloHomes.

**It cannot:**
- run the escrow in a way the script refuses;
- pay anyone other than the host, the guest or the fee receiver named in the terms, or pay amounts other than the
  terms allow;
- move the guest's money before the guest parks it;
- forge the guest's or host's signals;
- record a HoloHomes outcome that doesn't match a RAVE without clients noticing. `escrowHistory` re-reads every RAVE
  of the agreement from Unyt and checks it against the terms, and the UI flags mismatches.

**If it disappears:**
- unpaid reservations still expire on their own;
- parked but unlocked payments stay parked: only the executor they were parked to can unpark them;
- locked funds stay locked until an executor with that key runs again. No second executor, timeout or participant
  action can release them on the pinned Unyt release ([capability matrix](UNYT_RECOVERY_CAPABILITIES.md));
- guests and hosts still see a verified account of what the escrow holds and has paid, and the UI says plainly that
  the original executor is needed ([ESCROW_RECOVERY.md](ESCROW_RECOVERY.md)).

The UI calls it a "trusted test executor", never trustless.

## Reconciliation and recovery

The full design is in [ESCROW_RECOVERY.md](ESCROW_RECOVERY.md), and operations are in
[EXECUTOR_RUNBOOK.md](EXECUTOR_RUNBOOK.md).

The executor keeps no state of its own. Each pass does five things for each booking that names it:
1. finds the agreement, including one whose guest never recorded `PaymentAuthorised` (a payment parked to it on Unyt);
2. verifies the agreement;
3. **reconciles first**: it reads the agreement's RAVEs from Unyt (`get_raves_for_smart_agreement`), verifies each
   against the terms and its author, and records any `EscrowExecuted` that HoloHomes lacks. One event per RAVE;
4. runs the agreement unless it is closed with nothing parked; a run with nothing to do is refused by the script;
5. reconciles again.

Failures are classified (idle, script refusal, terminal, retryable). Retryable ones back off per booking, with
jitter and bounded attempts.

As a result, a crash between writing a RAVE and recording it heals on the next pass, and a duplicate run is a no-op.
While the executor is offline, bookings stay in their pending state (payment processing, cancellation pending,
settlement pending, dispute open). After two minutes the UI adds that the executor may be offline and nothing has
moved yet. See [BOOKING_LIFECYCLE.md](BOOKING_LIFECYCLE.md#executor-outage).
The live reconciliation test checks the following:
- HoloHomes events ≡ Unyt RAVEs for every booking;
- each RAVE matches its terms;
- host and fee-receiver ledgers equal what the RAVEs paid them;
- guest + host + fee receiver + open locks = 0, because mutual credit is zero-sum.

## Demo pricing oracle (HOT stand-in) — MUST be upgraded to actual HoloFuel pricing before release

> **TODO(release):** the price used here is the **HOT token** price from CoinGecko, used as a stand-in because
> HoloFuel has no public market price feed. HOT is not HoloFuel. Before any real release this must be replaced with
> actual HoloFuel pricing (Holo's own pricing oracle or published HoloFuel rate). Every place that depends on it is
> marked `DEMO` / `TODO(release)` in the code, and the UI labels the figure as demo pricing.

What it does:
- The devnet names a dedicated `price-oracle` agent as the network's `pricing_oracle` in the Unyt global definition.
- `unyt/lib/price-oracle.ts` fetches `holotoken` in USD, GBP and EUR from CoinGecko's free `simple/price` endpoint
  every 5 minutes (`HOLOHOMES_ORACLE_INTERVAL_MS`), refuses stale (> 1 h), future-dated or implausible quotes, and
  publishes them with Unyt's own `create_conversion_table`. A failed fetch keeps the previous sheet.
- Sheet layout: `reference_unit` USD, `forex_rates` GBP/EUR, an empty `data` map (HHT has no market price), and the
  HOT prices in `additional_data` as JSON tagged `holohomes-demo-price/v1`, `asset: "HOT (stand-in for HoloFuel)"`.
- When the host accepts, the client reads the latest sheet and passes the price in the listing's currency. The zome
  stores it in the immutable `PaymentTerms.price_reference`: sheet hash, source, asset, currency, unit price,
  `total_equivalent` (= total ÷ unit price, 6 dp) and `priced_at`. Integrity validation recomputes the conversion
  and refuses a currency that differs from the listing's. The escrow agreement carries it in its fixed `terms`.
- The UI shows "Total ≈ N HoloFuel … fixed when accepted" with the demo label; the DEV panel shows the latest sheet.

Trust: Unyt guarantees *who* published a sheet (only the named oracle can), not that the price is right. The oracle
is one trusted agent relaying a centralised API, which is acceptable only for a demo. The reference price is
informational: amounts paid are still in the booking's HHT unit, 1:1 with the listing currency, and the Rhai agreement does not
read the price. Acceptance without a sheet (oracle off, CoinGecko unreachable) still works, just without a price.

Options: `npm run devnet -w unyt -- --no-oracle` disables it; `COINGECKO_API_KEY` sends a CoinGecko demo key.
`npm run price:check -w unyt` fetches and checks one quote without a network. CoinMarketCap can be added later as a
second source (needs a key) and compared against CoinGecko before publishing.

Release upgrade checklist:
1. Replace `fetchHotPrices` with an actual HoloFuel price source; change `DEMO_ASSET`, `DEMO_SOURCE` and the
   `holohomes-demo-price/v1` kind (the zome stores source and asset, so old and new terms stay distinguishable).
2. Run the oracle as a properly managed key, or use Holo's pricing oracle agent in the global definition.
3. Remove the "Demo pricing" labels in `ui/src/unyt/EscrowPanel.tsx` and `DevEscrowPanel.tsx`.
4. Decide whether the agreement should enforce the price (e.g. a `Query` input on the sheet) rather than show it.

## Running it

Requirements:
- Holochain **0.7.1**, `kitsune2-bootstrap-srv`, Node ≥ 22, and Rust with the wasm32 target.
- The released Unyt DNA is built with hdk 0.7.1 and fails to `init` on a 0.7.0 conductor ("missing field `access`").
  The reverse is also true. For that reason HoloHomes now builds with hdk 0.7.1 / hdi 0.8.1, its lockfile pinned to
  the same Holochain sub-crate versions as Unyt's.
- `nix develop` provides holochain, hc and lair 0.7.1 (`flake.nix` pins Holonix's conductor to the 0.7.1 tag).
  Outside Nix: `cargo install holochain --version =0.7.1 --locked --root <dir>`, then set `HOLOCHAIN_BIN` to it.
- `scripts/launch-happ.sh` (the `npm start` path) passes `HOLOCHAIN_BIN` to hc-spin.

```bash
npm ci
npm run fetch -w unyt          # unyt.happ v1.0.0-dev.1 (sha256-checked), smart_agreement_library @ b1b5b60
npm run build:happ             # HoloHomes wasm + workdir/holo_airbnb.happ

npm run test -w unyt           # unit tests (fixtures only)
npm run test:live -w unyt      # 21 live tests on real Unyt, ~10 min (set HC_TMP to a roomy disk)
npm run smoke -w unyt          # network, one payment, the library's lockbox agreement

npm run devnet -w unyt         # local HoloHomes Test network + executor (Ctrl-C to stop)
npm run dev -w ui              # then open, in separate windows:
#   http://localhost:5173/?devnet=host           Hosting → Requests → "Accept with HHT escrow"
#   http://localhost:5173/?devnet=guest          Trips → booking → "Pay 205 HHT-GBP", "Check out"
#   http://localhost:5173/?devnet=holohomes-ops  DEV panel: run executor, resolve disputes
```

The devnet seeds two listings, both Flexible:
- "Example HoloHomes Cottage" at £50/night, paid in HHT-GBP;
- "Example HoloHomes Apartment (EUR)" at €60/night, paid in HHT-EUR.
- To show an executor outage, start the devnet with `npm run devnet -w unyt -- --no-executor`, then start and stop
  `npm run executor -w unyt` separately.
- To resolve a dispute from the command line, run
  `npm run executor -w unyt -- --resolve <booking-hash> <host-amount>`.

Dev-only safeguards:
- `?devnet=` and the DEV panel only exist when `import.meta.env.DEV` is true.
- The devnet connection file is served by a Vite plugin with `apply: 'serve'`.
- Production builds contain neither; the escrow panel renders nothing without a devnet session.
- `unyt/.devnet/devnet.json` holds the local test agents' zome-call signing keys. It is gitignored.

## Test coverage (the spec's 18 scenarios)

| Scenario | Live test (`unyt/test/live`) |
|---|---|
| Successful booking, deposit return | `01-happy-path`; `03` duplicate settlement |
| Booking rejection | `02` host declines |
| Cancellation before payment | `02` cancel after acceptance, before payment |
| Full refund | `02` host cancels; `02` guest cancels early |
| Partial refund | `02` guest cancels late (host 75, fee 5, guest 125 back) |
| Insufficient funds | `03` credit limit |
| Failed execution | `03` under-payment, then top-up |
| Duplicate requests | `03` duplicates |
| Duplicate settlement | `03` double checkout |
| Payment deadline / expiry | `03` payment deadline |
| Concurrent booking | `04` concurrent booking |
| Unauthorised settlement | `04` unauthorised settlement |
| Unauthorised term changes | `04` (terms host-only and immutable; tampered agreement refused) |
| Dispute | `05` dispute (out-of-range award refused; award 100) |
| Executor unavailability | `05` executor offline (its apps disabled) |
| Restart / recovery | `05` RAVE written before a "crash", reconciled exactly once |
| Network interruption | `05` guest offline during settlement; `14` guest, host and executor conductors stopped, crashed, frozen and restarted |
| Balance reconciliation | `05` reconciliation |
| Demo pricing oracle (extra) | `06` only the oracle publishes; price fixed in terms and agreement; wrong currency refused |
| Per-currency units (extra) | `07` separate credit limits; EUR booking settles in HHT-EUR only; wrong-unit payment and wrong-currency service refused |

## Limitations and next steps

- **Single trusted executor.** Replacement, multi-executor quorum, timeouts that let the guest reclaim money without
  the executor, and migrating an open lock are **not possible on `unyt-sandbox v1.0.0-dev.1`**. The capability matrix
  verifies this, and lists the upstream Unyt changes that would allow them. Reconciliation, verification and receipt
  recovery are implemented ([ESCROW_RECOVERY.md](ESCROW_RECOVERY.md)).
- **Cross-DNA validation is impossible.** HoloHomes validation cannot check Unyt, and vice versa. The terms ↔
  agreement link is checked by clients and the executor (`verifyEscrowAgreement`, `verifyExecution`).
- **Eventual consistency.** Status lags the network by seconds (1–3 s typical between independent conductors,
  measured in `13`/`14`). Actions that need the other party's view to have
  caught up, such as host check-in right after a lock, can be refused until it has. The UI shows the zome's message.
- **Restart tests.** `05` simulates an executor crash and an agent going offline. `09` TESTs 14 and 15 also kill the
  conductor process and restart it on its persisted data.
- **Escrow UI on test networks only.** The guest and host escrow UI is wired to a test network connection file:
  the local devnet, or one participant of a multi-machine network ([NETWORK_TOPOLOGY.md](NETWORK_TOPOLOGY.md)). The hApp hc-spin launches
  (`npm start`) does not include Unyt, so the escrow panels stay hidden there.
- **Exchange rate.** 1 HHT-GBP per GBP (and likewise for EUR and USD) is a test convention. There is no conversion
  between HHT units.
- **Unit order.** Unit indices are set by the order of `HHT_UNITS` in `unyt/lib/network.ts` when the network is
  created. Changing that order on an existing network would break the mapping. To add a currency, append it.
- **HoloFuel price is a DEMO stand-in.** The HoloFuel reference price is the HOT token price from CoinGecko.
  **It must be upgraded to actual HoloFuel pricing before the actual release** (see "Demo pricing oracle").
- **Holochain 0.7.1** is required, as above. `npm start` needs `HOLOCHAIN_BIN` if the `holochain` on PATH is 0.7.0.
- **Pinned Unyt release.** Unyt is `unyt-sandbox v1.0.0-dev.1`, a dev release. Bump it in `unyt/devnet/fetch-unyt.sh`
  and re-run the live tests.
- **Extensibility.** `EscrowService` is the seam for other providers or currencies. A new provider publishes its own
  service (template, currency, fee), and clients pick it by service hash.
