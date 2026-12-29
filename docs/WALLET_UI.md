# HoloHomes Wallet, Account Dashboard & Onboarding UI

This document describes the frontend architecture, authoritative data sources, onboarding behaviour, integration boundaries, and future backend requirements for the HoloHomes Travel Wallet, Account Dashboard, First-Time User Onboarding, and reusable Payment Breakdown components.

---

## 1. Architecture & File Layout

All new frontend product functionality lives in isolated feature directories under `ui/src/features/`:

```text
ui/src/features/
├── account/
│   └── AccountDashboard.tsx        # Unified account hub (profile, identity, wallet, trips, hosting, preferences)
├── onboarding/
│   ├── OnboardingModal.tsx         # 5-step accessible onboarding guide
│   ├── onboardingStorage.ts        # Per-agent non-sensitive preference persistence
│   ├── onboardingStorage.test.ts   # Unit tests for storage & recovery
│   └── onboardingTypes.ts          # Onboarding type definitions
├── payment/
│   ├── EscrowPaymentBreakdown.tsx  # Wrapper binding BookingPaymentView terms into PaymentBreakdownCard
│   ├── ListingEscrowQuote.tsx      # Live Unyt quote breakdown inside ListingDetail
│   ├── PaymentBreakdownCard.tsx    # Reusable presentational stay & escrow authorisation breakdown
│   ├── paymentMath.ts              # BigInt micro-unit (SCALE=6) arithmetic & balance evaluation
│   └── paymentMath.test.ts         # Unit tests for exact formatting and insufficient-balance checks
└── wallet/
    ├── CurrencyBalanceCard.tsx     # Per-currency card (never merges units or fakes zeros)
    ├── EscrowSummary.tsx           # Plain-language active/settled escrow booking summaries
    ├── PendingPayoutsCard.tsx      # Batch RAVE payout collection card on Travel Wallet
    ├── TransactionDetails.tsx      # Accessible drawer/sheet with verification & booking links
    ├── WalletActivity.tsx          # Filterable transaction & milestone feed
    ├── WalletConnectionStatus.tsx  # Connection, refresh, stale, unsupported-network, and retry UI
    ├── WalletOverview.tsx          # Currency grid + persistent test-credit disclaimer
    ├── WalletPage.tsx              # Top-level Wallet route view + explicit mock-preview switcher
    ├── useWallet.ts                # React hook: identity isolation, overlap guard, stale tracking
    ├── walletEvents.ts             # Cross-view mutation event emitter for wallet sync
    ├── walletFixtures.ts           # Clearly labelled mock scenarios for visual/automated testing
    ├── walletMath.ts               # Currency discovery, balance extraction, deduplication, sanitization
    ├── walletMath.test.ts          # Unit tests for currency mapping, double-count prevention, dedup
    ├── walletService.ts            # Typed wrapper over getEscrowSession() & Unyt read APIs
    ├── walletService.test.ts       # Unit tests for real/mock separation, errors, empty history
    └── walletTypes.ts              # Presentation-layer wallet & transaction types
```

### Design Principles

- **Travel payment account feel**: Uses the HoloHomes warm-stone (`#FAF9F6`), espresso (`#2B2320`), ochre (`#B86B21`), and verified-emerald (`#1F6E4A`) palette rather than cryptocurrency exchange visuals.
- **No cross-currency totals**: Each supported currency (`HHT-GBP`, `HHT-EUR`, `HHT-USD`) is tracked and rendered separately using dynamic network unit definitions (`devnet.network.currencies` and `EscrowService.unit_index`) without hardcoded indices.
- **Zero double-counting**: Ledger balances (`getLedger().balance[unit_index]`), funds locked in active guest escrows (`heldInEscrow`), pending guest refunds (`pendingRefunds`), pending host payouts (`pendingHostPayouts`), and uncollected RAVE allocations (`unclaimedIncoming`) are placed in mutually exclusive buckets.
- **Honest unavailable states**: Missing or failed ledger values remain `null` (`Unavailable` / `No currency data`) and are never substituted with `0` or mock balances.

