# HoloHomes Alpha 1.4 — Financial Validation & Reconciliation Report

**Branch:** `integration/alpha-1.4`  
**Verified Commit (code & canonical build):** `257fb0d909d7d6dc9921cfec36e60173584980eb`  
**Experimental Rentals v2 DNA:** `uhC0kuiG1qUda_u7e61gCbIv6tVRsBKQQIkknJOblnPjzKrYuQ690`  
**Pinned Unyt hApp SHA-256:** `e8a283195718bbad94d746ab31cf9a67d452f593ebb67bd8697c36d9aaf72dcd`  
**Unyt Template:** `holohomes_booking_escrow_v2` (unmodified production Rhai script)  
**Test network note:** HHT test credits (`HHT-GBP`, `HHT-EUR`, `HHT-USD`) have no monetary value. The escrow executor is a trusted test operator.

---

## 1. Executive Summary

The unmodified production `holohomes_booking_escrow_v2` Rhai agreement template was executed on **real Holochain 0.7.1 + pinned Unyt DNA conductors** across all three supported currencies (`HHT-GBP`, `HHT-EUR`, `HHT-USD`).

- **Pinned Unyt DNA accepted the v2 template without modification**, including:
  - Template registration and agreement instantiation.
  - Authorisation and full payment locking (`400` / `275`).
  - **Partial unlock** (`accommodation_settled` paying net host `270` + fee `5` while retaining `125` deposit locked in `output.locked`).
  - Zero-allocation state-transition RAVEs (`deposit_claimed`, `deposit_disputed`).
  - Deposit resolution (`deposit_released`, `deposit_claim_settled`, `deposit_dispute_resolved`), zero-deposit settlement (`settled`), `expired`, and `late_payment_returned`.
  - Non-executor RAVE rejection (`ParkedSpendCredit`/`ParkedData` are scoped to the named `AuthorizedExecutor`; non-executor calls see zero parked inputs and produce 0 RAVEs).
- **13 / 13 live escrow scenarios conserved integer value to exact zero (`conservation_sum_micros = "0"`).**
- **12 / 12 interruption stages** in the v2 recovery suite (`unyt/test/live/21-recovery-v2.test.ts`) passed, including independent participant restarts, two full conductor restarts, idempotent receipts, and explicit executor failover refusal.
- **One real recovery bug was found and fixed** (`unyt/lib/recovery.ts`, commit `ffb7fba`): `verifyTransactions` previously omitted the 5th `allocated.fee` argument to `guestShareOfLock`, which would reject valid v2 `dispute_resolved` RAVEs when `award < service_fee` (fixed and covered by unit + live EUR low-award test).

---

## 2. Exact Ledger Reconciliation (13 Live Scenarios)

Source artifact: `/mnt/holochain/hh-tmp/alpha-1.4/escrow-v2-reconciliation.json` (generated against live Unyt DNA `uhC0kQw-kuCd0A2RT9XNSQgcCY3ez9xhsYFi35MLsa8iReeWN8obe`, template `uhCkkF7XfC-XNYrzZopEwVtIB2rR8uuz_ehwkU5xi4Lth-VFU4Ui0`).

All amounts below are exact integer units (Unyt operates in integer micros, `1 = 1,000,000` micros).

### 2.1 Track 1 — Full HoloHomes v2 + Real Unyt (Real Wall-Clock Timing)

| Scenario | Currency | Auth | Outcomes (RAVEs) | Host Δ | Fee Δ | Guest Δ | Deposit Refund | Guest Total Refund | Receipts (G/H/O) | Conservation Sum (μ) |
|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|
| `track1_lock_premature_checkout_host_cancel_GBP` | HHT-GBP | 400 | `locked`, `held`, `host_cancelled_full_refund` (3) | 0 | 0 | 0 | 125 | 400 | 1/0/0 | `0` |
| `track1_lock_premature_checkout_host_cancel_EUR` | HHT-EUR | 400 | `locked`, `held`, `host_cancelled_full_refund` (3) | 0 | 0 | 0 | 125 | 400 | 1/0/0 | `0` |
| `track1_lock_premature_checkout_host_cancel_USD` | HHT-USD | 400 | `locked`, `held`, `host_cancelled_full_refund` (3) | 0 | 0 | 0 | 125 | 400 | 1/0/0 | `0` |
| `track1_guest_cancelled_late_GBP` | HHT-GBP | 400 | `locked`, `guest_cancelled_late` (2) | +120 | +5 | -125 | 125 | 275 | 1/1/1 | `0` |
| `track1_stay_dispute_low_award_EUR` | HHT-EUR | 400 | `locked`, `disputed`, `dispute_resolved` (3) | 0 | +2 | -2 | 0 | 398 | 1/0/1 | `0` |

