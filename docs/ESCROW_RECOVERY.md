# Escrow recovery, executor resilience and fund safety

This document covers what happens to a HoloHomes booking's money when the escrow executor crashes, stalls, loses its
connection or disappears, and what each party can do about it.

> **Test network only.** HHT has no monetary value. The escrow is run by a **trusted test executor**. This document
> does not describe a trustless system. The executor is still a single point of failure for locked money, because the
> pinned Unyt runtime gives no way around it ([capability matrix](UNYT_RECOVERY_CAPABILITIES.md)).

## Summary

| Layer | Asked for | Delivered | Why |
|---|---|---|---|
| **A. Automatic reconciliation** | Always | **Implemented** | Needs only existing records |
| **B. Redundant execution** (secondary executor) | Where the runtime supports it | **Not implemented: unsupported** | One `AuthorizedExecutor` per agreement. Locks require it. Updates create a new agreement hash (matrix 1, 6, 7). |
| **C. Participant recovery** (timeouts) | Where the agreement can enforce it | **Not implemented: unsupported** | Only the authorised executor can run the agreement or unpark a payment. The script's only clock is the executor's (matrix 2, 4, 5, 10). |
| Independent verification | — | **Implemented** | Anyone can read and check every RAVE (matrix 13) |
| Receipt recovery | — | **Implemented** | Receivers collect their own payouts (matrix 12) |
| Accurate recovery status | — | **Implemented** | A derived status that never claims an outcome it cannot verify |

No secondary executor, shared key, heartbeat-triggered release or "universal refund after a deadline" was built. Each
would look like recovery without being enforced by anything, and some would break existing entitlements.

## Who enforces what

| Guarantee | Enforced by |
|---|---|
| Only the named executor can lock, settle, refund or return money | **Unyt DNA** (`AuthorizedExecutor`, parked-link executor binding) |
| A payment or signal is consumed at most once; a lock is spent only by the next run | **Unyt DNA** (consumed-input, spend-link and lock-source rules) |
| Who is paid, how much, in which unit; the cancellation policy; dispute bounds | **Agreement logic** (the Rhai script and its `Fixed` terms) |
| The terms equal the host-signed `PaymentTerms` | **Clients and the executor**, which verify before paying or running |
| Who may record which booking event; terms and events are immutable | **HoloHomes integrity** |
| HoloHomes events ≡ Unyt RAVEs, after any crash | **Trusted executor**, through reconciliation (Layer A) |
| *When* anything runs; the dispute award | **Trusted executor** |
| Locked funds are released if the executor never returns | **Nothing. Technically unavailable today.** |

## Recovery after an interruption

### Executor pass

Code: `runExecutorPass` in `unyt/lib/escrow.ts`.

The executor stores no state of its own. Every pass, including the first one after a start or restart, re-derives
all outstanding work from authoritative records. For each booking that names it:

1. **Discover.**
   - It reads the booking from HoloHomes (`get_escrow_work`).
   - If the booking has no `PaymentAuthorised` event, it looks on Unyt for an agreement titled `HoloHomes booking <ref>`
     with a payment parked to this executor (`get_requests_to_execute_agreements`). This finds a guest whose client
     stopped between paying and recording.
2. **Verify the agreement** against the host-signed terms: template, executor, roles and every input rule. If it does
   not match, it records `ExecutionFailed` once and runs nothing.
3. **Reconcile first.** It reads every RAVE of the agreement from Unyt and verifies each one:
   - its outcome against the terms;
   - its allocations against its reported amounts;
   - its author against the terms' executor;
   - its unit.

   It then records an `EscrowExecuted` event for each verified RAVE that HoloHomes lacks. Work that already ran is
   seen *before* anything is retried.
4. **Run only if something can be due.** It skips the run if the escrow is closed and no input is parked to it
   (`get_parked_links_by_ea`). Otherwise it runs the agreement, and the script decides what, if anything, is due.
   A run with nothing to do is refused by the script and records nothing.
5. **Reconcile again** to record the new RAVE. It also records one that a concurrent run made.

