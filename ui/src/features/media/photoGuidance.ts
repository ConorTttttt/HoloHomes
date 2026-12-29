import type { ListingPhoto } from '../../adapters/HoloHomesAdapter';
import { LOW_RES_WARNING_DIMENSION, type PhotoCategory } from './types';

export type PhotoGuidanceItem = {
  id: string;
  severity: 'recommendation' | 'privacy';
  message: string;
};

export type PhotoGuidancePhoto = Pick<ListingPhoto, 'is_cover' | 'category' | 'width' | 'height'>;

/**
 * Lightweight, local-only photography guidance. Never calls external AI services,
 * never invents booking-conversion scores, and never blocks listing publication.
 */
export function evaluatePhotoGuidance(photos: readonly PhotoGuidancePhoto[]): PhotoGuidanceItem[] {
  const items: PhotoGuidanceItem[] = [];
  const categories = new Set<PhotoCategory>(
    photos.map((p) => p.category).filter((c): c is PhotoCategory => Boolean(c)),
  );

  if (photos.length === 0) {
    items.push({
      id: 'add-exterior',
      severity: 'recommendation',
      message: 'Add a clear exterior photograph so guests recognise the setting before arriving.',
    });
  } else {
    if (categories.size > 0 && !categories.has('Exterior') && !categories.has('Garden') && !categories.has('Balcony')) {
      items.push({
        id: 'add-exterior',
        severity: 'recommendation',
        message: 'Add a clear exterior photograph showing the building frontage or setting.',
      });
    }
    if (!categories.has('Bedroom')) {
      items.push({
        id: 'add-sleeping',
        severity: 'recommendation',
        message: 'Add photographs of sleeping areas so guests can see bed layouts.',
      });
    }
    if (!categories.has('Bathroom') || !categories.has('Kitchen')) {
      items.push({
        id: 'add-bathroom-kitchen',
        severity: 'recommendation',
        message: 'Include bathroom and kitchen photographs where available.',
      });
    }
  }

  const cover = photos.find((p) => p.is_cover) ?? photos[0];
  if (cover?.width && cover?.height && cover.height > cover.width) {
    items.push({
      id: 'landscape-cover',
      severity: 'recommendation',
      message: 'Choose a landscape cover photograph so it fits widescreen listing cards cleanly without edge cropping.',
    });
  }

  const hasLowRes = photos.some(
    (p) =>
      typeof p.width === 'number' &&
      typeof p.height === 'number' &&
      Math.max(p.width, p.height) < LOW_RES_WARNING_DIMENSION,
  );
  if (hasLowRes) {
    items.push({
      id: 'low-res',
      severity: 'recommendation',
      message: `Consider replacing very low-resolution photographs (under ${LOW_RES_WARNING_DIMENSION} px wide) for clearer gallery viewing.`,
    });
  }

  items.push({
    id: 'visible-privacy',
    severity: 'privacy',
    message:
      'Avoid displaying personal documents, door codes, key-safe codes, Wi-Fi passwords, house numbers, or street signs in public photographs.',
  });

  return items;
}
