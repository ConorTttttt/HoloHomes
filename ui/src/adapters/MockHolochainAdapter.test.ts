import test from 'node:test';
import assert from 'node:assert/strict';
import { MockHolochainAdapter } from './MockHolochainAdapter';
import { buildInitialSeedState } from './seedData';
import { isoDateToUnixUs, relativeIsoDate } from '../lib/dates';

test('searchListings filters by radius, min_guests, and busy_ranges overlap', async () => {
  const adapter = new MockHolochainAdapter({
    persist: false,
    initialState: buildInitialSeedState(new Date('2026-12-04T12:00:00.000Z')),
  });

  const lisbonCenter = { lat: 38.7075, lng: -9.1364 };
  const allLisbon = await adapter.searchListings({
    center: lisbonCenter,
    radius_km: 20,
    method: 'Both',
  });
  assert.equal(allLisbon.matches.length, 5);
  assert.ok(allLisbon.geohash_cells.length > 0);
  assert.ok(allLisbon.h3_cells.length > 0);

  const familyOnly = await adapter.searchListings({
    center: lisbonCenter,
    radius_km: 20,
    method: 'Geohash',
    min_guests: 5,
  });
  assert.equal(familyOnly.matches.length, 1);
  assert.equal(familyOnly.h3_cells.length, 0);

  // Check availability exclusion: Alfama Loft has busy offset [4, 8]
  const base = new Date('2026-12-04T12:00:00.000Z');
  const available = await adapter.searchListings({
    center: lisbonCenter,
    radius_km: 20,
    method: 'H3',
    available_check_in: isoDateToUnixUs(relativeIsoDate(5, base)),
    available_check_out: isoDateToUnixUs(relativeIsoDate(7, base)),
  });
  assert.ok(
    !available.matches.some((m) => m.listing.title === 'Sunlit Alfama Limestone Loft'),
    'Busy listing should be excluded when search dates overlap busy_ranges',
  );
});

test('booking accept updates busy ranges and blocks overlapping host acceptance', async () => {
  const base = new Date('2026-12-04T12:00:00.000Z');
  const adapter = new MockHolochainAdapter({
    persist: false,
    initialState: buildInitialSeedState(base),
  });

  const myListings = await adapter.getMyListings();
  assert.ok(myListings.length >= 2);
  const alfama = myListings[0];
  const requests = await adapter.getBookingRequestsForListing(alfama.listing_hash);

  // Accepting the conflicting request must fail
  const conflictReq = requests.find((r) => r.request_hash.includes('Conflict'));
  assert.ok(conflictReq);
  await assert.rejects(() =>
    adapter.respondToBooking({
      request_hash: conflictReq.request_hash,
      decision: 'Accepted',
      note: 'Try accept',
    }),
  );

  // Accepting the clean request must succeed and add to busy ranges
  const cleanReq = requests.find((r) => r.request_hash.includes('Clean'));
  assert.ok(cleanReq);
  await adapter.respondToBooking({
    request_hash: cleanReq.request_hash,
    decision: 'Accepted',
    note: 'Welcome to Alfama!',
  });
  const busy = await adapter.getBusyRangesForListing(alfama.listing_hash);
  assert.ok(busy.some((b) => b.check_in === cleanReq.request.check_in));
});

