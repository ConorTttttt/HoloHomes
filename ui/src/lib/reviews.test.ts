import test from 'node:test';
import assert from 'node:assert/strict';
import { visibleReviews, orders } from './reviews';
import type { ReviewView } from '../adapters/HoloHomesAdapter';

test('review order is stable across ties, filters are combined, and input is unchanged', () => {
  const data = [3, 5, 3].map(
    (rating, i) =>
      ({
        review: { rating, text: i === 2 ? 'garden' : 'Quiet' },
        created_at: i,
        review_hash: String(i),
      }) as ReviewView,
  );
  const sorted = orders.map((order) =>
    visibleReviews(data, order, 0, '')
      .map((r) => r.review_hash)
      .join(''),
  );
  assert.deepEqual(sorted, ['210', '012', '102', '021']);
  assert.deepEqual(visibleReviews(data, 'Newest', 3, ' QUIET '), [data[0]]);
  assert.deepEqual(visibleReviews(data, 'Newest', 5, 'garden'), []);
  assert.equal(data[0].created_at, 0);
});
