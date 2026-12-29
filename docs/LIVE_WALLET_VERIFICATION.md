# Live Unyt Wallet Integration & End-to-End Verification Report

> **History.** Sections 1–6 are the wallet branch's own verification, recorded on its author's machine before the
> merge into `integration/alpha-1`. Some environment details there no longer apply:
> - `flake.nix` now pins Holochain **0.7.1**, so `nix develop` is the simplest way to get the right conductor;
> - the browser suites now run with `scripts/e2e.sh` against a throwaway devnet;
> - the canonical hApp is used.
>
> Section 7 is the re-verification on the integrated branch. For running a test network today, see
> [ALPHA_OPERATOR_GUIDE.md](ALPHA_OPERATOR_GUIDE.md).

**Branch:** `feat/wallet-onboarding` (sections 1–6); `integration/alpha-1` (section 7).
**Holochain:** 0.7.1. **Node:** 24.

---

## 1. Holochain 0.7.1 Environment Resolution

- **Blocker resolved without replacing global binaries:** at the time `flake.nix` / `flake.lock` pinned Holochain `0.7.0` (now 0.7.1), whereas the Unyt devnet and transactor (`unyt/lib/conductor.ts`) require `holochain >= 0.7.1` (`checkHolochainVersion()`).
- **Project-local resolver:**
  - `scripts/install-holochain-0.7.1.sh` inspects `$HOLOCHAIN_BIN`, `$HOME/unyt-tools/holochain-0.7.1/bin/holochain`, and `$HOME/holochain-0.7.1/bin/holochain` before falling back to `cargo install holochain --version =0.7.1 --locked --root .tools/holochain-0.7.1` (reusing `$HOME/unyt-tools/holochain-0.7.1/bin/holochain` when present).
  - `scripts/resolve-holochain.sh` and `unyt/lib/conductor.ts` (`resolveHolochainBin()`) automatically resolve `$HOLOCHAIN_BIN`, `<repo>/.tools/holochain-0.7.1/bin/holochain`, `$HOME/unyt-tools/holochain-0.7.1/bin/holochain`, `$HOME/holochain-0.7.1/bin/holochain`, and `PATH`, logging the resolved path and `--version` (`holochain 0.7.1`) on startup.
  - `.gitignore` excludes `.tools/`, `e2e/test-results/`, and `e2e/playwright-report/`.
  - `npm run smoke -w unyt` passed (`PHASE A OK`) on `holochain 0.7.1`.

---

## 2. Live Wallet & Integration Bugs Discovered and Fixed

1. **`unyt/lib/transactor.ts` — `getHistory()` input payload deserialization:**  
   Live `transactor.wasm` expects `{ high_boundary, per_page }` rather than `{ offset, limit }` (which caused a `Deserialize` error when querying transaction history). Fixed `getHistory(perPage = 50, highBoundary = null)`.
2. **`ui/src/features/wallet/walletMath.ts` — Live Unyt `get_ledger()`, `RAVE`, and `get_history()` shapes:**
   - Unyt `getLedger().balance` omits unit keys (`{}`) when a currency has no prior activity, even though `getMyCurrentAppliedCreditLimit()` returns credit limits per unit index (`0`, `1`, `2`). `buildCurrencyBalances` now resolves omitted units to `'0'` when present in `creditLimitMap` instead of showing missing balances.
   - `extractIncomingPayouts` and `sumIncomingRavesByUnit` parse live `tx.details.RAVE.output.unyt_allocation`, `tx.details.RAVE.smart_agreement`, and `tx.timestamp`.
   - `mapUnytHistoryToTransactions` handles `{ items, low_boundary, end_of_chain }` pagination responses and live `Receipt`, `ParkedSpend`, `Parked`, and `RAVE` credit shapes.
3. **`ui/src/unyt/session.ts` — Connection recovery (`forceReconnect`):**  
   Added `resetEscrowSession()` and `getEscrowSession({ forceReconnect })` so stale WebSocket clients are closed cleanly and `/@holohomes-devnet/devnet.json` is re-read on reconnect or identity switch.
