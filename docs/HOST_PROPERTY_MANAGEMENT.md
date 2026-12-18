# HoloHomes — Host Dashboard and Property Management

Branch: `feat/host-property-management` (based on `origin/feat/private-arrival-ui` at `7a48d6b`).

## 1. Implemented Functionality

### Isolated Feature Module (`ui/src/features/hostManagement/`)

- **`PropertyVisibilityToggle.tsx`**: Accessible `role="switch"` visibility toggle on every hosted property card:
  - **Visible (`Active`)**: green toggle in the ON position, green status dot, and label `"Live on HoloHomes"`.
  - **Hidden (`Archived`)**: grey toggle in the OFF position, amber status dot, and label `"Hidden from guests"`.
  - Reuses the canonical `Active` / `Archived` listing states and `adapter.updateListing` — no separate local-only visibility state.
- **`HidePropertyModal.tsx`**:
  - **`HidePropertyModal`**: Portal confirmation dialog (`"Hide your property?"`) displaying the property's cover photograph, title, public area, consequences (no new requests, existing reservations and escrow agreements unaffected, reviews/prices/details preserved, reversible at any time), and an honest peer-to-peer record/propagation note. Closing, pressing `Escape`, clicking outside, or choosing `"Cancel"` preserves current visibility; status only updates after explicit `"Hide property"` confirmation. Never uses `window.confirm()`.
  - **`RestoreReplacedPropertyModal`**: Safeguard dialog when attempting to make visible a listing that was archived during the replacement-listing relocation flow, preventing accidental duplicate live listings unless explicitly confirmed (`"Make visible anyway"`).
- **`HostOverviewBar.tsx` & `hostMetrics.ts`**:
  - Compact 6-card clickable activity overview displaying real counts: Total properties, Live properties, Hidden properties, Pending booking requests, Upcoming reservations, and Current stays.
  - All booking counts use `lifecycleOf(booking)` (`ui/src/lib/bookingLifecycle.ts`) rather than raw `response.decision`, ensuring unpaid escrow acceptances (`AwaitingPayment`) or `Synchronising` records are never counted as confirmed stays.
  - Filter helpers (`filterHostListings`, `bookingMatchesHostFilter`) support `All properties` / `Live` / `Hidden` filters, title + public neighbourhood search, and clickable overview/card drill-down filters in `Requests`.
- **`PropertyCardActions.tsx`**:
  - Cleanly structures card actions around `Manage pricing & offers`, `Check-in & arrival`, `Edit property`, `Preview as guest`, and an accessible overflow menu (`More`) containing `Manage availability`, `View reservations` (with count), and `Replace at new location`.
- **`PropertyCompletenessPanel.tsx` & `propertyCompleteness.ts`**:
  - Honest 10-item setup checklist evaluated solely from reliable saved fields (`title`, `description`, `cover_photo`, `additional_photos`, `amenities`, `public_location`, `base_pricing`, `availability`, `cancellation`, `private_arrival`).
  - Optional recommendations are clearly tagged `"Optional"` and never block publishing; direct navigation buttons jump to the relevant editor, pricing modal, calendar, or Check-in & arrival modal; no arbitrary booking-performance scores are invented.
- **`replacedListings.ts`**: Per-agent `localStorage` tracking of listings archived through the replacement-listing relocation flow to drive the restore safeguard UI while leaving authoritative visibility on the adapter.

### Host Dashboard, Guest Preview & Marketplace Consistency

- **`ui/src/components/HostDashboard.tsx`**:
  - Integrated `HostOverviewBar`, property filter pills with live counts, title/public-area search box, clickable hidden-property notice (`"N of your properties are currently hidden from guests."`), helpful empty states, prominent amber hidden-property highlighting (amber background/border, `EyeOff` icon, `"Hidden from guests"` photo badge, full readable opacity, explanatory banner, and single-click `"Show property again"` restore button), and error handling that leaves visibility untouched on failed adapter updates.
  - Editing a hidden property's details, pricing, availability, private arrival details, or existing bookings preserves `status: 'Archived'` without accidentally republishing it.
- **`ui/src/components/ListingDetail.tsx` & `ui/src/App.tsx`**:
  - Added `"Preview as guest"` (`previewMode`) support reusing `ListingDetail` so hosts can inspect both live and hidden listings privately (photos, description, amenities, approximate public area map, pricing, discounts, cancellation policy, reviews) with booking requests disabled (`"Booking disabled in guest preview"`) and zero exposure of private addresses, directions, or access codes.
  - Added defensive `match.listing.status === 'Active'` filtering in Explore and rendered an unavailability banner + disabled booking submit when viewing a hidden listing directly (e.g., from a Saved list).
