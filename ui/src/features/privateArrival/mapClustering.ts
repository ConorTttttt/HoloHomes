/**
 * Public ExploreMap clustering by shared H3 public area.
 *
 * Properties in the same public H3 cell naturally share identical public area centre
 * coordinates (`listing.location`). Clustering groups them by `h3_cell` (or rounded public
 * centre when `h3_cell` is missing) without ever inventing or jittering coordinates.
 */
import type { CurrencyCode } from '../../lib/currency';
import { formatListingPrice } from '../../lib/pricing';
import type { GeoPoint, ListingMatch } from '../../adapters/HoloHomesAdapter';

export type ExploreCluster = {
  id: string;
  cell: string;
  center: GeoPoint;
  matches: ListingMatch[];
  areaLabel: string;
  minNightlyLabel: string;
  isCluster: boolean;
};

function clusterKey(match: ListingMatch): string {
  const cell = match.listing.h3_cell?.trim();
  if (cell) return `h3:${cell}`;
  return `pt:${match.listing.location.lat.toFixed(5)},${match.listing.location.lng.toFixed(5)}`;
}

/**
 * Groups public `ListingMatch` items that occupy the same H3 public area into one map
 * marker positioned strictly at the shared public area centre.
 */
export function clusterMatchesByPublicArea(
  matches: ListingMatch[],
  currency: CurrencyCode,
): ExploreCluster[] {
  const buckets = new Map<string, ListingMatch[]>();
  for (const match of matches) {
    const key = clusterKey(match);
    const list = buckets.get(key);
    if (list) list.push(match);
    else buckets.set(key, [match]);
  }

  const clusters: ExploreCluster[] = [];
  for (const [key, group] of buckets.entries()) {
    const first = group[0];
    // Pick the lowest nightly display price for a clean cluster summary pill
    let cheapest = group[0];
    let cheapestPrice = cheapest.listing.extras?.nightly_price ?? 110;
    for (const candidate of group) {
      const p = candidate.listing.extras?.nightly_price ?? 110;
      if (p < cheapestPrice) {
        cheapest = candidate;
        cheapestPrice = p;
      }
    }
    const formatted = formatListingPrice(cheapestPrice, currency, cheapest.listing.extras, {
      compact: true,
    });
    const labels = Array.from(
      new Set(
        group
          .map((m) => m.listing.extras?.neighborhood?.trim())
          .filter((n): n is string => Boolean(n)),
      ),
    );
    const areaLabel =
      labels.length === 1
        ? labels[0]
        : labels.length > 1
          ? `${labels[0]} & nearby`
          : 'Public area';

    clusters.push({
      id: key,
      cell: first.listing.h3_cell ?? '',
      center: first.listing.location,
      matches: group,
      areaLabel,
      minNightlyLabel: formatted.text,
      isCluster: group.length > 1,
    });
  }
  return clusters;
}
