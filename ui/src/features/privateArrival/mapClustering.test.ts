import test from 'node:test';
import assert from 'node:assert/strict';
import { MockHolochainAdapter } from '../../adapters/MockHolochainAdapter';
import { buildInitialSeedState } from '../../adapters/seedData';
import { clusterMatchesByPublicArea } from './mapClustering';

test('clusterMatchesByPublicArea groups listings sharing an H3 public cell without altering coordinates', async () => {
  const adapter = new MockHolochainAdapter({ persist: false, initialState: buildInitialSeedState() });
  const sharedA = { lat: 38.7118, lng: -9.1303 };
  const sharedB = { lat: 38.7121, lng: -9.1308 }; // same res-7 cell as sharedA
  const recA = await adapter.createListing({
    title: 'Shared Cell A',
    description: 'First flat in same cell',
    location: sharedA,
    max_guests: 2,
    public_area_resolution: 7,
  });
  const recB = await adapter.createListing({
    title: 'Shared Cell B',
    description: 'Second flat in same cell',
    location: sharedB,
    max_guests: 3,
    public_area_resolution: 7,
  });

  const out = await adapter.searchListings({
    center: sharedA,
    radius_km: 5,
    method: 'H3',
  });
  const clusters = clusterMatchesByPublicArea(out.matches, 'GBP');
  const sharedCluster = clusters.find((c) =>
    c.matches.some((m) => m.listing_hash === recA.signed_action.hashed.hash),
  );
  assert.ok(sharedCluster, 'expected cluster containing Shared Cell A');
  assert.equal(sharedCluster.isCluster, true);
  assert.ok(sharedCluster.matches.some((m) => m.listing_hash === recB.signed_action.hashed.hash));

  // Cluster coordinates must equal the exact public cell centre, never an invented or exact coordinate
  const pubA = await adapter.getListing(recA.signed_action.hashed.hash);
  assert.deepEqual(sharedCluster.center, pubA!.entry.Present!.location);
  assert.notDeepEqual(sharedCluster.center, sharedA);
  assert.notDeepEqual(sharedCluster.center, sharedB);
});