test('Flowsta simulated vault link marks new reviews as verified and supports revoke', async () => {
  const adapter = new MockHolochainAdapter({
    persist: false,
    initialState: buildInitialSeedState(new Date('2026-12-04T12:00:00.000Z')),
  });

  assert.equal((await adapter.getIdentityLinks(adapter.myAgent)).length, 0);
  const attestationHash = await adapter.simulateFlowstaVaultLink();
  const links = await adapter.getIdentityLinks(adapter.myAgent);
  assert.equal(links.length, 1);

  const myTrips = await adapter.getMyBookings();
  const nowUs = Date.now() * 1000;
  const accepted = myTrips.find(
    (b) => b.response?.decision === 'Accepted' && b.request.check_out < nowUs,
  );
  assert.ok(accepted);

  await adapter.createReview({
    booking_request_hash: accepted.request_hash,
    rating: 5,
    text: 'Verified review test!',
  });

  const reviews = await adapter.getReviewsForListing(accepted.request.listing_hash);
  const mine = reviews.reviews.find((r) => r.review.text === 'Verified review test!');
  assert.ok(mine);
  assert.ok(mine.flowsta_identity !== null);

  await adapter.revokeLink(attestationHash);
  assert.equal((await adapter.getIdentityLinks(adapter.myAgent)).length, 0);
});

test('host manual date blocking updates busy_ranges and unblocking restores availability', async () => {
  const base = new Date('2026-12-04T12:00:00.000Z');
  const adapter = new MockHolochainAdapter({
    persist: false,
    initialState: buildInitialSeedState(base),
  });

  const myListings = await adapter.getMyListings();
  const listingHash = myListings[0].listing_hash;
  const startUs = isoDateToUnixUs(relativeIsoDate(25, base));
  const endUs = isoDateToUnixUs(relativeIsoDate(28, base));

  await adapter.blockHostDateRange(listingHash, { check_in: startUs, check_out: endUs });
  const busyAfterBlock = await adapter.getBusyRangesForListing(listingHash);
  assert.ok(busyAfterBlock.some((r) => r.check_in === startUs && r.check_out === endUs));

  await adapter.unblockHostDateRange(listingHash, { check_in: startUs, check_out: endUs });
  const busyAfterUnblock = await adapter.getBusyRangesForListing(listingHash);
  assert.ok(!busyAfterUnblock.some((r) => r.check_in === startUs && r.check_out === endUs));
});

test('named saved trip lists support create, toggle, rename, delete, and sync savedListingHashes', async () => {
  const adapter = new MockHolochainAdapter({
    persist: false,
    initialState: buildInitialSeedState(new Date('2026-12-05T12:00:00.000Z')),
  });

  const initialLists = await adapter.getSavedTripLists();
  assert.equal(initialLists.length, 2);
  assert.equal(initialLists[0].name, 'Lisbon Getaway');
  assert.equal(initialLists[1].name, 'Europe Wishlist');

  const created = await adapter.createSavedTripList('Summer Coast', 'Aug 2027');
  assert.equal(created.name, 'Summer Coast');
  assert.equal(created.datesNote, 'Aug 2027');

  const lisbon = await adapter.searchListings({
    center: { lat: 38.7075, lng: -9.1364 },
    radius_km: 20,
    method: 'H3',
  });
  const targetHash = lisbon.matches[2].listing_hash;

  const afterToggle = await adapter.toggleListingInTripList(created.id, targetHash);
  const found = afterToggle.find((l) => l.id === created.id);
  assert.ok(found?.listingHashes.includes(targetHash));

  const savedUnion = await adapter.getSavedListingHashes();
  assert.ok(savedUnion.includes(targetHash));

  const afterRename = await adapter.renameSavedTripList(created.id, 'Atlantic Roadtrip', 'Sep 2027');
  assert.equal(afterRename.find((l) => l.id === created.id)?.name, 'Atlantic Roadtrip');

  const afterDelete = await adapter.deleteSavedTripList(created.id);
  assert.equal(afterDelete.some((l) => l.id === created.id), false);
});

