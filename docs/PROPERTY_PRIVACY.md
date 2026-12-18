# Property location privacy

Status: **experimental**, branch `feat/private-property-locations`. This branch changes the rentals integrity zome,
so it produces a **new DNA** (a new network). Alpha 1 (`release/dna-identity.json`, `uhC0k18eo63w…`) is unchanged and
still publishes exact locations. Migration is covered in [LOCATION_MIGRATION.md](LOCATION_MIGRATION.md), and the
delivery of addresses to guests in [PRIVATE_ARRIVAL_INFORMATION.md](PRIVATE_ARRIVAL_INFORMATION.md).

## Summary

- A listing publishes a **public area**: a coarse H3 cell (resolution 7 by default; 6 or 5 for sparse areas) and that
  cell's centre. Every public coordinate, geohash, H3 cell, index link, link tag and search distance is derived from the
  public area, and **integrity validation enforces it**: a listing whose `location` is not exactly its cell's centre,
  or whose cell is finer than resolution 7, is invalid.
- The exact point, street, number, unit, postcode, and arrival, parking and directions text live in a **private
  entry** (`PropertyPrivateDetails`, `visibility = "private"`) on the host's own source chain. Door and key codes live
  in a second private entry (`PropertyAccessDetails`), released on their own schedule.
- A confirmed guest receives the details as **ciphertext sealed to the guest's agent key** and published on the DHT.
  Any peer may hold the ciphertext. Only the guest's conductor can open it.
- Search remains useful: discovery, radius search, map browsing and the "Where you'll be" map work on the public
  area. Distances are approximate, to within the area's radius.

## 1. Exposure inventory (Alpha 1, before this branch)

Each item names where the data lived on Alpha 1 and what this branch does with it.

| # | Where | What was exposed (Alpha 1) | This branch |
|---|---|---|---|
| 1 | `Listing.location` (public entry) | The exact point the host placed, to the metre | The public area centre only (validated) |
| 2 | `Listing.geohash` | Precision 9 (about 5 m) of the exact point | Precision 9 **of the public centre**: it names the centre, not the home |
| 3 | `Listing.h3_cell` | Resolution 9 (about 0.1 km²) of the exact point | The public area cell, resolution 7, 6 or 5 (validated) |
| 4 | Geohash index paths (`geo.gh.<prefix>`) and their links | Prefixes 3–6 of the exact point: precision 6 is about 1.2 × 0.6 km | Prefixes of the public centre |
| 5 | H3 index paths (resolutions 3, 5, 7) and their links | The exact point's resolution 7 cell (about 5 km²) | Cells of the public centre (its resolution 7 cell is the public cell or its centre child) |
| 6 | `GeoIndexTag { location }` link tags | The exact point, in every index link's tag | The public centre |
| 7 | Search results (`ListingMatch.haversine_km`, `euclidean_km`) | Distance to the exact point: trilateration from three searches recovered the home | Distance to the centre; `public_area_radius_km` added |
| 8 | Entry updates (`update_listing`) | Old versions stay on the DHT; the location was immutable, so no new exposure | The public area is immutable (validated); private corrections never touch the public entry |
| 9 | `encode_location` extern | Returned the exact point's precise cells | Returns the public area only |
| 10 | `neighborhood` label | Reverse-geocoded from the exact pin: a hamlet or a street-level place name can be finer than the area | **Still the case** (frontend requirement F4) |
| 11 | Titles, descriptions, photos, reviews | Free text and pictures can name the street or show the house | **Unchanged**: content, not location data (limitation L6) |
| 12 | `BookingRequest.message`, `BookingMessage.body` | Public entries: an address typed into a message is public | Unchanged on this branch (limitation L5). **Resolved on `feat/private-messaging`**: messages and booking notes are end-to-end encrypted ([PRIVATE_MESSAGING.md](PRIVATE_MESSAGING.md)) |
| 13 | Browser geocoding (Photon, `photon.komoot.io`) | The address query and the exact pin go to a third party | **Unchanged** (limitation L7) |
| 14 | UI | The explore map, the host views and `approxArea` drew from the exact point | The UI only ever receives the public area from listing data; the "Where you'll be" map draws the listing's own cell |
| 15 | Browser storage | The mock adapter persists its whole state in `localStorage` (`holohomes:dht-mock:v3`) | The mock now keeps hosts' private details there too; this applies to the browser preview only. The live adapter stores no private details in the browser |
| 16 | Diagnostics (`unyt/devnet/diagnose.ts`) | Already redacts addresses, titles and message text | Unchanged; private details are never fetched by diagnostics |
| 17 | Logs and test output | Sweettests and e2e tests print listing records | Records hold the public area only |
| 18 | Source-chain history | The Alpha 1 DNA keeps every exact location in history permanently | See [LOCATION_MIGRATION.md](LOCATION_MIGRATION.md): this cannot be undone on that network |

