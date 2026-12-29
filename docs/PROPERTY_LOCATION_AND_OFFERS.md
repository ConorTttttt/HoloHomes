# Property location, approximate area, host offers and payment wording

Branch `feat/property-accuracy-and-offers`, from `integration/alpha-1` at def3f1d. **This branch changes only the UI.**
It leaves these untouched:

- the integrity zomes;
- the coordinator zomes;
- the escrow agreement templates;
- the settlement rules;
- the DNA hash.

The canonical build `uhC0k18eo63w…` is unchanged. Where a goal needs backend support, this document says so; see
[Backend requirements](#backend-requirements).

## 1. Property location

### What a host sees

- **No default location.** A new listing has no default location:
  - the map opens on a world view with no pin;
  - nothing can be published until a location is set.
  
  Before this change, a new listing started at a hardcoded point in Lisbon labelled "Lisbon, Portugal". A host who did not
  notice could publish a home in the wrong country.
- **Search, then select.** Search uses Photon, the OpenStreetMap geocoder, with no country filter. Each result shows the
  label guests will see, for example "Gion, Kyoto, Japan". Selecting a result sets the pin and the label together, from
  the same result.
- **Moving the pin** (by dragging it or tapping the map) looks up the new point's name (a reverse geocode). The label
  follows the pin. When answers arrive out of order, a sequence number discards the older answer.
- **Typing a new search** clears the confirmed location. The host must choose a result, or move the pin, before
  continuing.
- **"Use my current location"** is optional. It uses browser geolocation, then a reverse geocode. A refused or
  unavailable position is reported in plain words.
- **Unresolved locations are refused.** The host cannot continue or publish in any of these cases:
  - the geocoder failed (the host gets a "Try again" button);
  - the point has no town or country, for example open sea;
  - the location is still being looked up;
  - the host has typed something that has not been resolved.
  
  The label is never made from coordinates. The old list of "popular places" shown when search failed has been removed.
- **Confirmation before publishing.** The last step shows:
  - the exact pin on a small map;
  - the label guests will see;
  - the country;
  - a checkbox: "This is where my home is".
  
  Publish stays disabled until that box is ticked. Changing the point or the label unticks it.

Code: `ui/src/lib/locationDraft.ts` (the state machine and its rules, unit tested), `ui/src/components/HostLocationPicker.tsx`,
`ui/src/lib/geocode.ts` (`searchAddresses`, `reverseGeocodePlace`, `parseAreaLabel`), `ui/src/components/HostDashboard.tsx`.

### The integrity restriction on location changes

`dnas/rentals/zomes/integrity/rentals/src/listing.rs`, `validate_listing_update`:

```rust
reject_if!(listing.location != previous.location,
    "A listing's location cannot change; archive it and create a new listing");
```

`create_listing` files a listing under geohash and H3 index cells, which are **links** computed from its location. An
update cannot move those links, so the rule keeps the geo index from going stale. The `neighborhood` label, by contrast,
*is* mutable. So the old edit form could change the label shown to guests while leaving the pin, and the search index,
in the old place. That is the "label without coordinates" mismatch the brief rules out.

What the UI does now, for an existing listing:

- **The location is read-only in the edit wizard.** It shows the published label and the pin, with an explanation.
- **"Look up the place name for this pin again"** reverse-geocodes the *fixed* pin. It replaces the label only with the
  name of that same point, so the label and the coordinates still agree.
- **"Move to a new location…"** opens a *replacement listing* wizard:
  - the details, prices, house rules and photos are copied from the old listing;
  - the location is empty and must be set and confirmed;
  - after publishing, the old listing is archived, if the host leaves that box ticked.
  
  The old listing keeps its bookings, reviews and history. This is the workaround the integrity rule prescribes. Its
  limitations:
  - the new listing has a new hash, so links to the old one do not follow it;
  - reviews do not carry over.

## 2. "Where you'll be" (property page)

The property page has a "Where you'll be" section that reuses MapLibre (`ui/src/components/PropertyAreaMap.tsx`). It
shows:

- a shaded **approximate area**, not a pin;
- the neighbourhood, the town or city, and the country, when the label names them;
- zoom and fullscreen controls (scroll-zoom needs Ctrl or two fingers, so the page still scrolls);
- an explanation that the circle is the general area, and that the exact address comes from the host once the stay is
  confirmed.

**A stable area.** The circle is centred on the centre of the listing's H3 cell at resolution 8 (about 0.7 km² of
cells), not on the home. Its radius covers the whole cell, with a minimum of 0.6 km. So:

- every view of a listing shows the same circle;
- reloading the page cannot reveal the point by averaging several random circles;
- the home is always inside the circle, but not at its centre.

Maximum zoom is 15. Code: `ui/src/lib/approxArea.ts`, unit tested for stability, containment and off-centre placement.

**No exact coordinates in new public UI:**

- the property header no longer falls back to showing coordinates when a listing has no label;
- the new section puts no coordinates in the page, the DOM or its attributes;
- the browser test checks the page text for them.

### DHT-level privacy limitation (unchanged by this branch)

Hiding coordinates in the UI does **not** make them private:

- `Listing.location` is stored **exactly** in a public DHT entry. Its `geohash` (precision 7) and `h3_cell` (resolution
  7) are stored with it, and so are the index links. Any peer can read them with a conductor or the client library.
- The explore map and the host's own views still use the exact point to place pins. These are existing views, and this
  branch did not change them.
- The integrity doc comment already advises hosts to publish an approximate point. Nothing enforces that, and the new
  wizard asks for the real location, so that search and the confirmation step are accurate.

Real location privacy needs the backend change in [Backend requirements](#backend-requirements), item 2.

> **Update:** item 2 is implemented on the experimental branch `feat/private-property-locations`. It is a new DNA,
> not part of Alpha 1. See [PROPERTY_PRIVACY.md](PROPERTY_PRIVACY.md) and [LOCATION_MIGRATION.md](LOCATION_MIGRATION.md).

## 3. Host offer management

Each hosted property card has a prominent **"Manage pricing & offers"** action. Its summary reads, for example,
"3 offers live · 1 paused · 4 custom dates". The action opens `ui/src/components/PricingOffersManager.tsx`, where the
host can:

- **Edit the rates:** the nightly rate, the weekend surcharge (with the resulting Friday and Saturday rate), and the
  cleaning fee.
- **Manage offers:**
  - Offers: the weekly discount (7+ nights), the monthly discount (28+ nights) and a special offer with an optional date
    range.
  - Actions: add, edit, pause, resume and remove.
  - Status: each offer shows Active, Scheduled, Ended, Paused or Off.
- **Set custom date pricing:** add or remove a price for a single date. A date's own price replaces the nightly and
  weekend rate for that night.
- **Preview a stay:**
  - The host picks a check-in date and a number of nights; Weekend, Week and Month are quick picks.
  - The preview uses the **canonical pricing function** `priceStay` (`unyt/lib/pricing.ts`, the TypeScript twin of the
    coordinator's `price_stay`). It is the same code that writes the escrow terms.
  - It shows:
    - the nights;
    - the discount;
    - the cleaning fee;
    - the stay price;
    - where escrow is available, the deposit, the escrow fee and the guest's total in HHT;
    - **"You receive X"**, the host's entitlement (`host_accommodation`).
  - It also shows the price before the unsaved changes.
- **Validation:** validation reuses `checkPricingConfig` and adds a check on the weekend percentage. Errors block saving;
  warnings explain non-obvious results. Discounts do not stack: one stay gets only the largest discount that applies.

**Saving.** Saving calls `update_listing` with the hh-pricing-v2 fields, so the changes are on the DHT and survive a
restart. The browser test reloads the page and checks.

**Existing bookings.** The manager states, and the backend enforces, how existing bookings are treated:

- **Accepted bookings keep their signed terms.** Terms are fixed into the escrow agreement when the host accepts, and a
  price change does not touch them.
- **Pending requests are priced when the host accepts,** at the prices saved then. The guest sees any change before
  paying; live-03 covers this path.

**Pausing** has no field in the `Listing` entry. A paused offer is removed from the published listing, so guests stop
getting it immediately. Its settings are kept **on this device** (localStorage `holohomes.pausedOffers.v1`) so that
"Resume" can restore it. Another device of the same host does not see the paused settings. Making pauses network-wide
needs backend requirement 3.

## 4. Payment clarity

### What was audited

The audit covered every UI reference to HHT, HoloFuel/HF, fiat, escrow, fees and payment methods, in:

- `ui/src`: ListingDetail, ListingCard, ExploreMap, CompareModal, FiltersModal, Header, Footer, TripsView, SavedView,
  EscrowPanel, PaymentBreakdownCard, `lib/pricing.ts`, `lib/dates.ts`, `lib/cancellation.ts` and `lib/currency.ts`;
- the seed review texts.

| Before | After |
| --- | --- |
| A "2% P2P fee" pill, and a fee line added to the listing estimate. This illustrative fee was not the escrow fee, and it made the estimate disagree with the Unyt quotation. | Removed. The estimate is now **nights − discount + cleaning**, labelled "Stay price", which equals `host_accommodation`. The escrow deposit and the escrow service fee appear only in the authoritative Unyt quotation (`EscrowQuoteSummary` / `PaymentBreakdownCard`), as they did already. |
| "You save £X vs typical platforms" (17% invented fee) | Removed, together with the dead `calculateStayPricing` helper that produced it. |
| The "HoloFuel accepted" and "Fiat only" badges, and a filter for "accepts HoloFuel" | "HoloFuel demo estimate", shown only in the HoloFuel display mode. The filter is now "Shows a HoloFuel estimate". |
| "Request Booking with HoloFuel" and payment-method wording | "Request Booking". No payment method is offered or implied. |
| The HF currency option and its amounts | "HoloFuel · demo estimate" everywhere, with an `hf-estimate-note`: demo estimates, not a payment option. |
| A test-credit notice at the bottom of the breakdown, easy to miss | A **settlement banner** at the top of the payment breakdown, plus a `SettlementNotice` beside the quotation on the property page. Prices are in the listing's currency, and the stay is paid in **HHT-<currency> test credits** (1 HHT-GBP for each 1 GBP) through escrow after the host accepts. Test credits have **no monetary value**, and no card, bank or HoloFuel payment is taken. |
| Trips showed an estimated total for accepted stays | The **signed-terms total** in HHT when terms exist. Otherwise an estimate, labelled as such. |

### What makes the final amounts exact

- The final amount a guest pays comes **only** from the Unyt terms built at acceptance. The UI's breakdown renders
  those strings exactly, using `formatExactAmount` with BigInt micro-units.
- The stay-price estimate on the property page uses the same calculation as `priceStay`. The contract test
  (`ui/src/lib/pricingContract.test.ts`) checks that, for every scenario in `unyt/test/fixtures/pricing-scenarios.json`:
  - the estimate equals `host_accommodation`;
  - the guest total equals `host_accommodation + deposit + service_fee`.
  
  The fixture's `listing_estimates` lost their `p2pFee`. Only the UI test reads them; the canonical `stays` cases are
  unchanged.

## 5. Tests

- **Unit tests** (`npm test -w ui`): new tests in `locationDraft.test.ts`, `approxArea.test.ts`, `offers.test.ts` and
  `geocode.test.ts`. The offers tests include a preview that must equal `priceStay` exactly.
- **Browser tests** (`e2e/tests/mock-property-offers.spec.ts`, the mock project). The geocoder is answered from fixtures
  with `page.route`, so the tests send nothing to Photon. They cover:
  - creating a listing in Japan: search, select, typing invalidates the location, dragging the pin reverse-geocodes it,
    confirmation, publishing, and the approximate map with no coordinates;
  - rejecting an unresolved location: a geocoder failure, open sea, and a search with no results;
  - the geolocation button;
  - a published listing's fixed location and the replacement flow;
  - offers: edit, pause, remove, a custom date price, the preview, then a reload to show it all persisted, then resume;
  - the payment breakdown sums exactly, it has no illustrative fee, and it names the settlement unit;
  - desktop and mobile layouts with no horizontal overflow;
  - in the HoloFuel display mode, amounts are labelled demo estimates.
- **Existing bookings keep their price** (`e2e/tests/live-05-offers-keep-accepted-terms.spec.ts`, the live project).
  On a real conductor:
  - the host accepts a booking with escrow;
  - the host raises the prices and adds an offer in the manager;
  - the manager's preview equals `priceStay`;
  - the new price reaches the network.
  
  The guest's accepted booking still shows its signed total, with no price-change notice, and the amount locked on the
  ledger is exactly that total. `live-03` covers the other case, a price change before acceptance.

## Screenshots

Before and after, from the browser preview (mock data) at 1360×900 and 390×844, in
[screenshots/property-offers/](screenshots/property-offers/):

| | Before | After |
| --- | --- | --- |
| New listing, location step | [before](screenshots/property-offers/before-wizard-new-location.png) (Lisbon by default) | [after](screenshots/property-offers/after-wizard-new-location.png) (no default) |
| Edit listing, location | [before](screenshots/property-offers/before-wizard-edit-location.png) | [after](screenshots/property-offers/after-wizard-edit-location.png) (fixed, with a replacement option) |
| Host listings | [before](screenshots/property-offers/before-host-listings.png) | [after](screenshots/property-offers/after-host-listings.png) ("Manage pricing & offers") |
| Pricing | [before](screenshots/property-offers/before-pricing-calendar-tab.png) (calendar-tab form) | [after](screenshots/property-offers/after-pricing-manager.png) (offers manager) |
| Property page, price card | [before](screenshots/property-offers/before-detail-desktop-price-card.png) ("2% P2P fee") | [after](screenshots/property-offers/after-detail-desktop-price-card.png) |
| Property page, full | [before](screenshots/property-offers/before-detail-desktop-full.png) | [after](screenshots/property-offers/after-detail-desktop-full.png) |
| "Where you'll be" | (none) | [after](screenshots/property-offers/after-detail-where-youll-be.png) |
| Phone | [before](screenshots/property-offers/before-detail-mobile-full.png) | [after](screenshots/property-offers/after-detail-mobile-full.png) |

## Backend requirements

These need DNA changes, so the DNA hash, the release and the migration plan change. They are not done on this branch,
and they are listed here for whoever implements them.

1. **Relocating a listing in place** (optional; the replacement-listing flow works without it). In the integrity zome,
   allow a location change on update, under these conditions:
   - the coordinator deletes the old geohash and H3 index links and creates new ones in the same commit;
   - validation checks that the new `geohash` and `h3_cell` fields match the new location (it does this already on
     create).
   
   Two kinds of reader must cope with the change:
   - search readers must tolerate a stale link during propagation (they already re-check the record);
   - booking terms must keep the location they were accepted at.
   
   Alternatively, add an explicit `relocate_listing` that creates a new listing and links `Superseded` from the old one.
   Reviews and links could then follow the new listing.
2. **Location privacy.** Store only an approximate public location in `Listing`:
   - the H3 cell at resolution 7 or 8, or the cell centre;
   - the `geohash` truncated to precision 5 or 6.
   
   Keep the exact address in a **private entry**, or share it on acceptance through an encrypted or remote-signal channel
   to the guest. This changes these parts:
   - the entry;
   - the geo index (index on the approximate point only);
   - the search radius semantics;
   - the explore-map pins.
   
   Listings that already exist would need a migration, or a "legacy exact" flag.
3. **Offer pauses across devices.** Add a `paused: bool` field (`#[serde(default)]`) to `SpecialOffer` (and optionally to
   the weekly and monthly discounts). `price_stay` and `pricing.ts` must ignore a paused offer, and the pricing version
   needs a bump (hh-pricing-v3), because the terms hash covers the pricing rules. The UI would then store pauses in the
   entry instead of localStorage.
4. **Per-date offers.** Each date in `custom_day_prices` is a price, not a discount. If hosts need "X% off these dates"
   beyond the single special offer, `ListingDiscounts` needs a list of dated offers, and the pricing version needs a
   bump.

## Remaining limitations

- Pauses are device-local, as explained in [section 3](#3-host-offer-management).
- Existing listings keep any labels written before this change. Some lack a country ("Alfama, Lisbon"), so the page
  shows the city and leaves the country out rather than guessing.
- Exact coordinates remain public on the DHT, and the explore map uses them; see
  [the DHT-level privacy limitation](#dht-level-privacy-limitation-unchanged-by-this-branch).
- Photon is a public service with fair-use limits. Production needs a self-hosted or contracted geocoder. When the
  geocoder is unavailable, the host cannot set a location; that is the intended behaviour.