---

## 2. Authoritative Data Sources

`walletService.ts` wraps the `getEscrowSession()` helper in `ui/src/unyt/session.ts` (and `EscrowPanel.tsx` renders `EscrowPaymentBreakdown`, reads credit limits, and emits `notifyWalletMutation`, while `DevEscrowPanel.tsx` remains unmodified):

| Data | Authoritative Source | Notes |
|---|---|---|
| Supported currencies & unit indices | `session.devnet.network.currencies` & `session.services` (`EscrowService`) | Discovered dynamically at runtime |
| Available ledger balance | `session.unyt.getLedger().balance[unit_index]` | Exact decimal string; `null` on missing key or error |
| Mutual-credit spending limit | `session.unyt.getMyCurrentAppliedCreditLimit()[unit_index]` | Optional; displayed alongside ledger balance |
| Uncollected RAVE payouts | `session.unyt.getIncomingRaves()` | Shown as "Ready to collect" and as *pending* in the activity feed until receipted; collected only through `collectIncoming` (`unyt/lib/escrow.ts`) |
| Unyt ledger history | `session.unyt.getHistory()` | Defensively parsed; scoped honestly if partial |
| Booking escrow terms & state | `booking.payment` or `session.hh.getBookingPayment(request_hash)` | Read-only from rentals coordinator |
| Agreement settlement RAVEs | `verifiedHistory({ unyt }, view)` (`unyt/lib/recovery.ts`, `get_raves_for_smart_agreement`) | Checked against the terms, the executor and the consumed payments; the latest RAVE's `locked` decides what is still held |
| User profile & verification | `adapter.getIdentityLinks()`, `adapter.getMyListings()`, `vaultStatusText()` | Reuses Flowsta Vault SDK & Holochain zomes |

---

## 3. Supported Functionality

### Travel Wallet (`WalletPage`)
- Connection banner (`connecting`, `connected`, `no_wallet`, `disconnected`, `unsupported_network`, `error`), last refresh timestamp, stale detection (>60s), and Retry/Refresh button preventing overlapping requests.
- Separate currency cards for `HHT-GBP`, `HHT-EUR`, `HHT-USD` with ledger balance, mutual-credit spending power, held escrow, pending refunds, pending host payouts, and uncollected claims.
- Persistent discreet notice stating that HHT test credits have no real monetary value.
- Escrow & upcoming settlements section with plain-language explanations, expected next action, `LifecycleBadge`, expandable `PaymentBreakdownCard`, and direct navigation to Trips or Hosting.
- Transaction & activity feed with filters for **Currency**, **Transaction type**, **Date range**, **Status**, and an **Include booking milestones** toggle separating financial transactions from informational booking events (`CheckedIn`, `CheckedOut`, `DisputeOpened`, `ExecutionFailed`).
- Accessible `TransactionDetails` drawer/sheet with Escape-key dismissal, focus management, copyable reference ID, agreement settlement split, and Unyt verification status.

### First-Time User Onboarding (`OnboardingModal`)
- 5-step guided flow:
  1. **Welcome** — introduces HoloHomes peer-to-peer stays and escrow protection.
  2. **Identity** — displays real `vaultStatusText()` and `identityLinks` state without building replacement authentication.
  3. **Wallet** — detects real Unyt session availability, lists supported test currencies, and honestly notes that ordinary browser/launcher sessions cannot currently provision a Unyt wallet (never fakes wallet creation/funding or exposes dev agents/executors).
  4. **Choose an experience** — `Explore places to stay` (`guest`), `Start hosting` (`host`), or `Explore both` (`both`).
  5. **Completion** — routes to the chosen starting area.
- Optional steps can be skipped (`Escape` or `Skip`), onboarding can be reopened anytime from Account, and preferences are stored per agent under `localStorage['holohomes:onboarding:v1:<agentKey>']` containing **only** `{ version, completed, skipped, experience, completedAt }` (no keys, tokens, or credentials).

