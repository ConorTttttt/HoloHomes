# Alpha test checklist

Print this, or copy it into the test notes. One per session. Steps and expected results are in
[PHYSICAL_NETWORK_TEST.md](PHYSICAL_NETWORK_TEST.md).

Date: ____________  Supervisor: ____________  Package sha256: `________________`  Source commit: `__________`

| Machine | Role | Person | OS | Preflight all PASS |
|---|---|---|---|---|
| A | Guest | | | ☐ |
| B | Host | | | ☐ |
| C | Operator and executor | | | ☐ |

## Before the session

- [ ] Every machine: package checked (`sha256sum -c`) and its hApp sha256 equals the one sent separately
- [ ] Every machine: checkout at the release commit; `npm ci` and `npm run fetch -w unyt` done
- [ ] C: TCP 47300 open to A and B only; `--public-url` is C's LAN address
- [ ] Every machine: clock synchronised
- [ ] Each machine uses a **new** data directory (`hh-alpha1-<role>`); nothing copied between machines
- [ ] Everyone has read the safety notes: test credits only, supervised network, trusted executor, public
      messages and listings, no real personal data

## Scenario 1: booking journey

| # | Step | Pass | Time | Notes |
|---|---|---|---|---|
| 1 | Operator starts; `network.json` sent; DNA `uhC0k18eo63w…`; executor running | ☐ | | |
| 2 | Host joins; UI shows host; wallet connected | ☐ | | |
| 3 | Guest joins; UI shows guest; wallet connected | ☐ | | |
| 4 | Host publishes "Alpha test cottage" (GBP 60, cleaning 15, Flexible) | ☐ | | |
| 5 | Guest finds it by map search | ☐ | | |
| 6 | Messages both ways | ☐ | | |
| 7 | Guest requests 1 night (day 1 → day 2) | ☐ | | |
| 8 | Host accepts with HHT escrow | ☐ | | |
| 9 | Guest sees itemised terms: 60 + 15 + 60 deposit + 5 fee = 140 | ☐ | | |
| 10 | Guest pays 140; "Confirmed: your payment is locked" | ☐ | | |
| 11 | Executor: `executed locked` | ☐ | | |
| 12 | Wallets: guest held 140; host pending payout 75 | ☐ | | |
| 13 | Guest stops; host sends a message meanwhile | ☐ | | |
| 14 | Guest restarts: same identity, booking Confirmed, message arrived, wallet unchanged | ☐ | | |
| 15 | Guest checks in and checks out | ☐ | | |
| 16 | Executor: `executed settled` | ☐ | | |
| 17 | Host collects 75 once; a second collect adds nothing | ☐ | | |
| 18 | Guest gets the 60 deposit back; guest net −80; nothing held | ☐ | | |
| — | Conservation: −80 + 75 + 5 = 0; `recovery:status` lists nothing outstanding | ☐ | | |
| 20 | All three restart; same identities; listing, booking, messages and balances unchanged | ☐ | | |
| — | Diagnostic reports from A, B and C collected and read | ☐ | | |
| 19 | **Day 2 or later:** guest leaves a review; the host sees it | ☐ | | |

## Scenario 2a: full refund with the executor stopped

| # | Step | Pass | Time | Notes |
|---|---|---|---|---|
| 1 | 2 nights from day 4 or later; accepted; paid 200; locked | ☐ | | |
| 2 | Operator stops the executor only | ☐ | | |
| 3 | Guest cancels: "Cancellation pending"; refund shown as pending | ☐ | | |
| 4 | No second payment or cancellation offered | ☐ | | |
| 5 | Executor restarted: `executed guest_cancelled_full_refund` | ☐ | | |
| 6 | Guest collects 200 once; ledger back to before step 1 | ☐ | | |
| 7 | Dates free again in the host's calendar | ☐ | | |
| 8 | `recovery:status`: nothing outstanding | ☐ | | |

## Optional

| Step | Pass | Notes |
|---|---|---|
| 2b Late cancellation: host 30, fee 5, guest refunded 105, each collected once | ☐ | |
| 2c Host cancels a paid booking: guest refunded in full | ☐ | |

## Result

- [ ] Every step passed on three separate physical machines
- [ ] No workaround outside the documents was needed

Problems (step, time, machine, report file):

1.
2.
3.

Signed off: ____________