Items 1–7 together meant that **any peer could read every home's exact location**, without any booking.

## 2. Public data

```text
Listing.location               = round6(centre(h3_cell))      // f64 lat/lng, 6 decimals
Listing.h3_cell                = cell(exact, r), r in {7, 6, 5}
Listing.public_area_resolution = r
Listing.geohash                = geohash(Listing.location, 9)
index links and tags           = derived from Listing.location
```

`validate_listing` (integrity) checks every line of this, except that the cell contains the home, which validation
cannot know. `validate_listing_update` keeps `location`, `h3_cell` and `public_area_resolution` fixed.

The public area is **deterministic**: the same home always gives the same area, and every home in a cell gives the
same public data. No random offset is applied, so there is nothing for repeated observation to average away. The public
centre carries no information about where in the cell the home is.

### Choosing the resolution

| Resolution | Average cell area | Average edge | Home to centre (worst case) | Use |
|---|---|---|---|---|
| 7 (default) | 5.2 km² | 1.4 km | about 1.5 km | Towns and cities |
| 6 | 36 km² | 3.7 km | about 4 km | Villages, sparse suburbs |
| 5 | 253 km² | 9.9 km | about 10.5 km | Isolated rural homes |
| 8 (refused) | 0.74 km² | 0.53 km | about 0.6 km | Too fine: a few streets |
| 9 (refused) | 0.10 km² | 0.20 km | about 0.2 km | Identifies a block |

These figures come from h3-js. Examples, as (distance from the home to the centre, cell radius) for resolution 7:

- London (Kentish Town): 0.91 km, 1.38 km.
- Lisbon (Alfama): 0.87 km, 1.50 km.
- Highlands: 1.10 km, 1.36 km.
- Quito: 1.13 km, 1.52 km.

### Rural and sparse areas

A public area hides a home only among the other homes in the same cell. Resolution 7 in a city cell holds thousands
of dwellings. In the countryside, the same cell may hold one farmhouse, and the area plus a photo then identifies it.

- The zome accepts 7, 6 or 5 and refuses anything finer. It cannot count dwellings, so it cannot pick the resolution.
- **Frontend requirement F3:** offer 6 or 5 when the pin is outside a built-up area, and explain the trade-off. A
  heuristic is the geocoder's place type: hamlet, isolated dwelling or farm.
- Even resolution 5 (about 250 km²) does not protect a home that its photos, title or reviews describe. That is limitation
  L6, and the host's choice.
- Choose the resolution **before publishing**. It is part of the immutable public area: a coarser area later means a
  replacement listing. The finer area stays in the DHT history.

## 3. Private data

