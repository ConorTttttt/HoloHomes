# HoloAirBNB

A peer-to-peer rental booking hApp on **Holochain 0.7** (hdk 0.7.1 / hdi 0.8.1; needs a 0.7.1 conductor).

- Hosts publish listings. Each one gets a **geohash** and an **Uber H3** cell, and is indexed
  at several precisions of each.
- Guests search by radius using a geohash neighbourhood, an H3 `grid_disk`, or both. Results
  are ranked by **Haversine** distance, and **Euclidean** distance is returned alongside.
- Guests request bookings, hosts accept or decline, and guests review stays once they've ended.
- Sign-in is through **Flowsta Vault**, the same identity system ProofPoll uses. A signed-in
  guest's reviews carry a verifiable identity attestation.

- Bookings can be paid in **HHT test credits** through a **Unyt Smart Agreement**. The agreement locks the guest's
  payment, then settles it, refunds it or holds it for a dispute. This runs on a private test network with a trusted
  test executor, and HHT has no real monetary value. See [docs/UNYT_INTEGRATION.md](docs/UNYT_INTEGRATION.md).
- If the escrow executor crashes, stalls or restarts, its next pass re-derives every outstanding operation from Unyt
  and HoloHomes, records what already ran, and runs only what is due. Guests and hosts can verify the money outcome
  on Unyt and collect their own payouts. The pinned Unyt release does **not** allow a second executor or a participant
  timeout, so locked funds still depend on the one executor key. See [docs/ESCROW_RECOVERY.md](docs/ESCROW_RECOVERY.md),
  [docs/UNYT_RECOVERY_CAPABILITIES.md](docs/UNYT_RECOVERY_CAPABILITIES.md) and
  [docs/EXECUTOR_RUNBOOK.md](docs/EXECUTOR_RUNBOOK.md).
- The HoloFuel reference price shown at booking is **demo pricing**: the HOT token price from CoinGecko, published
  by a Unyt pricing oracle agent. **TODO(release): upgrade to actual HoloFuel pricing before the actual release.**

## Layout

```
crates/
  geo_utils/              geohash, H3, Haversine, Euclidean, search-cell planning (pure Rust)
  identity_attestation/   Flowsta-compatible IsSamePerson attestation + signature checks
dnas/rentals/
  workdir/dna.yaml
  zomes/integrity/rentals/        Listing, BookingRequest, BookingResponse, Review + validation
  zomes/integrity/agent_linking/  IsSamePerson entry + validation
  zomes/coordinator/rentals/      listings, search, bookings, reviews (+ Sweettests in tests/)
  zomes/coordinator/agent_linking/ create_external_link, get_linked_agents, revoke_link
workdir/happ.yaml
unyt/                     Unyt integration: escrow template (Rhai), shared client, devnet,
                          test executor, unit + live tests (see docs/UNYT_INTEGRATION.md)
```

## Commands

```bash
nix develop                 # Holonix main-0.7: hc, holochain, rust, node 24
npm run build:happ          # build zomes to wasm and pack workdir/holo_airbnb.happ
npm run test:geo            # geo unit tests (fast, no conductor)
npm test                    # build, pack, then run everything including Sweettests
npm run test:live -w unyt   # booking escrow on the real Unyt hApp (needs HOLOCHAIN_BIN=holochain 0.7.1)
npm run devnet -w unyt      # local HoloHomes Test network; then `npm run dev -w ui`, open ?devnet=guest
npm run test:recovery -w unyt   # escrow recovery and executor-outage tests on real Unyt (TESTs 1–16)
npm run recovery:status -w unyt # read-only: outstanding escrow work and verified outcomes on the devnet
```

The first Sweettest build compiles the `holochain` crate and takes around 10 minutes.
On a machine with little free RAM, cap the parallel jobs: `CARGO_BUILD_JOBS=4 npm test`.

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
  appName: 'HoloAirBNB',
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

## Not done yet

- A UI. Qwik (as in ProofPoll) or Svelte, packaged with Kangaroo-Electron.
- Independent escrow recovery (a second executor, or a guest reclaim after a deadline). This needs Unyt capabilities
  the pinned release lacks; see [docs/UNYT_RECOVERY_CAPABILITIES.md](docs/UNYT_RECOVERY_CAPABILITIES.md#what-unyt-would-need-for-independent-recovery).
- Host-to-guest reviews, and messaging, which could use ProofPoll's encrypted-entry pattern.
- Network-enforced (integrity) escrow review rules. These need an integrity schema change and so a
  new DNA hash; see [docs/BOOKING_LIFECYCLE.md](docs/BOOKING_LIFECYCLE.md#reviews).
- Sharding very busy coarse index cells.
- Flagging reviews from agents linked to the host's own identity.
- A membrane, if the network shouldn't be open to everyone.
