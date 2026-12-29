/**
 * Honest property setup checklist derived solely from reliable existing listing fields.
 * Never produces arbitrary booking-performance percentages or blocks publishing for optional items.
 */
import type { BusyRange, Listing, ListingPhoto } from '../../adapters/HoloHomesAdapter';

export type CompletenessTarget =
  | 'edit-details'
  | 'edit-photos'
  | 'edit-location'
  | 'pricing'
  | 'availability'
  | 'private-arrival';

export type PrivateArrivalSummary = {
  loaded: boolean;
  hasPrivateAddress: boolean;
  hasAccessDetails: boolean;
};

export type CompletenessItemId =
  | 'title'
  | 'description'
  | 'cover_photo'
  | 'additional_photos'
  | 'amenities'
  | 'public_location'
  | 'base_pricing'
  | 'availability'
  | 'cancellation'
  | 'private_arrival';

export type CompletenessItem = {
  id: CompletenessItemId;
  label: string;
  complete: boolean;
  optional: boolean;
  recommendation: string;
  target: CompletenessTarget;
  actionLabel: string;
};

export type PropertyCompletenessReport = {
  items: CompletenessItem[];
  completedCount: number;
  totalCount: number;
  coreCompletedCount: number;
  coreTotalCount: number;
  incompleteItems: CompletenessItem[];
};

export function evaluatePropertyCompleteness(input: {
  listing: Listing;
  photos: readonly ListingPhoto[];
  busyRanges: readonly BusyRange[];
  hostBlockedRanges: readonly BusyRange[];
  privateSummary?: PrivateArrivalSummary;
}): PropertyCompletenessReport {
  const { listing, photos, busyRanges, hostBlockedRanges, privateSummary } = input;
  const extras = listing.extras;

  const hasCover = photos.length >= 1;
  const hasAdditionalPhotos = photos.length >= 3;
  const hasTitle = listing.title.trim().length >= 5;
  const hasDescription = listing.description.trim().length >= 30;
  const hasAmenities = (extras?.amenities?.length ?? 0) >= 3;
  const hasPublicLocation = Boolean(listing.h3_cell && extras?.neighborhood?.trim());
  const hasBasePricing = (extras?.nightly_price ?? 0) >= 10;
  const hasAvailabilityActivity = hostBlockedRanges.length > 0 || busyRanges.length > 0;
  const hasCancellation = Boolean(extras?.cancellation_policy);
  const hasPrivateArrival = Boolean(privateSummary?.hasPrivateAddress);

  const items: CompletenessItem[] = [
    {
      id: 'title',
      label: 'Property title',
      complete: hasTitle,
      optional: false,
      recommendation: hasTitle
        ? 'Clear title is set.'
        : 'Add a descriptive property title (at least 5 characters).',
      target: 'edit-details',
      actionLabel: 'Edit title',
    },
    {
      id: 'description',
      label: 'Description',
      complete: hasDescription,
      optional: false,
      recommendation: hasDescription
        ? 'Property description is ready.'
        : 'Write a fuller description (at least 30 characters) so guests know what to expect.',
      target: 'edit-details',
      actionLabel: 'Edit description',
    },
    {
      id: 'cover_photo',
      label: 'Cover photograph',
      complete: hasCover,
      optional: false,
      recommendation: hasCover
        ? 'Cover photograph uploaded.'
        : 'Add at least one cover photograph for your listing card.',
      target: 'edit-photos',
      actionLabel: 'Add cover photo',
    },
    {
      id: 'additional_photos',
      label: 'Additional photographs',
      complete: hasAdditionalPhotos,
      optional: true,
      recommendation: hasAdditionalPhotos
        ? `${photos.length} photographs uploaded.`
        : 'Optional recommendation: upload at least 3 photographs to show rooms and surroundings.',
      target: 'edit-photos',
      actionLabel: 'Add photos',
    },
    {
      id: 'amenities',
      label: 'Amenities',
      complete: hasAmenities,
      optional: true,
      recommendation: hasAmenities
        ? `${extras?.amenities?.length ?? 0} amenities listed.`
        : 'Optional recommendation: select at least 3 amenities guests can filter for.',
      target: 'edit-details',
      actionLabel: 'Select amenities',
    },
    {
      id: 'public_location',
      label: 'Public location area',
      complete: hasPublicLocation,
      optional: false,
      recommendation: hasPublicLocation
        ? `Public area shown: ${extras?.neighborhood}.`
        : 'Confirm your public H3 neighbourhood label without revealing exact street details.',
      target: 'edit-location',
      actionLabel: 'Review area',
    },
    {
      id: 'base_pricing',
      label: 'Base pricing',
      complete: hasBasePricing,
      optional: false,
      recommendation: hasBasePricing
        ? 'Nightly rate is configured.'
        : 'Set your base nightly rate.',
      target: 'pricing',
      actionLabel: 'Set pricing',
    },
    {
      id: 'availability',
      label: 'Availability calendar',
      complete: hasAvailabilityActivity,
      optional: true,
      recommendation: hasAvailabilityActivity
        ? 'Calendar includes reserved or blocked dates.'
        : 'Optional recommendation: review your availability calendar and block dates you cannot host.',
      target: 'availability',
      actionLabel: 'Manage availability',
    },
    {
      id: 'cancellation',
      label: 'Cancellation information',
      complete: hasCancellation,
      optional: false,
      recommendation: hasCancellation
        ? `Cancellation tier: ${extras?.cancellation_policy}.`
        : 'Choose a cancellation policy for guest bookings.',
      target: 'edit-details',
      actionLabel: 'Set policy',
    },
    {
      id: 'private_arrival',
      label: 'Private arrival information',
      complete: hasPrivateArrival,
      optional: true,
      recommendation: hasPrivateArrival
        ? privateSummary?.hasAccessDetails
          ? 'Private address and access codes are saved.'
          : 'Private address saved. You can also add door or key-safe codes before guest arrival.'
        : 'Optional before requests: add exact address, parking, and check-in codes before confirming a guest.',
      target: 'private-arrival',
      actionLabel: 'Check-in & arrival',
    },
  ];

  const coreItems = items.filter((item) => !item.optional);
  const completedCount = items.filter((item) => item.complete).length;
  const coreCompletedCount = coreItems.filter((item) => item.complete).length;

  return {
    items,
    completedCount,
    totalCount: items.length,
    coreCompletedCount,
    coreTotalCount: coreItems.length,
    incompleteItems: items.filter((item) => !item.complete),
  };
}
