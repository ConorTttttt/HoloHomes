# Known limitations (Alpha 1)

HoloHomes Alpha 1 runs on a **private test network**. Everything below is a known, documented limitation of what is
built, not a defect waiting for a fix. Items marked **production blocker** must be resolved before real money or a
public network is involved.

## Money and trust

### HHT are test credits

- HHT-GBP, HHT-EUR and HHT-USD are Unyt mutual-credit units on a local test network. Each participant gets a
  1,000-unit credit limit in each unit. **They have no monetary value** and cannot be bought, sold or withdrawn.
- 1 HHT-GBP is *quoted* as 1 GBP (and likewise for EUR and USD) only so that prices read naturally. Nothing converts or
  backs them.
- **Production blocker:** a real settlement asset and its issuance model.

### The HoloFuel price is a demo stand-in

The HoloFuel reference price shown at booking is the **HOT token price from CoinGecko**, published by a demo pricing
oracle agent. It is shown for information only and fixed into the terms when the host accepts. It does not move money.
**Production blocker:** replace it with actual HoloFuel pricing (see `TODO(release)` in the README and
[UNYT_INTEGRATION.md](UNYT_INTEGRATION.md#demo-pricing-oracle-hot-stand-in--must-be-upgraded-to-actual-holofuel-pricing-before-release)).

### The executor is trusted

Every escrow agreement names **one** authorised executor key (the devnet's `holohomes-ops`). Unyt enforces that only
this key can lock, settle, refund or return money, and the agreement's Rhai script fixes *who* is paid *how much*. The
executor still decides:

- **when** anything runs (its clock is the only clock the script sees: Unyt 0.7.1 puts no bound on an
  executor-attested timestamp);
- the **dispute award**, within the script's bounds (0 to accommodation + deposit);
- whether to run at all.

If the executor key is lost, money already locked **stays locked**. The pinned Unyt runtime has no secondary
executor, no executor rotation for an existing lock, and no participant timeout. This was verified live; see
[UNYT_RECOVERY_CAPABILITIES.md](UNYT_RECOVERY_CAPABILITIES.md). HoloHomes deliberately does not add a shared key, a
heartbeat-triggered release or any other mechanism that would *look* like recovery without being enforced.

**Production blockers:** an upstream Unyt capability for independent recovery, executor key management (HSM or
managed lair, rotation, monitoring), and an arbitration process for disputes.

### Terms ↔ agreement binding is checked by clients, not by validation

HoloHomes integrity validation fixes the signed `PaymentTerms`. That the Unyt agreement carries exactly those terms is
checked by the guest's client before paying and by the executor before running, not by either DNA's validation.

### Escrow is available on the devnet only

The guest and host escrow panels connect to the local devnet (`?devnet=` in a development build). A production build,
and a session started with `npm start` (hc-spin), contain no escrow UI and show ordinary bookings only.

### Pricing

- **Escrow charges the nightly price only.** The escrow price (and the terms a host signs) is nightly price × nights,
  a refundable deposit and the escrow service's fee. A listing's cleaning fee, weekend rates, custom day prices and
  discounts appear in the listing **estimate** but are not part of escrow payments. The listing page shows both,
  labelled, and says so; see [PRICING.md](PRICING.md). Whether escrow should apply the listing's pricing rules is an
  open product decision; doing it changes the terms hosts sign from then on (a coordinator change, no new DNA hash).
- The listing estimate's 2% network fee is a presentation of the HoloHomes model, not an amount anyone pays in Alpha 1;
  escrow's fee is the escrow service's `service_fee`.
- Amounts shown in another currency or in HoloFuel are indicative conversions at fixed demo rates.

## Distributed consistency

HoloHomes derives every booking's state (the *lifecycle*) at read time from the signed records **the reader's node
holds**. Nothing is stored as "the" state. This has consequences:

- **Eventual consistency.** The guest and the host can briefly see different states while records gossip. A guest who
  cannot yet see whether the host attached payment terms sees **Synchronising** (for up to 10 minutes), never a guess.
  A booking accepted **without** escrow is read as such at once: the host's signed acceptance link states its payment
  mode (defect 11, fixed; see [BOOKING_LIFECYCLE.md](BOOKING_LIFECYCLE.md#eventual-consistency)). A booking accepted
  **with** escrow shows Synchronising until its terms arrive, however long that takes, and never as a booking without
  escrow. Acceptances written by an older coordinator (before the tag) can still show Synchronising for up to 10
  minutes, until the host's chain proves there are no terms.
- **Double booking: complete on one host device, best effort across devices.** Only the listing's host can accept, so
  acceptance checks the host's *own source chain* for an overlapping booking that still holds the dates. Concurrent
  acceptances on one cell serialise on its chain head: exactly one succeeds (live test `10`, journey 2). A host running
  **the same agent key on two devices** would have two chains (a fork, which Holochain treats as an error) and could
  accept overlapping requests on each. Multi-device hosting with one key is not supported.
- **One review per booking** is checked by the coordinator. Two devices racing could both pass that check, because
  validation cannot prove that no other review exists.
- **Escrow review rules are coordinator-enforced.** "No review before settlement" is checked by the coordinator, not by
  integrity validation. Enforcing it in validation needs an integrity change and so a new DNA hash.

## Network partitions and outages

| Situation | What participants see | What happens to money |
|---|---|---|
| Executor offline or partitioned | `AwaitingExecution`, then `ExecutorUnavailable` after 2 minutes | Nothing moves. Parked payments stay parked; locks stay locked. On return, the executor reconciles from the records before running anything. |
| Executor crashes mid-run | `Synchronising` (Unyt shows an execution HoloHomes has not recorded) | The outcome already exists on Unyt; the next pass records it and does not run again. |
| Receiver offline at settlement | `ReceiptPending` for that receiver | The payout exists on Unyt; only the receiver's own client can collect it, once. |
| Guest's client stops after paying | Executor finds the parked payment by agreement title | Locked under the script; the guest's next session backfills `PaymentAuthorised`. |
| Executor never returns | `ExecutorUnavailable`, with "requires its original executor" | **Locked funds stay locked.** No participant path exists. |

## Identity and multiple devices

- A HoloHomes identity is a Holochain agent key, and its Unyt account is the **same key**. Each device has its own key
  unless the user moves the keystore.
- **Flowsta Vault** links agent keys to one Flowsta identity, so reviews from several devices carry one verified
  identity. It does not merge bookings, wallets or preferences across keys.
- Preferences, saved stays and notification state are stored in the browser per agent key. They do not sync between
  devices.
- Flowsta linking proves that the same person controlled both keys when linking. It is **not KYC**.

## Data model and build

- **`Listing.nightly_price` is an `f64`** in the integrity schema. The coordinator rounds it once to integer
  micro-units (`nightly_micros`) and does all money arithmetic in integers after that. Changing the field's type needs
  a new DNA hash.
- **The DNA hash depends on the exact wasm bytes**, and so on the compiler version. All peers on one network must run
  the same packed `.happ`. Distribute the built hApp; do not rebuild it on each machine. `rustfmt` must not be run on
  the integrity zomes, `geo_utils` or `identity_attestation`, because moving source lines moves panic locations in the
  wasm (CI checks formatting on the coordinator crates only).
- Installed identifiers keep their historical names for compatibility: the hApp is `holo_airbnb`
  (`workdir/holo_airbnb.happ`), the DNA role is `rentals`, and the Rust crates are `rentals` and `rentals_integrity`.
  User-facing text says HoloHomes.
- The Unyt hApp is pinned to the dev release `unyt-sandbox v1.0.0-dev.1` (sha256-verified by `npm run fetch -w unyt`).

## Testing infrastructure

- A Holochain 0.7.1 conductor's memory grows by about 1 GB per participant in long live suites, and disabling apps does
  not release it. Suite `09` retires participants and restarts the conductor above `HH_TEST_MAX_CONDUCTOR_MB`
  (default 3000). Run it on a machine with at least 8 GB free, or in a memory-capped scope.
- Sweettests run one conductor per agent; a single test can peak around 6 GB, and linking each test binary costs
  about 0.7 GB per build job. On a machine without 16 GB to spare, build with `CARGO_BUILD_JOBS=2` and run one test
  per process (`cargo test -p rentals --test <file> -- --exact <name> --test-threads=1`) in a memory-capped scope
  (`systemd-run --user --scope -p MemoryMax=6G`). An uncapped `cargo test --workspace` alongside an editor exhausted a
  30 GB development machine once.
- The live tests and the devnet run every agent on **one** conductor. On Holochain 0.7.1 a network read that finds no
  remote peer returns nothing rather than the local data (this is what hid defect 11 from the Sweettests, which run one
  conductor per agent). New code that reads agent activity or other authority data should not rely on a network
  answer alone.
- Live suite `11` builds the hApp from an older commit (`scripts/build-legacy-happ.sh`) to test compatibility; it
  needs the git history (CI checks out with `fetch-depth: 0`).
- The development server (`npm run dev -w ui`) listens on every network interface (for hc-spin). The devnet connection
  file it serves, which holds the devnet agents' signing keys, is served to the local machine only.
- Live tests use real time. A review after an escrow stay cannot be reached live, because an escrow stay in the past
  cannot lock (its payment deadline is its check-in). The Sweettests cover that step with recorded executor events.

## Not in Alpha 1

These features are in development on separate branches and are **not** on `integration/alpha-1`. See
[INTEGRATION_REPORT.md](INTEGRATION_REPORT.md#outstanding-work).

- Travel Wallet, wallet activity and the account dashboard;
- first-time onboarding;
- the payment breakdown components and currency-aware wallet presentation built for them;
- the Playwright browser suite and the live wallet verification.
