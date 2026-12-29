import { defaultMediaStorage } from '../features/media/mediaStorage';
import type { PhotoVariantName } from '../features/media/types';

export function getMediaStorage() {
  return defaultMediaStorage;
}

export async function storePhoto(file: File): Promise<{
  storageUrl: string;
  contentHash: string;
}> {
  return defaultMediaStorage.storeRawFile(file);
}

export async function resolvePhotoUrl(
  storageUrl: string,
  variant: PhotoVariantName = 'card',
): Promise<string | null> {
  return defaultMediaStorage.resolveVariantUrl(storageUrl, variant);
}
