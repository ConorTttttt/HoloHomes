import type { ReviewView } from '../adapters/HoloHomesAdapter';

export const orders = ['Newest', 'Oldest', 'Highest rated', 'Lowest rated'] as const;
export type ReviewOrder = (typeof orders)[number];

export function visibleReviews(all: ReviewView[], order: ReviewOrder, stars: number, query: string) {
  const term = query.trim().toLowerCase();
  // Filter creates a copy. Array.sort retains source order for ties.
  return all
    .filter((r) => (!stars || r.review.rating === stars) && r.review.text.toLowerCase().includes(term))
    .sort((a, b) => {
      switch (order) {
        case 'Newest':
          return b.created_at - a.created_at;
        case 'Oldest':
          return a.created_at - b.created_at;
        case 'Highest rated':
          return b.review.rating - a.review.rating;
        case 'Lowest rated':
          return a.review.rating - b.review.rating;
      }
    });
}
