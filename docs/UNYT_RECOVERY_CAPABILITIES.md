# What the pinned Unyt runtime allows for escrow recovery

This is the evidence base for [ESCROW_RECOVERY.md](ESCROW_RECOVERY.md). It answers one question per row: what can
be recovered, and by whom, if the HoloHomes escrow executor stops?

## What was examined

| Component | Version | How it was examined |
|---|---|---|
| Unyt hApp / DNA | `unyt-sandbox v1.0.0-dev.1` (`unyt/vendor/VERSION`): `unyt.happ` sha256 `e8a28319…`, `alliance.dna` sha256 `5ef488a8…`, built with hdk 0.7.1 / hdi 0.8.1 | Unpacked with `hc dna unpack`, then validation and extern strings read from the **pinned** `transactor_integrity.wasm` and `transactor.wasm`. Each rule was then run live by the probe described below. |
| DNA and `rave_engine` source | `unytco/unyt-app` checkout at `v1.0.3-2-g01880b0`, a later release than the pinned one, in `~/unyt-tools/unyt-app` | Used to read the logic behind each validation message. **Every message quoted below also appears verbatim in the pinned wasm.** Where the logic may have changed between releases, the live probe is the evidence. |
| Smart Agreement library | `smart_agreement_library @ b1b5b60` (`unyt/vendor`) | `docs/smart_agreement_rules.md` |
| Holochain | 0.7.1 (`holochain-0.7.1/src/core/sys_validate.rs`) | Rules for action timestamps |
| Live probe | `npm run probe -w unyt` (`unyt/devnet/capability-probe.ts`) | Runs each question against the pinned hApp on a private conductor. Its output is summarised under each row. |
| Live tests | `unyt/test/live/09-recovery.test.ts` (TESTs 1–16) | Regression evidence for the behaviour this matrix relies on |

Legend:
- **Supported**: works, and the runtime enforces it.
- **Partial**: works with a stated limit.
- **Unsupported**: the runtime refuses it, or has no way to do it.
- **Unverified**: not settled by evidence.

## Matrix

### 1. Can a Smart Agreement have multiple authorised executors?

**Unsupported.**

- **Evidence:**
  - `ExecutorRules` is `enum { AuthorizedExecutor(AgentPubKeyB64), Any }`: exactly one key (`rave_engine/src/types/entries/smart_agreement/rules.rs`).
  - Library docs: "`{ "AuthorizedExecutor": "executor_pubkey" }` — one named agent may execute".
  - Probe Q1: an agreement whose `AuthorizedExecutor` is a list of two keys is refused at deserialisation (`__create_smart_agreement_extern … Deserialize`).
  - `Any` is not an alternative for an escrow. The pinned wasm contains "An agreement that emits \`locked\` must use AuthorizedExecutor", and the library docs say "The DNA rejects a lock under `Any`".
- **API:** `create_smart_agreement` (`executor_rules`)
- **Consequence:** a lock has exactly one possible releasing agent, fixed when the agreement is created. A secondary executor cannot be named in the agreement.
- **Assumptions:** none.

### 2. Can the guest independently execute a restricted recovery operation after a deadline?

**Unsupported.**

- **Evidence:**
  - Pinned wasm: "RAVE executor does not match authorized executor". `validate_create_rave` checks the RAVE's author against `AuthorizedExecutor` before running the script (`dnas/alliance/zomes/integrity/transactor/src/entries/rave/create.rs`).
  - Probe Q2 and TEST 9: guest, host and a separate agent all running `execute_rave` are refused. In practice the refusal comes earlier, in the coordinator: it gathers only the inputs parked **to the caller** (`get_parked_links_to_me`), so the script sees "escrow: no payment has been parked yet".
- **API:** `execute_rave`
- **Consequence:**
  - No participant-initiated release exists, at any time.
  - The coordinator refusal is not the enforcement. A modified client could get past it, but would then fail the integrity rule above, which every validating peer applies.
- **Assumptions:** the integrity rule was not run directly with a hand-built RAVE, because no extern lets a non-executor build one. Its presence in the pinned wasm and its source logic are the evidence.

### 3. Can execution permissions depend on agreement state?

**Partial.**

- **Evidence:** the script reads its own carried state (`inputs.previous_execution.data.output.carryover`) and refuses by phase: "nothing to execute in phase locked" (probe Q11), and the closed or disputed branches in `execution_code.rhai`.
- **API:** Rhai `throw`, `previous_execution`
- **Consequence:**
  - State can only narrow what the one authorised executor may do.
  - It cannot add an executor. The executor check runs before the script, and the script has no input saying who else could act.
