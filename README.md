# HoloHomes

HoloHomes is a peer-to-peer accommodation marketplace built on **Holochain**. Hosts publish places to stay, guests
find and book them, and the two talk directly, with no central server holding their data. Booking payments can be held
in escrow by a **Unyt Smart Agreement** until the stay is complete, then paid out, refunded or held for a dispute.

> **Status: Alpha 1 (`0.1.0-alpha.1`), for supervised test networks only.**
> - Payments use **HHT test credits with no monetary value**.
> - The escrow executor is a **trusted test service** run by the network operator. If it is unavailable, escrowed
>   bookings wait for it: there is no independent failover.
> - The wallet works for participants who join through the supported test process. An ordinary installation cannot
>   yet set up a wallet by itself.
> - A future change to the application's DNA will need a new test network.
>
> See [KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md).

## What it does

- **Listings and search.** Hosts list properties with photos, nightly and weekend prices, a cleaning fee, discounts,
  a cancellation policy and blocked dates. Guests search by distance on a map and filter by dates and party size.
- **Bookings.** Guests request a stay and hosts accept or decline. Every screen follows one booking lifecycle, worked
  out by the application for each reader ([BOOKING_LIFECYCLE.md](docs/BOOKING_LIFECYCLE.md)).
- **Exact prices.** Every amount is an exact integer. The guest sees an itemised price, and if the host changes the
  price before accepting, the guest must acknowledge the new terms before paying ([PRICING.md](docs/PRICING.md)).
- **Messages and reviews.** Guest and host message each other on a booking; guests review completed stays.
- **Escrow payments.** On test networks a host can accept with escrow. The guest's payment, in the listing's
  currency (HHT-GBP, HHT-EUR or HHT-USD), is locked by a Unyt Smart Agreement. Then it is settled (host paid,
  deposit returned, service fee taken once), refunded under the cancellation policy, or held for a dispute
  ([UNYT_INTEGRATION.md](docs/UNYT_INTEGRATION.md)).
- **Recovery.** After a crash or restart the executor works out from the records what has already happened and does
  only what is still due. Participants can check every payment on Unyt and collect their own payouts
  ([ESCROW_RECOVERY.md](docs/ESCROW_RECOVERY.md)).
- **Travel Wallet.** Balances per currency, spending capacity, money held in escrow, pending refunds and payouts,
  payout collection and activity, for participants of a test network ([WALLET_UI.md](docs/WALLET_UI.md)).
- **Verified reviews.** A guest signed in with Flowsta Vault attaches a verifiable identity attestation to reviews.

## Where to start

