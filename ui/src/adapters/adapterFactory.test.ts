import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createHomesDemoAdapter,
  getBookingStatus,
  registerHolochainAdapterConnector,
  setActiveHomesDemoAdapter,
  type HolochainLauncherEnv,
  type HomesDemoAdapter,
} from './index';
import { MockHolochainAdapter } from './MockHolochainAdapter';

test('createHomesDemoAdapter defaults to MockHolochainAdapter in standard browser mode', async () => {
  setActiveHomesDemoAdapter(null);
  registerHolochainAdapterConnector(null);

  const adapter = await createHomesDemoAdapter({
    launcherEnv: null,
    persistMockState: false,
  });

  assert.ok(adapter instanceof MockHolochainAdapter);
  assert.equal(await adapter.getPreferredCurrency(), 'GBP');
  await adapter.setPreferredCurrency('EUR');
  assert.equal(await adapter.getPreferredCurrency(), 'EUR');

  const initialSaved = await adapter.getSavedListingHashes();
  const savedAfterAdd = await adapter.toggleSavedListingHash('uhCkkLisbonAlfama01');
  assert.ok(savedAfterAdd.includes('uhCkkLisbonAlfama01'));
  assert.equal(savedAfterAdd.length, initialSaved.length + 1);
  const savedAfterRemove = await adapter.toggleSavedListingHash('uhCkkLisbonAlfama01');
  assert.deepEqual(savedAfterRemove, initialSaved);
});

test('createHomesDemoAdapter invokes HolochainAdapter connector when __HC_LAUNCHER_ENV__ is present', async () => {
  const mockLauncherEnv: HolochainLauncherEnv = {
    APP_INTERFACE_PORT: 8888,
    INSTALLED_APP_ID: 'homesdemo',
    APP_INTERFACE_TOKEN: [1, 2, 3, 4],
  };

  let receivedPort = 0;
  const fakeConductorAdapter = new MockHolochainAdapter({ persist: false });

  const adapter = await createHomesDemoAdapter({
    launcherEnv: mockLauncherEnv,
    holochainConnector: async (env): Promise<HomesDemoAdapter> => {
      receivedPort = env.APP_INTERFACE_PORT;
      return fakeConductorAdapter;
    },
  });

  assert.equal(receivedPort, 8888);
  assert.strictEqual(adapter, fakeConductorAdapter);
});

test('Holochain v1 domain types enforce microsecond timestamps, Active/Archived, and Pending/Accepted/Declined', async () => {
  const adapter = new MockHolochainAdapter({ persist: false });
  const bookings = await adapter.getMyBookings();
  assert.ok(bookings.length > 0);

  for (const booking of bookings) {
    const status = getBookingStatus(booking);
    assert.ok(['Pending', 'Accepted', 'Declined'].includes(status));
    // Microsecond Unix timestamps are > 1e15
    assert.ok(booking.request.check_in > 1e15);
    assert.ok(booking.request.check_out > booking.request.check_in);
    assert.ok(booking.request_record.signed_action.hashed.content.timestamp > 1e15);
  }

  const listings = await adapter.getMyListings();
  assert.ok(listings.length > 0);
  for (const view of listings) {
    assert.ok(['Active', 'Archived'].includes(view.listing.status));
    assert.ok(view.record.signed_action.hashed.content.timestamp > 1e15);
  }
});

test('a Standalone Launcher page before its session gets an empty placeholder: no demo listings or stock photos', async () => {
  setActiveHomesDemoAdapter(null);
  registerHolochainAdapterConnector(null);
  const g = globalThis as unknown as { document?: unknown };
  const previous = g.document;
  g.document = { querySelector: (s: string) => (s === 'meta[name="hh-launcher-nonce"]' ? { getAttribute: () => 'nonce-1' } : null) };
  try {
    const adapter = await createHomesDemoAdapter({ launcherEnv: null });
    assert.ok(adapter instanceof MockHolochainAdapter);
    const out = await adapter.searchListings({ center: { lat: 38.71, lng: -9.14 }, radius_km: 20000, method: 'Both' });
    assert.equal(out.matches.length, 0, 'no sample listings');
    assert.deepEqual(await adapter.getMyBookings(), []);
  } finally {
    g.document = previous;
    setActiveHomesDemoAdapter(null);
  }
});
