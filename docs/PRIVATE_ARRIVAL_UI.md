# Private Property Locations & Encrypted Guest Arrival Frontend

Branch: `feat/private-arrival-ui` (based on `origin/feat/private-property-locations`, commit `02e2d71`).

> **Scope & Boundaries:** This implementation covers the React/TypeScript frontend, adapter mock fidelity, automated tests, and documentation only. Rust integrity/coordinator zomes (`dnas/`, `crates/`), Unyt escrow agreements/settlement (`unyt/`), and DNA identity files (`release/`) were not modified.

---

## 1. Implementation Summary

### Architecture & Isolation

All new arrival-privacy logic and components live under [`ui/src/features/privateArrival/`](../ui/src/features/privateArrival/), keeping public listing/map flows strictly separate from private host and guest flows:

- **[`publicPrivacy.ts`](../ui/src/features/privateArrival/publicPrivacy.ts)**: Exposes the backend-supported H3 public area resolutions (`7` — Neighbourhood ~5 km², `6` — Wider local area ~36 km², `5` — Regional area ~250 km²), rural/sparse-area detection (`detectRuralLocation`), coarse public label formatting (`formatPublicAreaLabel` that strips street names, house numbers, and postal codes), free-text location leak warnings (`hasPreciseLocationWarning`), approximate distance labels (`formatApproximateDistance`: `"about N km"`), and small-radius search padding (`effectivePublicSearchRadiusKm`).
- **[`PublicPrivacySelector.tsx`](../ui/src/features/privateArrival/PublicPrivacySelector.tsx)**: Integrated into the Step 1 creation wizard of [`HostDashboard.tsx`](../ui/src/components/HostDashboard.tsx). Shows the three resolution choices, highlights rural recommendations, explains public-area immutability (requiring a replacement listing to change area after publishing), and renders an interactive **Public preview** alongside a separate **Exact pin (private to you)** map (`PropertyAreaMap` modes `'approximate'` and `'host-preview'`).
- **[`PrivatePropertyDetailsModal.tsx`](../ui/src/features/privateArrival/PrivatePropertyDetailsModal.tsx)**: Accessible from each hosted property card via **Private address & check-in**. Manages exact pin adjustments inside the listing's `public_cell` (rejecting out-of-area coordinates and linking directly to replacement-listing relocation), street address, property number, unit, town, postcode, country, address release rule, and the dedicated **"Check-in and arrival"** section separating ordinary arrival instructions (check-in instructions, parking, finding the property) from sensitive access information (key collection, concealed-by-default door codes, key safe codes, additional access instructions, configurable release schedule with 48-hour default explanation, and irrevocability notice). Includes tabbed **Public preview** vs **Confirmed guest preview**.
- **[`HostBookingSharingPanel.tsx`](../ui/src/features/privateArrival/HostBookingSharingPanel.tsx)** & **[`arrivalHelpers.ts`](../ui/src/features/privateArrival/arrivalHelpers.ts)**: Displays authoritative backend status from `getArrivalSharingStatus` and `deliverArrivalInfo` (`Awaiting booking confirmation`, `Waiting for payment`, `Scheduled for delivery`, `Available to guest`, `Delivery pending`, `Correction awaiting acknowledgement`, `Access withdrawn`, `Information unavailable`), distinguishes encrypted network availability from proof of guest reading, and reminds hosts that previously disclosed details cannot be recalled from a guest's possession.
- **[`GuestArrivalGuideModal.tsx`](../ui/src/features/privateArrival/GuestArrivalGuideModal.tsx)** & **[`TripsView.tsx`](../ui/src/components/TripsView.tsx)**: Travel-oriented Arrival Guide accessed from bookings in Trips. Uses only authorised private adapter methods (`getArrivalInfo`, `askHostForArrivalInfo`, `acknowledgeArrivalInfo`), clears all private state on unmount or identity change (`key={adapter.myAgent}` in [`App.tsx`](../ui/src/App.tsx)), conceals access codes behind a deliberate **Reveal access code** toggle, requires deliberate confirmation of a third-party map provider privacy disclosure before opening external directions (OpenStreetMap / Google Maps / Apple Maps), supports material address correction banners & guest acknowledgement, handles `HostUnreachable` offline states and all booking eligibility states (`PendingRequest`, `AwaitingPayment`, `Confirmed`, `CheckedIn`, `AcceptedNoEscrow`, `Synchronising`, `Cancelled`, `Expired`, `Disputed`, `StayEnded`), and delegates **Contact host** directly to the existing booking messages drawer.
- **[`mapClustering.ts`](../ui/src/features/privateArrival/mapClustering.ts)** & **[`ExploreMap.tsx`](../ui/src/components/ExploreMap.tsx)**: Groups properties sharing a public H3 cell at the exact shared public area centre without inventing or jittering coordinates, renders `.holo-cluster-pill` markers (`N stays · from …`), and opens a responsive desktop/mobile cluster drawer (`map-cluster-panel`) above the mobile bottom navigation bar.
- **Geocoder & Mock Fidelity**: [`geocode.ts`](../ui/src/lib/geocode.ts) and [`locationDraft.ts`](../ui/src/lib/locationDraft.ts) extract street/number/postcode only as private prefill suggestions while keeping public `areaLabel` and `PlaceAddress` coarse; [`HostLocationPicker.tsx`](../ui/src/components/HostLocationPicker.tsx) discloses Komoot Photon third-party lookups. [`mockArrival.ts`](../ui/src/adapters/mockArrival.ts), [`MockHolochainAdapter.ts`](../ui/src/adapters/MockHolochainAdapter.ts), [`seedData.ts`](../ui/src/adapters/seedData.ts), and [`mockArrivalFixtures.ts`](../ui/src/features/privateArrival/mockArrivalFixtures.ts) provide deterministic fictional mock previews clearly labelled `"Mock preview data"` in dev/mock mode only.