| You want to… | Read |
|---|---|
| Take part in a supervised test as a host or guest | [ALPHA_TESTER_GUIDE.md](docs/ALPHA_TESTER_GUIDE.md) |
| Run a supervised test network (operator and executor) | [ALPHA_OPERATOR_GUIDE.md](docs/ALPHA_OPERATOR_GUIDE.md), [PHYSICAL_NETWORK_TEST.md](docs/PHYSICAL_NETWORK_TEST.md), [ALPHA_TEST_CHECKLIST.md](docs/ALPHA_TEST_CHECKLIST.md) |
| Fix a problem | [TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) |
| See the guest and host journey on one machine | [ALPHA_1.md](docs/ALPHA_1.md) |
| Work on the code | [Development](#development) below, then [ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Build or check a release | [RELEASE_PROCESS.md](docs/RELEASE_PROCESS.md), [REPRODUCIBLE_BUILDS.md](docs/REPRODUCIBLE_BUILDS.md), [DNA_VERSIONING.md](docs/DNA_VERSIONING.md) |

### All documents

- **Testing and operation:** ALPHA_TESTER_GUIDE, ALPHA_OPERATOR_GUIDE, PHYSICAL_NETWORK_TEST, ALPHA_TEST_CHECKLIST,
  TROUBLESHOOTING, NETWORK_TOPOLOGY, EXECUTOR_RUNBOOK, KNOWN_LIMITATIONS.
- **How it behaves:** ALPHA_1, BOOKING_LIFECYCLE, PRICING, UNYT_INTEGRATION, ESCROW_RECOVERY, WALLET_UI, ARCHITECTURE.
- **Engineering:** RELEASE_PROCESS, REPRODUCIBLE_BUILDS, DNA_VERSIONING, MULTI_CONDUCTOR_TESTING,
  UNYT_RECOVERY_CAPABILITIES, DEMO_GUIDE, and [releases/](docs/releases/).
- **History:** INTEGRATION_REPORT (how Alpha 1 was assembled and tested, milestone by milestone) and
  LIVE_WALLET_VERIFICATION.

All are in [docs/](docs/).

## Development

### Requirements

| Component | Version | Notes |
|---|---|---|
| Holochain conductor, `hc`, lair | **0.7.1** | Provided by `nix develop` (Holonix `main-0.7`, conductor pinned to 0.7.1 in `flake.nix`). A 0.7.0 conductor cannot install the hdk 0.7.1 DNAs. |
| hdk / hdi | 0.7.1 / 0.8.1 | Pinned in `Cargo.toml`. |
| Rust | **1.99.0**, with `wasm32-unknown-unknown` | The canonical zome compiler: provided by `nix develop` (pinned in `flake.nix`) and selected by `rust-toolchain.toml` for rustup. Another compiler gives another DNA hash; see [REPRODUCIBLE_BUILDS.md](docs/REPRODUCIBLE_BUILDS.md). |
| Node.js | 24 (22.18+ works) | Tests run TypeScript directly with `node --test`. |
| Unyt hApp | `unyt-sandbox v1.0.0-dev.1` | Downloaded and sha256-verified by `npm run fetch -w unyt`. |

Outside Nix, put a Holochain 0.7.1 conductor on `PATH` or set `HOLOCHAIN_BIN` to it.

### Getting started

```bash
nix develop                      # holochain/hc/lair 0.7.1, rustc 1.99.0, node 24
npm ci                           # exact dependencies from package-lock.json
npm run fetch -w unyt            # pinned Unyt hApp + smart agreement library (sha256-checked)
npm run build:happ               # zomes -> wasm -> workdir/holo_airbnb.happ (canonical flags)
```

With the canonical toolchain, `npm run build:happ` reproduces the canonical DNA
`uhC0k18eo63w7zqkRpSijxb0LnP4RpjoHkssbhYhA3pvy0cAW8Ax4` (`release/dna-identity.json`) from any `CARGO_TARGET_DIR`.
Build hApps that other people will run with the canonical build and its checks:

```bash
npm run build:canonical          # strict toolchain check; dist/ with hApp, manifest and SHA256SUMS
npm run verify:dna               # the build against release/dna-identity.json
npm run verify:reproducible      # two more builds of HEAD from other paths, byte-compared
npm run verify:artefacts -- --happ <file> --manifest <file> --identity   # check supplied artefacts
bash scripts/package-alpha.sh dist <new directory>                     # a supervised test package
```

The first Sweettest build compiles the `holochain` crate and takes around 10 minutes. On a machine with little free
memory, limit parallel jobs with `CARGO_BUILD_JOBS=2`.

### Run it

| Mode | Command | What you get |
|---|---|---|
| UI preview | `npm run dev -w ui` | Mock adapter with seeded listings, in the browser. No conductor. |
| Two-agent hApp | `npm start` (`AGENTS=3 npm start` for more) | hc-spin launches the hApp with one window per agent. Listings, search, bookings, messages and reviews; **no escrow**. |
| Escrow devnet | `npm run devnet -w unyt`, then `npm run dev -w ui` | A local HoloHomes + Unyt test network with a host, a guest and the executor. Open `http://localhost:5173/?devnet=host`, `?devnet=guest` and `?devnet=holohomes-ops` in separate windows. |
| Test network across machines | `npm run net:operator -w unyt` on one machine, `npm run net:join -w unyt` on each participant's | The executor, host and guest each on their own conductor, on one machine or several ([NETWORK_TOPOLOGY.md](docs/NETWORK_TOPOLOGY.md)). |

The devnet and the `?devnet=` sessions exist only in development builds. See [docs/ALPHA_1.md](docs/ALPHA_1.md) for
the full guest and host demonstration, and `npm run devnet -w unyt -- --no-executor` with `npm run executor -w unyt`
to demonstrate an executor outage.

### Tests

```bash
npm run test -w ui               # UI: lifecycle presentation, wallet, identity isolation, pricing
npm run test -w unyt             # Unyt client: escrow, recovery, receipts, financial conservation
npm run typecheck -w unyt        # Unyt client type check (the UI's is part of `npm run build -w ui`)
cargo fmt -p rentals -p agent_linking --check   # coordinator crates only (formatting integrity crates changes the DNA)
cargo test --workspace           # pure Rust tests and the multi-agent Sweettests (needs build:happ first;
                                 #   on a small machine run one test per process, see KNOWN_LIMITATIONS)
bash scripts/build-legacy-happ.sh   # the older hApp that live suite 11 checks compatibility with
npm run test:live -w unyt        # live suites 01-12 on the real Unyt hApp, one conductor (~50 min; set HC_TMP to a roomy disk)
npm run test:recovery -w unyt    # executor outage and restart suite only (09)
npm run test:network -w unyt     # live suites 13-14: guest, host and executor on independent conductors (~20 min)
npm ci --prefix e2e              # browser suites (Playwright):
HOLOHOMES_E2E_DIR=<new dir> bash scripts/e2e.sh mock          # no conductor
HOLOHOMES_E2E_DIR=<new dir> bash scripts/e2e.sh live          # throwaway devnet with an executor
HOLOHOMES_E2E_DIR=<new dir> bash scripts/e2e.sh live-manual   # the same, executor run by the tests
```

CI runs the fast checks on every push ([ci.yml](.github/workflows/ci.yml)). [integration.yml](.github/workflows/integration.yml)
runs the canonical build, the DNA identity check and the Sweettests in the pinned Nix shell. Its live and network suites
run nightly or when started by hand. [reproducible.yml](.github/workflows/reproducible.yml) builds on separate runners
and compares the results byte for byte.

Heavy jobs (Sweettests, live, network and browser suites) need memory caps on a shared machine. Run them one at a
time in a named service, for example `systemd-run --user --unit=hh-<name> -p MemoryMax=6G -p MemorySwapMax=0 …`,
with `CARGO_BUILD_JOBS=2`, and stop them by that name only.

### Layout

```
crates/                   geo_utils (geohash, H3, distances), identity_attestation (Flowsta-compatible checks)
dnas/rentals/             the DNA: integrity zomes (entries, links, validation) and coordinator zomes
                          (listings, search, bookings, lifecycle, payments, messages, reviews; Sweettests)
workdir/happ.yaml         the hApp (its installed id keeps the historical name `holo_airbnb`)
ui/                       React + MapLibre client; adapters for Holochain, the devnet and a browser mock
unyt/                     Unyt integration: escrow template (Rhai), client, executor, devnet, network tools
                          (net:operator, net:join, preflight, diagnose), unit, contract and live tests
e2e/                      Playwright browser suites (mock and live)
release/                  dna-identity.json: the canonical DNA identity CI checks every build against
scripts/                  builds (build-happ, build-canonical, canonical-env), release.mjs (manifest and checks),
                          verify-reproducible, package-alpha, e2e, demo
docs/                     everything above, and docs/releases/ (draft release notes)
```

## Planned (not in Alpha 1)

- Standalone wallet provisioning: a Unyt cell, network membership and credit limit for an ordinary installation, so
  the Travel Wallet works outside development builds ([WALLET_UI.md](docs/WALLET_UI.md)).
- Escrow outside supervised test networks: a production executor with managed keys, and actual HoloFuel pricing
  (development builds show a demo reference price taken from the HOT token on CoinGecko).
- Independent escrow recovery, which needs an upstream Unyt capability
  ([UNYT_RECOVERY_CAPABILITIES.md](docs/UNYT_RECOVERY_CAPABILITIES.md)).
- Host-to-guest reviews.
- Network-enforced (integrity) escrow review rules. These need an integrity schema change and so a new DNA hash; see
  [docs/BOOKING_LIFECYCLE.md](docs/BOOKING_LIFECYCLE.md#reviews).
- Sharding very busy coarse index cells.
- Flagging reviews from agents linked to the host's own identity.
- A membrane, if the network shouldn't be open to everyone.
- Packaging as a desktop app (Kangaroo-Electron).