### Account Dashboard (`AccountDashboard`)
- Human-friendly display name (never raw `uhCAk...` keys as primary headlines) with an optional **Technical identifiers** accordion to view and copy the Holochain agent key and Flowsta attestation hash.
- Entry points for **Travel Wallet**, **Trips**, **Hosting**, **Identity & verification**, and **Preferences** (experience focus, display currency, reopen welcome guide).
- Developer preview tools accordion (gossip latency, DHT cell inspector, reset demo data) shown only in mock preview mode.

### Reusable Payment Breakdown (`PaymentBreakdownCard`)
- Accepts the coordinator's hh-pricing-v2 `PriceBreakdown` and itemises it with `itemiseStay()` (standard, Fri/Sat and host-date-price nights, subtotal, discount, cleaning fee), plus the refundable deposit (visually separated), service fee, total, currency, available balance, credit limit, cancellation summary and optional `PriceReference`. Without a breakdown (legacy terms) it shows one accommodation line; it never derives a nightly rate by dividing a total.
- Used for the listing page's escrow quote (the one quote `useEscrowQuote` fetches and remembers for the price-changed notice) and for the guest's payment step, where it itemises the host's signed terms (`agreed_quote`).
- Uses `evaluatePaymentBalance()` so insufficient-balance warnings appear **only** when authoritative balance data confirms `spendingPower < totalPayment`.
- Retains the mandatory demo HoloFuel disclaimer whenever `PriceReference` is shown.

---

## 4. Current Integration Limitations

1. **Devnet-only Unyt sessions**: Live Unyt wallet connectivity (`getEscrowSession()`) is currently wired only to the local HoloHomes Test devnet (`?devnet=guest` / `?devnet=host` in Vite `DEV` builds). Production builds (`ui/dist/`), standard `hc-spin` (`npm start`), and browser previews do not include a Unyt cell, so the Wallet honestly displays a disconnected (`no_wallet`) state unless an explicit mock scenario is selected in browser preview mode.
2. **Holochain `>= 0.7.1` required for Unyt devnet**: The pinned `unyt.happ` requires Holochain `0.7.1+`. `unyt/lib/conductor.ts` (`resolveHolochainBin()`) and `scripts/resolve-holochain.sh` resolve `$HOLOCHAIN_BIN`, `.tools/holochain-0.7.1/bin/holochain`, `$HOME/unyt-tools/holochain-0.7.1/bin/holochain`, `$HOME/holochain-0.7.1/bin/holochain`, or `holochain` on `PATH` without modifying `flake.lock`. On hosts with only `holochain 0.7.0`, `npm run devnet -w unyt` exits with a version check error until `HOLOCHAIN_BIN` or `.tools/holochain-0.7.1` provides `0.7.1+`.
3. **Trusted test executor & test credits**: Escrow settlement relies on a single trusted test executor (`holohomes-ops`) on a private test network where HHT units have no monetary value.
4. **Demo HoloFuel pricing**: `PriceReference` uses the HOT token price from CoinGecko via a Unyt oracle as a stand-in for HoloFuel (`DEMO PRICING` disclaimer preserved in UI and quote cards) and must be replaced before production release.
5. **Unyt `get_history` payload & RAVE DHT gossip delay**: `unyt/lib/transactor.ts` (`getHistory`) sends `{ high_boundary, per_page }` rather than `{ offset, limit }`, and `walletMath.ts` parses `{ items, low_boundary, end_of_chain }` defensively while deriving booking escrow movements from `BookingPaymentView` events and `get_raves_for_smart_agreement` RAVEs (deduplicated by canonical RAVE/spend ID). Because cross-agent Holochain P2P DHT gossip for newly settled RAVEs can lag by several seconds, `Wallet` uses bounded visibility-aware polling (5s active / 30s idle) plus explicit Refresh/Collect synchronization.
6. **Future-dated stay review eligibility**: HoloHomes' coordinator rule rejects reviews before `check_out` (`You can only leave a review after your stay has checked out.`), so live UI bookings scheduled for future dates cannot be reviewed immediately in-app without past check-out dates.
7. **Integration into `integration/alpha-1`**: done on 2026-12-17 (merge `a41db86`); see section 7.