- **`ui/src/components/SavedView.tsx`**:
  - Saved listings hidden by their host display a `"Hidden by host · Currently unavailable for new bookings"` notice and cannot be queued for comparison or booked.
- **`ui/src/adapters/MockHolochainAdapter.ts`**:
  - Enforces `if (listingView.listing.status !== 'Active') throw new Error('This listing is not accepting bookings')` in `requestBooking`, matching `dnas/rentals/zomes/coordinator/rentals/src/booking.rs`.
  - Added mock-only `setMockNextUpdateListingError` helper (exposed on `window.__HOLOHOMES_MOCK_TEST__` only in mock mode) for deterministic failed-update tests.
- **`ui/src/features/privateArrival/PrivatePropertyDetailsModal.tsx`**:
  - Fixed a background-poll stability bug uncovered during live conductor verification: changed the modal's initial-load `useEffect` dependency from the `listing.location` object reference (recreated on 5-second background polls and listing refreshes) to primitive `listing.location.lat` / `listing.location.lng`, preventing in-progress private address or access-code edits from being reset mid-session.

---

## 2. Screenshots

All screenshots below were captured in mock mode using fictional test data in `docs/screenshots/host-property-management/`:

| Screen | Screenshot |
| --- | --- |
| Host dashboard overview | ![Host dashboard overview](screenshots/host-property-management/01-host-dashboard-overview.png) |
| Live property card | ![Live property card](screenshots/host-property-management/02-live-property-card.png) |
| Hide confirmation popup | ![Hide confirmation popup](screenshots/host-property-management/03-hide-confirmation-popup.png) |
| Hidden property card | ![Hidden property card](screenshots/host-property-management/04-hidden-property-card.png) |
| Properties filters & search | ![Properties filters](screenshots/host-property-management/05-properties-filters.png) |
| Guest preview (hidden property) | ![Guest preview](screenshots/host-property-management/06-guest-preview.png) |
| Property completeness checklist | ![Property completeness checklist](screenshots/host-property-management/07-property-completeness-checklist.png) |
| Mobile dashboard (`390×844`) | ![Mobile dashboard](screenshots/host-property-management/08-mobile-dashboard.png) |

---

## 3. Automated Test Results

### Frontend Unit Tests (`npm run test --workspace ui`)
- **Result**: **147 / 147 passed** (`0` failed, `0` skipped, run after final edit).
- New unit test suites added:
  - `ui/src/features/hostManagement/hostMetrics.test.ts` — canonical lifecycle counts (verifying unpaid `AwaitingPayment` and `Synchronising` bookings are not counted as confirmed upcoming reservations), status filtering, title + public neighbourhood search, notice formatting.
  - `ui/src/features/hostManagement/propertyCompleteness.test.ts` — 10-field evaluation and optional-vs-core classification.
  - `ui/src/features/hostManagement/replacedListings.test.ts` — per-agent replacement archive metadata tracking and cleanup.
  - Extended `ui/src/adapters/MockHolochainAdapter.test.ts` — `Archived` search exclusion, `requestBooking` rejection on hidden listings, preservation of pricing/blocks/bookings while hidden, failed status update guard, and reload persistence.

### Production Build (`npm run build --workspace ui`)
- **Result**: **Passed** (`tsc && vite build`, 2,478 modules transformed with 0 TypeScript or bundle errors, run after final edit).

### Mock Playwright Browser Suite (`scripts/e2e.sh mock --reporter=list`)
- **Result**: **21 / 21 passed** in `2.8m` (run against `MockHolochainAdapter` after final code edit, NOT live Holochain conductors):
  - `e2e/tests/mock-host-property-management.spec.ts` (**5 / 5 passed**): covers all 19 §12 scenarios across desktop (`1360×900`) and mobile (`390×844`), including visibility toggle, hide modal, Cancel & `Escape`, confirm hide, amber hidden highlighting with full opacity, single-click restore, filters/counts/notice/empty states, title + public-area search, canonical overview counts (with `host-sharing-states` unpaid escrow booking), editing hidden property details & pricing without republishing, pricing/availability/booking preservation, reload persistence, guest preview & privacy (live & hidden), saved hidden property unavailability & booking prevention, failed status update handling, multi-property management, replacement listing safeguard, checklist navigation, and mobile zero-overflow.
  - `e2e/tests/mock-private-arrival.spec.ts` (**6 / 6 passed**): updated button labels cleanly (`Check-in & arrival`, `Preview as guest`) and confirmed zero regressions.
  - `e2e/tests/mock-property-offers.spec.ts` (**8 / 8 passed**): updated button labels (`Edit property`, `Preview as guest`) and pointed the guest `Request Booking` layout check to the Explore guest flow (matching disabled booking inside host guest preview).
  - `e2e/tests/mock-wallet.spec.ts` (**2 / 2 passed**).

