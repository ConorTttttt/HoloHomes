# Architecture notes

How HoloHomes stores, finds and checks its data. For the booking states see
[BOOKING_LIFECYCLE.md](BOOKING_LIFECYCLE.md), for prices [PRICING.md](PRICING.md), and for escrow
[UNYT_INTEGRATION.md](UNYT_INTEGRATION.md).

## Components

| Component | Where | What it does |
|---|---|---|
| `rentals` DNA | `dnas/rentals/` | Integrity zomes `rentals` and `agent_linking`, which define and validate every entry and link. Coordinator zomes with the same names hold listings, search, bookings, lifecycle, payments, private messages ([PRIVATE_MESSAGING.md](PRIVATE_MESSAGING.md)) and reviews. The integrity zomes fix the DNA hash ([DNA_VERSIONING.md](DNA_VERSIONING.md)). |
| UI | `ui/` | React and MapLibre client. Adapters for a Holochain conductor, a development devnet and a browser-only mock. |
| Unyt integration | `unyt/` | The escrow Smart Agreement template (Rhai), the shared TypeScript client, the executor, the devnet, the network tools, and the unit, contract and live tests. |
| Pure crates | `crates/` | `geo_utils` (geohash, H3, distances, search planning) and `identity_attestation` (Flowsta-compatible attestation checks). |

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
See [BOOKING_LIFECYCLE.md](BOOKING_LIFECYCLE.md) for the states, permissions and guarantees.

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

HoloHomes' sign-in comes from [Flowsta Vault](https://github.com/WeAreFlowsta/flowsta-vault-app),
a desktop key manager, via the [`@flowsta/holochain`](https://github.com/WeAreFlowsta/flowsta-sdk)
SDK. Flowsta's existing Holochain integrations pin Holochain 0.6 and depend on a `flowsta-agent-linking`
crate that isn't publicly available. So this repo ports the public, Apache-2.0 `agent_linking` zome from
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

## Writes, payouts and the network (Alpha 1.1)

- **Per-cell write lanes** (`unyt/lib/writeLane.ts`). Every write a page makes to one cell (its HoloHomes cell, its
  Unyt cell) goes through one lane: one write in flight per cell, a person's actions ahead of background work
  (message sync, delivery receipts, read markers, arrival delivery, payout collection), and repeated background
  writes of the same kind coalesced. Independent cells keep their own lanes, so the host's Unyt collection never
  waits for the guest's HoloHomes messages. A person's action waits for at most the one write already running.
  Retries are limited to errors that wrote nothing (head moved, missing dependency).
- **Payout reconciliation** (`unyt/lib/recovery.ts`, `reconcilePayouts`). "Paid" is three states: *owed* (a verified
  settlement RAVE allocates it), *visible* (the receiver's conductor lists it incoming), *collected* (the receiver's
  own receipt is on its own chain). The escrow panel and the wallet derive all three for every receiver and keep
  collecting until nothing is outstanding ([FINANCIAL_RECONCILIATION.md](FINANCIAL_RECONCILIATION.md)).
- **Network settings for test networks** (`unyt/lib/conductor.ts`, `NETWORK_DEFAULTS`): bootstrap poll 10 s,
  republish interval 20 s, agent-info refresh 15 s, Holochain's request timeout and gossip. Measured in
  [NETWORK_RELIABILITY.md](NETWORK_RELIABILITY.md).