4. **`ui/src/features/wallet/walletService.ts` & `useWallet.ts` — Identity isolation, payout collection (`collectIncomingPayouts`), and live synchronisation:**
   - Enforced `session.me === agentKey` verification before surfacing any snapshot.
   - Implemented `collectIncomingPayouts` re-reading `getIncomingRaves()` first to skip already-collected claims (`skippedAlreadyCollected`), writing per-RAVE receipts via `createReceiptFromRave()`, handling partial failures independently, and linking claims to bookings.
   - Fixed a race condition in `useWallet.collectPayouts()` by guarding collection state with `agentGenRef` rather than `requestGenRef` (so background 5-second booking polls do not discard `lastCollectionResult`), clearing stale `lastCollectionResult` when a new collection starts, and invoking `onRefreshBookings` (`refreshUserState` in `ui/src/App.tsx`) + re-fetching non-terminal `getBookingPayment()` views before setting the result banner so `pendingHostPayouts` updates to `0 HHT-GBP` immediately on collection.
5. **Payment Breakdown Integration (`ui/src/features/payment/EscrowPaymentBreakdown.tsx`, `ListingEscrowQuote.tsx`, `ui/src/components/ListingDetail.tsx`, `ui/src/unyt/EscrowPanel.tsx`):**
   - `ListingDetail.tsx` renders authoritative `hh.quote()` terms (nightly price, nights, security deposit, service fee, total, cancellation terms, credit limit / available spending capacity) via `ListingEscrowQuote` when a live Unyt session is active.
   - `EscrowPanel.tsx` renders `EscrowPaymentBreakdown` for `viewer === 'guest' && canPay` with `creditLimit` fetched cleanly (using the `'0'` ledger fallback when uninitiated) and emits `notifyWalletMutation`.

---

## 3. Live Sessions, Full 19-Step Booking Journey & Conservation Evidence

Verified via automated Playwright contexts on isolated ports (`HOLOHOMES_DEVNET_ADMIN_PORT=47401`, `HOLOHOMES_DEVNET_APP_PORT=47402`, `UI_PORT=5175`):

- **Guest session:** `http://localhost:5175/?devnet=guest`
- **Host session:** `http://localhost:5175/?devnet=host`
- **Executor session:** `http://localhost:5175/?devnet=holohomes-ops`

### 3-Night Live `HHT-GBP` Booking Journey (`Example HoloHomes Cottage`, 50 HHT-GBP/night)

| Stage | Guest Wallet (`HHT-GBP`) | Host Wallet (`HHT-GBP`) | Executor (`ops`) | Open Escrow Locks | Conservation (`guest + host + ops + locks`) |
| --- | --- | --- | --- | --- | --- |
| 1–2. Initial devnet wallets (`HHT-EUR = 0`, `HHT-USD = 0`) | Ledger `0 HHT-GBP` · Capacity `1,000 HHT-GBP` | Ledger `0 HHT-GBP` · Capacity `1,000 HHT-GBP` | `0` | `0` | `0 + 0 + 0 + 0 = 0` |
| 3–8. Authoritative quote (`150` stay + `50` deposit + `5` fee = `205 HHT-GBP`), Host accept, Guest authorise payment | Breakdown shows `205 HHT-GBP`, Capacity `1,000 HHT-GBP` | Accepted (`Confirmed` pending lock) | Locks `205 HHT-GBP` | — | — |
| 9–12. Funds locked in Smart Agreement (`EscrowPanel` + Wallet) | Ledger `-205 HHT-GBP` · Capacity `795 HHT-GBP` · Held in escrow `205 HHT-GBP` (`HHT-EUR`/`HHT-USD` remain `0`) | Pending host payouts `150 HHT-GBP` (`Unyt settlement record` visible) | `0` | `205` | `-205 + 0 + 0 + 205 = 0` |
| 13–17. Check-in, Check-out, Executor settle, Host clicks `"Collect pending payments"` (`150 HHT-GBP`) | Ledger `-155 HHT-GBP` (`+50` deposit returned) · Capacity `845 HHT-GBP` · Held in escrow `0 HHT-GBP` | `PendingPayoutsCard` -> `150 HHT-GBP` collected -> Ledger `150 HHT-GBP` · Capacity `1,150 HHT-GBP` · Pending host payouts `0 HHT-GBP` | `+5` fee collected | `0` | `-155 + 150 + 5 + 0 = 0` |

### Captured Journey Screenshots (`docs/screenshots/`)