test('seeded listings include HoloFuel opt-in mix, weekend multipliers, custom day prices, and special offers', async () => {
  const adapter = new MockHolochainAdapter({
    persist: false,
    initialState: buildInitialSeedState(new Date('2026-12-05T12:00:00.000Z')),
  });

  const europe = await adapter.searchListings({
    center: { lat: 48.0, lng: 0.0 },
    radius_km: 3000,
    method: 'H3',
  });
  assert.equal(europe.matches.length, 14);
  const hfCount = europe.matches.filter((m) => m.listing.extras?.accepts_holofuel).length;
  assert.equal(hfCount, 7);
  const estHfCount = europe.matches.filter(
    (m) => m.listing.extras?.accepts_holofuel && !m.listing.extras?.nightly_price_hf,
  ).length;
  assert.ok(estHfCount >= 2);
  const specialOfferCount = europe.matches.filter(
    (m) => Boolean(m.listing.extras?.discounts?.special_offer),
  ).length;
  assert.ok(specialOfferCount >= 4);
});

test('withdrawBookingRequest cancels guest Pending requests and rejects already decided bookings', async () => {
  const adapter = new MockHolochainAdapter({
    persist: false,
    initialState: buildInitialSeedState(new Date('2026-12-05T12:00:00.000Z')),
  });

  const before = await adapter.getMyBookings();
  const pending = before.find((b) => b.response === null);
  const accepted = before.find((b) => b.response?.decision === 'Accepted');
  assert.ok(pending, 'Expected a seeded pending booking request');
  assert.ok(accepted, 'Expected a seeded accepted booking');

  // Cannot withdraw an already accepted booking
  await assert.rejects(() => adapter.withdrawBookingRequest(accepted.request_hash));

  // Withdrawing a pending request removes it cleanly
  await adapter.withdrawBookingRequest(pending.request_hash);
  const after = await adapter.getMyBookings();
  assert.equal(
    after.some((b) => b.request_hash === pending.request_hash),
    false,
  );
});

test('createReview rejects upcoming accepted stays before check_out and allows past stays', async () => {
  const now = new Date();
  const adapter = new MockHolochainAdapter({
    persist: false,
    initialState: buildInitialSeedState(now),
  });

  const myListings = await adapter.getMyListings();
  const targetListing = myListings[0];
  assert.ok(targetListing, 'Expected a seeded listing');

  // Create & accept an upcoming stay (check-out in the future)
  const upcomingReq = await adapter.requestBooking({
    listing_hash: targetListing.listing_hash,
    check_in: (now.getTime() + 10 * 86_400_000) * 1000,
    check_out: (now.getTime() + 14 * 86_400_000) * 1000,
    guests: 2,
    message: 'Future trip',
  });
  await adapter.respondToBooking({
    request_hash: upcomingReq.signed_action.hashed.hash,
    decision: 'Accepted',
    note: 'Confirmed',
  });

  await assert.rejects(
    () =>
      adapter.createReview({
        booking_request_hash: upcomingReq.signed_action.hashed.hash,
        rating: 5,
        text: 'Before check-out should fail',
      }),
    /checked out/i,
  );

  const trips = await adapter.getMyBookings();
  const past = trips.find(
    (b) => b.response?.decision === 'Accepted' && b.request.check_out < now.getTime() * 1000,
  );
  assert.ok(past, 'Expected a seeded past accepted stay');

  await adapter.createReview({
    booking_request_hash: past.request_hash,
    rating: 5,
    text: 'After check-out succeeds',
  });
});

