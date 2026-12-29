# holohomes_booking_escrow_v2

One Smart Agreement per HoloHomes booking made under **booking agreements v2**
([docs/BOOKING_AGREEMENTS_V2.md](../../../docs/BOOKING_AGREEMENTS_V2.md)). It holds the guest's
payment in a Unyt lock and pays out by the booking's fixed terms when the guest or host signals.
The v1 template, [`holohomes_booking_escrow`](../holohomes_booking_escrow/), is unchanged and
still runs every agreement created with v1 terms; nothing here reinterprets one.

Built for the HoloHomes Test network (HHT test credits, no real monetary value), one unit per
listing currency (HHT-GBP/EUR/USD = units 0/1/2). Each booking's escrow runs in exactly one of
them, `terms.unit`, and refuses a payment parked in any other unit.

## What changed from v1

| | v1 | v2 |
|---|---|---|
| Guest pays | accommodation + deposit + fee | accommodation + deposit |
| HoloHomes fee | from the guest | from the host's earnings: `F` at checkout, `min(F, host gross)` on a late cancellation or stay award |
| Payment deadline | `payment_deadline` | `payment_deadline` for the guest to start paying; a covering payment parked by `lock_deadline` (+10 min) still locks |
| Checkout | settles everything, deposit back | settles the accommodation; the deposit stays locked for a 24 h inspection |
| Guest cancel | any time before settlement | only before `check_in_at`; after it a guest cancel is recorded and ignored |
| Guest checkout | any time | only from `check_in_at` |
| Deposit claims | none | host claim ≤ deposit before `inspection_ends`; guest accepts, disputes, or does not answer by `claim_response_until` |

## Roles

| `ct_role_id` | Link type | Who | What |
|---|---|---|---|
| `guest_spender` | `ParkedSpendCredit` | the booking's guest only (`Authorized`) | parks the booking total in the booking's unit |
| `guest_signal` | `ParkedData` (consumed) | the booking's guest only | `{ guest_instruction: { kind, booking_ref, reason? } }`, kind `checkout`, `cancel`, `dispute`, `accept_claim` |
| `host_signal` | `ParkedData` (consumed) | the booking's host only | `{ host_instruction: { kind, booking_ref, amount?, category? } }`, kind `checkout`, `cancel`, `dispute`, `release_deposit`, `claim_deposit` |

## Inputs

- `consumed_inputs.guest_spender_allocations`: every parked spend, summed (`aggregate_execution`).
- `consumed_inputs.guest_instruction`, `consumed_inputs.host_instruction`: parked signals. A signal
  for another `booking_ref` is ignored.
- `inputs.terms` (`Fixed`), all strings: `booking_ref`, `terms_hash`, `terms_version` (`"2"`),
  `host`, `guest`, `fee_receiver`, `accommodation`, `deposit`, `service_fee`, `total`,
  `host_payout`, `late_cancel_host_amount`, `policy`, `unit`, and the UTC times
  (`YYYY-MM-DDTHH:MM:SS`) `payment_deadline`, `lock_deadline`, `cancel_deadline`, `check_in_at`,
  `check_out_at`, `host_settle_after`, `inspection_ends`, `claim_response_until`. Every run checks
  `total = accommodation + deposit`, `host_payout = accommodation − service_fee` and
  `0 ≤ late_cancel_host_amount ≤ accommodation`.
- `inputs.previous_execution` (`Custom GetPreviousExecution`): the lock and the escrow state.
- `inputs.resolution_host_amount` (`ExecutorProvided`): only read while a stay or a deposit claim
  is disputed, and bounded by the script (`≤ A + D` for a stay, `≤ claim` for a deposit).

## Outputs

`unyt_allocation` (payouts; a name-only allocation when only locking), `locked` (the total, then the
deposit during inspection), `carryover` (`phase`, `guest_checkout`, `host_checkout`, `disputes`,
`claim`, `claim_category`), and `computed_values` (`outcome`, `phase`, `paid_host`, `paid_guest`,
`paid_fee`, `locked`, `terms_version: "2"`, `executed_at`).

Phases: `new → locked → (inspection → (deposit_claimed → (deposit_disputed)) | disputed) → closed`.
Outcomes: `locked`, `expired`, `cancelled_before_confirmation`, `host_cancelled_full_refund`,
`guest_cancelled_full_refund`, `guest_cancelled_late`, `accommodation_settled`, `settled` (no
deposit), `disputed`, `dispute_resolved`, `deposit_released`, `deposit_claimed`,
`deposit_claim_settled`, `deposit_disputed`, `deposit_dispute_resolved`, `held`,
`late_payment_returned`.

## Trust assumptions

- **One executor.** `AuthorizedExecutor` is required (the agreement locks funds). Pinned Unyt has no
  failover executor ([docs/UNYT_RECOVERY_CAPABILITIES.md](../../../docs/UNYT_RECOVERY_CAPABILITIES.md)).
- **Executor-attested time.** Every deadline compares against `executed_timestamp`, which the
  executor attests. So "the deposit goes back after 24 h", "an unanswered claim settles after 72 h"
  and "a payment after `lock_deadline` is returned" hold for an honest executor that runs on time.
  A participant cannot force a timed transition. Unyt only bounds `executed_timestamp` to
  `[action time − 120 s, action time]`, and the action time to "not before the executor's previous
  action". An executor's claimed time is therefore not independently checked.
- **Executor awards.** `resolution_host_amount` is executor-chosen inside the script's bounds.
- **No host veto on the deposit.** Host inactivity never keeps the deposit: once the inspection
  window ends with no claim, any executor run returns it.

## Tests

`unyt/harness/escrow_v2` runs this file (and the v1 template, for regression) through the real
Unyt Rhai engine (`rave_engine` 0.13.0) natively, with conservation checked on every run in all
three units, and against the shared payout vectors generated from `unyt/lib/agreementsV2.ts`.
