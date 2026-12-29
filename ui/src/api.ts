import {
  AppWebsocket,
  SignalType,
  type ActionHash,
  type AgentPubKey,
  type Record as HcRecord,
} from '@holochain/client';
import { decode } from '@msgpack/msgpack';
import { mediaRoleCondition, type MediaRoleCondition } from './features/media/shared/mediaRole';
import type { BookingLifecycle } from './lib/bookingLifecycle';
import { holoHomesLaneCall, holoHomesRetryPolicy, isRetryableHoloHomesWrite, retryTransientCommit, type BookingPaymentView } from '../../unyt/lib/escrow.ts';
import { sharedWriteLanes } from '../../unyt/lib/writeLane.ts';

const ROLE = 'rentals';

type HolochainLauncherEnv = {
  APP_INTERFACE_PORT: number;
  INSTALLED_APP_ID: string;
  APP_INTERFACE_TOKEN: number[];
};

declare global {
  interface Window {
    __HC_LAUNCHER_ENV__?: HolochainLauncherEnv;
  }
}

// Mirrors of the Rust types in dnas/rentals/zomes. Keep them in step with the zome code.

export type GeoPoint = { lat: number; lng: number };

export type PrivateLocationFn =
  | 'get_my_private_property_details'
  | 'set_private_property_details'
  | 'get_my_access_details'
  | 'set_access_details'
  | 'get_arrival_sharing_status'
  | 'deliver_arrival_info'
  | 'deliver_due_arrival_info'
  | 'enable_arrival_scheduler'
  | 'get_arrival_info'
  | 'ask_host_for_arrival_info'
  | 'acknowledge_arrival_info';

/** Private messaging externs (docs/PRIVATE_MESSAGING.md). */
export type PrivateMessagingFn =
  | 'send_private_message'
  | 'get_conversation_messages'
  | 'get_private_conversations'
  | 'sync_private_messages'
  | 'mark_conversation_read';

/** Booking agreements v2 externs (docs/BOOKING_AGREEMENTS_V2.md). */
export type AgreementsV2Fn =
  | 'get_booking_policy'
  | 'set_booking_policy'
  | 'quote_booking_v2'
  | 'request_booking_v2'
  | 'retry_auto_accept'
  | 'get_booking_projection'
  | 'list_booking_projections'
  | 'accept_booking_v2'
  | 'reconfirm_terms'
  | 'publish_promotion'
  | 'send_private_offer'
  | 'get_listing_promotions'
  | 'list_my_private_offers'
  | 'process_host_duties';
export type ListingStatus = 'Active' | 'Archived';
export type SearchMethod = 'Geohash' | 'H3' | 'Both';
export type BookingDecision = 'Accepted' | 'Declined' | 'Withdrawn' | 'Cancelled';
export type CancellationPolicy = 'Flexible' | 'Moderate' | 'Strict';

export type SpecialOffer = {
  label: string;
  percent: number;
  valid_from?: string | null;
  valid_to?: string | null;
};

export type ListingDiscounts = {
  weekly_percent?: number | null;
  monthly_percent?: number | null;
  special_offer?: SpecialOffer | null;
};

export type ListingV2Fields = {
  nightly_price?: number;
  currency?: string;
  cleaning_fee?: number;
  weekend_multiplier?: number | null;
  custom_day_prices?: Record<string, number>;
  accepts_holofuel?: boolean;
  nightly_price_hf?: number | null;
  discounts?: ListingDiscounts | null;
  property_type?: string;
  bedrooms?: number;
  beds?: number;
  bathrooms?: number;
  amenities?: string[];
  category?: string;
  cancellation_policy?: CancellationPolicy;
  host_name?: string | null;
  neighborhood?: string | null;
};

export type Listing = {
  title: string;
  description: string;
  location: GeoPoint;
  geohash: string;
  h3_cell: string;
  public_area_resolution?: number;
  max_guests: number;
  status: ListingStatus;
} & ListingV2Fields;

