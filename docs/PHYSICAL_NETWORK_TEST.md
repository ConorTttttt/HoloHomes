# Physical network test (supervised, three machines)

How to run the supervised Alpha 1 test on three separate physical machines, and what to check. The setup commands
for each role are in [ALPHA_OPERATOR_GUIDE.md](ALPHA_OPERATOR_GUIDE.md) and
[ALPHA_TESTER_GUIDE.md](ALPHA_TESTER_GUIDE.md). Tick results off in [ALPHA_TEST_CHECKLIST.md](ALPHA_TEST_CHECKLIST.md).

> **Status: prepared, not yet run on separate machines.** The kit was rehearsed on one machine, with three separate
> nodes, each with its own data directory and identity ([results below](#rehearsal-on-one-machine)). This test passes
> only when it has actually run across three independent machines.

Test credits only (HHT, no monetary value). The executor is trusted and run by the operator.

## Machines

| Machine | Role | Runs | Keeps |
|---|---|---|---|
| **A** | Guest | its own conductor (`net:join --name guest`), the UI in a browser | its own identity and data in `hh-alpha1-guest/` |
| **B** | Host | its own conductor (`net:join --name host`), the UI in a browser | its own identity and data in `hh-alpha1-host/` |
| **C** | Operator and escrow executor | bootstrap and relay server, Unyt network, executor (`net:operator`, `executor`) | the network's and the executor's keys in `hh-alpha1-operator/` |

```
   A: guest                         C: operator + executor                  B: host
   holochain (guest)  ──TCP 47300──▶  kitsune2-bootstrap-srv (bootstrap + relay)  ◀──TCP 47300──  holochain (host)
   browser :5173                      holochain (unyt-admin, holohomes-ops)                       browser :5173
                                      executor process
   (A and B also connect to each other directly when the network allows it, otherwise through C's relay)
```

**Requirements for each machine:**
- Linux x86_64 with Nix (the tested platform);
- 8 GB RAM;
- 20 GB free disk for the first setup;
- automatic time synchronisation;
- a current browser on A and B.

**Network:** C needs a fixed address that A and B can reach on TCP 47300. A and B need no inbound ports.

**Setup:** internet access during setup only (Nix, npm and the Unyt release on GitHub), about 30–60 minutes per
machine the first time, mostly downloads. Do it the day before.

**Nothing private moves between machines.** Only the package, its sha256 and `network.json` are copied. Each machine
creates its own keys the first time it starts, and keeps them in its own data directory. Never copy a data directory,
a `devnet.json` or a keystore between machines.

## Before the session

1. Every machine has done the setup (steps 1–2 of its guide) and preflight shows `PASS` everywhere except the
   network checks on A and B, which need the operator running.
2. The supervisor has the [checklist](ALPHA_TEST_CHECKLIST.md), and a way to collect diagnostic reports from all
   three machines (shared folder, email, chat).
3. Choose the dates in advance. Today is day 0, in UTC (the calendar uses UTC days):
   - **Scenario 1:** 1 night, check-in day 1 (tomorrow), check-out day 2. The review (step 19) is possible from day 2,
     00:00 UTC.
   - **Scenario 2a** (full refund): 2 nights, check-in day 4 or later.
   - **Scenario 2b** (late cancellation, optional): 1 night, check-in day 1.

## Scenario 1: booking journey (about 45–60 minutes, plus a short follow-up on day 2)

Listing used throughout:
- "Alpha test cottage", GBP;
- **60 per night**, cleaning fee **15**, no weekend rate, no discounts;
- **Flexible** cancellation, up to 4 guests.

For 1 night the escrow price is:
- 60 for the night;
- 15 cleaning;
- 60 refundable deposit (one night);
- 5 service fee;
- **total 140 HHT-GBP**.

At settlement:
- the host receives **75** (the night and the cleaning fee);
- the operator's fee receiver receives **5**;
- the guest gets the **60** deposit back.

The guest is down 80 in all.

| # | Who | Action | Expected |
|---|---|---|---|
| 1 | C | Preflight, then `net:operator … --no-executor`; start `executor` in a second terminal. Send `network.json` to A and B. | "network ready" within about 30 s; the DNA identity is `uhC0k18eo63w…`. The executor prints that it is running. |
| 2 | B | Preflight (all `PASS`), `net:join --name host`, `npm run dev -w ui`, open `?devnet=host` | "joined in N s"; the page shows the DEV badge "host"; Wallet shows "Wallet connected" |
| 3 | A | The same with `--name guest`, open `?devnet=guest` | Joined (up to about 1–2 minutes: it waits for the network's definition); Wallet connected |
| 4 | B | Switch to Hosting → new listing with the values above, near a place you choose → **Publish listing** | The listing appears in the host's listings |
| 5 | A | Explore → search near that place | The listing appears within about a minute, priced 60/night |
| 6 | A, B | A opens the listing and writes a message; B replies | Each message reaches the other within seconds |
| 7 | A | Pick the dates (day 1 → day 2, 1 guest) → **Request Booking** | The request appears in A's Trips (Requests) and, within seconds, in B's Hosting requests |
| 8 | B | On the request: **Accept with HHT escrow** | B sees "awaiting payment". A may see "Synchronising" for a few seconds, then the payment step |
| 9 | A | Trips → the booking: read the itemised terms | 60 night, 15 cleaning, 60 deposit, 5 fee, **140 HHT-GBP**; Flexible policy; the payment deadline |
| 10 | A | **Pay 140 HHT-GBP**, confirm | "Processing", then "Confirmed: your payment is locked" |
| 11 | C | Watch the executor terminal | `executed locked` for this booking within about 10 s |
| 12 | A, B | Open Wallet | A: HHT-GBP held in escrow **140**; spending power reduced by 140. B: pending host payout **75**, ledger unchanged |
| 13 | A | Stop A: Ctrl-C in both terminals, close the browser tab. Meanwhile B sends A a message. | B keeps working; nothing changes for B |
| 14 | A | Start A again (same `net:join` and `npm run dev -w ui` commands), reload the page | Rejoins with the **same** identity within about a minute; the booking is still Confirmed; B's message is there; Wallet is the same as in step 12 |
| 15 | A | **I've arrived**, then **Check out** (confirm) | Check-in noted; after checkout the booking moves to Past |
| 16 | C | Watch the executor | `executed settled` for this booking |
| 17 | B | Wallet → **Collect pending payments** | "Collected 1 payment… 75 HHT-GBP"; B's ledger balance **+75**; pending payouts 0. Pressing it again collects nothing more. |
| 18 | A | Open the booking in Trips, or Wallet → Collect | The deposit **60** is returned; A's ledger is **−80** compared with before; nothing held in escrow |
| 19 | A | **On day 2 or later** (see [follow-up](#follow-up-on-day-2)): Trips → Past → **Leave a review** | The review is saved, and appears on the listing for B within seconds |
| 20 | A, B, C | Stop everything (Ctrl-C), start it again with the same commands (C first) | Same identities; the listing, the booking (Completed, Settled), the messages and the balances are all as before. Run `diagnose` on each machine. |

Conservation check after step 18:
- A's change (−80) + B's change (+75) + the fee receiver's (+5) = 0.
- Nothing is still locked.
- `recovery:status` on C lists nothing outstanding.

### Follow-up on day 2

The review needs the stay's check-out date to have passed. The calendar does not offer past dates, and a payment
deadline cannot be before check-in, so a booking made today can be reviewed on its check-out date at the earliest.
On day 2 (from 00:00 UTC):
1. C starts its two commands again.
2. A and B start theirs.
3. A carries out step 19.

This also tests a restart after a longer pause (step 20 again).

## Scenario 2: cancellation and refund (about 20–30 minutes)

Use the same three machines and network, after scenario 1 or in a separate session.

### 2a. Full refund, with the executor temporarily stopped

Book 2 nights with check-in on day 4 or later: 2 × 60 + 15 + 60 + 5 = **200 HHT-GBP**. The Flexible deadline (one
day before check-in) has not passed.

| # | Who | Action | Expected |
|---|---|---|---|
| 1 | A, B | A requests; B accepts with HHT escrow; A pays 200 | Confirmed; executor `executed locked`; A holds 200 in escrow |
| 2 | C | Stop the **executor** only (Ctrl-C in its terminal). The network keeps running. | — |
| 3 | A | Trips → the booking → **Cancel booking**, confirm | "Cancellation pending"; the UI says the escrow service is waiting. A's Wallet shows the refund as **pending**, not as held and not yet in the ledger |
| 4 | A | Try to pay or cancel again | Not offered; nothing changes |
| 5 | C | Start the executor again (same command) | It reconciles first, then `executed guest_cancelled_full_refund` for this booking |
| 6 | A | Open the booking or Wallet → Collect | Refund **200** collected **once**; A's ledger is back where it was before step 1; nothing held |
| 7 | B | Hosting → calendar | The dates are free again; B's pending payouts do not include this booking |
| 8 | C | `recovery:status` | Nothing outstanding |

### 2b. Late cancellation (optional)

Book 1 night with check-in on day 1: total 140. The Flexible deadline (day 0, 00:00 UTC) has already passed. A
cancels after paying. The executor runs `guest_cancelled_late`:
- the host receives **30** (50% of the night);
- the fee receiver receives **5**;
- A is refunded **105** (the other half of the night, the cleaning fee and the deposit).

Check that each party collects exactly that once, and that the sum of the changes is 0.

### 2c. Host cancellation (optional)

The host cancels a paid booking (**Cancel booking** in Hosting). The guest is refunded in full, whatever the
deadline.

## Collecting evidence

At the end of each scenario, on every machine:

```bash
npm run diagnose -w unyt -- --name <guest|host|operator> --data hh-alpha1-<role>
```

Read each report and collect them with:
- the checklist;
- screenshots of the Wallet before and after;
- the operator's executor output.

Record any failure with the step number, the time and the machine.

## Rehearsal on one machine

On 2026-12-17 the kit was rehearsed on one Linux machine (Holochain 0.7.1). The operator, host and guest each ran as
a separate node with its own data directory, keystore and connection file, and the operator listened on 127.0.0.1.

| Check | Result |
|---|---|
| Operator preflight, then `net:operator` | Network ready in 24 s; no key material in `network.json` |
| Host and guest preflight | `PASS` for the network checks: hApp matches `network.json`, canonical DNA, bootstrap reachable, clock within 1 s |
| Host joins, guest joins | 10 s and 61 s |
| `diagnose` on all three while running | Conductor running; 3–4 known peers on each cell; wallet connected. No keys, tokens, addresses or home paths in any report. |
| Preflight on an existing data directory | The host's own: "will be reused". The host's directory given to the guest: `FAIL`, "each participant has its own identity and --data directory". |

A second rehearsal used the release-candidate build (canonical DNA, manifest recording Holochain 0.7.1) and the
automated script `unyt/devnet/rehearse-network.sh`:

| Check | Result |
|---|---|
| Preflight on the operator, host and guest | `Ready.` on all three |
| Network up (operator, host and guest joined) | 148 s |
| Listing search, request, signed terms | Guest finds the listing; request and itemised terms (155 HHT-GBP) cross between conductors |
| Executor locks the payment | Guest and host both read Confirmed / FundsLocked (9 s) |
| `diagnose` while the booking is paid | Guest and host report the booking as Confirmed / FundsLocked; the operator's report lists it as executor work. No keys, tokens, addresses or home paths in any report. |
| Guest restart | Same agent key |
| Mismatched network file, DNA, directory or seed | Each refused with an explanation |
| Peak memory, all three nodes | 4 GB |

The booking, payment, settlement and restart steps across separate conductors are covered by the automated
multi-conductor suites. Suite 13 is a booking journey across independent conductors; suite 14 covers offline,
crash, restart and competing guests ([MULTI_CONDUCTOR_TESTING.md](MULTI_CONDUCTOR_TESTING.md)). The browser steps
are covered by the live Playwright suites ([LIVE_WALLET_VERIFICATION.md](LIVE_WALLET_VERIFICATION.md)). None of these
replaces the physical test: it is the first run across separate machines, real LAN links and a real firewall.

## Passing the test

The physical test passes when:
- scenario 1 (steps 1–20, with step 19 on day 2) and scenario 2a complete on three separate machines;
- every expected result holds;
- the conservation checks add up;
- each participant keeps its own identity across restarts;
- no step needs a workaround that is not in these documents.

Record the result, with the reports, in the integration report.