- [01-guest-wallet-initial.png](screenshots/01-guest-wallet-initial.png) — Initial Guest Travel Wallet (`0` ledger, `1,000` capacity across `HHT-GBP`, `HHT-EUR`, `HHT-USD`)
- [02-host-wallet-initial.png](screenshots/02-host-wallet-initial.png) — Initial Host Travel Wallet
- [03-listing-quote-breakdown.png](screenshots/03-listing-quote-breakdown.png) — Live `ListingDetail` quote breakdown (`50 HHT-GBP × 3 nights`, deposit, fee, `205 HHT-GBP`, spending capacity)
- [04-host-accept-escrow.png](screenshots/04-host-accept-escrow.png) — Host Hosting -> Requests view with `"Accept with HHT escrow"`
- [05-guest-payment-breakdown.png](screenshots/05-guest-payment-breakdown.png) — Guest pre-authorisation `EscrowPaymentBreakdown` (`205 HHT-GBP`, `1,000 HHT-GBP` capacity)
- [06-escrow-locked-guest-wallet.png](screenshots/06-escrow-locked-guest-wallet.png) — Guest Wallet after lock (`-205 HHT-GBP`, `795 HHT-GBP` spending power, `205 HHT-GBP` held in escrow)
- [07-host-confirmed-reservation.png](screenshots/07-host-confirmed-reservation.png) — Host confirmed reservation and Unyt settlement details
- [08-settled-pending-payout-collection.png](screenshots/08-settled-pending-payout-collection.png) — Host Wallet `PendingPayoutsCard` (`150 HHT-GBP` + `"Collect pending payments"`)
- [09-final-settled-wallets.png](screenshots/09-final-settled-wallets.png) — Final Guest Wallet after settlement & deposit return (`-155 HHT-GBP`, `0 HHT-GBP` held in escrow)
- [10-eur-currency-isolation.png](screenshots/10-eur-currency-isolation.png) — Concurrent active `HHT-GBP` + `HHT-EUR` escrows isolated per currency

---

## 4. Scenarios A–M Verification Matrix

All scenarios below ran against the live Unyt / `holochain 0.7.1` conductor (no mocks used for live assertions):

| Scenario | How Verified Live | Financial Delta & Conservation Verified |
| --- | --- | --- |
| **A. Successful booking and settlement (Steps 1–19)** | Playwright `live-01-wallet-booking.spec.ts` + Unyt `01`/`08` | Guest `-155`, Host `+150`, Ops `+5`, Locks `0` (`-155 + 150 + 5 + 0 = 0`); `TransactionDetails` verified; check-out review eligibility rule observed for future-dated stay (`You can only leave a review after your stay has checked out.`) |
| **B. Guest cancellation before payment** | Playwright `live-02-scenarios.spec.ts` + Unyt `02-cancellations.test.ts` | Zero movement (`beforeGbp` unchanged, `openLocksTotal = 0`) |
| **C. Guest cancellation after payment (before deadline)** | Playwright `live-02-scenarios.spec.ts` + Unyt `02-cancellations.test.ts` | Full `155 HHT-GBP` refund collected via Guest Wallet back to `beforeGbp`; Unyt test also verifies late cancel (`host 75, fee 5, guest 125`) |
| **D. Host cancellation** | Playwright `live-02-scenarios.spec.ts` + Unyt `02-cancellations.test.ts` | Full `155 HHT-GBP` (`205` in Unyt test) refund collected via Guest Wallet; conserved to `0` |
| **E. Deposit return** | Playwright `live-01-wallet-booking.spec.ts` + Unyt `01`/`03` | `+50 HHT-GBP` returned to guest (`-205 -> -155 HHT-GBP`, `heldInEscrow -> 0`) |
| **F. Executor temporarily offline** | Unyt `05-recovery.test.ts` & `08-lifecycle.test.ts` | Payment waits parked & unlocked (`Processing`) while executor is offline, then locks when executor returns |
| **G. Guest offline during settlement** | Unyt `05-recovery.test.ts` | Executor settles while guest is offline; guest collects on return |
| **H. Missing recipient receipt** | Playwright `PendingPayoutsCard` + Unyt `05-recovery.test.ts` + `walletService.test.ts` | Uncollected RAVEs render under `"Collect pending payments"`; idempotent receipt creation prevents double collection |
| **I. Wallet refresh & identity switching** | Playwright `live-02-scenarios.spec.ts` + `useWallet.ts` | Switching `/?devnet=guest` -> `/?devnet=host` immediately clears previous agent state (`agentKey` + `session.me` guard) and displays distinct balances (`walletService.test.ts` also verifies `disconnected`/`error` recovery paths) |
| **J. Currency-specific booking (`HHT-EUR`)** | Playwright `live-02-scenarios.spec.ts` (`60/night * 2 + 60 deposit + 5 fee = 185 HHT-EUR`) + Unyt `07-currencies.test.ts` | Guest `EUR -125`, Host `EUR +120`, Ops `EUR +5` (`-125 + 120 + 5 = 0`); `GBP` balances unaffected during `EUR` settlement |
| **K. Multiple simultaneous bookings** | Playwright `live-02-scenarios.spec.ts` (`GBP 155` + `EUR 185` locked concurrently) + Unyt `04-security.test.ts` | Simultaneous `heldInEscrow` (`155 HHT-GBP`, `185 HHT-EUR`) and Host `pendingHostPayouts` (`100 HHT-GBP`, `120 HHT-EUR`) reconcile cleanly |
| **L. Disputed booking** | Playwright `live-02-scenarios.spec.ts` + Unyt `05-recovery.test.ts` | Dispute holds `155 HHT-GBP` locked; Executor resolves via `DevEscrowPanel` (`60` host, `90` guest, `5` fee); Guest (`-65` net) & Host (`+60`) collect via Wallet (`-65 + 60 + 5 + 0 = 0`) |
| **M. Insufficient spending capacity** | Playwright `live-02-scenarios.spec.ts` (`600/night * 2 + 600 + 5 = 1,805 HHT-GBP > 1,000 limit`) + Unyt `03-edge-cases.test.ts` | `EscrowPaymentBreakdown` displays spending-capacity alert prior to authorisation; Unyt conductor also rejects over-limit authorisation |