export type ListingPhoto = {
  listing_hash: ActionHash;
  storage_url: string;
  content_hash: string;
  caption: string;
  sort_order: number;
  is_cover: boolean;
};

export type ListingView = { listing_hash: ActionHash; record: HcRecord; listing: Listing };

export type RatingOverview = { review_count: number; average_rating: number | null };

/** An unavailable date range (accepted booking or host manual block). Carries no guest identity. */
export type BusyRange = { check_in: number; check_out: number };

export type ListingMatch = ListingView & {
  /** Distance to the listing's public area centre. */
  haversine_km: number;
  /** Radius of the listing's public area: the home is somewhere within it. */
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
  min_guests?: number | null;
  max_guests?: number | null;
  available_check_in?: number | null;
  available_check_out?: number | null;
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
  accepted_response_hash?: ActionHash | null;
};

export type BookingView = {
  request_hash: ActionHash;
  request_record: HcRecord;
  request: BookingRequest;
  response_hash: ActionHash | null;
  response: BookingResponse | null;
  /** Coordinator-derived lifecycle (raw hashes); see ui/src/lib/bookingLifecycle.ts. */
  lifecycle?: RawBookingLifecycle | null;
  payment?: BookingPaymentView | null;
  review_hash?: ActionHash | null;
};

export type RawBookingLifecycle = Omit<BookingLifecycle, 'accepted_response_hash'> & {
  accepted_response_hash: ActionHash | null;
};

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
  created_at: number;
  flowsta_identity: AgentPubKey | null;
};

export type ListingReviews = {
  reviews: ReviewView[];
  summary: { review_count: number; average_rating: number | null; verified_review_count: number };
};

export type IdentityLink = { action_hash: ActionHash; linked_agent: AgentPubKey };

export function decodeEntry<T>(record: HcRecord): T {
  const entry = record.entry as { Present?: { entry: Uint8Array } };
  if (!entry.Present) throw new Error('Record has no entry');
  return decode(entry.Present.entry) as T;
}

export class Api {
  /** True when the installed hApp has a usable optional `media` role (shared photographs). */
  hasMediaRole = false;
  /** Present, absent, or another media DNA than the community expects (then never used). */
  mediaRole: MediaRoleCondition = 'absent';

  private constructor(private readonly client: AppWebsocket) {}

  static async connect(): Promise<Api> {
    const launcher = window.__HC_LAUNCHER_ENV__;

    if (!launcher) {
      throw new Error(
        'HoloHomes must be launched by hc-spin so the Holochain app interface is available.',
      );
    }

    const client = await AppWebsocket.connect({
      url: new URL(`ws://localhost:${launcher.APP_INTERFACE_PORT}`),
      token: launcher.APP_INTERFACE_TOKEN,
    });

    const api = new Api(client);
    try {
      const info = await client.appInfo();
      api.mediaRole = mediaRoleCondition(info?.cell_info as never).condition;
    } catch {
      api.mediaRole = 'absent';
    }
    api.hasMediaRole = api.mediaRole === 'present';
    return api;
  }

  get myAgent(): AgentPubKey {
    return this.client.myPubKey;
  }

  /**
   * A write that depends on a record still arriving over the network (a listing just found, a
   * request just received) can be refused with "could not be completed but may be retried"
   * (`DepMissingFromDht`). Such a call wrote nothing, and neither coordinator acts before its
   * commit (signals come from `post_commit`), so it is retried for up to 30 s; so is a write
   * refused because a record it needs has not reached this node yet (`holoHomesRetryPolicy`).
   * Other errors are returned at once.
   */
  private async call<T>(zome: 'rentals' | 'agent_linking', fn: string, payload: unknown = null): Promise<T> {
    const run = async () => {
      const { value } = await retryTransientCommit(
        () => this.client.callZome({ role_name: ROLE, zome_name: zome, fn_name: fn, payload }) as Promise<T>,
        // A moved chain head wrote nothing: a write this page does not control (the conductor's
        // scheduled arrival deliveries, another tab) may have committed at the same moment.
        zome === 'rentals' ? holoHomesRetryPolicy(fn) : { timeoutMs: 30_000, isTransient: isRetryableHoloHomesWrite },
      );
      return value;
    };
    // This page's own writes to the HoloHomes chain take turns (the person's first), shared
    // with the escrow session's client: background syncs no longer race the person's actions.
    return zome === 'rentals' ? holoHomesLaneCall(sharedWriteLanes, this.client.myPubKey, fn, payload, run) : run();
  }