---

## 5. Development wallet versus a standalone application wallet

What exists today is a **development wallet**: the Travel Wallet reads and collects real Unyt balances,
escrows and payouts, but only for agents whose Unyt cells were installed and given credit by the local
devnet (`npm run devnet -w unyt`, `scripts/demo.mjs` or `scripts/e2e.sh`), reached through `?devnet=<agent>`
in a Vite dev build. The devnet writes each agent's signing credentials to `devnet.json`, which only the
dev server serves, and only to this machine; none of it is in a production build.

What does **not** exist is **standalone wallet provisioning**: an ordinary HoloHomes installation (the
launcher, `hc-spin`, a packaged hApp) does not install a Unyt cell, join the HoloHomes Unyt network, receive
a credit limit or connect the wallet. There, the wallet shows the honest `no_wallet` state, and onboarding
says a wallet cannot be set up yet. Providing it needs the `ensureUnytCell` capability below (or the
launcher installing the Unyt hApp alongside HoloHomes) and a policy for credit limits. Until then, a tester
joins a network with the command-line tools (`npm run net:join`, NETWORK_TOPOLOGY.md), which install the
Unyt app next to HoloHomes on the tester's own conductor and write a connection file; the wallet then reads
it from a dev build of the UI on that machine (`?devnet=<name>`).

---

## 6. Proposed Future Backend Interfaces

To support full production wallet capabilities outside the devnet, another backend/zome iteration would provide:

```ts
export interface ProductionWalletCapabilities {
  /** Provision or discover the user's Unyt alliance cell in standard Holochain Launcher apps. */
  ensureUnytCell(agent: AgentPubKey): Promise<{ installed: boolean; networkId: string }>;

  /** Typed, paginated Unyt ledger history with canonical timestamps and counterparty metadata. */
  getLedgerHistory(input: {
    offset: number;
    limit: number;
    unitIndex?: number;
    fromTimestampUs?: number;
  }): Promise<{
    items: Array<{
      id: ActionHashB64;
      kind: 'rave_allocation' | 'parked_spend' | 'commitment' | 'credit_limit' | 'fee';
      unitIndex: number;
      signedAmount: string;
      timestampUs: number;
      bookingRequestHash?: ActionHashB64 | null;
      status: 'completed' | 'pending' | 'locked' | 'failed';
    }>;
    hasMore: boolean;
  }>;

  /** Collect all uncollected incoming RAVE payouts from the Wallet UI safely and idempotently. */
  collectIncomingPayouts(raveHashes: ActionHashB64[]): Promise<{
    collected: ActionHashB64[];
    failed: Array<{ hash: ActionHashB64; reason: string }>;
  }>;

  /** User profile entry (display name & avatar ref) stored on the Holochain DHT instead of listing extras. */
  getAgentProfile(agent: AgentPubKey): Promise<{ displayName: string | null }>;
}
```

---

## 7. Testing Instructions

### Automated Unit Tests & Build
From the repository root:

```bash
npm run test -w ui
npm run build -w ui
npm run test:unit -w unyt
```

### Browser Preview & Mock Scenarios
Start the UI dev server:

```bash
npm run dev -w ui
```

- **Default mode** (`http://localhost:5173/`): Opens onboarding on first visit, and displays the honest disconnected wallet state (`no_wallet`) without fabricating balances.
- **Explicit mock scenarios** (available only in browser preview when no launcher/devnet session is active):
  - `http://localhost:5173/?walletScenario=new-guest`
  - `http://localhost:5173/?walletScenario=guest-with-funds`
  - `http://localhost:5173/?walletScenario=guest-locked-escrow`
  - `http://localhost:5173/?walletScenario=guest-awaiting-refund`
  - `http://localhost:5173/?walletScenario=host-awaiting-payout`
  - `http://localhost:5173/?walletScenario=host-completed-stays`
  - `http://localhost:5173/?walletScenario=multi-currency`
  - `http://localhost:5173/?walletScenario=disputed-booking`
  - `http://localhost:5173/?walletScenario=disconnected-wallet`

