# Executor runbook (HoloHomes Test network)

This runbook explains how to run, stop, restart and check the HoloHomes escrow executor, and how to reproduce failures
locally.

> **Local test network only.** The executor is the trusted test service `holohomes-ops`. These commands read
> `unyt/.devnet/devnet.json`, which holds the local agents' **test signing keys**. That file is gitignored: never
> commit it or share it.

## What the executor is

- It is an ordinary agent, `holohomes-ops`, named in every escrow agreement as its one `AuthorizedExecutor`.
- It holds no database and no state that matters. Its first pass after any start re-derives all work from Unyt and
  HoloHomes ([ESCROW_RECOVERY.md](ESCROW_RECOVERY.md#recovery-after-an-interruption)).
- **Its key cannot be replaced or shared.** Only this key can release the money in its locks
  ([matrix](UNYT_RECOVERY_CAPABILITIES.md) rows 1, 6, 7 and 8). Never copy it to a second machine to "fail over":
  - two conductors with one key fork its chain;
  - a fork is not a backup.

## Prerequisites

```bash
nix develop          # holochain 0.7.1 on PATH; outside Nix, set HOLOCHAIN_BIN to a 0.7.1 binary
npm ci && npm run fetch -w unyt && npm run build:happ
```

## Lifecycle

| Goal | Command |
|---|---|
| Network with the executor running inside it | `npm run devnet -w unyt` |
| Network **without** an executor | `npm run devnet -w unyt -- --no-executor` |
| Start the executor as its own process | `npm run executor -w unyt` |
| Stop it | `Ctrl-C` on that process |
| Restart it | Run `npm run executor -w unyt` again. Its first pass logs `startup recovery pass: {…counts…}`. |
| Run one reconciliation pass and print the report | `npm run executor:once -w unyt` |
| See outstanding work and verified outcomes (read-only) | `npm run recovery:status -w unyt` |
| See the same from the guest's side | `npm run recovery:status -w unyt -- --agent guest` |
| Resolve a dispute once | `npm run executor -w unyt -- --resolve <booking-hash> <host-amount>` |

What the loop does:
- It runs every 3 s.
- Each booking has bounded retries with exponential backoff and jitter.
- If the conductor connection drops, it backs off and reconnects. Lines starting with `ATTENTION` need a person:
  - retries are exhausted, or
  - a RAVE or agreement does not match its terms.

How to read `recovery:status`:

```
uhCkkX…  SettlementPending/SettlementPending  recovery=Healthy
  outstanding: settlement_pending   verified outcome on Unyt: locked (verified)
  accounting (HHT-GBP): in 205 = host 0 + guest 0 + fee 0 + locked 205  balanced
  recovery method: original_executor_only; participant recovery: not supported by the Unyt runtime
```

- `verified outcome on Unyt` comes from the RAVEs, not from HoloHomes events.
- `Unyt executions not yet on HoloHomes` lists RAVEs that the next executor pass will record.
- `UNBALANCED` or `PROBLEMS` means stop and investigate. The executor will not record a mismatching RAVE.

## Demonstrations

All of these run on the local devnet. Open the UI with `npm run dev -w ui` and use three tabs: `?devnet=guest`,
`?devnet=host` and `?devnet=holohomes-ops`.

**Executor outage before payment lock**
1. Start the network with `npm run devnet -w unyt -- --no-executor`.
2. Host: Hosting → Requests → *Accept with HHT escrow*. Guest: Trips → *Pay*, then *Confirm*.
3. The guest sees "Payment sent: locking it now". After 2 minutes this becomes "The escrow service is temporarily
   unavailable…", and a notification appears once.
4. Run `npm run recovery:status -w unyt`. It shows `outstanding: lock_pending`.
5. Run `npm run executor -w unyt`. The startup pass locks the payment exactly once, and the booking shows *Confirmed*.

**Delayed settlement**
1. With the executor running, the guest checks out. Stop the executor (`Ctrl-C`) *before* it runs, or check out while
   it is stopped.
2. The booking shows *Settlement pending*, and nothing is paid.
3. Restart the executor. It settles once, and each party's client collects its payout.

**Receipt recovery**
1. Settle a booking while the host tab is closed.
2. Run `npm run recovery:status -w unyt -- --agent host`. It shows `outstanding: receipt_pending`.
3. Open the host tab. The escrow panel collects the payout. You can also press *Complete receipt*. It is credited once.

**Crash between Unyt and HoloHomes**
1. Run `npm run executor:once -w unyt` repeatedly. After the first pass, runs report `skipped_closed` or `idle` and
   never `executed` twice.
2. The live test `TEST 2` / `TEST 5` produces this exact crash: a RAVE with no HoloHomes event. The next pass reports
   `recorded`, not `executed`.

**Permanent loss (what users see)**
1. Leave the executor stopped with a payment locked and a checkout sent.
2. The guest sees "This agreement requires its original executor to complete settlement".
3. *Payment recovery details* says nobody else can release the money.

## Troubleshooting

| Symptom | Meaning | Action |
|---|---|---|
| `pass failed (retryable …)` repeating | Conductor unreachable | Check the devnet process. The executor reconnects by itself. |
| `ATTENTION … verification_failed` | The agreement or a RAVE does not match the host-signed terms | Do not run it. Investigate. `ExecutionFailed` was recorded once. |
| `refused … escrow: parked payment … does not cover` | Under-payment | Shown to the guest as *Payment failed*. A top-up locks it. |
| `discovered_orphan_payment` | A guest paid but never recorded it | The executor locks the payment, and the guest's client backfills the record |
| A booking stuck in `Disputed` | Waiting for an award | `--resolve <booking> <host-amount>`. The script bounds the award to 0..accommodation+deposit. |

## Testing

```bash
HC_TMP=/roomy/disk npm run test:recovery -w unyt   # TESTs 1–16
HC_TMP=/roomy/disk npm run test:live -w unyt       # every live file (01–09)
npm run probe -w unyt                              # capability probe against the pinned Unyt
```
