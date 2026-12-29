# holohomes_booking_escrow

One Smart Agreement per HoloHomes booking. It holds the guest's payment (accommodation, security deposit and
service fee) in a Unyt lock. It then pays out according to the booking's fixed terms when the guest or host signals
checkout, cancellation or a dispute. The "logical agreements" HoloHomes_Booking_v1, Settlement_v1, Refund_v1 and
Dispute_v1 are execution paths of this one stateful agreement. One agreement means one lock, so there is never any
need to move a lock between agreements.

Built for the HoloHomes Test network (HHT test credits, no real monetary value). The network has one HHT unit per
fiat currency (HHT-GBP, HHT-EUR, HHT-USD); each booking's escrow runs in exactly one of them, `terms.unit`, and
refuses a payment parked in any other unit. See
[docs/UNYT_INTEGRATION.md](../../../docs/UNYT_INTEGRATION.md) for the overall design.

## Roles

| `ct_role_id` | Link type | Who | What |
|---|---|---|---|
| `guest_spender` | `ParkedSpendCredit` | the booking's guest only (`Authorized`) | parks the booking total in the booking's unit |
| `guest_signal` | `ParkedData` (consumed) | the booking's guest only | `{ guest_instruction: { kind, booking_ref, reason? } }` |
| `host_signal` | `ParkedData` (consumed) | the booking's host only | `{ host_instruction: { kind, booking_ref, reason? } }` |

`kind` is `checkout`, `cancel` or `dispute`. A data payload carries its input name as the key, because Unyt
resolves a `ProvidedBy` data input from the payload key of that name.

## Inputs

- `consumed_inputs.guest_spender_allocations`: every parked spend, `{ amount, source }`. This name is the one Unyt
  derives for a spend role. `aggregate_execution` is on, so all parked spends are summed.
- `consumed_inputs.guest_instruction`, `consumed_inputs.host_instruction`: parked signals. A signal with another
  `booking_ref` is ignored.
- `inputs.terms` (`Fixed`): `booking_ref`, `terms_hash`, `host`, `guest`, `fee_receiver`, `accommodation`, `deposit`,
  `service_fee`, `total`, `late_cancel_host_amount`, `unit` (the index of the booking's HHT unit, e.g. `"1"`), and
  three deadlines. The deadlines are `payment_deadline`,
  `cancel_deadline` and `host_settle_after`, as `YYYY-MM-DDTHH:MM:SS` UTC. The last input is `policy`.
- `inputs.previous_execution` (`Custom GetPreviousExecution`): carries the lock and the escrow state (`carryover`).
- `inputs.resolution_host_amount` (`ExecutorProvided`): used only to resolve a dispute.

## Outputs

`unyt_allocation` (payouts, plus a name-only allocation when only locking), `locked` (the booking total while the
escrow is open), `carryover` (escrow state), and `computed_values` with these fields:
- `booking_ref`, `terms_hash`, `outcome`, `phase`
- `paid_host`, `paid_guest`, `paid_fee`, `locked`, `executed_at`

## Behaviour

| Phase | On | Result (`outcome`) |
|---|---|---|
| new | payment ≥ total | lock `total`, return any excess (`locked`) |
| new | payment < total | refused; nothing moves (top up, or cancel) |
| new | cancel, or run after `payment_deadline` | everything parked back to the guest (`cancelled_before_confirmation` / `expired`) |
| locked | guest checkout, or host checkout after `host_settle_after` | host `accommodation`, guest `deposit`, fee receiver `service_fee` (`settled`) |
| locked | host cancel | full refund (`host_cancelled_full_refund`) |
| locked | guest cancel ≤ `cancel_deadline` | full refund (`guest_cancelled_full_refund`) |
| locked | guest cancel later | host `late_cancel_host_amount`, fee, rest to guest (`guest_cancelled_late`) |
| locked | dispute | lock kept (`disputed`) |
| disputed | executor gives `resolution_host_amount` ∈ [0, accommodation + deposit] | host award, fee, rest to guest (`dispute_resolved`) |
| locked / disputed | a further payment or signal | extra payment returned, lock kept (`held`) |
| closed | a late payment | returned (`late_payment_returned`) |

A run with nothing to do throws, so it records nothing.

## Trust assumptions

- **Executor** (`AuthorizedExecutor`, required by Unyt for `locked`): the HoloHomes test executor.
  - It decides *when* the agreement runs.
  - In a dispute, it chooses the award. That award is the only `ExecutorProvided` value, and the script bounds it.
  - It cannot change who is paid or the amounts. Those come from the `Fixed` terms and the signals the guest and host
    signed.
  - If it stops running, funds stay locked until it, or a replacement holding the same key, runs again. Replacing
    the executor is not implemented.
- **Terms**: the guest writes the `Fixed` terms into the agreement when creating it. HoloHomes clients check them
  against the host-signed `PaymentTerms` entry before paying, and the executor checks them before running. Unyt
  itself cannot see HoloHomes data.
- **Time**: deadlines are compared with `executed_timestamp`, which Unyt bounds to the executor's action time.

## Example agreement

`agreements/example_agreement_rules_booking.json` is the example cottage booking:
- 3 nights at 50 HHT-GBP = 150 HHT-GBP accommodation (unit `"0"`);
- 50 HHT-GBP deposit and 5 HHT-GBP service fee, 205 HHT-GBP in total;
- policy `flexible_v1`.

It is documentation only. Live agreements are created per booking by the guest's client
(`buildEscrowAgreement` in `unyt/lib/escrow.ts`).