---

## 2. Host Interface Screenshots

All screenshots below use **fictional addresses and demo codes** captured from the browser preview (`MockHolochainAdapter` with stubbed Photon geocoder):

| View | Screenshot |
|---|---|
| Listing wizard: public privacy resolution selector, rural warning, immutability notice, public vs private preview | ![Host wizard privacy selector](screenshots/private-arrival/01-host-wizard-privacy-selector.png) |
| Private property details & "Check-in and arrival" modal (48h default schedule, concealed codes, public preview) | ![Host private details modal](screenshots/private-arrival/02-host-private-details-modal.png) |
| Private property details: Confirmed guest preview tab | ![Host confirmed guest preview](screenshots/private-arrival/03-host-confirmed-guest-preview.png) |
| Host Requests & Bookings tab: authoritative private arrival sharing status | ![Host booking sharing status](screenshots/private-arrival/04-host-booking-sharing-status.png) |

---

## 3. Guest Interface Screenshots

| View | Screenshot |
|---|---|
| Guest Arrival Guide (confirmed stay, exact map, revealed demo code, external provider disclosure) | ![Guest Arrival Guide confirmed](screenshots/private-arrival/05-guest-arrival-guide-confirmed.png) |
| Guest Arrival Guide: material address correction notice and acknowledgement action | ![Guest address correction](screenshots/private-arrival/06-guest-address-correction.png) |
| Guest Arrival Guide (mobile `390×844` layout) | ![Guest Arrival Guide mobile](screenshots/private-arrival/09-guest-arrival-guide-mobile.png) |

---

## 4. Public Map and Clustering Screenshots

| View | Screenshot |
|---|---|
| Desktop ExploreMap: 3 Lisbon properties clustered at their shared H3 cell centre + cluster panel | ![ExploreMap cluster desktop](screenshots/private-arrival/07-explore-map-cluster-desktop.png) |
| Mobile (`390×844`) ExploreMap: cluster bottom drawer positioned cleanly above mobile navigation bar | ![ExploreMap cluster mobile](screenshots/private-arrival/08-explore-map-cluster-mobile.png) |

---

## 5. Automated Test Results (Mock Fixtures & Unit Tests)

> Note: Unit tests and `scripts/e2e.sh mock` run against `MockHolochainAdapter` and stubbed Photon geocoder fixtures; they validate frontend behaviour and mock parity, **not** live Holochain encryption or DHT propagation.

| Check | Command | Result |
|---|---|---|
| Frontend unit tests (`ui`) | `npm run test --workspace ui` | **140 / 140 passed** (0 failed, ~3.6s) |
| TypeScript & Vite production build | `npm run build --workspace ui` (`tsc && vite build`) | **Passed** (0 TS errors, built cleanly in 3.11s) |
| Playwright mock E2E suite | `HOLOHOMES_E2E_DIR=/mnt/holochain/hh-work/.e2e-mock-final-2 bash scripts/e2e.sh mock` | **16 / 16 passed** in 1.8m (`mock-private-arrival.spec.ts` 6/6, `mock-property-offers.spec.ts` 8/8, `mock-wallet.spec.ts` 2/2) |

Covered mock scenarios:
- Host wizard public resolution selection (`7` / `6` / `5`), rural/sparse warning, immutability notice, dual preview, explicit confirmation, and zero leaks on public listing detail.
- Host private address creation/editing, out-of-area pin rejection/reset/replacement distinction, `"Check-in and arrival"` concealed codes, 48h default & custom schedules, public vs guest preview, and zero leaks to URL/console.
- Authoritative host sharing statuses (`Available to guest`, `Scheduled for delivery`, `Waiting for payment`, `Access withdrawn`, read-vs-available disclaimer, irrevocability reminder).
- Guest Arrival Guide across `Confirmed` (active & upcoming), `AcceptedNoEscrow`, `PendingRequest`, `AwaitingPayment`, `Synchronising`, `Cancelled`, `Expired`, `Completed`, `HostUnreachable`, material address correction + acknowledgement reflected on both guest & host, identity switching clearing all private UI state, and desktop (`1360×900`) + mobile (`390×844`) zero-overflow layouts.
- Public ExploreMap clustering of multiple properties within one H3 cell without coordinate invention or DOM/tooltip leaks.