| Entry | Visibility | Holds | Who can read it |
|---|---|---|---|
| `PropertyPrivateDetails` | private (host's chain only) | exact point; street, number, unit, postcode, locality, country; arrival, parking, directions; the address release rule; a 32-byte random salt | The host's conductor |
| `PropertyAccessDetails` | private | Access instructions (door or key-safe codes); release hours before check-in; a salt | The host's conductor |
| `ArrivalInfoDelivery` | public **ciphertext** | One version of the address or the access details, sealed to the guest's key | Anyone can store it; only the guest can open it |
| `ArrivalInfoAcknowledgement` | public | The guest's acknowledgement of a corrected address (hashes only) | Anyone |

How a private entry is stored:

- **Only the record's action is published.** The action carries the entry hash, but the entry is stored only on the
  author's chain.
- **The salt** makes that hash unguessable. Without it, anyone could hash a candidate address and compare.
- **Integrity validation** of a private entry runs only on the author's own conductor, when they commit it, because
  validators receive no content. The rules (the point inside the public cell, field lengths, release hours) therefore
  protect the host from mistakes. They are not a network guarantee.

There is **no central address database**. Each host's details exist only on that host's conductor, plus sealed copies
for their confirmed guests.

## 4. Search and maps: accuracy

- **Radius search** finds listings whose public centre lies within the radius. A home up to one cell radius outside
  the circle can appear in the results, and one up to one cell radius inside it can be missed.
  - With the default 1.4 km area, a search radius below about 3 km is imprecise. The UI accepts radii down to 1 km;
    for those, frontend requirement F2 asks it to search at least the area radius plus the requested radius.
  - Users who want "near X" should widen the radius by the listing's `public_area_radius_km`. The UI shows distances as
    "about".
- **Distance** in results is to the centre. It is right to within the area radius.
- **Map pins:**
  - **Explore map:** a pin stands at the area centre. Listings in the same cell share one pin position; the UI should
    cluster them (frontend requirement F2).
  - **"Where you'll be":** a circle covering the listing's own cell, never a pin.
- **Cell indexes:**
  - **H3 index (resolutions 3, 5 and 7):** the public cell is resolution 7, 6 or 5. The resolution 7 index of a centre
    is the public cell itself or its centre child, so H3 search keeps working at every level.
  - **Geohash index:** it is built from the centre, so a listing is indexed in the geohash cells that contain its
    centre. That is the same behaviour as before, applied to a moved point.

## 5. Limitations

- **L1. Alpha 1 history.** The Alpha 1 network keeps exact locations permanently. Nothing on this branch changes that;
  see [LOCATION_MIGRATION.md](LOCATION_MIGRATION.md).
- **L2. The area is not anonymity.** A sparse cell can hold a single home. The host chooses the resolution (section 2).
- **L3. Private-entry validation binds only the author.** Other agents cannot check a private entry, because they never
  see it. The DHT therefore cannot prove that a host's private address is inside the public area.
  - The guest's conductor checks it after decrypting: `get_arrival_info` reports `Unavailable` for an address outside
    the booked listing's public area.
  - The host's own coordinator also refuses such an address in `set_private_property_details`.
- **L4. Delivered copies are permanent.** A sealed delivery can be deleted, but a guest who opened it keeps what they
  read. See [PRIVATE_ARRIVAL_INFORMATION.md](PRIVATE_ARRIVAL_INFORMATION.md#what-cannot-be-withdrawn).
- **L5. Message text is public.** `BookingRequest.message` and `BookingMessage.body` are public entries. An address
  typed into a message is public. The arrival flow exists so that nobody needs to. The follow-up branch
  `feat/private-messaging` removes this limitation: messages and booking notes are sealed between guest and host, and
  validation refuses text in the public fields ([PRIVATE_MESSAGING.md](PRIVATE_MESSAGING.md),
  [COMMUNICATION_PRIVACY.md](COMMUNICATION_PRIVACY.md)).
- **L6. Content can reveal a location.** Titles, descriptions, photos (and their EXIF data, if a client uploads
  originals) and reviews can identify a home. That is outside the zome's control.
- **L7. External geocoding.** Komoot's Photon service receives:
  - the host's address search queries;
  - their exact pin, in reverse lookups;
  - guests' place searches.

  It is a third party. Production needs a self-hosted or contracted geocoder; the browser should contact it only for
  host location setup.
- **L8. The neighbourhood label** is reverse-geocoded from the exact pin, and can name a place smaller than the area
  (frontend requirement F4).
- **L9. Search edge effects**, as section 4 describes.

## 6. Frontend requirements

- **F1.** Use the public adapter calls for listing pages, search and maps. Use the private calls
  (`getMyPrivatePropertyDetails`, `getArrivalInfo`, …) only in the host's own listing settings and in the guest's
  booking page. Never pass private types to public components. Types: `ui/src/adapters/privateLocation.ts`.
- **F2.** Cluster explore-map pins that share a public centre. Label distances "about N km". When the person asks for
  a small radius, search `radius + public area radius` (about 1.5 km at resolution 7) so that homes at the edge are
  found, and sort by distance.
- **F3.** Offer resolution 6 or 5 for rural homes before publishing, explaining that it cannot be refined later.
- **F4.** Build the public area label from the town or city and country (`PlaceAddress.city`, `country`), or by
  reverse-geocoding the public centre. Never use the exact pin's neighbourhood when it is smaller than the area.
- **F5.** Collect street, number, unit and postcode in the wizard as **private** fields, sent in `private_details`.
  - Today `createListing` sends only the locality and country it already knows.
  - Hosts add the rest in a private-details form that calls `setPrivatePropertyDetails`. That form remains to be built.
- **F6.** Hosts enter access codes separately (`setAccessDetails`), with the release-hours choice.

## 7. Verification

Results recorded on 2026-12-17 on this branch, with Holochain 0.7.1 and rustc 1.99.0. Heavy suites ran one at a time,
in memory-capped services, one Sweettest per process.

| Suite | Result | Notes |
|---|---|---|
| Canonical build (`npm run build:canonical`), twice | DNA `uhC0kUoqXkQdsKHOn8sh2oidvbLsnozMkD8MoD_ib-2z5OneQ80Be`, hApp sha256 `3ae413a0…9d53`, both times | Matches `release/experimental/private-locations-dna-identity.json`. `agent_linking_integrity` is byte-identical to Alpha 1.1 |
| `cargo test -p geo_utils` | 9 / 9 | public areas: stable, coarse, contain the home |
| `cargo test -p rentals_integrity` | 8 / 8 | 3 new: private details must lie in the area, salt and field bounds, access bounds |
| `cargo test -p rentals --lib` | 36 / 36 | 2 new: correction materiality, release times |
| Sweettests (all files, one test per process) | 22 / 22 | `private_locations` 4 (below), plus the existing `geo_search`, `availability`, `bookings`, `identity`, `pricing`, `lifecycle` and `v2_features` tests, adapted to the public area |
| `private_locations::public_listing_and_index_reveal_only_the_area` | pass | Scans every DHT op an unrelated peer, and a guest without a booking, holds (`dump_full_cell_state`) for: the exact coordinates (as f64 bytes and as text), the precise geohash and the resolution 8 and 9 cells, the street, postcode, instructions and access code. None found. Positive controls confirm the scan sees the listing and its public cell |
| `private_locations::escrow_booking_receives_details_only_once_confirmed` | pass | Pending, awaiting payment and authorised-but-not-locked bookings get nothing. After the lock the address is delivered and access is scheduled, then delivered. An unrelated agent is refused locally and through the host's remote entry point (provenance check). Private functions are not remotely callable (no capability). The executor and peers hold only ciphertext. A correction gives version 2 and needs acknowledgement |
| `private_locations::non_escrow_cancelled_and_expired_bookings` | pass | Non-escrow acceptance delivers. Cancellation withdraws and shows `NoLongerAvailable`. Expired and declined bookings never deliver |
| `private_locations::offline_participants_restarts_and_replacement_listings` | pass | Guest offline at delivery; host offline while the guest reads; `HostUnreachable`; restarts; a replacement listing in another area leaves the old booking's address intact. The first run failed because the restarted conductor's network was not yet ready (`Connection attempted before home relay URL is known`); the test now retries that transient error only |
| Live, independent conductors with Unyt escrow (`unyt/test/live/15-private-arrival.test.ts`) | 2 / 2 | Three conductor processes and a separate executor process. Nothing is shared before the lock. After it, the guest's `call_remote` makes the host deliver, and the sealed address and codes reach the guest in about 2.7 s. The executor is refused. Ledgers are unchanged by sharing |
| Browser live e2e on the experimental hApp (`scripts/e2e.sh live`, `live-manual`) | 9 / 9 | Booking, cancellation, dispute, currency isolation, price change and pending-refund flows with real Unyt settlement and conservation: the financial invariants hold on the new DNA |
| Browser mock e2e (`scripts/e2e.sh mock`) | 10 / 10 | |
| UI unit tests | 128 / 128 | new: `publicArea.test.ts`, area-map tests, mock privacy tests |
| UI `tsc` and `vite build` | pass | |
| Unyt unit tests | 89 / 89 | |
| `scripts/package-alpha.sh` with the experimental identity declared | refused, nothing written | |

These were **not run**:

- the Unyt live suites 01–14 (including `test:network` 13–14) against the new DNA;
- the GitHub workflows, whose identity steps will report the experimental identity because `release/experimental/ACTIVE`
  is present;
- a physical multi-machine network test.

## 8. Alpha 1.1 integration checks

- **Hidden properties.** Hiding a property (status Archived) removes it from search and the map for everyone else.
  It does not withdraw what was already delivered: the booked guest keeps its arrival information and can still
  message the host (live test 16, MSG 8). Arrival information is withdrawn only for cancelled, expired or declined
  bookings, and stops being delivered once the stay has ended.
- **Previews.** The host's "preview as guest" renders the public listing only: area, never the private address or
  arrival information (`mock-host-property-management.spec.ts`).
- **Five-party scan.** Live test 16 MSG 8 scans the executor, a second guest and an unrelated peer for the street,
  instructions, door code and coordinates: none hold them ([COMMUNICATION_PRIVACY.md](COMMUNICATION_PRIVACY.md#tests-that-check-privacy)).
