# HoloHomes

A peer-to-peer accommodation marketplace on **Holochain 0.7**, with booking payments held in escrow by **Unyt Smart
Agreements** and identity through **Flowsta Vault**. This is **Alpha 1**: it runs on a private test network, and
payments use **HHT test credits with no monetary value**.

> **Demo pricing.** The HoloFuel reference price shown at booking is the HOT token price from CoinGecko, published by
> a demo pricing oracle. **TODO(release): upgrade to actual HoloFuel pricing before the actual release.**

See [docs/ALPHA_1.md](docs/ALPHA_1.md) for the guest and host walkthrough,
[docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md) for what is not done or not enforced, and
[docs/INTEGRATION_REPORT.md](docs/INTEGRATION_REPORT.md) for how this release was assembled and tested.

## What Alpha 1 does

**Implemented and tested**

- **Listings.** Hosts create and edit listings with photos, pricing (GBP, EUR, USD, or HoloFuel), a cancellation
  policy and manual date blocks. Each listing is indexed by **geohash** and **Uber H3** cell.
- **Search and map.** Guests search by radius (geohash, H3 or both), filter by guests and available dates, and browse
  on a MapLibre map. Results are ranked by Haversine distance.
- **Bookings.** Guests request stays; hosts accept or decline. One canonical **booking lifecycle** is derived by the
  coordinator for each reader and drives every screen, the calendar, cancellation and review eligibility
  ([BOOKING_LIFECYCLE.md](docs/BOOKING_LIFECYCLE.md)).
- **Exact pricing.** Every amount is integer micro-units. The listing page shows a labelled estimate and, where escrow
  is available, the coordinator's escrow price for the chosen dates; the payment step points out any change in the
  signed terms ([PRICING.md](docs/PRICING.md)).
- **Messaging** between guest and host on each booking, and **reviews** after a completed stay.
- **Escrow payments (test networks).** A host can accept with escrow. The guest's payment in the listing's own currency unit
  (HHT-GBP, HHT-EUR or HHT-USD) is locked by a Unyt Smart Agreement, then settled (host paid, deposit returned, service
  fee taken once), refunded under the cancellation policy, or held for a dispute
  ([UNYT_INTEGRATION.md](docs/UNYT_INTEGRATION.md)).
- **Executor reconciliation and recovery.** After a crash, stall or restart, the escrow executor re-derives all work
  from Unyt and HoloHomes records, records what already ran, and runs only what is due. Participants can verify every
  execution on Unyt and collect their own payouts ([ESCROW_RECOVERY.md](docs/ESCROW_RECOVERY.md),
  [EXECUTOR_RUNBOOK.md](docs/EXECUTOR_RUNBOOK.md)).
- **Flowsta Vault identity.** A signed-in guest's reviews carry a verifiable identity attestation.