  /** Calls the `media` zome of the optional media DNA. Media transfers never share the booking write lanes. */
  callMedia<T>(fn: string, payload: unknown = null): Promise<T> {
    return this.client.callZome({ role_name: 'media', zome_name: 'media', fn_name: fn, payload }) as Promise<T>;
  }

  // Listings and search
  /**
   * `location` is the exact point: the zome keeps it in a private entry on the host's chain and
   * publishes only its public area. `private_details` / `access_details` go to private entries.
   */
  createListing(
    input: {
      title: string;
      description: string;
      location: GeoPoint;
      max_guests: number;
      public_area_resolution?: number | null;
      private_details?: unknown;
      access_details?: unknown;
    } & ListingV2Fields,
  ) {
    return this.call<HcRecord>('rentals', 'create_listing', input);
  }
  updateListing(
    input: {
      original_listing_hash: ActionHash;
      previous_listing_hash: ActionHash;
      title: string;
      description: string;
      max_guests: number;
      status: ListingStatus;
    } & ListingV2Fields,
  ) {
    return this.call<HcRecord>('rentals', 'update_listing', input);
  }
  getListing(listingHash: ActionHash) {
    return this.call<HcRecord | null>('rentals', 'get_listing', listingHash);
  }
  getMyListings() {
    return this.call<ListingView[]>('rentals', 'get_my_listings');
  }
  addListingPhoto(input: {
    listing_hash: ActionHash;
    storage_url: string;
    content_hash: string;
    caption: string;
    sort_order: number;
    is_cover: boolean;
  }) {
    return this.call<HcRecord>('rentals', 'add_listing_photo', input);
  }
  /**
   * Replaces a listing's gallery in one validated revision (docs/GALLERY_MUTATION_ARCHITECTURE.md,
   * Option C): references that changed are removed and new ones written. Images are not deleted.
   */
  replaceListingGallery(input: {
    listing_hash: ActionHash;
    photos: { storage_url: string; content_hash: string; caption: string; is_cover: boolean }[];
  }) {
    return this.call<{ gallery: { photo: ListingPhoto }[]; kept: number; created: number; references_removed: number }>(
      'rentals',
      'replace_listing_gallery',
      input,
    );
  }

  getListingPhotos(listingHash: ActionHash) {
    return this.call<ListingPhoto[]>('rentals', 'get_listing_photos', listingHash);
  }
  searchListings(input: { center: GeoPoint; radius_km: number; method: SearchMethod } & SearchFilters) {
    return this.call<SearchOutput>('rentals', 'search_listings', {
      limit: null,
      local_only: false,
      min_guests: null,
      max_guests: null,
      available_check_in: null,
      available_check_out: null,
      ...input,
    });
  }
  /** The public area a point falls in (no exact data comes back). */
  encodeLocation(location: GeoPoint, publicAreaResolution: number | null = null) {
    return this.call<{
      geohash: string;
      h3_cell: string;
      public_area_resolution: number;
      public_centre: GeoPoint;
      radius_km: number;
    }>('rentals', 'encode_location', { location, public_area_resolution: publicAreaResolution });
  }

