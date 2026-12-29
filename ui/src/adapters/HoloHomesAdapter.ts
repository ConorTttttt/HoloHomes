import type { CurrencyCode, PriceCurrency } from '../lib/currency';
import type { BookingLifecycle } from '../lib/bookingLifecycle';
import type { BookingPaymentView } from '../../../unyt/lib/escrow.ts';
import type {
  AccessDetailsInput,
  PrivateDetailsInput,
  PrivateLocationAdapter,
  PublicAreaResolution,
  PublicLocationEncoding,
} from './privateLocation';
import type { PrivateMessagingAdapter } from './privateMessaging';
import type {
  MediaStorageCapabilities,
  PhotoCategory,
  PhotoVariantName,
  ProcessedPhotoResult,
} from '../features/media/types';
import type { MediaAvailability } from '../features/media/shared/mediaTransport';
import type { PublishProgress } from '../features/media/shared/distributedMediaStorage';

/**
 * Strict Holochain v1 contract mirrored 1-to-1 from api.txt, using base64 hash strings
 * in place of `@holochain/client` ActionHash / AgentPubKey so the browser preview runs
 * with zero native conductor dependencies and swaps cleanly to AppWebsocket later.
 */

export type ActionHash = string;
export type AgentPubKey = string;

export type HcRecord<T = unknown> = {
  signed_action: {
    hashed: {
      hash: ActionHash;
      content: {
        author: AgentPubKey;
        timestamp: number; // Unix microseconds
      };
    };
  };
  entry: {
    Present?: T;
  };
};

// Mirrors of the Rust types in dnas/rentals/zomes (Holochain v1).

export type GeoPoint = { lat: number; lng: number };
export type ListingStatus = 'Active' | 'Archived';
export type SearchMethod = 'Geohash' | 'H3' | 'Both';
export type BookingDecision = 'Accepted' | 'Declined' | 'Cancelled';
/**
 * The host's last decision: Pending when `response === null`, else `response.decision`.
 * This is not where a booking stands (an accepted escrow booking may still be unpaid, expired
 * or refunded): use `booking.lifecycle` (see lib/bookingLifecycle.ts) for that.
 */
export type BookingStatus = 'Pending' | BookingDecision;

export type ListingCategory =
  | 'City Loft'
  | 'Coastal'
  | 'Countryside'
  | 'Remote Work'
  | 'Eco-Stay'
  | 'Family'
  | 'Unique';

export type CancellationPolicy = 'Flexible' | 'Moderate' | 'Strict';

export type SpecialOffer = {
  label: string;
  percent: number;
  valid_from?: string; // ISO YYYY-MM-DD
  valid_to?: string; // ISO YYYY-MM-DD
};

export type ListingDiscounts = {
  weekly_percent?: number;
  monthly_percent?: number;
  special_offer?: SpecialOffer;
};

/**
 * v2 UI extension fields kept strictly separate from the v1 Holochain Listing entry
 * so merging back into the Rust zome never breaks MessagePack deserialisation.
 *
 * // TODO: add to Rust Listing struct with #[serde(default)]
 */
export type ListingExtras = {
  /** The currency the listing's prices (nightly, cleaning fee, custom days) are set in. */
  price_currency: PriceCurrency;
  nightly_price: number;
  cleaning_fee: number;
  category: ListingCategory;
  property_type: string;
  bedrooms: number;
  bathrooms: number;
  amenities: string[];
  cancellation_policy: CancellationPolicy;
  host_name: string;
  neighborhood?: string;
  // TODO: add to Rust Listing struct with #[serde(default)]
  accepts_holofuel?: boolean;
  // TODO: add to Rust Listing struct with #[serde(default)]
  nightly_price_hf?: number;
  // TODO: add to Rust Listing struct with #[serde(default)]
  weekend_multiplier?: number;
  // TODO: add to Rust Listing struct with #[serde(default)]
  custom_day_prices?: Record<string, number>;
  // TODO: add to Rust Listing struct with #[serde(default)]
  discounts?: ListingDiscounts;
};

