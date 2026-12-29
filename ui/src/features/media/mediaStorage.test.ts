import assert from 'node:assert/strict';
import test from 'node:test';
import { MockHolochainAdapter } from '../../adapters/MockHolochainAdapter';
import { MemoryMediaStorage } from './mediaStorage';
import { buildMockProcessedResult } from './testFixtures';

test('MemoryMediaStorage stores optimised variants, deduplicates hashes, and preserves published photos on draft cleanup', async () => {
  const storage = new MemoryMediaStorage();
  const draftA = buildMockProcessedResult('bedroom1', 2000, 1500);
  const draftB = buildMockProcessedResult('abandoned99', 1800, 1200);

  const savedA = await storage.storeProcessedPhoto(draftA, { temporary: true });
  const savedB = await storage.storeProcessedPhoto(draftB, { temporary: true });
  assert.equal(savedA.storageUrl, `local://${draftA.contentHash}`);

  // Publish draftA only, then discard temporary uploads
  await storage.markPublished([draftA.contentHash]);
  const deletedCount = await storage.deleteTemporary([draftA.contentHash, draftB.contentHash]);
  assert.equal(deletedCount, 1);

  // Published photo survives, temporary abandoned photo was cleaned up
  assert.equal(await storage.hasContentHash(draftA.contentHash), true);
  assert.equal(await storage.hasContentHash(draftB.contentHash), false);
  assert.equal(await storage.resolveVariantUrl(savedA.storageUrl, 'thumbnail'), `memory://${draftA.contentHash}?variant=thumbnail`);
  assert.equal(await storage.resolveVariantUrl(savedB.storageUrl, 'card'), null);
});

test('MockHolochainAdapter supports photo reordering, cover promotion, replacement, and hidden-listing photo persistence', async () => {
  const adapter = new MockHolochainAdapter();
  const listings = await adapter.getMyListings();
  const target = listings[0]!;
  const hash = target.listing_hash;

  // Replace with 3 ordered photos + room categories
  const updated = await adapter.replaceListingPhotos(hash, [
    {
      storage_url: 'local://photo_one',
      content_hash: 'photo_one',
      caption: 'Front garden path',
      sort_order: 0,
      is_cover: false,
      category: 'Exterior',
      width: 1600,
      height: 1200,
    },
    {
      storage_url: 'local://photo_two',
      content_hash: 'photo_two',
      caption: 'Primary bedroom',
      sort_order: 1,
      is_cover: true,
      category: 'Bedroom',
      width: 1600,
      height: 1067,
    },
    {
      storage_url: 'local://photo_three',
      content_hash: 'photo_three',
      caption: 'Kitchen island',
      sort_order: 2,
      is_cover: false,
      category: 'Kitchen',
      width: 1200,
      height: 900,
    },
  ]);
  assert.equal(updated.length, 3);
  assert.equal(updated[1]?.is_cover, true);

  // Edit another listing field while hidden -> photos stay intact
  await adapter.updateListing({
    original_listing_hash: hash,
    previous_listing_hash: target.record.signed_action.hashed.hash,
    title: 'Updated Title Keeping Photos',
    description: target.listing.description,
    max_guests: target.listing.max_guests,
    status: 'Archived',
    extras: target.listing.extras,
  });

  const fetched = await adapter.getListingPhotos(hash);
  assert.equal(fetched.length, 3);
  assert.equal(fetched[0]?.content_hash, 'photo_two'); // cover photo sorted first
  assert.equal(fetched[0]?.category, 'Bedroom');
});