Reconciliation records outcomes and nothing else. It never moves money, so balances do not change (TEST 5).

### Conditions and the safe action for each

| Condition | How it is detected | Safe action | Who |
|---|---|---|---|
| Agreement created, payment not parked | Guest's own agreements (`get_all_my_smart_agreements`), no parked spend | Retry `authorisePayment`: it reuses the agreement | guest |
| Payment parked, `PaymentAuthorised` missing | Guest: own parked spends on the agreement (`get_parked_spend`). Executor: parked work on Unyt. | Guest: `resumeAuthorisation` records the existing spend; it **never parks again**. Executor: locks it under the script. | guest, executor |
| Payment authorised, not locked | `AuthorisationPending` and the spend still `Parked` | Executor run; the script locks it, or returns it after the deadline | executor |
| Locked, event missing | A `locked` RAVE with no `EscrowExecuted` | Record from the RAVE; **no re-run** (TEST 2) | executor |
| Cancellation requested, not executed | Lifecycle `CancellationPending` | Executor run under the policy; the cancelling party may re-send | executor, canceller |
| Checkout requested, settlement incomplete | `SettlementPending` | Executor run (TEST 3) | executor |
| Settlement or refund executed, event missing | RAVE not recorded | Record from the RAVE (TEST 5) | executor |
| Payout executed, receipt missing | `get_incoming_raves` for the receiver | The receiver's client collects it (TEST 6) | receiver |
| Dispute opened, awaiting award | `Disputed` | Waits for the executor's award. Nothing else releases it (TEST 10). | executor |
| Dispute resolved, not recorded | `dispute_resolved` RAVE not recorded | Record from the RAVE | executor |
| Expired unpaid booking | Deadline passed, `Unpaid` | Nothing to do: the dates release by themselves | — |
| Payment parked after the deadline | `AuthorisationPending` after the deadline | Executor run returns it in full | executor |
| Earlier execution failure | `ExecutionFailed` after the last outcome | Shown. The guest may top up; the script decides. | guest, executor |
| Interrupted recovery attempt | Any of the above, mid-way | The next pass starts again from the records | executor |
| RAVE or agreement does not match terms | Verification problems | **Stop.** Record once, run nothing, show `ManualInterventionRequired`. | a person |

### Idempotency

- **Unyt.** A parked payment or signal is consumed by at most one RAVE. A lock is spent only by the RAVE that
  immediately follows it. Concurrent runs by one key serialise on its source chain, and the losers fail with "head
  moved" (matrix 9; TESTs 7 and 8).
- **HoloHomes.**
  - `record_booking_event` returns the existing event for an `EscrowExecuted` with the same RAVE, or a
    `PaymentAuthorised` with the same agreement.
  - `record_escrow_cancellation` is idempotent.
- **Guest payment.**
  - `authorisePayment` reuses the guest's existing agreement.
  - In the `Unpaid` state it records an already-parked spend instead of parking a second one.
  - After `PaymentFailed`, parking again is deliberate: it is a top-up.
- **Receipts.** `completeReceipts` skips payouts already collected.

### Retries

Code: `unyt/lib/retry.ts`.

Errors fall into four classes:

| Class | Examples | Handling |
|---|---|---|
| `idle` | "nothing to execute", "no payment has been parked" | Not an error |
| `script_refusal` | "escrow: parked payment … does not cover the total" | Recorded once as `ExecutionFailed`; not retried as a transport error |
| `terminal` | Terms mismatch, wrong author | Stop and show it; never retried automatically |
| `retryable` | Socket closed, timeout, DHT not ready, chain head moved, anything unknown | Retried with bounds |

- **Retry bounds.** Each booking has its own exponential backoff with jitter: 2 s base, 5 min cap, half of each delay
  randomised. After 8 attempts the booking is reported as needing attention, and each later pass still re-derives
  it.