*Note on Scenario A Step 19:* Because live browser bookings created in the UI calendar pick future dates (`check_out` in the future), HoloHomes' coordinator rule correctly reports `You can only leave a review after your stay has checked out.` without adding production-unsafe time overrides. Review submission after past `check_out` remains covered by `ui/src/adapters/MockHolochainAdapter.test.ts` (`createReview rejects upcoming accepted stays before check_out and allows past stays`).

---

## 5. Automated Test Results (Latest Run After Final Edits)

| Suite / Check | Command | Passed | Failed | Notes |
| --- | --- | ---: | ---: | --- |
| Live Playwright E2E suite | `HOLOHOMES_UI_URL=http://localhost:5175 npm run test:e2e:live` | 5 | 0 | `2.7m` against isolated devnet (`47401`/`47402`) on `holochain 0.7.1` |
| Existing Unyt live integration suite (`01`–`08`) | `HC_TMP=/tmp npm run test:live -w unyt` | 27 | 0 | `190.4s`, `skipped: 0`, `cancelled: 0` |
| Frontend unit tests | `npm run test -w ui` | 67 | 0 | Covers wallet math/service, payment math, onboarding, lifecycle, adapters |
| Unyt unit tests | `npm run test:unit -w unyt` | 9 | 0 | Covers micro-unit math, agreement verification, oracle quotes |
| Mock Playwright E2E suite | `HOLOHOMES_UI_URL=http://localhost:5175 npm run test:e2e:mock` | 2 | 0 | Honest `no_wallet` mode & labeled `?walletScenario=` preview mode |
| Frontend production build | `npm run build -w ui` | Pass | 0 | Built in `548ms`; `ui/dist/` verified free of `@holohomes-devnet` & `DevEscrowPanel` |

---

## 6. Remaining Integration Issues & Backend Dependencies (notes from before the merge)

- **No Rust zomes, Smart Agreement templates, or executor financial policies were modified** in this worktree.
- **Confirmed frontend/client findings:**
  - Cross-agent Holochain P2P DHT gossip for newly settled Unyt RAVEs can take several seconds after HoloHomes marks a booking settled; `Wallet` uses bounded visibility-aware polling (5s while active with in-flight items, 30s idle) plus explicit Refresh/Collect synchronization so newly arrived RAVEs become collectible reliably.
  - Because `EscrowPanel.tsx` auto-collects RAVEs for agreements currently mounted in `Trips`/`Hosting`, keeping a recipient on `Wallet` demonstrates explicit `"Collect pending payments"` batching, while visiting `Trips`/`Hosting` collects that specific booking's RAVE automatically and emits `notifyWalletMutation('escrow-receipt')`.