test('cancelBooking cancels upcoming accepted stays and releases busy ranges', async () => {
  const now = new Date();
  const adapter = new MockHolochainAdapter({
    persist: false,
    initialState: buildInitialSeedState(now),
  });

  const myListings = await adapter.getMyListings();
  const targetListing = myListings[0];
  assert.ok(targetListing, 'Expected a seeded listing');

  const checkIn = (now.getTime() + 60 * 86_400_000) * 1000;
  const checkOut = (now.getTime() + 64 * 86_400_000) * 1000;
  const reqRecord = await adapter.requestBooking({
    listing_hash: targetListing.listing_hash,
    check_in: checkIn,
    check_out: checkOut,
    guests: 2,
    message: 'Upcoming trip to cancel',
  });
  const requestHash = reqRecord.signed_action.hashed.hash;
  await adapter.respondToBooking({
    request_hash: requestHash,
    decision: 'Accepted',
    note: 'See you soon',
  });

  const busyBefore = await adapter.getBusyRangesForListing(targetListing.listing_hash);
  assert.ok(
    busyBefore.some((r) => r.check_in === checkIn),
    'Upcoming accepted stay should initially block listing dates',
  );

  const cancelledRecord = await adapter.cancelBooking(requestHash, 'Plans changed');
  assert.equal(cancelledRecord.entry.Present?.decision, 'Cancelled');
  // The public record carries no free text; the reason is in the private booking conversation.
  assert.equal(cancelledRecord.entry.Present?.note, '');
  const thread = await adapter.getConversationMessages({ type: 'Booking', request_hash: requestHash });
  assert.deepEqual(
    thread.messages.map((m) => (m.content.state === 'Readable' ? [m.content.kind, m.content.body] : null)),
    [
      ['BookingRequestNote', 'Upcoming trip to cancel'],
      ['AcceptanceNote', 'See you soon'],
      ['CancellationReason', 'Plans changed'],
    ],
  );

  const busyAfter = await adapter.getBusyRangesForListing(targetListing.listing_hash);
  assert.equal(
    busyAfter.some((r) => r.check_in === checkIn),
    false,
    'Cancelled booking dates should be released immediately',
  );

  // Cannot cancel the same booking twice
  await assert.rejects(() => adapter.cancelBooking(requestHash));
});



test('private locations: listings publish only the public area; private details stay with the host', async () => {
  const adapter = new MockHolochainAdapter({ persist: false, initialState: buildInitialSeedState() });
  const home = { lat: 51.550731, lng: -0.140457 };
  const record = await adapter.createListing({
    title: 'Private flat',
    description: 'Test',
    location: home,
    max_guests: 2,
    private_details: { street_address: 'Leighton Road', property_number: '12', postcode: 'NW5 2QE' },
    access_details: { access_instructions: 'Key safe 4711' },
  });
  const listingHash = record.signed_action.hashed.hash;
  const published = JSON.stringify(await adapter.getListing(listingHash));
  for (const secret of [String(home.lat), String(home.lng), 'Leighton', 'NW5', '4711']) {
    assert.ok(!published.includes(secret), `public listing leaks ${secret}`);
  }
  const mine = await adapter.getMyPrivatePropertyDetails(listingHash);
  assert.deepEqual(mine?.exact_location, home);
  assert.equal(mine?.street_address, 'Leighton Road');
  assert.equal((await adapter.getMyAccessDetails(listingHash))?.access_instructions, 'Key safe 4711');

  // A correction must stay in the public area.
  await assert.rejects(
    adapter.setPrivatePropertyDetails({
      listing_hash: listingHash,
      exact_location: { lat: 51.4613, lng: -0.1156 },
      details: { ...mine!, street_address: 'Elsewhere' },
    }),
    /outside this listing's public area/,
  );
});