- **Whole-pass failures.** A connection loss is retried with backoff and an optional reconnect (`executorLoop`).
- **Restarts.** The schedule is only a schedule. Losing it on a restart loses nothing.
- **Participant records that wait on the network.** A guest or host record whose validation needs a record their
  conductor cannot fetch as validated yet fails with `DepMissingFromDht` ("may be retried"). This happens, for
  example, when the guest pays seconds after the host's conductor comes back online (multi-conductor suite `14`,
  INT 2). `retryTransientCommit` (`unyt/lib/escrow.ts`) retries exactly that error for up to 60 s. It wraps
  `PaymentAuthorised` in `authorisePayment` and `resumeAuthorisation`, and the HoloHomes mirrors of checkout, cancel
  and dispute signals. If the payment record still fails, the spend is already parked: `authorisePayment` throws
  `PaymentNotRecordedError`, which tells the guest that the money is in escrow, not to pay again, and that "Resume
  payment" records it. The executor locks the parked payment in any case.
  The same error can meet any HoloHomes write that refers to another participant's record, such as a host accepting
  a request seconds after it arrived. The UI's HoloHomes calls (`ui/src/api.ts`) and `acceptWithEscrow` retry it
  for up to 30 s. Such a call wrote nothing, and neither coordinator acts before its commit (signals come from
  `post_commit`), so a retry cannot duplicate anything.

## The recovery status

Code: `assessRecovery` in `unyt/lib/recovery.ts`.

The recovery status is derived for each booking from:
- the coordinator's lifecycle;
- the verified Unyt record;
- the viewer's pending receipts.

It is never stored. It is separate from booking status, payment status and dispute status, and it adds no new state
machine.

| Status | Meaning |
|---|---|
| `Healthy` | Nothing in flight, or money locked during an ongoing stay |
| `AwaitingExecution` | A signed instruction is waiting for the executor, within the normal 2-minute delay |
| `Synchronising` | Unyt shows a verified execution that HoloHomes has not recorded yet. The money outcome is already known. |
| `ReceiptPending` | A payout to this viewer exists on Unyt; only their own client can collect it |
| `ExecutorUnavailable` | The executor step has been awaited longer than the delay. **An observation, not proof of permanent failure.** |
| `ManualInterventionRequired` | The records do not match the terms, or the escrow does not balance. The status is not trusted. |
| `Reconciled` | The escrow is closed, every execution is recorded and verified, and nothing is waiting to be collected |

The prompt's other names map as follows:
- `RetryScheduled` and `RecoveryInProgress` are executor diagnostics (`ExecutorResult.action`: `retry_scheduled`,
  `recorded`, `executed`).
- `RecoveryEligible` is never produced, because no participant recovery exists.
- `RecoveryUnsupported` is shown on every booking as `profile.participant_recovery = false`, with
  `method: original_executor_only`.

Each assessment carries:
- `outstanding`;
- `last_verified_execution`;
- `financial_outcome_verified`;
- `verified_outcome`, which may be ahead of HoloHomes;
- `accounting`, explained below;
- `receipt_pending`;
- `actions`;
- `earliest_participant_recovery`, which is always `null`;
- `profile` (method and limitations).

Participant actions are limited to things that move no money and that the participant is authorised to do:
`check_status`, `complete_receipt`, `resume_authorisation`, `resend_cancellation`, `view_payment_history` and
`view_recovery_details`. The unit tests and TESTs 10 and 11 assert that nothing else is offered.

## Financial invariants

Code: `accountEscrow`.

For each booking, from its verified RAVEs:

```
paid_in (Σ guest spends the RAVEs consumed)
  = to_host + to_guest + to_fee (Σ allocations, each counted once)
  + still_locked (the latest RAVE's lock)
```

- `to_guest` is split into `deposit_returned` and `refunded`.
- Agreement-level accounting is kept separate from ledgers. A payout counts in a ledger only after its receiver
  collects it. TEST 16 checks the fee receiver's `ledger + uncollected = fees paid`.
- Unyt's own conservation rule checks this for each run. This invariant checks it across the whole booking, from what
  any participant can read.
- Amounts are integer micro-units (`bigint`), never floats. Units: HHT-GBP `0`, HHT-EUR `1`, HHT-USD `2`. A RAVE
  paying in any other unit is flagged (TEST 13).

