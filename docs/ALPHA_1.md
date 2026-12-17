# HoloHomes Alpha 1

Alpha 1 is the first integrated build of HoloHomes: listings, map search, bookings, messaging and reviews on
Holochain, with booking payments held in escrow by Unyt Smart Agreements on a **private test network**.

> **Test credits only.** Payments use HHT-GBP, HHT-EUR and HHT-USD. These are **test credits with no monetary value**.
> The HoloFuel reference price shown at booking is **demo pricing** (the HOT token price from CoinGecko).
> Escrow is run by a **trusted test executor**. Read [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md) before showing this
> to anyone as more than a demo.

This page walks through Alpha 1 on one machine, with the development devnet. To take part in, or run, a supervised
test network across machines, see [ALPHA_TESTER_GUIDE.md](ALPHA_TESTER_GUIDE.md) and
[ALPHA_OPERATOR_GUIDE.md](ALPHA_OPERATOR_GUIDE.md). Draft release notes:
[releases/v0.1.0-alpha.1.md](releases/v0.1.0-alpha.1.md).

## What is in Alpha 1

| Area | Status | Where it is checked |
|---|---|---|
| Listings: create, edit, photos, pricing, cancellation policy, date blocks | Implemented | Sweettests `v2_features`, `availability` |
| Search by radius (geohash, H3, both), guest and date filters, map | Implemented | Sweettests `geo_search`, `availability`; `geo_utils` tests |
| Booking requests, accept, decline, withdraw, cancel | Implemented | Sweettests `bookings`, `v2_features`, `lifecycle` |
| Canonical booking lifecycle (one derived state for every screen) | Implemented | `lifecycle.rs` unit tests, Sweettest `lifecycle`, UI tests, live `08` |
| Calendar occupancy and release | Implemented | Sweettests `lifecycle`, `v2_features`; live `08`, `10` |
| Messaging | Implemented | Sweettest `v2_features` |
| Reviews after a completed stay, with Flowsta attestation | Implemented | Sweettests `bookings`, `identity`, `lifecycle` |
| Escrow: quote, authorise, lock, settle, deposit return, fee | Implemented (test network) | live `01`, `07`, `08`, `10`, `13` |
| Itemised escrow pricing (`hh-pricing-v2`: weekend and custom rates, one best discount, cleaning fee) and immutable agreed quotes | Implemented | pricing fixtures (Rust, TS, UI); Sweettest `pricing`; live `12`, `13` |
| Cancellation routing and refunds under the policy | Implemented (test network) | live `02`, `08`; Sweettest `lifecycle` |
| Disputes and awards | Implemented (test network) | live `05`, `09`; Sweettest `lifecycle` |
| HHT-GBP, HHT-EUR, HHT-USD, one Unyt unit each | Implemented | live `07`, `09`, `10`; financial fixture tests |
| Executor reconciliation after crash, stall or restart | Implemented | live `05`, `09`; recovery unit tests |
| Guest, host and executor on independent conductors, including offline, crashed and restarted participants | Verified on one machine (separate processes, storage and keys) | live `13`, `14`; [MULTI_CONDUCTOR_TESTING.md](MULTI_CONDUCTOR_TESTING.md) |
| Participants on separate machines | Tooling, preflight, diagnostics and a supervised three-machine test, rehearsed on one machine; **not yet run on separate machines** | [PHYSICAL_NETWORK_TEST.md](PHYSICAL_NETWORK_TEST.md), [NETWORK_TOPOLOGY.md](NETWORK_TOPOLOGY.md) |
| Reproducible build and canonical DNA (`uhC0k18eo63w…`, DNA version alpha-1.1) | Implemented; byte-identical across four builds on one machine; cross-runner CI check written, not yet run | [REPRODUCIBLE_BUILDS.md](REPRODUCIBLE_BUILDS.md), [DNA_VERSIONING.md](DNA_VERSIONING.md) |
| Network tools accept only the canonical hApp and keep earlier networks' data untouched | Implemented; rehearsed on one machine | `unyt/devnet/rehearse-network.sh`; [NETWORK_TOPOLOGY.md](NETWORK_TOPOLOGY.md) |
| Participant recovery without the executor | **Not possible** on the pinned Unyt | [UNYT_RECOVERY_CAPABILITIES.md](UNYT_RECOVERY_CAPABILITIES.md) |
| Demo pricing oracle (HOT stand-in) | Implemented, **demo only** | live `06` |
| Travel Wallet, wallet activity, payout collection, account dashboard, onboarding, payment breakdowns | Implemented as a **development wallet** (devnet or network-tool agents, development build) | UI unit tests; browser `live-01`…`live-04`, `mock-wallet`; [WALLET_UI.md](WALLET_UI.md), [LIVE_WALLET_VERIFICATION.md](LIVE_WALLET_VERIFICATION.md) |
| Revised price between request and acceptance: notice, explicit acceptance, exact revised payment | Implemented | live `12`; browser `live-03` |
| Standalone wallet provisioning (an ordinary installation gets a Unyt wallet) | **Not in Alpha 1** | [WALLET_UI.md §5](WALLET_UI.md#5-development-wallet-versus-a-standalone-application-wallet) |

## Set up

```bash
nix develop                  # holochain, hc and lair 0.7.1; rustc 1.99.0; node 24
npm ci
npm run fetch -w unyt        # the pinned Unyt hApp, sha256-verified
npm run build:happ           # or npm run build:canonical for a hApp other people will run
```

Alpha 1.1 changed the DNA hash once, to `uhC0k18eo63w7zqkRpSijxb0LnP4RpjoHkssbhYhA3pvy0cAW8Ax4`, when the build became
reproducible. The integrity code did not change. Networks started before then are separate and are not migrated ([DNA_VERSIONING.md](DNA_VERSIONING.md)).

Without Nix, install a Holochain **0.7.1** conductor and set `HOLOCHAIN_BIN` to it. A 0.7.0 conductor fails with
"missing field `access`".

## Guest and host demonstration (escrow devnet)

Start the test network and the UI in two terminals:

```bash
npm run devnet -w unyt       # HoloHomes + Unyt on one local conductor, with the escrow executor
npm run dev -w ui
```

The devnet creates a host, a guest and the executor (`holohomes-ops`), and seeds two Flexible listings:
"Example HoloHomes Cottage" (£50/night, HHT-GBP) and "Example HoloHomes Apartment (EUR)" (€60/night, HHT-EUR). Every
agent has a 1,000 credit limit in each HHT unit.

Open three windows:

| Window | URL |
|---|---|
| Host | `http://localhost:5173/?devnet=host` |
| Guest | `http://localhost:5173/?devnet=guest` |
| Executor | `http://localhost:5173/?devnet=holohomes-ops` |

### A successful stay

1. **Guest:** search near London, open the cottage, choose 3 nights and request the stay. The booking panel shows the
   listing's estimate (labelled as such) and, below it, the escrow price: 3 × 50 + 50 refundable deposit + 5 service
   fee = **205 HHT-GBP** (the cottage has no weekend rate, discount or cleaning fee; a listing with them is priced
   line by line). The escrow price is what is paid; see [PRICING.md](PRICING.md).
2. **Host:** *Hosting → Requests → Accept with HHT escrow*. The dates are now held, and the guest's trip shows
   **Awaiting payment** with a payment deadline.
3. **Guest:** *Trips → the booking → Pay 205 HHT-GBP* and confirm. The trip shows the payment as waiting for the escrow
   service; it is **not** confirmed yet.
4. The executor locks the payment within seconds. Both sides now show **Confirmed**, and the calendar shows the nights
   as occupied.
5. **Guest:** *Check out*. The booking shows **Settlement pending** until the executor settles it.
6. The executor settles: host +150, guest +50 (deposit back), service fee +5, each in HHT-GBP. Each receiver's client
   collects its own payout. Nothing is shown as received before it is.
7. Once check-out has passed, the guest can write a review.

### Other paths to try

- **Cancel before paying:** the dates are released and no money moves.
- **Cancel after paying:** the booking shows **Cancellation pending** until the executor refunds it under the policy
  (host cancellation: full refund; guest before the deadline: full refund; guest after it: the host keeps the policy
  share and the fee is kept).
- **Dispute:** *Report a problem (dispute)* on the trip or the host booking. Settlement stops until the executor awards an amount between 0 and
  accommodation + deposit (DEV panel, or `npm run executor -w unyt -- --resolve <booking-hash> <host-amount>`).
- **Executor outage:** start with `npm run devnet -w unyt -- --no-executor`, pay, and watch the trip say the escrow
  service is unavailable after two minutes. Then run `npm run executor -w unyt`: it reconciles and locks the payment
  exactly once.
- **Other currencies:** the EUR apartment is paid and settled in HHT-EUR; GBP balances do not move.

### Without escrow

`npm start` launches the hApp in hc-spin with two agents (`AGENTS=3 npm start` for three). Listings, search, bookings,
messaging and reviews work there. There is no escrow in this mode: accepted bookings show **Accepted (no escrow)** and
payment is arranged outside HoloHomes.

## The booking lifecycle

The coordinator derives one lifecycle for each booking, for whoever is reading, from the signed records. It is never
stored. Its states are: Requested, Withdrawn, Declined, AcceptedNoEscrow, Synchronising, AwaitingPayment, Confirmed,
CheckedIn, CheckedOut, SettlementPending, Completed, CancellationPending, Cancelled, Expired and Disputed. The payment
status (Unpaid, AuthorisationPending, FundsLocked, …) is reported separately. Details:
[BOOKING_LIFECYCLE.md](BOOKING_LIFECYCLE.md).

## How escrow works

1. The host's acceptance writes `PaymentTerms` (amounts, currency unit, executor, fee receiver, policy deadlines) in
   the same commit as the acceptance, with the itemised quote and the listing revision it was priced from. They are
   immutable: a later price change affects new requests only.
2. The guest's client creates a Unyt agreement from the `holohomes_booking_escrow` template, checks that it matches
   the terms, and parks the total.
3. The executor runs the agreement. The Rhai script decides what is due and pays exactly that: it locks the payment,
   settles it, refunds it under the policy, returns late or duplicate payments, or holds it for a dispute.
4. Every run is a RAVE on Unyt that anyone can verify against the terms. The executor records each one on HoloHomes.
   Receivers collect their own payouts.

All amounts are exact decimal strings handled as integer micro-units. A shared fixture
(`unyt/test/fixtures/financial-scenarios.json`) pins the quote, the policy outcomes and the accounting in Rust and
TypeScript to the same numbers. Details: [UNYT_INTEGRATION.md](UNYT_INTEGRATION.md).

## Recovery and its limits

The executor keeps no state. Every pass re-derives outstanding work, records executions that already happened, and
runs only what is due, so a crash or restart cannot pay twice. Participants can check their payment status, collect
receipts and resume an interrupted payment.

They **cannot** release locked money without the executor. The pinned Unyt runtime allows one executor per agreement
and gives the script no clock but the executor's. If the executor key is lost, locked money stays locked. See
[ESCROW_RECOVERY.md](ESCROW_RECOVERY.md) and [EXECUTOR_RUNBOOK.md](EXECUTOR_RUNBOOK.md).

## Running on independent conductors

The devnet above puts every agent on one conductor. To run the guest, host and executor as separate conductors,
on one machine or several, use `npm run net:operator -w unyt` on the executor's machine and
`npm run net:join -w unyt` for each participant; each joined participant gets its own UI connection file.
Both take the canonical hApp from `npm run build:canonical` (or the distributed files) and refuse any other build.
[NETWORK_TOPOLOGY.md](NETWORK_TOPOLOGY.md) has the procedure and its requirements; [RELEASE_PROCESS.md](RELEASE_PROCESS.md)
covers handing out the hApp.

## Running the tests

```bash
npm run test -w ui && npm run test -w unyt && npm run typecheck -w unyt
cargo test --workspace                          # after npm run build:happ
HC_TMP=/roomy/disk npm run test:live -w unyt    # live suites 01-12: the real Unyt hApp, one conductor
HC_TMP=/roomy/disk npm run test:network -w unyt # live suites 13-14: three independent conductors
npm ci --prefix e2e && bash scripts/e2e.sh mock # browser suites (Playwright): no conductor
bash scripts/e2e.sh live && bash scripts/e2e.sh live-manual   # browser suites against a throwaway devnet
```

Each conductor peaks at about 1.1–1.5 GB with `MALLOC_ARENA_MAX=2` (set by the harness). Run one live suite at a
time, under a memory cap on a shared workstation; [MULTI_CONDUCTOR_TESTING.md](MULTI_CONDUCTOR_TESTING.md#memory)
has the measured figures.

Results for this release are in [INTEGRATION_REPORT.md](INTEGRATION_REPORT.md#test-results).