*Note on `track1_stay_dispute_low_award_EUR`:* arbitration award was `2` (< `service_fee = 5`). The host service fee is capped at `min(fee, award) = 2`, leaving host `0`, fee beneficiary `2`, and guest refund `398` (net `-2`).

### 2.2 Track 2 — Unmodified Production Template on Real Unyt (Deterministic Elapsed Deadlines)

Scenario C baseline (`accommodation 250 + cleaning 25 = 275`, `deposit 125`, `service_fee 5` host-paid, guest authorises `400`):

| Scenario | Currency | Auth | Outcomes (RAVEs) | Host Δ | Fee Δ | Guest Δ | Deposit Refund | Award | Receipts (G/H/O) | Conservation Sum (μ) |
|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|
| `track2_scenario_c_partial_unlock_early_release_GBP` | HHT-GBP | 400 | `locked`, `accommodation_settled`, `deposit_released`, `late_payment_returned` (4) | +270 | +5 | -275 | 125 | — | 2/1/1 | `0` |
| `track2_scenario_c_partial_unlock_early_release_EUR` | HHT-EUR | 400 | `locked`, `accommodation_settled`, `deposit_released`, `late_payment_returned` (4) | +270 | +5 | -275 | 125 | — | 2/1/1 | `0` |
| `track2_scenario_c_partial_unlock_early_release_USD` | HHT-USD | 400 | `locked`, `accommodation_settled`, `deposit_released`, `late_payment_returned` (4) | +270 | +5 | -275 | 125 | — | 2/1/1 | `0` |
| `track2_partial_claim_accepted_GBP` | HHT-GBP | 400 | `locked`, `accommodation_settled`, `deposit_claimed`, `deposit_claim_settled` (4) | +310 | +5 | -315 | 85 | — | 1/2/1 | `0` |
| `track2_deposit_claim_disputed_arbitration_USD` | HHT-USD | 400 | `locked`, `accommodation_settled`, `deposit_claimed`, `deposit_disputed`, `deposit_dispute_resolved` (5) | +295 | +5 | -300 | 100 | 25 | 1/2/1 | `0` |
| `track2_host_inactivity_auto_release_EUR` | HHT-EUR | 400 | `locked`, `accommodation_settled`, `deposit_released` (3) | +270 | +5 | -275 | 125 | — | 1/1/1 | `0` |
| `track2_zero_deposit_direct_settle_GBP` | HHT-GBP | 275 | `locked`, `settled` (2) | +270 | +5 | -275 | 0 | — | 0/1/1 | `0` |
| `track2_expired_after_lock_deadline_GBP` | HHT-GBP | 400 | `expired` (1) | 0 | 0 | 0 | 0 | — | 1/0/0 | `0` |

In every Track 2 Scenario C test, the guest received **2 receipts** (125 deposit refund + late-payment return check), the host received **1 receipt** (270 net accommodation payout), and the fee beneficiary received **1 receipt** (5 host-side service fee). Zero duplicate payments, refunds, fees, or receipts occurred.

---

## 3. Real Elapsed Time vs. Deterministic Test Deadlines

Production timing rules were **never weakened** (`EARLY_CHECK_IN_MICROS = 12 h`, `MIN_ACCEPT_LEAD_MICROS = 20 min`, `IMMEDIATE_WINDOW_MICROS = 10 min`, `inspection_hours = 24 h`, `claim_response_until = 72 h`).

| Timing Path | How Verified | Mechanism |
|---|---|---|
| Dynamic payment windows & lock grace (`>1h`, `20m–1h`, `<20m` refused) | Real wall-clock + unit/vector tests | `agreements_v2` Sweettest, `22-acceptance-scenarios-v2.test.ts`, integrity unit tests, 48 shared deadline vectors |
| DST transitions (London 2026 spring forward / fall back / cross-DST stay) | Deterministic unit tests | `chrono-tz` unit tests in `rentals` coordinator |
| Pre-arrival check-in/checkout gating (`>12 h` ahead) | Real wall-clock | `20-escrow-v2.test.ts` Track 1, `live-08-agreements-v2.spec.ts`, `e2e-packaged-desktop.mjs` |
| Early/late guest cancellation & host cancellation | Real wall-clock | `20-escrow-v2.test.ts` Track 1, `22-acceptance-scenarios-v2.test.ts`, `live-04`, `live-08`, `23-independent-v2-network.test.ts` |
| Partial unlock (`accommodation_settled`), 24 h inspection window, early release, inactivity auto-release, 72 h claim response | Deterministic elapsed timestamps on **real pinned Unyt DNA** | `20-escrow-v2.test.ts` Track 2 and `21-recovery-v2.test.ts` Stages 7–12 (unmodified production template instantiated with already-elapsed UTC timestamps) |
| Post-checkout review gating | Real wall-clock | `bookings` Sweettest & `v2_features` Sweettest |

