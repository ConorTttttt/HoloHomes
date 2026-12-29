# Location privacy: legacy exposure and migration

Status: **design and experimental DNA only**. Nothing here has been applied to a running network. The Alpha 1 DNA
(`alpha-1.1`, `uhC0k18eo63w7zqkRpSijxb0LnP4RpjoHkssbhYhA3pvy0cAW8Ax4`) and its release files are unchanged. This
branch does not migrate any network, does not touch participant data, and does not replace the canonical identity.

## 1. What Alpha 1 has already exposed

On every Alpha 1 network (the rehearsals `alpha-rehearsal-1` and `alpha-rehearsal-2`, and any supervised test network),
each listing's **exact location** was published in a public DHT entry:

- the `location` point;
- a precision 9 geohash and a resolution 9 H3 cell;
- index link tags carrying the point;
- geohash and H3 index paths;
- every search result's distances.

[PROPERTY_PRIVACY.md §1](PROPERTY_PRIVACY.md#1-exposure-inventory-alpha-1-before-this-branch) has the full inventory.

**That history cannot be assumed to disappear:**

- Holochain records are immutable. A delete or update leaves the original action and entry on the DHT. They are
  marked deleted, and every peer that held them keeps them.
- Any peer, past or present, may have copied the data. That includes participants, the executor, and anyone who joined
  the network.
- A conductor's database backup keeps it, and so does any export.

Consequences:

- Treat every address published on an Alpha 1 network as **disclosed to everyone who joined that network**.
- Testers who listed a real home should be told so, plainly. If that matters to them, they should not reuse the network
  or the listing.
- For Alpha 1 testing, a fictional or approximate location was the only protection. The Alpha tester guide should keep
  saying so, for any continued Alpha 1 testing.
- Deleting Alpha 1 listings or networks does not undo the exposure. This branch does **not** delete
  `alpha-rehearsal-1` or `alpha-rehearsal-2` or any conductor data.

## 2. Options compared

| Option | What changes | DNA | Fixes new listings? | Fixes old listings? | Bookings and Unyt agreements | Verdict |
|---|---|---|---|---|---|---|
| A. Coordinator only | `create_listing` publishes the area; private entries … | same DNA: **impossible**, because private entry types are integrity types, and the public `Listing` validation could not enforce coarseness | partly, by convention only: a modified client can still publish exact points | no | unchanged | Rejected: nothing enforces it, and no private storage |
| B. New private entry types, public schema unchanged | add `PropertyPrivateDetails` etc.; `Listing` keeps `location` | new DNA | only if every client cooperates (no validation of `Listing.location`) | no | carried only by a fresh network (new DNA) | Rejected: same DNA cost as C without the guarantee |
| C. New private types **and** an updated public schema with validation | this branch: `Listing.location` = cell centre (validated), `h3_cell` res 5–7, `public_area_resolution`, `PropertyPrivateDetails`, `PropertyAccessDetails`, `ArrivalInfoDelivery`, `ArrivalInfoAcknowledgement` | **new DNA** | **yes, enforced** | no (old network untouched) | carried over only by re-creating them on the new network | **Chosen** |
| D. New DNA on a fresh network, with a migration tool | C plus a tool that re-creates hosts' listings from their own Alpha 1 data | new DNA | yes | **new copies** are private; Alpha 1 copies remain exposed (§1) | see §4 | The migration path for C |
| E. Two DNAs side by side in one hApp (old read-only, new writable) | both roles in `happ.yaml` | both | yes | no | old bookings readable in the old role | Possible later, for read-only history; not needed for Alpha |

A coordinator-only option was investigated and rejected. Private entry visibility, the public validation of the area,
and the new link types are integrity definitions, and any change to them changes the DNA hash
([DNA_VERSIONING.md](DNA_VERSIONING.md#what-the-dna-hash-covers)).

## 3. DNA compatibility assessment

| Aspect | Alpha 1 (`alpha-1.1`) | This branch (experimental) | Compatible? |
|---|---|---|---|
| DNA hash | `uhC0k18eo63w…` | different (recorded in `release/experimental/private-locations-dna-identity.json`) | **No**: a separate network. Peers never see each other's data |
| `Listing` entry | `location` exact, `h3_cell` res 9, no `public_area_resolution` | `location` = cell centre, `h3_cell` res 5–7, `public_area_resolution: u8` | No: old records fail the new validation, and the field is required |
| `create_listing` input | `location` | `exact_location` (the `location` alias is accepted), plus optional `public_area_resolution`, `private_details`, `access_details` | The UI is source-compatible: an old client calling the new zome works |
| `encode_location` input | a `GeoPoint` | `{ location, public_area_resolution }` | No: the UI is updated on this branch |
| `ListingMatch` | — | adds `public_area_radius_km` | Additive |
| Booking, payment, lifecycle, review and message entries | — | unchanged definitions | Same code, but records do not carry over between networks |
| Unyt escrow, `EscrowService`, `PaymentTerms`, executor | — | unchanged: no change to the Unyt agreements, the code template or currencies | Unyt is a separate DNA. A new HoloHomes network is configured against the same Unyt deployment by a new `EscrowService` entry |
| Link types | — | `BookingRequestToArrivalInfo` and `BookingRequestToArrivalAcks` appended at the end, so existing indices keep their numbers | n/a (new DNA) |
| `release/dna-identity.json` | canonical | **untouched**. The experimental identity lives in its own file, selected by `release/experimental/ACTIVE` or `HH_DNA_IDENTITY_FILE`. `scripts/package-alpha.sh` refuses to package it | — |

## 4. Migration design: a fresh network (not executed)

A new network is created **by an operator, on purpose**, never by a client. The steps:

1. **Freeze.**
   - Announce the date to Alpha 1 participants.
   - Ask hosts and guests to finish or cancel open bookings on Alpha 1 under the existing rules. Escrow bookings
     settle or refund through their Unyt agreements, which are unchanged.
   - No booking or agreement is moved mid-flight.
2. **Build and record.**
   - Build the new DNA canonically (`npm run build:canonical`).
   - Record its identity by hand, as a new version in [DNA_VERSIONING.md](DNA_VERSIONING.md), with a reviewed change
     to `release/dna-identity.json`. That is a later, separate release decision, and this branch does not make it.
3. **Create the network** with a new network seed (`unyt/devnet/network-node.ts operator`). It uses the same Unyt
   deployment, with a new `EscrowService` entry published by the executor on the new network.
4. **Hosts re-create their listings** on the new network, from the new UI. A **per-host migration tool** helps:
   - It runs on the host's own machine, with both cells.
   - It reads the host's own Alpha 1 listing records: the exact point (public there anyway), prices, photos and offers.
   - It calls the new `create_listing` with the exact point as `exact_location` and an address the host types in.
   - The tool never sends one host's data to another conductor, and there is no central database: each host migrates
     only their own listings.
   - Photos are re-linked by URL and content hash.
5. **History.**
   - Reviews and completed bookings are not copied, because they are signed by other agents and cannot be re-authored.
   - If history matters, keep the Alpha 1 cell installed read-only (option E), or link to it from the new listing's
     description.
   - Guests keep their Alpha 1 booking records in their own Alpha 1 cell.
6. **Retire Alpha 1** when no booking is open on it.
   - Nodes may keep their data. Deleting it is each participant's decision, and it does not erase what peers copied.

What a migration must **not** do:

- copy other agents' records;
- re-sign anything on another agent's behalf;
- auto-migrate on app start;
- delete existing conductor directories;
- move an open escrow booking.

### Compatibility with existing bookings

- **Open Alpha 1 bookings stay on Alpha 1**, under the Alpha 1 rules:
  - The address is wherever the host already shared it (publicly, in the listing).
  - Payment terms and the escrow lifecycle are unchanged.
- **A booking made on the new network** follows [PRIVATE_ARRIVAL_INFORMATION.md](PRIVATE_ARRIVAL_INFORMATION.md).
- **There is no mixed state.** A booking lives entirely on one network.

## 5. Requirements before any network uses this DNA

1. Independent review of the integrity changes: `listing.rs`, `private_property.rs`, and the `lib.rs` dispatch,
   especially the private-entry validation paths and the delivery evidence checks.
2. Frontend items F1–F6 in [PROPERTY_PRIVACY.md](PROPERTY_PRIVACY.md#6-frontend-requirements). The most important are:
   - F4: area labels no finer than the area;
   - F5: a private address form.
3. A live multi-conductor run of the arrival flow with Unyt escrow, on the new DNA, in the supervised test format
   ([PHYSICAL_NETWORK_TEST.md](PHYSICAL_NETWORK_TEST.md)).
4. A decision on the geocoder (limitation L7).
5. The operator procedure in §4, rehearsed on throwaway conductors, with no existing participant directory used.