- **Travel Wallet (development wallet).** Per-currency Unyt balances and spending capacity, escrow holdings,
  pending refunds and payouts, payout collection, wallet activity, an account dashboard, first-time onboarding and
  itemised payment breakdowns ([WALLET_UI.md](docs/WALLET_UI.md)). It connects to Unyt agents set up by the devnet or
  the network tools, in a development build; an ordinary installation cannot yet provision a Unyt wallet itself
  ([WALLET_UI.md §5](docs/WALLET_UI.md#5-development-wallet-versus-a-standalone-application-wallet)). Browser
  journeys are tested with Playwright ([LIVE_WALLET_VERIFICATION.md](docs/LIVE_WALLET_VERIFICATION.md)).

**Trusted components.** The escrow executor is a **trusted test executor**: it decides when agreements run and
arbitrates disputes, and locked funds depend on its single key. The pinned Unyt release offers no secondary executor
or participant timeout ([UNYT_RECOVERY_CAPABILITIES.md](docs/UNYT_RECOVERY_CAPABILITIES.md)).

## Requirements

| Component | Version | Notes |
|---|---|---|
| Holochain conductor, `hc`, lair | **0.7.1** | Provided by `nix develop` (Holonix `main-0.7`, conductor pinned to 0.7.1 in `flake.nix`). A 0.7.0 conductor cannot install the hdk 0.7.1 DNAs. |
| hdk / hdi | 0.7.1 / 0.8.1 | Pinned in `Cargo.toml`. |
| Rust | **1.99.0**, with `wasm32-unknown-unknown` | The canonical zome compiler: provided by `nix develop` (pinned in `flake.nix`) and selected by `rust-toolchain.toml` for rustup. Another compiler gives another DNA hash; see [REPRODUCIBLE_BUILDS.md](docs/REPRODUCIBLE_BUILDS.md). |
| Node.js | 24 (22.18+ works) | Tests run TypeScript directly with `node --test`. |
| Unyt hApp | `unyt-sandbox v1.0.0-dev.1` | Downloaded and sha256-verified by `npm run fetch -w unyt`. |

Outside Nix, put a Holochain 0.7.1 conductor on `PATH` or set `HOLOCHAIN_BIN` to it.

## Getting started

```bash
nix develop                      # holochain/hc/lair 0.7.1, rustc 1.99.0, node 24
npm ci                           # exact dependencies from package-lock.json
npm run fetch -w unyt            # pinned Unyt hApp + smart agreement library (sha256-checked)
npm run build:happ               # zomes -> wasm -> workdir/holo_airbnb.happ (canonical flags)
```

`npm run build:happ` works with any `CARGO_TARGET_DIR`, and with the canonical toolchain it reproduces the canonical
DNA, `uhC0k18eo63w7zqkRpSijxb0LnP4RpjoHkssbhYhA3pvy0cAW8Ax4` (`release/dna-identity.json`). For hApps that other
people will run, use the canonical build and its checks ([REPRODUCIBLE_BUILDS.md](docs/REPRODUCIBLE_BUILDS.md),
[RELEASE_PROCESS.md](docs/RELEASE_PROCESS.md)):

```bash
npm run build:canonical          # strict toolchain check; dist/ with hApp, manifest and SHA256SUMS
npm run verify:dna               # the build against release/dna-identity.json (build drift vs integrity change)
npm run verify:reproducible      # two more builds of HEAD from other paths, byte-compared
npm run verify:artefacts -- --happ <file> --manifest <file> --identity   # check supplied artefacts
``` The first Sweettest build compiles the `holochain` crate and
takes around 10 minutes; on a machine with little free RAM, cap the jobs with `CARGO_BUILD_JOBS=4`.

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
npm run test -w ui               # UI: lifecycle presentation, identity isolation, domain contracts, pricing
npm run test -w unyt             # Unyt client: escrow, recovery, financial conservation, domain contracts
npm run typecheck -w unyt        # Unyt client type check (the UI's is part of `npm run build -w ui`)
cargo fmt -p rentals -p agent_linking --check   # coordinator crates only (see KNOWN_LIMITATIONS: DNA hash)
cargo test --workspace           # pure Rust tests and the multi-agent Sweettests (needs build:happ first;
                                 #   on a small machine run one test per process, see KNOWN_LIMITATIONS)
bash scripts/build-legacy-happ.sh   # the pre-acceptance-tag hApp that live suite 11 tests compatibility with
npm run test:live -w unyt        # live suites 01-12 on the real Unyt hApp, one conductor (~50 min; set HC_TMP to a roomy disk)
npm run test:recovery -w unyt    # executor outage and restart suite only (09)
npm run test:network -w unyt     # live suites 13-14: guest, host and executor on independent conductors (~20 min)
```

CI runs the fast checks on every push ([ci.yml](.github/workflows/ci.yml)); the canonical build, the DNA identity
check, Sweettests and live suites in the pinned Nix shell ([integration.yml](.github/workflows/integration.yml)); and
builds on separate runners, byte-compared ([reproducible.yml](.github/workflows/reproducible.yml)).

Heavy jobs (Sweettests, live and network suites) need memory caps on a shared machine: run them one at a time in a
named service, for example `systemd-run --user --unit=hh-<name> -p MemoryMax=6G -p MemorySwapMax=0 …`, with
`CARGO_BUILD_JOBS=2`, and stop them by that name only.

## Layout

```
crates/
  geo_utils/              geohash, H3, Haversine, Euclidean, search-cell planning (pure Rust)
  identity_attestation/   Flowsta-compatible IsSamePerson attestation + signature checks
dnas/rentals/
  workdir/dna.yaml
  zomes/integrity/rentals/        Listing, BookingRequest/Response, Review, PaymentTerms, BookingEvent + validation
  zomes/integrity/agent_linking/  IsSamePerson entry + validation
  zomes/coordinator/rentals/      listings, search, bookings, lifecycle, payments, messages, reviews (+ Sweettests)
  zomes/coordinator/agent_linking/ create_external_link, get_linked_agents, revoke_link
workdir/happ.yaml         the hApp (installed id and bundle name keep the historical `holo_airbnb`)
ui/                       React + MapLibre client; adapters for Holochain, the devnet and a browser mock
unyt/                     Unyt integration: escrow template (Rhai), shared client, devnet, executor,
                          unit, contract, conservation and live tests
release/dna-identity.json the canonical DNA identity CI checks every build against
scripts/                  build-happ.sh, canonical-env.sh (flags, path remapping), build-canonical.sh,
                          release.mjs (manifest, verification), verify-reproducible.sh, build-legacy-happ.sh
docs/                     ALPHA_1, KNOWN_LIMITATIONS, INTEGRATION_REPORT, BOOKING_LIFECYCLE, PRICING,
                          UNYT_INTEGRATION, ESCROW_RECOVERY, UNYT_RECOVERY_CAPABILITIES, EXECUTOR_RUNBOOK,
                          MULTI_CONDUCTOR_TESTING, NETWORK_TOPOLOGY, REPRODUCIBLE_BUILDS, RELEASE_PROCESS,
                          DNA_VERSIONING
```

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| "missing field access" when installing an app | The conductor is 0.7.0. Use `nix develop`, or set `HOLOCHAIN_BIN` to a 0.7.1 binary. |
| `Failed to canonicalize resource path ... rentals.wasm` | An old `build:happ`. Pull, and use `npm run build:happ` (it stages wasm from any `CARGO_TARGET_DIR`). |
| A guest sees **Synchronising** after the host accepted | The host's records have not reached the guest yet. A booking accepted with escrow resolves when its terms arrive; one accepted without escrow is read at once. Only acceptances from an older version can take up to 10 minutes (`docs/BOOKING_LIFECYCLE.md`). |
| **The escrow service is temporarily unavailable** | The executor is offline. Start it with `npm run executor -w unyt`; it reconciles before running anything. |
| Disk fills during live tests | Each conductor uses ~0.5 GB. Set `HC_TMP` (and `TMPDIR`) to a roomy disk. |
| Live suite killed by the OOM killer | Run it in a memory-capped scope; see [ESCROW_RECOVERY.md](docs/ESCROW_RECOVERY.md#testing). |
| Peers cannot see each other's data | They are on different DNA hashes. Everyone must run the same canonical `.happ` ([RELEASE_PROCESS.md](docs/RELEASE_PROCESS.md)); `npm run verify:artefacts` checks a copy. |
| `build:canonical` refuses: rustc … is not the canonical 1.99.0 | Run it in `nix develop`, or let rustup read `rust-toolchain.toml`. Check `RUSTC`/`RUSTUP_TOOLCHAIN` are unset. |
| CI: UNEXPECTED DNA IDENTITY CHANGE | "Build drift": fix the toolchain or flags. "Integrity change": either revert it, or follow [DNA_VERSIONING.md](docs/DNA_VERSIONING.md). |
| `net:join` or `net:operator` refuses a data directory | It belongs to another network or build and is left untouched. Use a new `--data` directory. |

## Location search

Every listing stores its exact `location`, its geohash at precision 9 and its H3 cell at
resolution 9. Validation recomputes both, so a host can't file a listing under the wrong place.

It is also linked from index cells at several levels, and each link tag carries the location:

| Index | Levels | Path |
|---|---|---|
| Geohash | precision 3, 4, 5, 6 | `geohash.<cell>` |
| H3 | resolution 3, 5, 7 | `h3.<cell>` |

Validation also checks those links: they must come from the host, start at one of the
listing's own cells, and carry its real location.

`search_listings { center, radius_km, method: Geohash | H3 | Both }` works like this:

1. **Plan cells.**
   - **Geohash:** use the finest precision whose cell is at least as narrow as the radius, then
     read that cell and its 8 neighbours. Cell width is measured at the poleward edge, since
     longitude cells narrow with latitude.
   - **H3:** use the finest resolution needing at most 3 rings, where
     `k = ⌊1.25 · (r + 2e) / 1.5e⌋` and `e` is the edge length.
2. **Read links.** Tags give each candidate's location without fetching the listing.
3. **Filter and sort.** Keep candidates within the Haversine radius, nearest first.
4. **Fetch.** Get the latest version of each match and drop archived listings.

The output reports `coverage_complete: false` when the radius is too big for the coarsest
index level, since matches may then be missing. That limit is about 167 km for H3 anywhere. For
geohash it's 156 km at the equator, shrinking to about 118 km in Lisbon and 74 km at 60°N, so
`Both` stays complete up to about 167 km.
A unit test checks both plans against thousands of points around six locations: the equator,
Lisbon, Oslo, Sydney, Reykjavik, and the antimeridian.

**Distances:**
- `haversine_km` is great-circle distance on a sphere of radius 6371.0088 km.
- `euclidean_km` is straight-line distance on an equirectangular projection (longitude scaled by
  `cos(mean latitude)`). Raw Euclidean distance over degrees is meaningless away from the
  equator. The projected version is within about 0.5% of Haversine at city scale, and drifts over
  hundreds of km and near the poles.

`distance_between` and `encode_location` are exposed for UI previews.

## Bookings and reviews

What the network enforces, because it's in integrity validation:
- A booking request points at a listing's original create action. The guest isn't the host, the
  stay is 1–365 nights, and there are 1–50 guests.
- Only the listing's host can author a `BookingResponse`. Responses and reviews can't be edited
  or deleted.
- A review must be written by the guest who made the booking, for a booking the host accepted.
  Its action timestamp must fall after check-out, and the rating must be 1–5.
- If a review carries `identity_link_hash`, that attestation must include the reviewer and both
  of its signatures must verify.
- A listing's location can never change.

Where a booking stands (requested, awaiting payment, confirmed, cancellation pending, expired,
completed, disputed…) is one **lifecycle** that the coordinator derives for the calling agent on every
read. It is never stored. Every screen, the calendar, cancellation and review eligibility use it.
See [docs/BOOKING_LIFECYCLE.md](docs/BOOKING_LIFECYCLE.md) for the states, permissions and guarantees.

What the coordinator checks, using that lifecycle:
- **Cancellation route.** `cancel_booking` handles bookings with no escrow payment. A paid escrow booking
  is cancelled through its Unyt agreement and recorded with `record_escrow_cancellation`; it shows as
  "cancellation pending" until the escrow executor refunds it under the policy.
- **Review eligibility.** No reviews of requests, expired or unpaid reservations, bookings cancelled
  before a stay, unsettled stays, or open disputes.
- **Held dates.** Only bookings whose lifecycle holds dates (awaiting payment, confirmed, …) block the
  calendar or a new acceptance. Expired and cancelled ones release them.

Best-effort only:
- **Double booking.** When a host accepts, the coordinator checks the host's own source chain
  for overlapping accepted bookings. Only the host can author valid responses, so this local read
  is complete for a single device.
- **One review per booking.** Two devices racing could both pass this check, because validation
  can't prove that no other review exists.

## Identity and sign-in (Flowsta Vault)

ProofPoll's sign-in comes from [Flowsta Vault](https://github.com/WeAreFlowsta/flowsta-vault-app),
a desktop key manager, via the [`@flowsta/holochain`](https://github.com/WeAreFlowsta/flowsta-sdk)
SDK. ProofPoll pins Holochain 0.6 and depends on a `flowsta-agent-linking` crate that isn't
publicly available. So this repo ports the public, Apache-2.0 `agent_linking` zome from
[flowsta-identity-dna](https://github.com/WeAreFlowsta/flowsta-identity-dna) to Holochain 0.7,
keeping it wire-compatible:
- the same zome name and entry shape
- the same 78-byte payload: both raw 39-byte agent keys, sorted
- the same `create_external_link` input

The Vault signs that payload **raw** (checked against its `/link-identity` handler), so
verification uses `verify_signature_raw`.

UI flow:

```ts
import { linkFlowstaIdentity, getVaultStatus } from '@flowsta/holochain';
import { decodeHashFromBase64, encodeHashToBase64 } from '@holochain/client';

const { payload } = await linkFlowstaIdentity({
  appName: 'HoloHomes',
  clientId: import.meta.env.VITE_FLOWSTA_CLIENT_ID,   // register at dev.flowsta.com
  localAgentPubKey: encodeHashToBase64(myAgentPubKey),
});

await client.callZome({
  role_name: 'rentals',
  zome_name: 'agent_linking',
  fn_name: 'create_external_link',
  payload: {
    external_agent: decodeHashFromBase64(payload.vaultAgentPubKey),
    external_signature: Uint8Array.from(atob(payload.vaultSignature), c => c.charCodeAt(0)),
  },
});
```

`create_review` attaches the guest's newest active attestation automatically.
`get_reviews_for_listing` reports each reviewer's `flowsta_identity` and a
`verified_review_count`. Revoking the attestation removes the badge.

**What this proves, and what it doesn't:**
- **It proves** that the reviewer's agent key and a Flowsta identity were controlled by the same
  person when they linked. It also gives one identity across devices, which raises the cost of
  sock-puppet reviews.
- **It doesn't prove** legal identity. It isn't KYC or a government ID check. That would need a
  verifiable-credential issuer layered on top.

Signing documents (for example, a rental agreement PDF) is available through the SDK's
`signDocument()`. It records a signature over the file's SHA-256 on Flowsta's own signing DHT,
not on this DNA.

Browser notes: Safari, Brave and phones can't reach the Vault on localhost. The SDK offers relay
login for those cases.

## Planned (not in Alpha 1)

- Standalone wallet provisioning: a Unyt cell, network membership and credit limit for an ordinary installation, so
  the Travel Wallet works outside development builds ([WALLET_UI.md](docs/WALLET_UI.md)).
- Escrow outside the devnet: a production executor with managed keys, and actual HoloFuel pricing.
- Independent escrow recovery, which needs an upstream Unyt capability
  ([UNYT_RECOVERY_CAPABILITIES.md](docs/UNYT_RECOVERY_CAPABILITIES.md)).
- Host-to-guest reviews.
- Network-enforced (integrity) escrow review rules. These need an integrity schema change and so a new DNA hash; see
  [docs/BOOKING_LIFECYCLE.md](docs/BOOKING_LIFECYCLE.md#reviews).
- Sharding very busy coarse index cells.
- Flagging reviews from agents linked to the host's own identity.
- A membrane, if the network shouldn't be open to everyone.
- Packaging as a desktop app (Kangaroo-Electron).