- **Observations for the escrow-recovery work (merged into `integration/alpha-1` since):**
  - During `live-02-scenarios` (`Scenario L`), when the executor UI (`DevEscrowPanel`) submits a dispute resolution concurrently with the background executor pass loop, source-chain head contention can occur; retrying once resolves cleanly (already noted for backend executor recovery).
  - Unyt's `get_history` zome function expects `{ high_boundary, per_page }` rather than `{ offset, limit }` (`unyt/lib/transactor.ts` updated here; coordinate if `transactor.ts` is synced across branches).
  - Test/demo pricing uses CoinGecko HOT price as a temporary stand-in for HoloFuel (`DEMO PRICING` banner preserved in UI and quote cards) until authoritative HoloFuel pricing is wired.

---

## 7. Re-verification on `integration/alpha-1` (after the merge)

Sections 1–6 describe the wallet branch on its own. After the merge (`a41db86`) and the follow-up commits up to
`955c629`, the browser suites were run again against the integrated branch. Each run used a throwaway devnet created by
`scripts/e2e.sh`. The canonical hApp from `npm run build:canonical` was used, and a pinned Chromium.

### Changes since sections 1–6

- **Payment confirmation.** The integrated escrow panel asks for an explicit confirmation before Pay, checkout,
  Open dispute and Resume payment. The specs confirm through the `Confirm: <label>` button.
- **Itemised breakdown.** The payment breakdown lists the signed `hh-pricing-v2` breakdown. It no longer works out a
  nightly rate by dividing the total.
- **Wallet balances.** These come from the verified Unyt record. An escrow that has executed and holds nothing counts
  as settled, even while the booking still shows "Synchronising".
- **Uncollected payouts.** These are listed as `pending`, not completed.
- **Receipts.** The wallet, the escrow panel and recovery all write receipts through one routine (`collectIncoming`).
  Unyt also refuses a duplicate receipt.

### New scenarios

| Scenario | Test | Result |
| --- | --- | --- |
| **N. Host changes price before accepting** | `live-03-price-change-and-wallet.spec.ts` | 1. The request is 3 nights × 60 plus 10 cleaning, total 255. 2. The host changes the price to 70/night and 30 cleaning. 3. The guest sees the price-changed notice. 4. The guest acknowledges it. 5. Exactly **315** is authorised. 6. Wallet held = escrow locked = 315. |
| **O. Repeated payout collection** | `live-03` (two host tabs press Collect together) | One tab collects the host's payout; the other reports "1 payment was already collected". The host is credited once. |
| **P. Session reconnection** | `live-03` (proxied conductor socket) | Dropping the connection shows the disconnected state. The wallet recovers when the connection returns. |
| **Q. Identity isolation** | `live-03` | Guest and host show their own account keys and balances. |
| **R. Mobile layout** | `live-03` (390 × 844) | The wallet opens from the header button. There is no horizontal overflow. |
| **S. Pending refund, executor stopped** | `live-04-pending-refund.spec.ts` | Refund pending = total, held 0, credited 0. It is collected once after the executor runs. |
| **T. Racing receipts (Unyt level)** | Unyt live `09-recovery` TEST 6b | Of 3 concurrent receipts, 1 was written. A repeat was refused. The payout was credited once. |

### Results

| Suite | Command | Passed |
| --- | --- | ---: |
| Mock (no devnet) | `bash scripts/e2e.sh mock` | 2 / 2 |
| Live `01`–`03`, one devnet | `bash scripts/e2e.sh live` | 7 / 7 |
| Live `04`, manual executor | `bash scripts/e2e.sh live-manual` | 1 / 1 |

Each mode needs a new `HOLOHOMES_E2E_DIR`. The script refuses to reuse a directory, and it never touches
`unyt/.devnet`.

The repeated-collection check presses Collect in two host tabs at once. One writes the receipt and the other reports
"1 payment was already collected". The first full run also found a checkout refused with "source chain head has
moved" while a refund was being collected on the same Unyt cell. Parked signals and payments now retry on that error
([INTEGRATION_REPORT.md](INTEGRATION_REPORT.md#regression-on-the-integrated-branch)).

The production UI build contains no devnet credentials and no executor or credential controls. The `?walletScenario=`
preview works only without a launcher or devnet session, and it is labelled as a preview.

### Development wallet only

All of this uses agents whose conductor already runs Unyt: the devnet launcher, or `net:join`. A standard install of
HoloHomes has no Unyt cell, and the wallet then shows "no wallet". Standalone wallet provisioning is not part of
Alpha 1 ([WALLET_UI.md §5](WALLET_UI.md)).