## Failure scenarios

```mermaid
sequenceDiagram
    participant G as Guest client
    participant U as Unyt (agreement)
    participant E as Executor
    participant H as HoloHomes
    Note over E: offline
    G->>U: park 205 (signed)
    G->>H: PaymentAuthorised
    Note over G: status AwaitingPayment / AuthorisationPending<br/>recovery AwaitingExecution → ExecutorUnavailable after 2 min
    Note over E: restarts (no state)
    E->>H: get_escrow_work
    E->>U: get_raves_for_smart_agreement (reconcile first: none)
    E->>U: execute_rave → RAVE(locked 205)
    E->>U: re-read RAVEs, verify
    E->>H: EscrowExecuted(locked)
    G->>U: verifiedHistory → locked ✓, balanced
```

```mermaid
sequenceDiagram
    participant E as Executor
    participant U as Unyt
    participant H as HoloHomes
    participant R as Receiver client
    E->>U: execute_rave → RAVE(settled)
    Note over E: crashes before recording
    Note over R: sees RAVE on Unyt: recovery Synchronising,<br/>verified outcome "settled"
    E->>U: (restart) reconcile first: RAVE found, verified
    E->>H: EscrowExecuted(settled)   (no second run)
    R->>U: get_incoming_raves → create_receipt_from_rave (once)
```

```mermaid
sequenceDiagram
    participant G as Guest client
    participant U as Unyt
    participant E as Executor
    participant H as HoloHomes
    G->>U: create agreement, park 205
    Note over G: client stops before PaymentAuthorised
    E->>U: get_requests_to_execute_agreements → agreement "HoloHomes booking <ref>"
    E->>U: verify, execute → locked
    E->>H: EscrowExecuted(locked)  (state FundsLocked, agreement unknown to HoloHomes)
    G->>U: (fresh client) findOrphanPayment → own agreement + spend
    G->>H: PaymentAuthorised (backfill: names the agreement only)
```

**Permanent executor loss (TEST 11).**
- The booking stays `SettlementPending`.
- The recovery status becomes `ExecutorUnavailable`, with "This agreement requires its original executor to complete
  settlement".
- No settlement is shown, ledgers do not move, and guest and secondary-agent attempts to run the agreement are refused.
- The money stays locked. Nothing in the current runtime can release it.

## Versioning and compatibility

- **No new template version.** No verified capability needs one (matrix 1–8). `holohomes_booking_escrow` is profile
  `v1`, `original_executor_only`, and every agreement, old and new, keeps its exact meaning. The profile can be found
  through `recoveryProfileFor`. TEST 12 checks that a new agreement has exactly the original executor rule and inputs.
- **The DNA hash is unchanged.** Only the rentals **coordinator** changed. Integrity zomes, entry types and
  serialisation are untouched, and existing devnet data and signed `PaymentTerms` stay valid.
- **Coordinator change.**
  - `record_booking_event` now accepts a late `PaymentAuthorised` when no agreement is known yet.
  - `derive_state` uses that event only to name the agreement. It never changes a money state; only executor events
    do (Rust tests `late_payment_authorisation_only_names_the_agreement` and
    `a_second_authorisation_never_replaces_the_agreement`).
- **Client-side checks.** `verifyExecution` callers now also check a RAVE's author (`escrowHistory`), and
  `verifiedHistory` also checks receivers and the consumed inputs. These checks are stricter than before; nothing
  that was refused before is now accepted.

## User experience

Guest Trips and the host dashboard both render `EscrowPanel`, which now:
- shows a recovery notice when the status calls for one:
  - "Your payment is locked. Settlement is waiting for the escrow service to reconnect."
  - "Your refund has been executed. … is waiting for your account to receive it."
  - "The escrow service is temporarily unavailable. We will check again automatically."
  - "This agreement requires its original executor…";
- offers only the actions that are genuinely available: **Check payment status**, **Complete receipt**, **Resume my
  payment**;
- asks for confirmation, in words, before Pay, Check out and Open dispute, and guards against double submission;
- adds **Payment recovery details** under *More options*: what is outstanding, the last verified execution, the
  accounting, and the recovery limitation.