  // Private property details and arrival information (docs/PRIVATE_ARRIVAL_INFORMATION.md).
  // Payloads and answers carry raw hashes; HolochainAdapter converts them.
  privateCall<T>(fn: PrivateLocationFn, payload: unknown = null) {
    return this.call<T>('rentals', fn, payload);
  }
  getBusyRangesForListing(listingHash: ActionHash) {
    return this.call<BusyRange[]>('rentals', 'get_busy_ranges_for_listing', listingHash);
  }
  getBookingBusyRangesForListing(listingHash: ActionHash) {
    return this.call<BusyRange[]>('rentals', 'get_booking_busy_ranges_for_listing', listingHash);
  }
  getHostBlockedRanges(listingHash: ActionHash) {
    return this.call<BusyRange[]>('rentals', 'get_host_blocked_ranges', listingHash);
  }
  blockDates(input: { listing_hash: ActionHash; check_in: number; check_out: number; note?: string }) {
    return this.call<HcRecord>('rentals', 'block_dates', { note: '', ...input });
  }
  unblockDates(input: { listing_hash: ActionHash; check_in: number; check_out: number }) {
    return this.call<BusyRange[]>('rentals', 'unblock_dates', input);
  }

  // Bookings
  requestBooking(input: BookingRequest) {
    return this.call<HcRecord>('rentals', 'request_booking', input);
  }
  withdrawBookingRequest(requestHash: ActionHash) {
    return this.call<HcRecord>('rentals', 'withdraw_booking_request', requestHash);
  }
  cancelBooking(input: { booking_request_hash: ActionHash; reason?: string | null }) {
    return this.call<HcRecord>('rentals', 'cancel_booking', { reason: null, ...input });
  }
  recordEscrowCancellation(input: { booking_request_hash: ActionHash; reason?: string | null }) {
    return this.call<HcRecord>('rentals', 'record_escrow_cancellation', { reason: null, ...input });
  }
  getBooking(requestHash: ActionHash) {
    return this.call<BookingView | null>('rentals', 'get_booking', requestHash);
  }
  respondToBooking(input: { request_hash: ActionHash; decision: BookingDecision; note: string }) {
    return this.call<HcRecord>('rentals', 'respond_to_booking', input);
  }
  getBookingRequestsForListing(listingHash: ActionHash) {
    return this.call<BookingView[]>('rentals', 'get_booking_requests_for_listing', listingHash);
  }
  getMyBookings() {
    return this.call<BookingView[]>('rentals', 'get_my_bookings');
  }

  // Private messaging. Payloads and answers carry raw hashes; HolochainAdapter converts them.
  // There is no plaintext path: if a message cannot be sealed and published, the call fails.
  privateMessagingCall<T>(fn: PrivateMessagingFn, payload: unknown = null) {
    return this.call<T>('rentals', fn, payload);
  }

  // Booking agreements v2. Payloads and answers carry raw hashes/signatures; HolochainAdapter converts them.
  agreementsCall<T>(fn: AgreementsV2Fn, payload: unknown = null) {
    return this.call<T>('rentals', fn, payload);
  }

  /** App signals from this conductor (hash-only messaging hints among them). */
  onAppSignal(listener: (payload: unknown) => void): () => void {
    return this.client.on('signal', (signal) => {
      if (signal.type === SignalType.App) listener(signal.value.payload);
    });
  }

  // Reviews
  createReview(input: { booking_request_hash: ActionHash; rating: number; text: string }) {
    return this.call<HcRecord>('rentals', 'create_review', input);
  }
  getReviewsForListing(listingHash: ActionHash) {
    return this.call<ListingReviews>('rentals', 'get_reviews_for_listing', listingHash);
  }

  // Identity (Flowsta agent linking)
  createExternalLink(externalAgent: AgentPubKey, externalSignature: Uint8Array) {
    return this.call<ActionHash>('agent_linking', 'create_external_link', {
      external_agent: externalAgent,
      external_signature: externalSignature,
    });
  }
  getIdentityLinks(agent: AgentPubKey) {
    return this.call<IdentityLink[]>('agent_linking', 'get_identity_links', agent);
  }
  revokeLink(attestationHash: ActionHash) {
    return this.call<ActionHash>('agent_linking', 'revoke_link', attestationHash);
  }
}