---

## 4. Scenario A — Host-Attested Timestamp Risk Assessment

The v2 payment window is derived from `accepted_at`, which is the timestamp signed by the **host's own action** (`Accept`).

- **Guarantee:** `payment_deadline > accepted_at` and `lock_deadline <= check_in_at` for every accepted agreement. Both the coordinator and integrity zome re-derive all deadlines and refuse `<20 min` lead (`[TOO_CLOSE_TO_ARRIVAL]`).
- **Residual risk:** A malicious host whose conductor clock is skewed backward (or intentionally backdated, bounded by Holochain source-chain timestamp monotonicity relative to the host's prior chain action) could produce an `Accepted` timestamp earlier than real wall-clock time, shrinking the guest's effective payment window below the tier advertised in `quote_booking_v2`.
- **Mitigations currently in place:**
  1. Source-chain monotonicity prevents backdating prior to the host's previous commit.
  2. The guest's client checks `PAYMENT_START_MARGIN_MICROS` (2 minutes) and refuses to initiate payment if insufficient time remains (`[PAYMENT_TOO_LATE_TO_START]`), protecting the guest from blindly locking funds about to expire.
  3. Any payment arriving past `lock_deadline` is returned via `late_payment_returned`.
- **Why this cannot be completely eliminated without upstream changes:** Holochain has no global wall-clock oracle inside integrity validation; hardening beyond source-chain monotonicity requires either a mutually signed two-party acceptance timestamp or a trusted executor co-signature on `accepted_at`.

---

## 5. Coordinator-Enforced vs. Integrity-Enforced Guarantees

| Guarantee | Enforcement Layer | Notes |
|---|---|---|
| Exact payment math, fee split, late-cancel host share `L`, partial unlock, deposit cap | **Unyt Rhai script** (`holohomes_booking_escrow_v2`) | Immutable once template registered & agreement signed |
| `payment_deadline > accepted_at`, `lock_deadline <= check_in_at`, tier table | **Integrity zome** (`rentals_integrity`) | Re-derived on validation for every `PaymentTerms` entry |
| Time-zone band for `check_in_at`/`check_out_at` | **Integrity zome** (coarse band) + **Coordinator/UI** (`chrono-tz`) | Integrity omits tzdata to keep DNA size bounded; readers flag revision mismatch |
| Non-executor cannot execute RAVE | **Unyt DNA** (`AuthorizedExecutor` scoping) | Verified live on pinned Unyt DNA |
| Check-in requires locked payment; checkout requires check-in | **Coordinator-enforced** | Lifecycle refuses early writes; escrow script enforces money outcomes |
| Private-offer `max_redemptions` limit | **Host coordinator chain** | Host signs redemptions monotonically on own source chain |
| One review per booking; review only after `check_out` | **Coordinator (uniqueness)** / **Integrity (`check_out` timestamp)** | Verified in `bookings` & `v2_features` Sweettests |

---

## 6. Recovery Suite Summary (Phase 4)

Verified in `unyt/test/live/21-recovery-v2.test.ts` (**2/2 PASS, 41.4 s**) using `V2_ESCROW_PROFILE` in `unyt/lib/recovery.ts`:

- Covers all 12 interruption stages: before authorisation, during payment submission, after payment before recording confirmation (orphan spend recovery), during escrow lock, after lock before receipt propagation, during cancellation, during checkout, during inspection window, during damage claim, during arbitration, during settlement, and during payout collection.
- Verified independent guest, host, and executor restarts, plus two full conductor restarts.
- **Same-identity executor restart** (persisted keystore & agent key) resumes pending agreements cleanly and is explicitly supported.
- **Executor failover** (substituting a different executor identity/key) is **unsupported and explicitly refused** because Unyt scopes `ParkedSpendCredit`/`ParkedData` and `AuthorizedExecutor` to the single key named when the agreement is created.