---

## 4. Live Conductor Verification

Both live Playwright specifications passed sequentially on real Holochain `0.7.1` conductors + live Unyt escrow devnet using the experimental privacy hApp (`HH_HAPP=/mnt/holochain/hh-work/holohomes-private/dist/holo_airbnb.happ`) after system memory cleared and no concurrent messaging suites were running:

1. **`e2e/tests/live-06-private-arrival.spec.ts` — PASSED (`1 passed`, `1.1m`)**:
   - Host enters private property address, arrival instructions, parking notes, key collection, and access code (`LIVE-4711`) with the default `48` hours before check-in schedule.
   - Guest searches and opens the public listing and confirms private street, postcode, and access codes do not appear anywhere in the public view.
   - Guest requests a booking; host accepts with HHT escrow.
   - Guest checks the Arrival Guide before payment and sees `Waiting for payment` with private details and codes concealed.
   - Guest authorises payment and Unyt escrow locks (`FundsLocked`).
   - Guest opens the Arrival Guide and receives the decrypted exact address (`12 Fictional Example Lane`) while the access code remains `Scheduled` and concealed (`48h` rule honoured).
   - Unrelated 3rd devnet participant (`holohomes-holohomes-ops`) is rejected on `get_my_private_property_details`, `get_my_access_details`, and `get_arrival_info`, and sees no private fields in the browser UI.
   - Host reopens `"Check-in and arrival"`, verifies saved access fields persisted across polls (`Key collection` = `'Brass key safe by gate'`), widens the release window to `720` hours before check-in, and saves; guest refreshes Arrival Guide, receives the access delivery (`concealed-access-code`), clicks reveal, and views `LIVE-4711`.
   - Host updates the street number (`14B`), and the guest sees the material correction banner and acknowledges the update.

2. **`e2e/tests/live-07-host-visibility.spec.ts` — PASSED (`1 passed`, `12.0s`)**:
   - Separate guest and host browser sessions on independent Holochain agents.
   - Guest initially discovers `Example HoloHomes Cottage` in Explore (`London` / regional search).
   - Host opens `Hosting`, clicks the visibility switch on `Example HoloHomes Cottage`, reviews `"Hide your property?"`, and confirms `"Hide property"`; listing transitions from `Active` to `Archived`.
   - Guest re-searches Explore and confirms `Example HoloHomes Cottage` disappears after DHT propagation.
   - Host restores visibility in one click via `"Show property again"` (`Active`), and guest discovers `Example HoloHomes Cottage` again after DHT propagation.

- **Remaining live edge-case note**: `live-07` verified hide/exclude/restore/rediscovery between independent conductors; existing reservation preservation during `Archived` status was additionally verified in `MockHolochainAdapter.test.ts` and `mock-host-property-management.spec.ts`.

---

## 5. Backend Dependencies

- All core visibility transitions (`Active` ↔ `Archived`), booking guards (`request_booking` rejecting non-`Active` listings), search filtering, private property/access management, and canonical booking lifecycles already exist in the backend zomes and `HolochainAdapter`.
- **Optional future backend enhancement**: Replacement-listing linkage (`replacedByHash` / `replacedByTitle`) is currently tracked per-device in `localStorage` (`replacedListings.ts`) so the Rust integrity schema remains untouched. Adding an optional metadata field on `Listing` or a link type in a future DNA iteration would let the replacement safeguard follow a host across devices.
- **P2P propagation**: Hiding a listing updates its Holochain status chain rather than deleting DHT history; brief gossip propagation windows between host update and peer search results are accounted for in both copy and live test polling.

---

## 6. Potential Integration Conflicts

- **Strict boundary verification**: Zero modifications were made to `dnas/`, `crates/`, `unyt/`, `release/`, messaging components, or `integration/alpha-1`.
- **Coordination with `feat/private-messaging`**: Small merge-review touchpoints exist in `ui/src/components/HostDashboard.tsx` and `ui/src/App.tsx` where `HostDashboard` state/props and `openListingPreview` were added. The bulk of the new code lives cleanly isolated in `ui/src/features/hostManagement/`.
