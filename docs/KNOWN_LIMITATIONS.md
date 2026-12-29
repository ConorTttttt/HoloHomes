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

### Escrow is available on test networks only

The guest and host escrow panels connect through a test network connection file (`?devnet=` in a development
build): the single-conductor devnet (`npm run devnet -w unyt`) or a participant of a multi-machine test network
(`npm run net:join -w unyt`, see [NETWORK_TOPOLOGY.md](NETWORK_TOPOLOGY.md)). A production build, and a session
started with `npm start` (hc-spin), contain no escrow UI and show ordinary bookings only.

### Pricing

- Escrow prices a stay with the listing's own rules (`hh-pricing-v2`: weekend and custom day rates,
  the single best weekly, monthly or promotional discount, a cleaning fee charged once), plus the
  refundable deposit and the escrow service's fee. See [PRICING.md](PRICING.md). Bookings accepted
  before `hh-pricing-v2` keep their legacy (nightly price only) terms and agreements.
- The listing page's estimate is the stay price only (nights, the one best discount, cleaning). Escrow's
  deposit and its `service_fee` appear in the Unyt quotation, which is the amount the guest pays.
- An offer a host pauses is removed from the published listing; its settings, for resuming, are kept on
  that device only ([PROPERTY_LOCATION_AND_OFFERS.md](PROPERTY_LOCATION_AND_OFFERS.md#3-host-offer-management)).
- Amounts shown in another currency or in HoloFuel are indicative conversions at fixed demo rates.
- No taxes, market pricing or currency exchange.
- That a guest accepted a changed price before paying is enforced by the client, not by validation.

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
- **A participant returning from offline: seconds to about a minute, and longer with Holochain's defaults.**
  Measured with live test 18 on HoloHomes test-network settings ([NETWORK_RELIABILITY.md](NETWORK_RELIABILITY.md)):
  after a 45 s drop-out a participant is caught up in 3–7 s in most trials, but in 1 of 5 on the stabilisation
  source it took 152 s (a message sent meanwhile arrived only with the next gossip round; not traced); after a 150 s outage in 23–47 s; after restarting their
  conductor, two-way messaging works again 26–27 s after the last participant started (5 of 5 trials; it was about
  65 s, see [RESTART_RECOVERY.md](RESTART_RECOVERY.md)). About 22 s of that is a bounded warm-up the launcher runs
  before it reports the wallet ready: a restarted node's early network requests can be lost (Holochain 0.7.1 /
  kitsune2 0.5.1), so it waits until its own address is known and its full arc is declared again. The launcher and
  every Node-started conductor carry the test-network settings; hc-spin (development only) does not, and with
  Holochain's own defaults an outage long enough to break the connection can leave the participant excluded as an
  *unresponsive peer* for up to about 15 minutes; the 300 s+ catch-up seen in Alpha 1.1 messaging tests was this. Until it catches up, the returning participant shows its
  last known state (the inbox says when it last checked and that it is catching up), never a state that offers a
  wrong money action. See also [MULTI_CONDUCTOR_TESTING.md](MULTI_CONDUCTOR_TESTING.md#restarts).
- **A write that builds on a record still arriving** (a listing just found, a request or acceptance still
  propagating) is refused by the coordinator before it writes anything. Both clients now retry it for up to 30 s
  (`holoHomesRetryPolicy`; RESTART_RECOVERY.md, section 6), then show the original error. A full-arc node reads
  only what it holds, so "found by search" does not mean "readable here" yet; past 30 s the person has to try
  again. Reads are not retried for missing records.
- **A record written just before its author goes offline** may not have been published yet. Nobody else can read it
  until the author is back online (suite 14, INT 2: a host's acceptance reached the guest 6 s after the host's
  conductor restarted, and not at all while it was offline).
- **Competing requests from different guests** are all valid. The host's chain serialises acceptances, so across
  conductors exactly one overlapping acceptance holds; the others stay requests the host can decline (suite 14,
  INT 9). An unpaid acceptance holds the dates until its payment deadline and is then released everywhere.
- **A guest withdrawing while the host accepts** produces two valid records. Every reader picks the same effective
  response: a cancellation if there is one, otherwise the earliest by timestamp. Timestamps are claimed by their
  authors, so a participant with a wrong clock can win this race. The order in which two conductors' writes land
  cannot be forced in a test, so this race is not covered by an automated multi-conductor test.
- **Requests are not checked against today's date.** A request for dates already past is accepted by validation and
  by the coordinator. Without escrow it becomes a completed stay at once, which its guest can review. With escrow it
  cannot be paid, because the payment deadline is at check-in at the latest. Refusing past check-in dates needs a
  coordinator check; it is not in Alpha 1.

## Privacy and distribution

- **Everything except keys is public to the network.** Listings, booking requests and responses, payment terms,
  **messages** and reviews are ordinary public entries. Every peer of the network stores and can read them, nothing is
  encrypted, and nothing can be deleted (messages and reviews are permanent). Testers must not put real personal
  details into them. Private messaging (encrypted, or as private entries) needs an integrity change and so a new DNA.
  The experimental branch `feat/private-messaging` (a new DNA, not released) does this: messages and booking notes are
  end-to-end encrypted between guest and host, with offline delivery. Who talks to whom, when, and about which
  listing stays visible, and there is no forward secrecy ([PRIVATE_MESSAGING.md](PRIVATE_MESSAGING.md),
  [COMMUNICATION_PRIVACY.md](COMMUNICATION_PRIVACY.md)). Alpha 1 messages stay public
  ([MESSAGING_MIGRATION.md](MESSAGING_MIGRATION.md)).
- **A listing's exact location is public.** `Listing.location`, its geohash and H3 cell are stored exactly on the
  DHT; the property page shows guests only an approximate area, but any peer can read the point. A listing's
  location cannot change after publishing (integrity rule); moving means a replacement listing. See
  [PROPERTY_LOCATION_AND_OFFERS.md](PROPERTY_LOCATION_AND_OFFERS.md#backend-requirements) for the backend changes
  real location privacy and in-place relocation need. This applies to the Alpha 1 DNA. The experimental branch
  `feat/private-property-locations` (a new DNA, not released) publishes only a coarse public area and shares the address
  privately with confirmed guests ([PROPERTY_PRIVACY.md](PROPERTY_PRIVACY.md),
  [PRIVATE_ARRIVAL_INFORMATION.md](PRIVATE_ARRIVAL_INFORMATION.md)). Alpha 1 history stays exposed
  ([LOCATION_MIGRATION.md](LOCATION_MIGRATION.md)).
- **The test network is open to anyone holding `network.json`.** There is no membrane: anyone who can reach the
  bootstrap server and has the network description can join. Keep the bootstrap port firewalled to the test machines.
- **The UI for a test network is a development build** (`npm run dev -w ui`) from a checkout of the release commit.
  There is no packaged desktop application yet.
- **Unyt and Holochain are not bundled.** Each machine fetches the pinned Unyt release (`npm run fetch -w unyt`,
  sha256-checked) and gets Holochain 0.7.1 from `nix develop`. `unyt.happ` is built from `unyt-app`, licensed
  FSL-1.1-ALv2. That licence allows redistribution for non-competing purposes with the licence included. Bundling it
  is the owner's decision.
- **No licence file.** The repository has no licence yet; one is needed before any public release.
- **Not yet tested on separate physical machines.** The supervised kit was rehearsed on one machine, and the
  automated multi-conductor suites run independent conductors on one host. The first physical run is the test in
  [PHYSICAL_NETWORK_TEST.md](PHYSICAL_NETWORK_TEST.md).

## Which component guarantees what

| Guarantee | Enforced by | Notes |
|---|---|---|
| Only the host accepts, declines or signs terms; only the guest requests, withdraws, authorises or reviews | **Integrity validation** | Every peer checks every record. |
| Signed terms are immutable and internally consistent: total = accommodation + deposit + fee; the fee, currency, unit, executor and fee receiver are the escrow service's; deadlines and the late-cancel amount follow the policy | **Integrity validation** | |
| The terms' price is the listing's `hh-pricing-v2` price for the dates | **Coordinator** (the host's, when signing) and **the guest's client** (recomputes from the listing revision before paying) | Not validation: listing prices are floats in the schema. |
| An escrow acceptance is never read as a booking without escrow | **Coordinator** (lifecycle derivation, per reader), from the host's signed acceptance tag and terms | The tag's author is validated, its content is not (adding that would change the DNA hash). |
| The Unyt agreement matches the signed terms | **Clients and the executor** (`verifyEscrowAgreement`, `verifyExecution`) | Unyt cannot read HoloHomes and HoloHomes cannot read Unyt. |
| Only the guest pays in and signals for the guest; only the host signals for the host; only the executor runs the agreement | **Unyt** | |
| Payouts follow the script; value is conserved; a closed escrow pays nothing more | **Unyt** (RAVE validation, conservation) and the **script** | |
| A payout is collected once, by its receiver | **Unyt** | |
| Each due execution runs once, even after a crash | **Executor** (reconciles before running) and the **script** (phase checks) | Verified in live `09`, `14`. |
| When the agreement runs; a dispute award (within the script's bounds) | **Trusted executor** | |
| Only the executor records outcomes on HoloHomes, and never more than the total to host and fee | **Integrity validation** | Whether the record matches the RAVE is checked by clients (`verifyExecution`). |
| No double booking of a listing's nights | **Coordinator** (the host's own chain at acceptance) | One device per host key; see above. |
| The calendar agrees with bookings | **Coordinator** (derived at read time; nothing stored) | Each conductor converges once it holds the records. |
| Late or post-deadline payments are refused or returned | **Guest's client** (refuses to pay) and the **script** (returns it) | |
| Reviews only by the guest, for an accepted stay, after check-out | **Integrity validation** | Check-out is compared with the review's author-claimed timestamp. |
| One review per booking; escrow stays reviewable only after settlement | **Coordinator** | |
| Exact amounts | **Integrity** (6-decimal strings as `i128` micro-units), **clients** (`bigint`), **Unyt** (decimal strings) | No floats after a listed price is read. |

## Network partitions and outages

| Situation | What participants see | What happens to money |
|---|---|---|
| Executor offline or partitioned | `AwaitingExecution`, then `ExecutorUnavailable` after 2 minutes | Nothing moves. Parked payments stay parked; locks stay locked. On return, the executor reconciles from the records before running anything. |
| Executor crashes mid-run | `Synchronising` (Unyt shows an execution HoloHomes has not recorded) | The outcome already exists on Unyt; the next pass records it and does not run again. |
| Executor's conductor restarted | As "offline" until it is back and warmed up: about a minute measured before the restart fixes (68 s); participant restarts now take 26–27 s (RESTART_RECOVERY.md), executor restarts were not re-measured. Several minutes with Holochain's default bootstrap polling | Nothing moves until then; then it reconciles and runs what is due, once. |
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
- **The DNA hash depends on the exact wasm bytes**, and so on the compiler, the flags and the dependency versions.
  Since Alpha 1.1 the build is reproducible ([REPRODUCIBLE_BUILDS.md](REPRODUCIBLE_BUILDS.md)): rustc 1.99.0 is pinned
  in Nix and rustup, and machine paths are remapped, so every canonical build gives
  `uhC0k18eo63w7zqkRpSijxb0LnP4RpjoHkssbhYhA3pvy0cAW8Ax4` and byte-identical artefacts. Limits that remain:
  - **Cross-machine reproducibility is shown on one physical machine only.** It held across four builds there: two
    checkout paths, a fresh `CARGO_HOME`, and a Debian container as another user. The GitHub `Reproducible build`
    workflow, on separate runners, has not run yet (nothing pushed). macOS, aarch64 and Windows builds are untested.
  - **A different compiler gives a different DNA.** rustc 1.95.0 (holonix's default) changes code generation, not
    only paths. `build:canonical` refuses it; `build:happ` warns and builds anyway.
  - **Peers must still run the same hApp file.** The network tools compare the hApp's sha256 and refuse any other.
    That also means a coordinator-only update cannot be rolled onto a running test network with the tools yet
    ([DNA_VERSIONING.md](DNA_VERSIONING.md#procedure-a-coordinator-only-update-same-dna)).
  - **The Alpha 1.1 DNA is a new network.** Alpha 1 networks, their records and their escrow locks are not migrated
    ([DNA_VERSIONING.md](DNA_VERSIONING.md#what-the-one-time-change-means-for-existing-data)).
  - **A conductor data directory cannot be copied or moved as it is.** Lair's configuration names its store, socket and
    pid file by absolute path, so a copy's keystore opens the original's files (found in the rehearsal on
    2026-12-17). Rewrite `ks/lair-keystore-config.yaml` in the copy first.

  For the same reason, `rustfmt` must not be run on the integrity zomes, `geo_utils` or `identity_attestation`:
  moving source lines moves panic locations in the wasm (CI checks formatting on the coordinator crates only).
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
- Live suites `01`–`12` and the devnet run every agent on **one** conductor. On Holochain 0.7.1 a network read that
  finds no remote peer returns nothing rather than the local data (this is what hid defect 11 from the Sweettests,
  which run one conductor per agent). New code that reads agent activity or other authority data should not rely on a
  network answer alone. Suites `13` and `14` run the guest, host and executor on **independent** conductors; see
  [MULTI_CONDUCTOR_TESTING.md](MULTI_CONDUCTOR_TESTING.md).
- Live suite `11` builds the hApp from an older commit (`scripts/build-legacy-happ.sh`) to test compatibility; it
  needs the git history (CI checks out with `fetch-depth: 0`).
- The development server (`npm run dev -w ui`) listens on every network interface (for hc-spin). The devnet connection
  file it serves, which holds the devnet agents' signing keys, is served to the local machine only.
- Live tests use real time. A review after an escrow stay cannot be reached live, because an escrow stay in the past
  cannot lock (its payment deadline is its check-in). The Sweettests cover that step with recorded executor events.
- The multi-conductor suites run every conductor on **one machine**. Separate machines, NAT, real latency and long
  offline periods are not covered by automated tests; [NETWORK_TOPOLOGY.md](NETWORK_TOPOLOGY.md) has the manual
  procedure. A network partition in which both sides stay active is simulated by freezing one side (SIGSTOP), because
  kitsune2's transport cannot be restricted to the relay and filtering local traffic needs root.
- Three conductors need about 4 GB together (about 1.1–1.5 GB each with `MALLOC_ARENA_MAX=2`). The harness installs
  participants one after another, because three conductors compiling WebAssembly at once exceeded a 5 GB cap.

## Wallet

- **A development wallet.** The Travel Wallet works with Unyt agents the devnet or the network tools installed and
  gave credit, in a development build of the UI that reads their connection file. An ordinary installation (launcher,
  `hc-spin`, packaged hApp) has no Unyt cell: the wallet shows "no wallet" and onboarding says one cannot be set up
  yet. Standalone provisioning is not in Alpha 1 ([WALLET_UI.md §5](WALLET_UI.md#5-development-wallet-versus-a-standalone-application-wallet)).
- **Mock wallet scenarios** (`?walletScenario=…`) are available in a plain browser build with no conductor (the demo
  mode), labelled "Preview mode"; never in the launcher or a devnet session. They show invented balances.
- **Payouts wait for their receiver.** On Unyt only the receiver's own client can collect a payout. The booking's
  escrow panel collects automatically while open; the wallet's "Collect pending payments" does it on request. Until
  then the payout is "ready to collect", not in the ledger. A second collection is refused by Unyt and credits nothing.
- **Polling.** The wallet refreshes every 5 s while open (30 s otherwise) and on Refresh; RAVEs gossiped from another
  conductor can take a few seconds to appear.
- **Ledger history** comes from Unyt's `get_history`, parsed defensively; HoloHomes booking events and the verified
  agreement RAVEs fill in what it does not say.
- **Browser suites** run on one machine, one devnet conductor, Chromium only. `scripts/e2e.sh` needs Node 24, a
  Playwright-compatible Chromium (`PLAYWRIGHT_CHROMIUM_BIN`) and holochain 0.7.1; they are not yet run in CI.

## Shared media (Alpha 1.2, `integration/alpha-1.2`)
* Durable availability needs at least one always-on participant (docs/MEDIA_PROVIDER_GUIDE.md); there is no
  hosted fallback, no replica-count enforcement and no retention proof.
* After a provider restarts with **no other holder online**, a brand-new participant waits until the provider
  re-declares its storage arc: 96–168 s measured (Holochain 0.7.1 / kitsune2 behaviour;
  docs/STANDALONE_MEDIA_VERIFICATION.md, section 3). With a second provider online it is immediate (5 of 5
  trials, docs/MULTI_PROVIDER_AVAILABILITY.md). Replication across providers is observed, not enforceable; an
  attestation-based design for an enforced replica count is proposed there and needs a media DNA change.
* While a photograph is being fetched the UI shows "Retrieving this photo from the network…" after 2 s and
  "Taking longer than expected" after 10 s; with no holder answering, "Photo temporarily unavailable" with
  *Try again* after 45 s (or once the attempts run out), and it re-checks quietly every 60 s (at most 10 times).
  A request to a holder that just went offline can block one read for the 30 s media read bound; a 10 s
  negative cache and a separate manifest lane keep it from delaying other photographs. Photos never block
  property details, messaging, booking, payment or arrival information.
* Gallery edits (cover, order, caption, removal) persist without a DNA change (Option C,
  docs/GALLERY_MUTATION_ARCHITECTURE.md), but they are not atomic, have no stale-update protection, and room
  categories stay on the host's device. Removing a photograph from a listing does **not** delete it from the
  network.
* The media DNA is experimental and has its own identity. The browser live (Unyt) suites still run the
  rentals-only hApp; the combined hApp is covered by the standalone media acceptance suite and
  `e2e/media-live/media-payment-concurrency.test.ts` (escrow under media load: no measurable degradation on one
  machine, not a precise overhead figure).