/** Exact Holochain v1 Listing entry. */
export type Listing = {
  title: string;
  description: string;
  /** The centre of the listing's public area, never the home itself. */
  location: GeoPoint;
  geohash: string;
  /** The public area: an H3 cell of resolution 7, 6 or 5 that contains the home. */
  h3_cell: string;
  /** The resolution of `h3_cell`; absent on listings made before private locations. */
  public_area_resolution?: number;
  max_guests: number;
  status: ListingStatus;
  // TODO: add to Rust Listing struct with #[serde(default)]
  extras?: ListingExtras;
};

export type ListingPhoto = {
  listing_hash: ActionHash;
  storage_url: string;
  content_hash: string;
  caption: string;
  sort_order: number;
  is_cover: boolean;
  /** Optional UI/proposal metadata; ignored by v1 Rust coordinator on addListingPhoto. */
  category?: PhotoCategory;
  width?: number;
  height?: number;
};

export type ListingView = {
  listing_hash: ActionHash;
  record: HcRecord<Listing>;
  listing: Listing;
};

export type RatingOverview = {
  review_count: number;
  average_rating: number | null;
};

/** A booking someone else already had accepted. Carries no guest identity. */
export type BusyRange = {
  check_in: number; // Unix microseconds
  check_out: number; // Unix microseconds
};

export type ListingMatch = ListingView & {
  /** Distance to the listing's public area centre (the home may be up to `public_area_radius_km` off). */
  haversine_km: number;
  public_area_radius_km?: number;
  euclidean_km: number;
  rating: RatingOverview;
  busy_ranges: BusyRange[];
};

export type SearchOutput = {
  matches: ListingMatch[];
  geohash_precision: number | null;
  geohash_cells: string[];
  h3_resolution: number | null;
  h3_cells: string[];
  coverage_complete: boolean;
};

export type SearchFilters = {
  limit?: number | null;
  local_only?: boolean;
  min_guests?: number | null;
  max_guests?: number | null;
  available_check_in?: number | null; // Unix microseconds
  available_check_out?: number | null; // Unix microseconds
};

/** Timestamps are microseconds since the Unix epoch. */
export type BookingRequest = {
  listing_hash: ActionHash;
  check_in: number;
  check_out: number;
  guests: number;
  message: string;
};

export type BookingResponse = {
  request_hash: ActionHash;
  decision: BookingDecision;
  note: string;
};

export type BookingView = {
  projection?: import('../contracts/bookingAgreementsV2').BookingProjectionV2;
  request_hash: ActionHash;
  request_record: HcRecord<BookingRequest>;
  request: BookingRequest;
  response_hash: ActionHash | null;
  response: BookingResponse | null;
  /**
   * Where the booking stands for the calling agent, derived by the rentals coordinator from
   * the signed records at call time. Absent only from an older coordinator.
   */
  lifecycle?: BookingLifecycle | null;
  /** The escrow payment view (raw hashes, as the Unyt helpers use it), when escrow applies. */
  payment?: BookingPaymentView | null;
  /** The caller's own review of this booking, when it is visible. */
  review_hash?: ActionHash | null;
};

/** The host's last decision. Not the booking's state: see `BookingView.lifecycle`. */
export function getBookingStatus(booking: BookingView): BookingStatus {
  return booking.response ? booking.response.decision : 'Pending';
}

export type Review = {
  booking_request_hash: ActionHash;
  booking_response_hash: ActionHash;
  rating: number;
  text: string;
  identity_link_hash: ActionHash | null;
};

export type ReviewView = {
  review_hash: ActionHash;
  review: Review;
  reviewer: AgentPubKey;
  created_at: number; // Unix microseconds
  flowsta_identity: AgentPubKey | null;
};

export type ListingReviews = {
  reviews: ReviewView[];
  summary: {
    review_count: number;
    average_rating: number | null;
    verified_review_count: number;
  };
};

