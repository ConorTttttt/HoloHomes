# HoloHomes

A peer-to-peer rental booking hApp on **Holochain 0.7** (hdk 0.7.0 / hdi 0.8.0).

- Hosts publish listings. Each one gets a **geohash** and an **Uber H3** cell, and is indexed
  at several precisions of each.
- Guests search by radius using a geohash neighbourhood, an H3 `grid_disk`, or both. Results
  are ranked by **Haversine** distance, and **Euclidean** distance is returned alongside.
- A listing publishes only its **area**. The exact address goes, encrypted, to guests the host
  accepts.
- Guests request bookings, hosts accept or decline, and guests review stays once they've ended.
  Only the two of them can read a request.
- Users can link a **Flowsta Vault** key, the same identity system ProofPoll uses.

Read [Privacy and security limits](#privacy-and-security-limits) before putting real homes on it.

Payments are out of scope for now.

## Layout

```
crates/
  geo_utils/              geohash, H3, Haversine, Euclidean, search-cell planning (pure Rust)
  identity_attestation/   Flowsta-compatible IsSamePerson attestation + signature checks
dnas/rentals/
  workdir/dna.yaml
  zomes/integrity/rentals/        listings, photos, bookings, reviews + validation
  zomes/integrity/agent_linking/  IsSamePerson entry + validation
  zomes/coordinator/rentals/      listings, search, bookings, reviews (+ Sweettests in tests/)
  zomes/coordinator/agent_linking/ create_external_link, get_linked_agents, revoke_link
  test_zomes/hostile_peer/        test only: writes data the app never would
ui/                       Vite + TypeScript + Leaflet
workdir/happ.yaml
```

## Commands

```bash
nix develop                 # Holonix main-0.7: hc, holochain, rust, node 24
npm start                   # two agents, each with its own window
npm run build:happ          # build zomes to wasm and pack workdir/holo_airbnb.happ
npm run test:geo            # geo unit tests (fast, no conductor)
npm test                    # build, pack, then run everything including Sweettests
```

The first Sweettest build compiles the `holochain` crate and takes around 10 minutes.
On a machine with little free RAM, cap the parallel jobs: `CARGO_BUILD_JOBS=4 npm test`.

`tests/hostile_peers.rs` replays attacks that once worked, through a modified peer. Run it after
any change to validation. Changing an integrity zome changes the DNA hash, which after release
means a new, empty network.

`@holochain/client` and `hc-spin` are pinned: client 0.21.2 and later send capability grants in a
form that the Holochain 0.7.0 conductor used here rejects.

## Location search

A listing's public `location` is the centre of the H3 resolution 7 cell its home is in, an area
about 2.5 km across. Every home in that cell publishes the same point, and validation rejects
anything finer. The listing also stores the geohash (precision 6) and H3 cell (resolution 7) of
that point, which validation recomputes. So distances are approximate, by up to about 1.5 km.

It is also linked from index cells at several levels, and each link tag carries the location:

| Index | Levels | Path |
|---|---|---|
| Geohash | precision 3, 4, 5, 6 | `geohash.<cell>` |
| H3 | resolution 3, 5, 7 | `h3.<cell>` |

Validation also checks those links: they must come from the host, start at one of the
listing's own cells, and carry its published location.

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

Requests and replies are encrypted between the guest's and host's agent keys (NaCl box, X25519 with
XSalsa20-Poly1305). The host's address is kept as a private entry on their own source chain until
they accept a booking.

What the network enforces, because it's in integrity validation:
- A booking request points at a listing's original create action, isn't from the host, and is at
  most 12 KB. Nobody else can read it, so validation can't check what's inside; the host's
  coordinator does, and shows anything unreadable as a request that can only be declined. Nor can
  it check that a host accepted the dates the guest asked for; the UI warns the guest if not.
- Requests, responses and reviews can't be edited or deleted.
- Only the listing's host can author a `BookingResponse`. Accepting publishes the stay: 1–365
  nights, at most 730 days ahead.
- A review must be written by the guest who made the booking, for a booking the host accepted.
  Its action timestamp must fall after check-out, and the rating must be 1–5.
- If a review carries `identity_link_hash`, that attestation must include the reviewer and both
  of its signatures must verify.
- A listing's location can never change, and an update must be of that same listing, by its host.
- Photos are JPEGs of at most 400 KB and 2048 px a side, with no Exif or similar block in the header, from the host.

What the coordinator does on a best-effort basis:
- **Double booking.** When a host accepts, the coordinator checks the host's own source chain
  for overlapping accepted bookings. Only the host can author valid responses, so this local read
  is complete for a single device.
- **One review per booking.** Validation can't prove that no other review exists, so extra ones
  can be written, but readers count only one per booking.
- **Flooding.** The host sees at most 5 unanswered requests per guest and 100 in total, with a
  count of the rest.

## Privacy and security limits

What everyone on the network can see:
- Titles, descriptions, photos and areas of listings, and reviews.
- That an agent key asked about a listing, when, and roughly how long the message was. If accepted, the stay's dates too, which the
  calendar and review rules need. Keys aren't names, but one key's activity can be linked together,
  and to a Flowsta key if its owner links one.
- DHT data can't be reliably erased. Archiving hides a listing; it doesn't delete it.

What it can't prevent:
- **Made-up stays.** A host can create a second key, book their own place, and review it. Agents
  set their own timestamps, so the stay needn't even have passed. Ratings aren't evidence that
  someone stayed there.
- **Many keys.** Limits are per key and keys are free, so a determined attacker can still fill an
  inbox. A membrane is the fix if the network shouldn't be open to everyone.
- **Fake listings.** Nothing checks that a host has the home, or that the area is right.
- **Leaked keys.** Encryption has no forward secrecy: whoever gets an agent's key can read all of
  its past requests and replies.

Outside services: map tiles come from openstreetmap.org, which sees your IP address and the parts
of the map you view. Place searches go to photon.komoot.io, but only when submitted; points picked
on the map aren't looked up. A Content-Security-Policy in `ui/index.html` blocks everything else.

## Linking a Flowsta key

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
`get_reviews_for_listing` reports it as each review's `linked_identity`, until the guest revokes it.

**What this proves, and what it doesn't:**
- **It proves** that the reviewer's agent key and the linked key were controlled by the same person
  when they linked.
- **It doesn't prove** that the other key came from Flowsta. The Vault adds no signature of its
  own, so anyone can generate a key and link it. The UI therefore shows no "verified" badge.
- **It doesn't prove** legal identity. It isn't KYC or a government ID check. That would need a
  verifiable-credential issuer layered on top.

Signing documents (for example, a rental agreement PDF) is available through the SDK's
`signDocument()`. It records a signature over the file's SHA-256 on Flowsta's own signing DHT,
not on this DNA.

Browser notes: Safari, Brave and phones can't reach the Vault on localhost. The SDK offers relay
login for those cases.

Set `VITE_SIMULATED_VAULT=true` in `ui/.env` to try linking without a Vault. It only works in
development builds.

## Not done yet

- Packaging, for example with Kangaroo-Electron.
- Cancellations, host-to-guest reviews, and messaging.
- Sharding very busy coarse index cells.
- Flagging reviews from agents linked to the host's own identity.
- A membrane, if the network shouldn't be open to everyone.
