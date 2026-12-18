import type { ListingPhoto } from '../../adapters/HoloHomesAdapter';

const SAMPLE_ASSET_PREFIX = '/src/assets/images/';

export function isSampleDemoPhotoUrl(storageUrl: string): boolean {
  return (
    storageUrl.startsWith(SAMPLE_ASSET_PREFIX) ||
    storageUrl.includes('/assets/cornwall_') ||
    storageUrl.includes('/assets/lisbon_') ||
    storageUrl.includes('/assets/edinburgh_') ||
    storageUrl.includes('/assets/amsterdam_') ||
    storageUrl.includes('/assets/eco_cabin_')
  );
}

/**
 * True when a listing's gallery uses bundled editorial sample photography rather than
 * host-uploaded images.
 */
export function isSampleDemoListing(photos: readonly ListingPhoto[]): boolean {
  return photos.length > 0 && photos.every((p) => isSampleDemoPhotoUrl(p.storage_url));
}