- **Assumptions:** none.

### 4. Can the agreement access a protocol-verified timestamp?

**Partial, and not independent.**

- **Evidence:**
  - The script's only time is the preset `executed_timestamp`. Pinned wasm messages: "RAVE records having run at … later than its action timestamp", "… more than 120s before its action timestamp", and "… earlier than its author's previous action".
  - So it lies in `[action_time − 120 s, action_time]` and is never before the author's previous action.
  - Holochain 0.7.1 sys validation only checks `action.timestamp ≥ prev_action.timestamp` (`check_prev_timestamp`). There is **no upper bound**.
  - Probe Q4: `executed_at` equals the executor's wall clock.
- **API:** `executed_timestamp` (Rhai preset)
- **Consequence:**
  - The time is attested by the executor's own clock.
  - It cannot go backwards on that executor's chain, but it can be set in the future.
- **Assumptions:** none.

### 5. Can the agreement enforce a timeout without trusting a caller-supplied timestamp?

**Unsupported.**

- **Evidence:** follows from 4. Whoever executes supplies the time.
- **Consequence:**
  - A participant timeout would trust the participant's own clock, so this implementation adds none.
  - The existing deadlines (payment, free cancellation, host settle-after) are judged by the executor's runs. That keeps the trust in the same place as before.
- **Assumptions:** none.

### 6. Can a secondary executor execute an existing agreement without changing its terms?

**Unsupported.**

- **Evidence:** see 1 and 2. Probe Q2 and TEST 8: a separate agent's `execute_rave` is refused, and racing the primary produces exactly one RAVE, by the primary.
- **Consequence:** no failover. The devnet has no `holohomes-recovery` executor, and none is simulated with shared keys.
- **Assumptions:** none.

### 7. Can execution authority be transferred?

**Unsupported for existing locks.** An update can name a new executor, but only for a new agreement hash.

- **Evidence:**
  - A SmartAgreement may be updated by its creator (`validate_update_smart_agreement` → `check_entry_edit`, `permissions: Default`). Probe Q7: the guest's update naming a new executor was **accepted**, and it returned a new hash.
  - A RAVE names one exact agreement action hash (`SmartAgreement::must_get(&rave.smart_agreement)`). Parked links and `previous_execution` are keyed on that hash and on the executor.
  - Probe Q7: the new executor is refused on the new hash ("no payment has been parked yet") and on the original one.
- **API:** `update_smart_agreement`
- **Consequence:**
  - Locked funds cannot move to a new executor.
  - HoloHomes verifies the **first** version of the guest's agreement (`findOwnAgreement`) and the agreement hash recorded in `PaymentAuthorised`. A later update changes nothing for the booking.
- **Assumptions:** none.

### 8. Can locked funds be recovered if the original executor disappears for good?

**Unsupported.**

- **Evidence:**
  - Follows from 1, 2, 6 and 7.
  - Chain migration (`CloseChain`/`OpenChain`, notary-signed `AgreementCarryForward`) carries the **same agent's** lock to a new DNA. Spending a migrated lock is documented as not wired ("a carried lock cannot yet be named as an allocation source after a migration").
  - `UnitRecovery` in the global definition is a progenitor-configured recovery of *commitments*, run by one named agent. Nothing ties it to an escrow lock.
- **Consequence:** if the executor key is lost, its locks stay locked. This is the main production blocker.
- **Assumptions:** none.

### 9. Can several actors attempt execution without double spending or duplicate settlement?

**Supported.**

- **Evidence:**
  - Pinned wasm: "RAVE uses a consumed input that is already used in an older rave", "RAVE uses a spend link that is already used in an older rave", "Lock source is not the immediately-preceding RAVE", "Listed source is parked to another executor".
  - Probe Q9: three concurrent `execute_rave` calls by the executor gave one `locked`. The other two were refused with "the source chain head has moved since the bundle began", because one agent's chain commits one bundle at a time.
  - TEST 7: five parallel passes plus three sequential ones gave one settlement, and each RAVE was recorded once on HoloHomes.
- **Consequence:**
  - Retrying is always safe.
  - The executor reconciles first anyway (see ESCROW_RECOVERY), so it never relies on a refusal to avoid work.
- **Assumptions:** two conductors holding the **same** executor key would fork its chain. Holochain warrants forks, but the outcome for money is not tested. This is one reason never to share or duplicate the executor key.

### 10. Can a parked payment that is not yet locked be cancelled or recovered independently?

**Unsupported for the guest. Observable by the guest.**