export type IdentityLink = {
  action_hash: ActionHash;
  linked_agent: AgentPubKey;
};

/** Named guest trip wishlist collection persisted via the adapter. */
export type SavedTripList = {
  id: string;
  name: string;
  datesNote?: string;
  listingHashes: ActionHash[];
  createdAt: number;
};

export type StoredPhotoResult = {
  storageUrl: string;
  contentHash: string;
};

/**
 * Private messaging is required: there is no plaintext messaging path (docs/PRIVATE_MESSAGING.md).
 */
export interface HoloHomesAdapter extends Partial<PrivateLocationAdapter>, PrivateMessagingAdapter {
  onActivityHint?(refresh: () => void): () => void;
  agreements?: import("../features/booking/agreements").Agreements;
  readonly myAgent: AgentPubKey;

  // Listings and search (mirrors Holochain v1 rentals zome)
  createListing(input: {
    title: string;
    description: string;
    /** The exact point: kept private on the host's conductor; only its public area is published. */
    location: GeoPoint;
    max_guests: number;
    public_area_resolution?: PublicAreaResolution;
    private_details?: Partial<PrivateDetailsInput>;
    access_details?: AccessDetailsInput;
    // TODO: add to Rust CreateListingInput struct with #[serde(default)]
    extras?: ListingExtras;
  }): Promise<HcRecord<Listing>>;

  updateListing(input: {
    original_listing_hash: ActionHash;
    previous_listing_hash: ActionHash;
    title: string;
    description: string;
    max_guests: number;
    status: ListingStatus;
    // TODO: add to Rust UpdateListingInput struct with #[serde(default)]
    extras?: ListingExtras;
  }): Promise<HcRecord<Listing>>;

  getListing(listingHash: ActionHash): Promise<HcRecord<Listing> | null>;
  getMyListings(): Promise<ListingView[]>;

  addListingPhoto(input: {
    listing_hash: ActionHash;
    storage_url: string;
    content_hash: string;
    caption: string;
    sort_order: number;
    is_cover: boolean;
    category?: PhotoCategory;
    width?: number;
    height?: number;
  }): Promise<HcRecord<ListingPhoto>>;

  getListingPhotos(listingHash: ActionHash): Promise<ListingPhoto[]>;
  replaceListingPhotos?(
    listingHash: ActionHash,
    photos: Omit<ListingPhoto, 'listing_hash'>[],
  ): Promise<ListingPhoto[]>;

  searchListings(
    input: { center: GeoPoint; radius_km: number; method: SearchMethod } & SearchFilters,
  ): Promise<SearchOutput>;

  encodeLocation(location: GeoPoint, resolution?: PublicAreaResolution): Promise<PublicLocationEncoding>;
  getBusyRangesForListing(listingHash: ActionHash): Promise<BusyRange[]>;

  // Bookings (mirrors Holochain v1 rentals zome)
  requestBooking(input: BookingRequest): Promise<HcRecord<BookingRequest>>;
  withdrawBookingRequest(requestHash: ActionHash): Promise<void>;
  /** Ordinary cancellation: no escrow payment involved (the zome refuses a paid escrow booking). */
  cancelBooking(bookingRequestHash: ActionHash, reason?: string): Promise<HcRecord<BookingResponse>>;
  /**
   * Records, on HoloHomes, a cancellation whose money is handled by the Unyt escrow. Call it
   * after the cancellation signal is parked in the agreement; idempotent.
   */
  recordEscrowCancellation?(bookingRequestHash: ActionHash, reason?: string): Promise<HcRecord<BookingResponse>>;
  /** One booking, freshly resolved (with its lifecycle). */
  getBooking?(bookingRequestHash: ActionHash): Promise<BookingView | null>;
  respondToBooking(input: {
    request_hash: ActionHash;
    decision: BookingDecision;
    note: string;
  }): Promise<HcRecord<BookingResponse>>;
  getBookingRequestsForListing(listingHash: ActionHash): Promise<BookingView[]>;
  getMyBookings(): Promise<BookingView[]>;