test('private locations: only the booking guest sees arrival details, and only once confirmed', async () => {
  // Seeded eight days ahead, the seed's accepted trip (days -10 to -6) is under way today.
  const state = buildInitialSeedState(new Date(Date.now() + 8 * 86_400_000));
  const adapter = new MockHolochainAdapter({ persist: false, initialState: state });
  const mineAsGuest = state.bookings.filter((b) => b.request_record.signed_action.hashed.content.author === adapter.myAgent);
  const accepted = mineAsGuest.find((b) => b.response?.decision === 'Accepted' && b.request.check_out > Date.now() * 1000);
  const pending = mineAsGuest.find((b) => b.response === null);
  const declined = mineAsGuest.find((b) => b.response?.decision === 'Declined');
  assert.ok(accepted && pending && declined, 'seed has accepted, pending and declined bookings for this agent');

  const confirmed = await adapter.getArrivalInfo(accepted!.request_hash);
  assert.equal(confirmed.eligibility.eligibility, 'Eligible');
  assert.equal(confirmed.address.state, 'Delivered');
  const waiting = await adapter.getArrivalInfo(pending!.request_hash);
  assert.equal(waiting.eligibility.eligibility, 'PendingRequest');
  assert.equal(waiting.address.state, 'NotEligible');
  const refused = await adapter.getArrivalInfo(declined!.request_hash);
  assert.equal(refused.address.state, 'NoLongerAvailable');

  // Not the host of the guest's listing: no access to its private details.
  await assert.rejects(adapter.getMyPrivatePropertyDetails(accepted!.request.listing_hash), /Only the listing's host/);
  // Not the guest of someone else's booking.
  const someoneElses = state.bookings.find((b) => b.request_record.signed_action.hashed.content.author !== adapter.myAgent);
  if (someoneElses) {
    await assert.rejects(adapter.getArrivalInfo(someoneElses.request_hash), /Only the booking's guest/);
  }
});

test('private arrival: material vs instruction-only corrections, scheduled access, cancellation withdrawal, offline host, and identity switching', async () => {
  const hostAgent = 'uhCAkHostArrivalTest0000000000000000000000001';
  const guestAgent = 'uhCAkGuestArrivalTest000000000000000000000002';
  const otherAgent = 'uhCAkOtherArrivalTest000000000000000000000003';
  const adapter = new MockHolochainAdapter({
    persist: false,
    initialState: buildInitialSeedState(),
    myAgent: hostAgent,
  });

  const home = { lat: 38.7118, lng: -9.1303 };
  const created = await adapter.createListing({
    title: 'Test Arrival Loft',
    description: 'Fictional test stay',
    location: home,
    public_area_resolution: 6,
    max_guests: 2,
    private_details: {
      street_address: 'Rua Fictícia',
      property_number: '10',
      postcode: '1100-000',
      locality: 'Lisbon',
      country: 'Portugal',
      parking_instructions: 'Garage level -1',
      directions: 'Near fictional square',
      arrival_instructions: 'Ring bell B',
      address_release: 'OnConfirmation',
    },
    access_details: {
      access_instructions: 'Door code: DEMO-1111',
      release_hours_before_check_in: 48,
    },
  });
  const listingHash = created.signed_action.hashed.hash;

  // Public search & listing leak scan
  const searchOut = await adapter.searchListings({ center: home, radius_km: 10, method: 'H3' });
  const serializedPublic = JSON.stringify(searchOut.matches.find((m) => m.listing_hash === listingHash));
  for (const secret of ['Rua Fictícia', '1100-000', 'DEMO-1111', String(home.lat), String(home.lng)]) {
    assert.ok(!serializedPublic.includes(secret), `public search match must not contain ${secret}`);
  }
  assert.equal(searchOut.matches.find((m) => m.listing_hash === listingHash)?.listing.public_area_resolution, 6);

  // Guest books a stay 5 days out (address due immediately; 48h access still scheduled)
  adapter.switchMockAgent(guestAgent);
  const now = Date.now();
  const checkIn = (now + 5 * 86_400_000) * 1000;
  const checkOut = (now + 8 * 86_400_000) * 1000;
  const req = await adapter.requestBooking({
    listing_hash: listingHash,
    check_in: checkIn,
    check_out: checkOut,
    guests: 2,
    message: 'Arrival unit test',
  });
  const requestHash = req.signed_action.hashed.hash;

  // Host accepts
  adapter.switchMockAgent(hostAgent);
  await adapter.respondToBooking({ request_hash: requestHash, decision: 'Accepted', note: 'Welcome' });
  const statusBeforeEdit = await adapter.getArrivalSharingStatus(requestHash);
  assert.equal(statusBeforeEdit.address.state, 'Delivered');
  assert.equal(statusBeforeEdit.access.state, 'Scheduled');

  // Instruction-only edit does NOT require acknowledgement
  const priv1 = (await adapter.getMyPrivatePropertyDetails(listingHash))!;
  await adapter.setPrivatePropertyDetails({
    listing_hash: listingHash,
    details: { ...priv1, parking_instructions: 'Garage level -2' },
  });
  const statusAfterInstr = await adapter.getArrivalSharingStatus(requestHash);
  assert.equal(statusAfterInstr.address.state, 'Delivered');

  // Material street edit DOES require acknowledgement
  await adapter.setPrivatePropertyDetails({
    listing_hash: listingHash,
    details: { ...priv1, street_address: 'Avenida Fictícia', property_number: '12B' },
  });
  const statusAfterMaterial = await adapter.getArrivalSharingStatus(requestHash);
  assert.equal(statusAfterMaterial.address.state, 'AwaitingGuestAcknowledgement');

  // Guest checks arrival info, sees changes & scheduled access, and acknowledges
  adapter.switchMockAgent(guestAgent);
  const guestInfo = await adapter.getArrivalInfo(requestHash);
  assert.equal(guestInfo.address.state, 'Delivered');
  assert.equal(guestInfo.access.state, 'Pending');
  if (guestInfo.address.state === 'Delivered') {
    assert.equal(guestInfo.address.needs_acknowledgement, true);
    assert.ok(guestInfo.address.changes.some((c) => c.includes('Street address')));
    await adapter.acknowledgeArrivalInfo(guestInfo.address.delivery_hash);
  }

  // Host now sees Delivered (acknowledged)
  adapter.switchMockAgent(hostAgent);
  const statusAfterAck = await adapter.getArrivalSharingStatus(requestHash);
  assert.equal(statusAfterAck.address.state, 'Delivered');

  // Offline host returns HostUnreachable on askHostForArrivalInfo
  adapter.setMockHostOffline(true);
  adapter.switchMockAgent(guestAgent);
  const offlineRes = await adapter.askHostForArrivalInfo(requestHash);
  assert.equal(offlineRes.result, 'HostUnreachable');

  // Unrelated participant is rejected
  adapter.switchMockAgent(otherAgent);
  await assert.rejects(adapter.getArrivalInfo(requestHash), /Only the booking's guest/);

  // Cancellation withdraws arrival info
  adapter.switchMockAgent(guestAgent);
  await adapter.cancelBooking(requestHash, 'Cancelled in test');
  const afterCancel = await adapter.getArrivalInfo(requestHash);
  assert.equal(afterCancel.address.state, 'NoLongerAvailable');
  if (afterCancel.address.state === 'NoLongerAvailable') {
    assert.equal(afterCancel.address.was_delivered, true);
  }
});

test('host visibility lifecycle: archived exclusion, booking rejection, preservation, error guard, and reload persistence', async () => {
  const store = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };
  const prevWindow = (globalThis as Record<string, unknown>).window;
  Object.defineProperty(globalThis, 'window', {
    value: { localStorage: mockLocalStorage },
    configurable: true,
    writable: true,
  });

  try {
    const adapter = new MockHolochainAdapter({ persist: true, initialState: buildInitialSeedState() });
    const myListings = await adapter.getMyListings();
    const target = myListings[0];
    assert.ok(target, 'seeded host has a listing');

    const nowMs = Date.now();
    const blockRange = {
      check_in: (nowMs + 20 * 86_400_000) * 1000,
      check_out: (nowMs + 22 * 86_400_000) * 1000,
    };
    await adapter.blockHostDateRange(target.listing_hash, blockRange);

    const hostBookingsBefore = await adapter.getBookingRequestsForListing(target.listing_hash);

    // Failed status update throws before mutating state
    adapter.setMockNextUpdateListingError('Simulated DHT write failure');
    await assert.rejects(
      adapter.updateListing({
        original_listing_hash: target.listing_hash,
        previous_listing_hash: target.record.signed_action.hashed.hash,
        title: target.listing.title,
        description: target.listing.description,
        max_guests: target.listing.max_guests,
        status: 'Archived',
        extras: target.listing.extras,
      }),
      /Simulated DHT write failure/,
    );
    const afterFail = await adapter.getListing(target.listing_hash);
    assert.equal(afterFail?.entry.Present?.status, 'Active');

    // Confirm hide -> Archived
    const archivedRec = await adapter.updateListing({
      original_listing_hash: target.listing_hash,
      previous_listing_hash: target.record.signed_action.hashed.hash,
      title: target.listing.title,
      description: target.listing.description,
      max_guests: target.listing.max_guests,
      status: 'Archived',
      extras: target.listing.extras,
    });
    assert.equal(archivedRec.entry.Present?.status, 'Archived');

    // Excluded from public search
    const searchWhenHidden = await adapter.searchListings({
      center: target.listing.location,
      radius_km: 25,
      method: 'H3',
    });
    assert.ok(!searchWhenHidden.matches.some((m) => m.listing_hash === target.listing_hash));

    // Rejects new booking requests from guests
    adapter.switchMockAgent('uhCAkGuestAttemptingHidden0000000000000000001');
    await assert.rejects(
      adapter.requestBooking({
        listing_hash: target.listing_hash,
        check_in: (nowMs + 30 * 86_400_000) * 1000,
        check_out: (nowMs + 32 * 86_400_000) * 1000,
        guests: 1,
        message: 'Should fail on hidden listing',
      }),
      /not accepting bookings/,
    );

    // Editing a hidden listing keeps status Archived and preserves pricing, blocks, and existing bookings
    adapter.switchMockAgent(target.record.signed_action.hashed.content.author);
    const editedHidden = await adapter.updateListing({
      original_listing_hash: target.listing_hash,
      previous_listing_hash: archivedRec.signed_action.hashed.hash,
      title: `${target.listing.title} (Refreshed)`,
      description: target.listing.description,
      max_guests: target.listing.max_guests,
      status: 'Archived',
      extras: target.listing.extras,
    });
    assert.equal(editedHidden.entry.Present?.status, 'Archived');
    assert.equal(editedHidden.entry.Present?.extras?.nightly_price, target.listing.extras?.nightly_price);
    const blocksWhileHidden = await adapter.getHostBlockedRanges(target.listing_hash);
    assert.equal(blocksWhileHidden.length, 1);
    const hostBookingsWhileHidden = await adapter.getBookingRequestsForListing(target.listing_hash);
    assert.equal(hostBookingsWhileHidden.length, hostBookingsBefore.length);

    // Persists across simulated reload
    const reloaded = new MockHolochainAdapter({ persist: true });
    const reloadedListing = await reloaded.getListing(target.listing_hash);
    assert.equal(reloadedListing?.entry.Present?.status, 'Archived');
    assert.equal(reloadedListing?.entry.Present?.title, `${target.listing.title} (Refreshed)`);

    // Restore -> Active puts it back in public search
    await reloaded.updateListing({
      original_listing_hash: target.listing_hash,
      previous_listing_hash: reloadedListing!.signed_action.hashed.hash,
      title: reloadedListing!.entry.Present!.title,
      description: reloadedListing!.entry.Present!.description,
      max_guests: reloadedListing!.entry.Present!.max_guests,
      status: 'Active',
      extras: reloadedListing!.entry.Present!.extras,
    });
    const searchWhenRestored = await reloaded.searchListings({
      center: target.listing.location,
      radius_km: 25,
      method: 'H3',
    });
    assert.ok(searchWhenRestored.matches.some((m) => m.listing_hash === target.listing_hash));
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      Object.defineProperty(globalThis, 'window', {
        value: prevWindow,
        configurable: true,
        writable: true,
      });
    }
  }
});
