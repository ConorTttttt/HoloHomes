import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearListingReplaced,
  loadReplacedListings,
  markListingReplaced,
} from './replacedListings';

function installMemoryStorage() {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  return store;
}

test('replacedListings tracks and clears replaced listing metadata per host agent', () => {
  installMemoryStorage();
  const agentA = 'uhCAkHostA';
  const agentB = 'uhCAkHostB';

  assert.deepEqual(loadReplacedListings(agentA), {});

  markListingReplaced(agentA, 'oldHash1', {
    replacedByHash: 'newHash1',
    replacedByTitle: 'Relocated Cliffside Villa',
    archivedAt: 1750000000000,
  });

  const loadedA = loadReplacedListings(agentA);
  assert.equal(loadedA.oldHash1?.replacedByHash, 'newHash1');
  assert.equal(loadedA.oldHash1?.replacedByTitle, 'Relocated Cliffside Villa');
  assert.deepEqual(loadReplacedListings(agentB), {});

  clearListingReplaced(agentA, 'oldHash1');
  assert.deepEqual(loadReplacedListings(agentA), {});
});