  // Reviews (mirrors Holochain v1 rentals zome)
  createReview(input: {
    booking_request_hash: ActionHash;
    rating: number;
    text: string;
  }): Promise<HcRecord<Review>>;
  getReviewsForListing(listingHash: ActionHash): Promise<ListingReviews>;

  // Identity (mirrors Holochain v1 agent_linking zome & Flowsta Vault)
  createExternalLink(externalAgent: AgentPubKey, externalSignature: Uint8Array): Promise<ActionHash>;
  getIdentityLinks(agent: AgentPubKey): Promise<IdentityLink[]>;
  revokeLink(attestationHash: ActionHash): Promise<ActionHash>;
  signInWithVault?(): Promise<ActionHash>;
  signInWithSimulatedVault?(): Promise<ActionHash>;
  vaultStatusText?(): Promise<string>;

  // Content-addressed photo blob storage (routed via adapter so components never touch IndexedDB)
  storePhoto(file: File): Promise<StoredPhotoResult>;
  storeProcessedPhoto?(
    processed: ProcessedPhotoResult,
    options?: { temporary?: boolean },
  ): Promise<StoredPhotoResult>;
  markPhotosPublished?(contentHashes: readonly string[]): Promise<void>;
  cleanupTemporaryPhotos?(contentHashes: readonly string[]): Promise<number>;
  resolvePhotoUrl(storageUrl: string, variant?: PhotoVariantName): Promise<string | null>;
  /**
   * Like resolvePhotoUrl, also saying where the verified bytes came from (`cache`, `network`,
   * `local`). `force`: a person asked to try again, so a recent "not found" is not trusted.
   * Optional: adapters without shared media fall back to resolvePhotoUrl.
   */
  resolvePhoto?(storageUrl: string, variant?: PhotoVariantName, opts?: { force?: boolean }): Promise<{ url: string; source: 'cache' | 'network' | 'local' } | null>;
  /** Publishes a locally stored, already-sanitised photograph to the shared media network (host action). */
  publishPhoto?(contentHash: string, onProgress?: (p: PublishProgress) => void): Promise<{ storageUrl: string; availability: MediaAvailability }>;
  /** Honest availability of a photograph reference, from what this participant can verify now. */
  getPhotoAvailability?(storageUrl: string): Promise<MediaAvailability>;
  getMediaStorageCapabilities?(): MediaStorageCapabilities;

  // Client-local preferences & named saved trip lists (routed via adapter so components never touch localStorage)
  getPreferredCurrency(): Promise<CurrencyCode>;
  setPreferredCurrency(currency: CurrencyCode): Promise<void>;
  getSavedListingHashes(): Promise<ActionHash[]>;
  toggleSavedListingHash(listingHash: ActionHash): Promise<ActionHash[]>;
  getSavedTripLists(): Promise<SavedTripList[]>;
  createSavedTripList(name: string, datesNote?: string): Promise<SavedTripList>;
  renameSavedTripList(listId: string, name: string, datesNote?: string): Promise<SavedTripList[]>;
  deleteSavedTripList(listId: string): Promise<SavedTripList[]>;
  toggleListingInTripList(listId: string, listingHash: ActionHash): Promise<SavedTripList[]>;

  // v2 & preview helpers (gossip latency, simulated Flowsta Vault, host date blocking)
  simulateFlowstaVaultLink(): Promise<ActionHash>;
  getSimulatedLatencyMs(): number;
  setSimulatedLatencyMs(ms: number): void;
  getBookingBusyRangesForListing(listingHash: ActionHash): Promise<BusyRange[]>;
  getHostBlockedRanges(listingHash: ActionHash): Promise<BusyRange[]>;
  blockHostDateRange(listingHash: ActionHash, range: BusyRange): Promise<BusyRange[]>;
  unblockHostDateRange(listingHash: ActionHash, range: BusyRange): Promise<BusyRange[]>;
  resetDemoState(): void;
}
