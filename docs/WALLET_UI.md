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
| Uncollected RAVE payouts | `session.unyt.getIncomingRaves()` | Shown as "Ready to collect" until receipted |
| Unyt ledger history | `session.unyt.getHistory()` | Defensively parsed; scoped honestly if partial |
| Booking escrow terms & state | `booking.payment` or `session.hh.getBookingPayment(request_hash)` | Read-only from rentals coordinator |
| Agreement settlement RAVEs | `escrowHistory(session.unyt, view)` (`get_raves_for_smart_agreement`) | Verified against terms via `verifyExecution()` |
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
- Accepts nightly rate, nights, accommodation subtotal, discounts, cleaning fee, refundable security deposit (visually separated), service fee, total payment, currency, available balance, credit limit, cancellation summary, and optional `PriceReference`.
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
7. **Integration note for `integration/alpha-1`**: When merging `feat/wallet-onboarding` into `integration/alpha-1`, reconcile overlapping edits in `.gitignore`, `package.json`, `ui/src/App.tsx`, `ui/src/components/ListingDetail.tsx`, `ui/src/unyt/EscrowPanel.tsx`, `unyt/lib/conductor.ts`, and `unyt/lib/transactor.ts`.

---

## 5. Proposed Future Backend Interfaces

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

## 6. Testing Instructions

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

Then open `http://localhost:5173/?devnet=guest` and `http://localhost:5173/?devnet=host` to inspect real Unyt ledger balances and agreement settlements in the Travel Wallet.