### Live Unyt Devnet (requires `holochain >= 0.7.1`)

```bash
HOLOCHAIN_BIN=/path/to/holochain-0.7.1 npm run devnet -w unyt
npm run dev -w ui
```

`npm run devnet` replaces `<devnet dir>/conductor` on every start (a fresh network). Set
`HOLOHOMES_DEVNET_DIR` (read by the devnet, the executor, the Vite dev server, the demo launcher and the
e2e helpers) to keep a run away from an existing devnet.

### Browser suites (Playwright)

```bash
npm ci --prefix e2e
bash scripts/e2e.sh mock                 # no conductor
bash scripts/e2e.sh live                 # live-01 … live-03, devnet with its executor
bash scripts/e2e.sh live-manual          # live-04, the executor driven by the test
```

Each run gets its own directory (`HOLOHOMES_E2E_DIR`), devnet and ports (47401/47402/5175), and uses the
canonical hApp in `dist/` when built. Use a Chromium build Playwright knows, or set
`PLAYWRIGHT_CHROMIUM_BIN`. Heavy: run one at a time under a memory cap.

Then open `http://localhost:5173/?devnet=guest` and `http://localhost:5173/?devnet=host` to inspect real Unyt ledger balances and agreement settlements in the Travel Wallet.

---

## 8. Integration into alpha-1 (2026-12-17)

The wallet branch was written against the booking and pricing code of `a497ed2`. Merging it into
`integration/alpha-1` (hh-pricing-v2, escrow recovery, the canonical build) changed these points:

| Area | Before | Now |
|---|---|---|
| Payout collection | Three copies: the wallet's `collectIncomingPayouts`, the escrow panel's `completeReceipts`, the executor's `collectPayouts`; "already collected" inferred from error text mentioning "receipt" | One `collectIncoming` in `unyt/lib/escrow.ts`; one collection per RAVE at a time per client; "already collected" only when Unyt no longer lists the RAVE. Unyt itself refuses a second receipt (live recovery TEST 6b) |
| Balances during "Synchronising" (Unyt executed, HoloHomes not yet recorded) | Counted as held / pending and again as the incoming RAVE or ledger | The verified Unyt record decides: once nothing is locked, the booking is not held or pending |
| Held in escrow | The terms' total | What Unyt still has locked, once a lock exists |
| Activity feed | An uncollected payout's RAVE shown as "completed" | "pending" until the receipt is written |
| Listing quote | Two quotes from two fetches | One (`useEscrowQuote`), rendered by `ListingEscrowQuote` |
| Breakdown lines | accommodation ÷ nights as the nightly rate | The coordinator's `PriceBreakdown`, line by line |
| Exact amounts | Own parser in `paymentMath` | `unyt/lib/amounts.ts`, the one implementation |
| Payment step | Pay in one click | Integration's explicit confirmation, and the price-changed acknowledgement, still apply |

Tests: UI 94 (wallet 17 + 5 new), Unyt unit 89 (6 new), browser 10 (mock 2, live 8: the original 5 + 3 new).
See LIVE_WALLET_VERIFICATION.md.

## 9. Released, arriving (Alpha 1.1)

A payout can be *owed* (a verified settlement allocates it) before the receiver's conductor can see it, and it is
only in the balance once *collected* (the receiver's own receipt). The wallet now shows, per currency:

- **Ready to collect**: payouts the receiver's conductor lists as incoming (unchanged);
- **Released, arriving** (`releasedNotArrived`, `data-testid="released-not-arrived"`): verified payouts to the
  receiver that its conductor cannot list yet. Their activity entries are pending ("Released to you and still
  arriving at your account: not in your balance yet"), never completed.

The booking's escrow panel says "…released to you and is not in your balance yet" until the payout is collected,
and keeps polling until nothing is outstanding. See [FINANCIAL_RECONCILIATION.md](FINANCIAL_RECONCILIATION.md).
