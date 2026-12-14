import test from 'node:test';
import assert from 'node:assert/strict';
import { loadLocalState, localPrefsKey, saveLocalState } from './HolochainAdapter';

/** An in-memory Storage, so each test starts from a clean browser profile. */
function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

const GUEST = 'uhCAkGuestAgentKey';
const HOST = 'uhCAkHostAgentKey';

test('preferences and saved stays are kept per identity', () => {
  const storage = memoryStorage();
  const guest = loadLocalState(GUEST, storage);
  guest.preferredCurrency = 'EUR';
  guest.savedListingHashes = ['uhCkkGuestFavourite'];
  saveLocalState(GUEST, guest, storage);

  // Switching to the host identity in the same browser shows none of the guest's state.
  const host = loadLocalState(HOST, storage);
  assert.equal(host.preferredCurrency, 'GBP');
  assert.deepEqual(host.savedListingHashes, []);
  host.preferredCurrency = 'USD';
  saveLocalState(HOST, host, storage);

  // Switching back restores the guest's own state, untouched by the host's changes.
  const again = loadLocalState(GUEST, storage);
  assert.equal(again.preferredCurrency, 'EUR');
  assert.deepEqual(again.savedListingHashes, ['uhCkkGuestFavourite']);
  assert.ok(storage.data.has(localPrefsKey(GUEST)) && storage.data.has(localPrefsKey(HOST)));
});

test('state saved before identities were separated goes to one identity only', () => {
  const storage = memoryStorage();
  storage.setItem(
    'holohomes.hc.local-prefs.v1',
    JSON.stringify({ preferredCurrency: 'EUR', savedListingHashes: ['uhCkkOld'], savedTripLists: [] }),
  );
  const first = loadLocalState(GUEST, storage);
  assert.deepEqual(first.savedListingHashes, ['uhCkkOld']);
  assert.equal(storage.getItem('holohomes.hc.local-prefs.v1'), null, 'the shared key is removed');
  const second = loadLocalState(HOST, storage);
  assert.deepEqual(second.savedListingHashes, [], 'a second identity does not inherit it');
});