---

## 6. Live Verification Results (Experimental DNA)

Live verification was executed against the experimental rentals DNA (`holo_airbnb.happ` built on `feat/private-property-locations`, using Holochain `0.7.1` and independent agent conductors with Unyt escrow):

| Verification | Command | Result |
|---|---|---|
| 3-conductor + separate executor private arrival suite | `HH_HAPP=/mnt/holochain/hh-work/holohomes-private/dist/holo_airbnb.happ node --import tsx --test unyt/test/live/15-private-arrival.test.ts` | **2 / 2 passed** (`PRIV 1`: public listing carries area only & remote guest discovers it in 60s; `PRIV 2`: nothing shared before escrow lock, `ask_host_for_arrival_info` delivers sealed Address & Access in 181ms/39ms after lock, executor refused, ledgers untouched) |
| Live browser E2E against experimental hApp & Unyt devnet | `e2e/tests/live-06-private-arrival.spec.ts` via `scripts/e2e.sh live` | Spec added; initial run (`HH_HAPP=…/holo_airbnb.happ`) verified host `setPrivatePropertyDetails`, `setAccessDetails`, public listing non-leakage, booking request, and escrow acceptance before hitting a test-helper argument mismatch (`waitForBookingInTripsTab`); full post-fix re-run deferred to avoid OOM contention with sibling agent `holohomes-messaging` running `sweet-all.sh` while system swap is full (`19 GiB / 19 GiB`) |

---

## 7. Outstanding Backend Dependencies

1. **Structured check-in / check-out clock times**: `Listing` and `BookingRequest` currently store stay dates (`check_in` / `check_out` timestamps representing midnight UTC dates) without separate check-in/check-out clock-time fields (e.g., `"15:00"` / `"11:00"`). The Arrival Guide displays stay dates clearly and instructs guests to check the host's `arrival_instructions` for exact check-in/check-out hours.
2. **Structured access subfields**: The backend `PropertyAccessDetails` entry stores a single `access_instructions: string` field. The `"Check-in and arrival"` UI serialises Key collection, Door codes, Key safe codes, and Additional access instructions into labelled lines inside `access_instructions` while remaining 100% compatible with plain unstructured `access_instructions` strings.
3. **Self-hosted / contracted geocoder**: Address search and reverse lookups currently use public Komoot Photon (`photon.komoot.io`). A production deployment requires a self-hosted or contracted geocoder to avoid leaking host address queries and pin coordinates to a third party.
4. **In-place listing relocation (optional)**: Changing a listing's public area still requires archiving and creating a replacement listing (`LOCATION_MIGRATION.md`).
5. **Multi-device key sharing**: Holochain 0.7 conductors are single-agent per device; hosts must back up their conductor (`ESCROW_RECOVERY.md`) and guests must open sealed arrival deliveries on the booking device.

---

## 8. Known Privacy Limitations

- **Alpha 1 legacy history**: Any listing previously published on Alpha 1 (`integration/alpha-1`) remains permanently in that network's DHT history (`LOCATION_MIGRATION.md`).
- **Sparse rural cells**: Even at resolution 5 (~250 km²), a listing's photos, title, or description can identify an isolated property (`PROPERTY_PRIVACY.md` L2, L6).
- **Delivered copies cannot be recalled from a guest**: Deleting/withdrawing deliveries on cancellation removes active access in the UI (`NoLongerAvailable`), but a guest who already decrypted and viewed/copied an address or code retains what they saw. Hosts should rotate reusable door/key-safe codes between stays.
- **Public messages & listing text**: `BookingRequest.message`, `BookingMessage.body`, and listing titles/descriptions are public or non-arrival entries; hosts and guests should never type private street addresses or codes into listing descriptions or pre-confirmation messages.
- **External geocoder & opt-in external map links**: Host location searches/reverse-geocoding contact Komoot Photon (disclosed in `HostLocationPicker`), and clicking an external map provider inside the Arrival Guide's **Open directions** disclosure sends the property's coordinates to that chosen provider (no automatic coordinate transfer occurs).
- **Mock browser storage in development mode**: In `npm run dev` / mock preview mode (`MockHolochainAdapter`), simulated mock private properties are persisted in `localStorage` (`holohomes:dht-mock:v3`) because there is no conductor. In live Holochain mode (`HolochainAdapter`), private property details and access codes are never stored in `localStorage`, `sessionStorage`, IndexedDB, browser URLs, or application logs.
