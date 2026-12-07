import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveReviewerDisplayName } from './reviewers';

test('resolveReviewerDisplayName maps seeded agent keys and current user to readable names', () => {
  assert.equal(
    resolveReviewerDisplayName('uhCAkReviewerElena00000000000000000000000001'),
    'Elena M.',
  );
  assert.equal(
    resolveReviewerDisplayName('uhCAkReviewerTomas00000000000000000000000003'),
    'Tomás R.',
  );
  assert.equal(
    resolveReviewerDisplayName('uhCAkMyAgentKey123456', 'uhCAkMyAgentKey123456'),
    'You',
  );
  assert.equal(
    resolveReviewerDisplayName('uhCAkGuestClara000000000000000000000000009'),
    'Clara',
  );
  assert.equal(
    resolveReviewerDisplayName('uhCAkRandomUnmappedKey9999999999999999999'),
    'HoloHomes Guest',
  );
});