Notifications:
- one toast for each executor-delay episode (`executorDelayMessage`);
- refund and settlement wording still appears only after a recorded outcome.

The DEV panel shows a read-only recovery report and a **Run reconciliation once** button. It is mounted only in
dev builds with `?devnet=`.

## Testing

```bash
nix develop                        # holochain 0.7.1 on PATH (or set HOLOCHAIN_BIN to a 0.7.1 binary)
export HC_TMP=/a/roomy/disk          # ~0.5 GB per conductor
npm run build:happ
cargo test -p rentals --lib          # derive_state backfill, lifecycle (pure)
npm run test -w unyt                 # recovery unit tests (fixtures only)
npm run test -w ui                   # notification and status wording
npm run test:recovery -w unyt        # TESTs 1–16 on real Unyt (~5 min)
npm run probe -w unyt                # re-check the capability matrix against the pinned Unyt
```

| Test | Where | Outage kind |
|---|---|---|
| 1 Executor offline before lock | `09` | agent offline (apps disabled) |
| 2 Interrupted after lock | `09` | raw RAVE, no event (crash) |
| 3 Offline during checkout | `09` | agent offline |
| 4 Offline during cancellation | `09` | agent offline |
| 5 Interrupted settlement recording | `09` | raw RAVE, no event; ledgers compared |
| 6 Missing receipt | `09` | receiver offline |
| 7 Duplicate recovery requests | `09` | 5 parallel + 3 sequential passes |
| 8 Concurrent execution | `09` | executor racing itself and a secondary agent |
| 9 Recovery before a deadline | `09` | guest, host and secondary refused by Unyt |
| 10 Active dispute | `09` | checkout and cancel cannot bypass it |
| 11 Permanent executor loss | `09` | executor disabled past the 2-min delay, on real time |
| 12 Legacy agreement | `09`, and live files `01`–`08` unchanged | — |
| 13 Multiple currencies | `09` (GBP, EUR, USD) | agent offline |
| 14 Guest and host restart, orphaned payment | `09` | apps cycled, clients rebuilt, conductor restart |
| 15 Conductor restart | `09` | **the conductor process is killed and restarted on its persisted data** |
| Independent conductors | `14` (INT 1–10) | guest, host and executor each on their own conductor: stopped, crashed, frozen and restarted; see [MULTI_CONDUCTOR_TESTING.md](MULTI_CONDUCTOR_TESTING.md) |
| 16 Conservation of value | `09`, and in every financial test | — |

Timing is real: no clock overrides were added, in tests or in production code.

**Memory.** The conductor's RSS on Holochain 0.7.1 grows by roughly 1 GB per test as participants are added, and
disabling their apps does not release it. Without a bound, the full file reached 13 GB and was killed by the kernel's
OOM killer. Two things keep `09` bounded:
- each test's participants are retired (`stack.retire`) when the test ends;
- after a test, if the conductor's RSS exceeds `HH_TEST_MAX_CONDUCTOR_MB` (default 3000), it is restarted on its
  persisted data.

The peak is about 3.6 GB. On a shared machine, run the suite in a capped scope, so that a runaway conductor kills
only the test:

```bash
systemd-run --user --scope -p MemoryMax=8G -p MemorySwapMax=0 \
  --setenv=HOLOCHAIN_BIN --setenv=HC_TMP --setenv=TMPDIR -- npm run test:recovery -w unyt
```

## Production blockers

1. **Single trusted executor key.** If it is lost, locked money is lost. This needs an upstream Unyt capability; see
   [the matrix](UNYT_RECOVERY_CAPABILITIES.md#what-unyt-would-need-for-independent-recovery).
2. **No participant timeout.** The agreement has no trusted clock.
3. **Executor key management.** HSM or managed lair, rotation and monitoring are out of scope here.
4. **Terms ↔ agreement binding** is checked by clients and the executor, not by validation (unchanged).
5. **Escrow UI is wired to the devnet only** (unchanged).
6. **HoloFuel price is a demo stand-in** (unchanged).