- **Evidence:**
  - Pinned wasm: "Parked Link can only be deleted by the assigned executor" (`links/parked_link/delete.rs`).
  - `create_reclaim_balance` reclaims a *rejected proposal* only (`entries/reclaim.rs`), not a parked spend.
  - Probe Q10: `get_parked_link_standing` lets the guest see their own spend go from `Parked` to `Unparked` once consumed (TEST 1).
- **API:** `get_parked_link_standing`, `get_parked_spend`
- **Consequence:**
  - A parked payment can only be returned by the executor: by cancelling, or by a run after the payment deadline.
  - The guest can confirm whether it is still parked.
- **Assumptions:** none.

### 11. What does Unyt guarantee about ordering, uniqueness and finality?

**Partial.**

- **Evidence:**
  - **Ordering:** an agreement's runs are ordered by the executor's source chain (`previous_execution` = the highest `action_seq`).
  - **Uniqueness:** see 9. `one_time_run` is not used.
  - **Finality:** none beyond Holochain's eventual consistency. A RAVE is valid once peers validate it, and other agents see it when it has propagated. Payouts count in a receiver's ledger only after that receiver writes a receipt.
- **Consequence:** "not visible yet" is never read as "did not happen". Status lags by seconds, and the UI says "updating" rather than guessing.
- **Assumptions:** none.

### 12. Can a recipient discover and complete a missing settlement receipt on their own?

**Supported.**

- **Evidence:**
  - `get_incoming_raves` lists uncollected payouts to the caller.
  - `create_receipt_from_rave` collects one, and only the receiver can.
  - TEST 6: the host was offline at settlement, then reconnected, found 150 HHT-GBP pending and collected it once. A second attempt collected nothing, and the ledger rose by exactly 150.
- **API:** `get_incoming_raves`, `create_receipt_from_rave`
- **Consequence:** `completeReceipts` in the UI and in `participantReconcile`.
- **Assumptions:** none.

### 13. Can the guest or host verify the financial outcome if the executor never records the HoloHomes event?

**Supported.**

- **Evidence:**
  - `get_raves_for_smart_agreement` is readable by anyone.
  - Each RAVE carries its author, its consumed inputs (`required_inputs`) and its allocations.
  - TEST 2: after an interrupted lock, the guest's client reports `Synchronising` with the verified outcome `locked` before HoloHomes knows.
  - TESTs 1–16 check conservation from these records.
- **API:** `get_raves_for_smart_agreement`
- **Consequence:**
  - `verifiedHistory` and `accountEscrow`.
  - A participant cannot *record* the outcome on HoloHomes: HoloHomes integrity lets only the terms' executor write `EscrowExecuted`. The participant's client can display it, though.
- **Assumptions:** none.

## Extra findings

| Finding | Evidence | Consequence |
|---|---|---|
| The executor can list every input parked to it, across all agreements | `get_requests_to_execute_agreements` and `get_parked_links_by_ea` in the pinned wasm; probe Q10 | The executor finds payments whose guest never recorded `PaymentAuthorised` (TEST 14) |
| A non-executor calling `get_parked_links_by_ea` gets `[]` | probe Q10 | Participants use `get_parked_link_standing` for their own spends instead |
| A guest can update their own agreement | probe Q7 | Harmless: the update is a new hash with no lock or payments. HoloHomes keeps using the first version. |

## What Unyt would need for independent recovery

None of these exists in `v1.0.0-dev.1`. Each would be an upstream change to the Unyt DNA or `rave_engine`.

1. **More than one executor.** For example `ExecutorRules::AnyOf(Vec<AgentPubKey>)` or `Threshold { keys, m }`, with `previous_execution` and the lock source taken from the agreement's own RAVE chain, not from one executor's source chain. A secondary executor could then continue an existing lock.
2. **A trusted time bound.** A `Query` input or preset that validators check against an external time source, such as a notarised timestamp, an M-of-N timestamp, or a bound tied to validators' clocks. Only then can "after deadline D" be enforced against a participant.
3. **Participant-executable branches.** A per-branch executor rule, so that a narrowly defined path (for example "return the guest's own unlocked parked spend after D") can be run by the guest, with conservation and the script still binding the amounts and receivers.
4. **Unparking by the spender** after a deadline the agreement fixes. Today only the assigned executor may delete a parked link.
5. **Spending a migrated lock.** `GetCarryForward` would need to give a migrated lock a source `id`.

Until then, the executor key is a single point of failure for locked money. [ESCROW_RECOVERY.md](ESCROW_RECOVERY.md#production-blockers) lists this as a production blocker.
