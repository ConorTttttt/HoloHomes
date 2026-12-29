# HoloHomes marketplace UX for Alpha 1.4

This UI starts at integration/alpha-1.3 commit `c2a49a8`. It keeps the existing network, agreement templates and executor. Only the UI, its tests and documentation change.

## Reservations

Hosting and the Requests tab both count one item per outstanding request or unacknowledged cancellation. Messages keep their own unread count. The listing overview still reports pending requests for its specific filter. Dismissing a cancellation removes the alert and leaves the booking in history. Past and closed groups start folded. A property filter can open them explicitly.

The Holochain adapter subscribes to existing application signals. A 400 ms timer coalesces bursts and triggers a reread. Signal contents never establish an acceptance, a payment or permission to share private details. Alpha 1.3 has no guaranteed per-request signal. The existing single-flight five-second fallback runs while visible, with immediate checks on return or reconnect. An offline host cannot see a new request until the devices sync. Arrival sharing queries the coordinator again on lifecycle and payment changes. Delivery and release schedules remain under coordinator control.

Trips keeps the selected request in focus through acceptance and actions. Active includes in-progress stays, disputes and settlements. Eligibility for reviews comes from the viewer's lifecycle and existing review records. The availability calendar uses UTC stay dates. Payment deadlines show a local time and zone.

## Payment and privacy

The guest reviews one coordinator quote when available. A listing-only estimate uses the property's currency, with conversions for comparison. Alpha 1.3 chooses escrow at host acceptance. The signed terms and changed-price acknowledgement still govern payment. The host-paid fee model only applies when supplied by the new contract.

Pay opens one in-place confirmation. Before authorisation, the UI writes a pending marker scoped to the agent and request in browser storage. It contains no payment credentials. A second click or reload cannot replay that attempt from an unpaid view. If the result is unclear, check payment status, compare wallet history and use the existing recovery control if a parked payment needs recording. Resume records an existing payment. It does not authorise a second spend. If reconciliation cannot establish an outcome, escalate with the booking reference. Do not clear storage or try paying from another device to resolve uncertainty. The local guard cannot enforce cross-device exclusivity. A verified receipt scan gates the funds-available message.

Saved notes are device-local plaintext in the browser or desktop profile's localStorage, keyed by a JSON tuple containing the namespace, full agent public key and listing hash. A note belongs to the property across lists. Editing is explicit, Cancel discards the draft and Delete note removes the entry. Removing a stay from a list leaves its note for later. Clearing the profile loses notes. There is no backup or cross-device sync. Anyone with access to the browser profile can inspect storage. Use separate OS or browser profiles on a shared device. The note editor and comparison reader do not attach note text to adapter state, listings, messages, diagnostics or analytics. Avoid storing access codes or payment information.

## Integration with booking agreements v2

The TypeScript contract and GBP quote fixture are unchanged copies from `feat/booking-agreements-v2` commit `8b32e1d`. No additional financial calculations or backend writes are inferred from that document. The optional `HoloHomesAdapter.agreements` capability is absent on Alpha 1.3. The following work remains with the v2 integration.

| Surface | Required connection |
| --- | --- |
| Adapter | Provide an identity-bound implementation of `ZomeFunctionsV2` with hash and signature conversion at the boundary. Enable it only on a compatible deployment with end-to-end booking, payment and recovery support. |
| Preferences | Read and publish `get_booking_policy` and `set_booking_policy`. The editor requires a property time zone and an escrow service for automatic escrow acceptance. Run `process_host_duties` while the host is online. |
| Price and acceptance | Supply `quote_booking_v2`, `request_booking_v2` and `accept_booking_v2`. The request carries the quoted policy revision, guest maximum and offer. Provide the signed changed-terms flow through `reconfirm_terms` before enabling renegotiation. |
| Trips and payout | Read `list_booking_projections` and `get_booking_projection` on updates and attach viewer-specific projections to bookings. Map eligibility, deadlines, inspection, dispute and reconciliation states to the active adapter. Host earnings use the returned accommodation, fee payer, service fee and host payout. Wire v2 payment, inspection and claim actions to their tested agreement client before enabling the capability. |
| Promotions | `publish_promotion` returns the public promotion hash used by `OfferRef.Promotion`. There is no short-code lookup, campaign listing or revocation endpoint in this contract. A human-readable coupon requires a resolver and rules for uniqueness and expiry. Existing listing discounts remain available through Pricing & offers. |
| Personalised offers | `send_private_offer` must sign and send to the named guest in an encrypted conversation. `list_my_private_offers` supplies the signed terms for selection on the property. The messaging adapter must decode and display incoming SpecialOffer records. The quote validates eligibility, expiry and redemptions. Private offers cannot be redeemed by sharing a code. |

## Visual checks

The Playwright scenarios use synthetic properties and stay records. The original task had no separate screenshot attachment visible in this workspace.

| View | Before | After |
| --- | --- | --- |
| Host desktop | [1360 px](marketplace/before-host-1360.png) | [1360 px](marketplace/after-host-1360.png) |
| Host mobile | [390 px](marketplace/before-host-390.png) | [390 px](marketplace/after-host-390.png) |
| Guest desktop | [1360 px](marketplace/before-guest-1360.png) | [1360 px](marketplace/after-guest-1360.png) |
| Guest mobile | [390 px](marketplace/before-guest-390.png) | [390 px](marketplace/after-guest-390.png) |

## Verification

- UI unit tests passed 46/46 and desktop unit tests passed 29/29. TypeScript and the production UI build passed. Vite reported a large bundle warning.
- Across targeted Chromium runs, 30 distinct scenarios passed. These covered eight marketplace cases including 1360 px and 390 px captures, six private arrival cases, five host property cases, three messaging cases and eight property offer cases. The marketplace tests include keyboard and touch interaction, cancellation acknowledgement across reloads, identity isolation, review controls and request navigation.
- The Linux Alpha 1.3 desktop package ran with rebuilt UI assets, a local operator and two fresh profiles. Steps 1–19 passed through messaging, request, acceptance, payment confirmation, escrow lock, private arrival delivery, check-in, checkout, settlement and shutdown. Escrow locked in about 15 seconds. Host and guest balance changes were +150 and −155 HHT-GBP respectively.
- The first run timed out during restart and a fresh rerun was interrupted. Steps 20–22 passed separately using the original network and profiles. Both identities, balances, bookings and messages persisted. Startup took about 31 and 30 seconds. These checks used successive UI builds at c7743c8 and 2e360ce. A single uninterrupted run on the final UI and live verification of v2 remain outstanding.
