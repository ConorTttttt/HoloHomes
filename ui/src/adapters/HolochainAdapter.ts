import {
  decodeHashFromBase64,
  encodeHashToBase64,
  type Record as RawHcRecord,
} from '@holochain/client';
import {
  Api,
  decodeEntry,
  type BookingRequest as RawBookingRequest,
  type BookingResponse as RawBookingResponse,
  type BookingView as RawBookingView,
  type Listing as RawListing,
  type ListingDiscounts as RawListingDiscounts,
  type ListingMatch as RawListingMatch,
  type ListingPhoto as RawListingPhoto,
  type ListingReviews as RawListingReviews,
  type ListingV2Fields,
  type ListingView as RawListingView,
  type PrivateLocationFn,
  type Review as RawReview,
  type ReviewView as RawReviewView,
} from '../api';
import {
  EMPTY_PRIVATE_DETAILS,
  type AccessDetailsInput,
  type AskHostResult,
  type GuestArrivalInfo,
  type HostAccessDetails,
  type HostPrivateDetails,
  type HostSharingStatus,
  type PrivateDetailsInput,
  type PrivateLocationAdapter,
  type PublicAreaResolution,
  type PublicLocationEncoding,
  type SetAccessDetailsInput,
  type SetPrivateDetailsInput,
} from './privateLocation';
import {
  bytesToHex,
  hexToBytes,
  type ConversationPage,
  type ConversationSummary,
  type ConversationTarget,
  type MessageCursor,
  type PrivateMessageView,
  type PrivateMessagingAdapter,
  type SyncOutcome,
} from './privateMessaging';
import type { AgreementsV2Fn, PrivateMessagingFn } from '../api';
import type {
  BookingPolicy,
  BookingProjectionV2,
  OfferRef,
  OfferTerms,
  ZomeFunctionsV2,
} from '../contracts/bookingAgreementsV2';
import type { Agreements } from '../features/booking/agreements';
import {
  signInWithSimulatedVault as flowstaSignInWithSimulatedVault,
  signInWithVault as flowstaSignInWithVault,
  vaultStatusText as flowstaVaultStatusText,
} from '../identity';
import { CURRENCY_OPTIONS, toPriceCurrency, type CurrencyCode } from '../lib/currency';
import { clampSearchRadiusKm } from '../lib/geo';
import { DistributedMediaStorage } from '../features/media/shared/distributedMediaStorage';
import type { PublishProgress } from '../features/media/shared/distributedMediaStorage';
import { preferNetworkReferences, sharedMediaCapabilities } from '../features/media/shared/adapterGlue';
import { HolochainMediaTransport } from '../features/media/shared/holochainMediaTransport';
import { IndexedDbVariantCache } from '../features/media/shared/variantCache';
import { DEFAULT_SHARED_MEDIA_LIMITS } from '../features/media/shared/limits';
import type { MediaAvailability } from '../features/media/shared/mediaTransport';
import {
  getMediaStorage,
  resolvePhotoUrl as resolveLocalPhotoUrl,
  storePhoto as storeLocalPhoto,
} from '../lib/photo-storage';
import {
  loadLocalPhotoCategoryMap,
  saveLocalPhotoCategories,
} from '../features/media/mediaStorage';
import type {
  MediaStorageCapabilities,
  PhotoCategory,
  PhotoVariantName,
  ProcessedPhotoResult,
} from '../features/media/types';
import type {
  ActionHash,
  AgentPubKey,
  BookingDecision,
  BookingRequest,
  BookingResponse,
  BookingView,
  BusyRange,
  GeoPoint,
  HcRecord,
  HoloHomesAdapter,
  IdentityLink,
  Listing,
  ListingCategory,
  ListingDiscounts,
  ListingExtras,
  ListingMatch,
  ListingPhoto,
  ListingReviews,
  ListingStatus,
  ListingView,
  Review,
  ReviewView,
  SavedTripList,
  SearchFilters,
  SearchMethod,
  SearchOutput,
  StoredPhotoResult,
} from './HoloHomesAdapter';

const LOCAL_META_STORAGE_KEY = 'holohomes.hc.local-prefs.v1';

const VALID_CATEGORIES: readonly ListingCategory[] = [
  'City Loft',
  'Coastal',
  'Countryside',
  'Remote Work',
  'Eco-Stay',
  'Family',
  'Unique',
];

/**
 * Client-local state kept in browser storage until Sprint 3 (private source-chain
 * preferences and wishlists).
 *
 * Listing v2 fields, booking withdrawals, booking cancellations, host manual date blocks,
 * and host–guest messaging now live directly on the Holochain DHT via the v2 `rentals` zomes.
 */
export type LocalClientState = {
  preferredCurrency: CurrencyCode;
  savedListingHashes: ActionHash[];
  savedTripLists: SavedTripList[];
};

function nowUs(): number {
  return Date.now() * 1000;
}

function defaultLocalState(): LocalClientState {
  return {
    preferredCurrency: 'GBP',
    savedListingHashes: [],
    savedTripLists: [
      {
        id: 'trip-default-wishlist',
        name: 'Saved Stays',
        listingHashes: [],
        createdAt: nowUs(),
      },
    ],
  };
}

type PrefsStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const defaultStorage = (): PrefsStorage | null => (typeof localStorage === 'undefined' ? null : localStorage);

/**
 * Preferences, saved stays and trip lists belong to one identity. Devnet agents (and anyone who
 * switches identity) share the browser origin, so the storage key names the agent.
 */
export const localPrefsKey = (agent: AgentPubKey) => `${LOCAL_META_STORAGE_KEY}:${agent}`;

export function loadLocalState(agent: AgentPubKey, storage: PrefsStorage | null = defaultStorage()): LocalClientState {
  const fallback = defaultLocalState();
  if (!storage) return fallback;
  try {
    let raw = storage.getItem(localPrefsKey(agent));
    if (!raw) {
      // Before preferences were per identity they lived under one shared key. Hand that state to
      // the first identity that loads, once, then remove it so no other identity inherits it.
      const legacy = storage.getItem(LOCAL_META_STORAGE_KEY);
      if (legacy) {
        storage.setItem(localPrefsKey(agent), legacy);
        storage.removeItem(LOCAL_META_STORAGE_KEY);
        raw = legacy;
      }
    }
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<LocalClientState>;
    return {
      preferredCurrency: parsed.preferredCurrency ?? 'GBP',
      savedListingHashes: Array.isArray(parsed.savedListingHashes) ? parsed.savedListingHashes : [],
      savedTripLists: Array.isArray(parsed.savedTripLists)
        ? parsed.savedTripLists
        : fallback.savedTripLists,
    };
  } catch {
    return fallback;
  }
}

export function saveLocalState(agent: AgentPubKey, meta: LocalClientState, storage: PrefsStorage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(localPrefsKey(agent), JSON.stringify(meta));
  } catch {
    // Ignore storage quota / private-mode errors
  }
}

/** Holochain hashes (39 bytes) anywhere in a zome answer, as base64 strings. */
function hashesToBase64<T>(value: unknown): T {
  if (value instanceof Uint8Array) {
    return (value.length === 39 ? encodeHashToBase64(value) : value) as T;
  }
  if (Array.isArray(value)) return value.map((v) => hashesToBase64(v)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, hashesToBase64(v)])) as T;
  }
  return value as T;
}

/** Browser- and Node-safe base64 encoding for 64-byte Holochain signatures. */
export function bytesToBase64(bytes: Uint8Array | number[]): string {
  const arr = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  let binary = '';
  for (let i = 0; i < arr.length; i++) binary += String.fromCharCode(arr[i]);
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** Converts hashes (39B) and signatures (64B) in a v2 zome response to base64 strings. */
function v2ResponseToUi<T>(value: unknown): T {
  if (value instanceof Uint8Array) {
    if (value.length === 39) return encodeHashToBase64(value) as T;
    if (value.length === 64) return bytesToBase64(value) as T;
    return value as T;
  }
  if (Array.isArray(value)) {
    // Handle Rust Signature serialized as number[64] in msgpack fallback
    if (value.length === 64 && value.every((n) => typeof n === 'number' && n >= 0 && n <= 255)) {
      return bytesToBase64(value) as T;
    }
    return value.map((v) => v2ResponseToUi(v)) as T;
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, v2ResponseToUi(v)])) as T;
  }
  return value as T;
}

export function rawOfferTerms(terms: OfferTerms) {
  return {
    host: decodeHashFromBase64(terms.host),
    recipient: terms.recipient ? decodeHashFromBase64(terms.recipient) : null,
    listings: terms.listings.map((h) => decodeHashFromBase64(h)),
    discount: terms.discount,
    stay_from: terms.stay_from,
    stay_until: terms.stay_until,
    min_nights: terms.min_nights,
    expires_at: terms.expires_at,
    max_redemptions: terms.max_redemptions,
    nonce: terms.nonce,
    title: terms.title,
  };
}

export function rawOfferRef(offer: OfferRef | null | undefined) {
  if (!offer) return null;
  if ('Promotion' in offer) {
    return { Promotion: { promotion_hash: decodeHashFromBase64(offer.Promotion.promotion_hash) } };
  }
  return {
    Private: {
      terms: rawOfferTerms(offer.Private.terms),
      signature: base64ToBytes(offer.Private.signature),
    },
  };
}

function rawBookingPolicy(policy: BookingPolicy) {
  return {
    ...policy,
    listing_hash: decodeHashFromBase64(policy.listing_hash),
    escrow_service: policy.escrow_service ? decodeHashFromBase64(policy.escrow_service) : null,
  };
}

function isMissingZomeFnError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /Zome function.*not found|not found in zome|unknown function|Attempted to call zome function/i.test(msg);
}

function rawTarget(target: ConversationTarget) {
  return target.type === 'Booking'
    ? { type: 'Booking', request_hash: decodeHashFromBase64(target.request_hash) }
    : {
        type: 'Enquiry',
        listing_hash: decodeHashFromBase64(target.listing_hash),
        guest: target.guest ? decodeHashFromBase64(target.guest) : null,
      };
}

function rawCursor(cursor: MessageCursor | null | undefined) {
  return cursor ? { timestamp: cursor.timestamp, message_hash: decodeHashFromBase64(cursor.message_hash) } : null;
}

/** `message_id` arrives as 16 raw bytes; the UI keys messages by its hex. */
function normaliseMessageIds<T>(value: T): T {
  if (Array.isArray(value)) return value.map(normaliseMessageIds) as T;
  if (value && typeof value === 'object' && !(value instanceof Uint8Array)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = k === 'message_id' && (v instanceof Uint8Array || Array.isArray(v)) ? bytesToHex(v as Uint8Array) : normaliseMessageIds(v);
    }
    return out as T;
  }
  return value;
}

function mergeBusyRanges(ranges: BusyRange[]): BusyRange[] {
  const valid = ranges
    .filter((r) => r.check_out > r.check_in)
    .sort((a, b) => a.check_in - b.check_in);
  const merged: BusyRange[] = [];
  for (const r of valid) {
    const last = merged[merged.length - 1];
    if (last && r.check_in <= last.check_out) {
      last.check_out = Math.max(last.check_out, r.check_out);
    } else {
      merged.push({ ...r });
    }
  }
  return merged;
}

function extractActionMeta(raw: RawHcRecord): { author: AgentPubKey; timestamp: number } {
  const content = raw.signed_action.hashed.content as {
    author?: Uint8Array;
    timestamp?: number;
  };
  return {
    author: content.author ? encodeHashToBase64(content.author) : '',
    timestamp: content.timestamp ?? nowUs(),
  };
}

function wrapRecord<T>(raw: RawHcRecord, entry: T): HcRecord<T> {
  const hashed = raw.signed_action.hashed;
  const { author, timestamp } = extractActionMeta(raw);
  return {
    signed_action: {
      hashed: {
        hash: encodeHashToBase64(hashed.hash),
        content: {
          author,
          timestamp,
        },
      },
    },
    entry: {
      Present: entry,
    },
  };
}

function normalizeCategory(raw?: string): ListingCategory {
  if (raw && (VALID_CATEGORIES as readonly string[]).includes(raw)) {
    return raw as ListingCategory;
  }
  return 'Unique';
}

function convertDiscountsFromDht(raw?: RawListingDiscounts | null): ListingDiscounts | undefined {
  if (!raw) return undefined;
  const weekly_percent = raw.weekly_percent ?? undefined;
  const monthly_percent = raw.monthly_percent ?? undefined;
  const special_offer = raw.special_offer
    ? {
        label: raw.special_offer.label,
        percent: raw.special_offer.percent,
        valid_from: raw.special_offer.valid_from ?? undefined,
        valid_to: raw.special_offer.valid_to ?? undefined,
      }
    : undefined;
  if (weekly_percent === undefined && monthly_percent === undefined && !special_offer) {
    return undefined;
  }
  return { weekly_percent, monthly_percent, special_offer };
}

function convertDiscountsToDht(discounts?: ListingDiscounts): RawListingDiscounts | null {
  if (!discounts) return null;
  return {
    weekly_percent: discounts.weekly_percent ?? null,
    monthly_percent: discounts.monthly_percent ?? null,
    special_offer: discounts.special_offer
      ? {
          label: discounts.special_offer.label,
          percent: discounts.special_offer.percent,
          valid_from: discounts.special_offer.valid_from ?? null,
          valid_to: discounts.special_offer.valid_to ?? null,
        }
      : null,
  };
}

function extrasFromDhtListing(raw: RawListing, author?: AgentPubKey): ListingExtras {
  const shortAuthor = author ? `${author.slice(0, 8)}...` : 'Holochain Host';
  const customDays =
    raw.custom_day_prices && Object.keys(raw.custom_day_prices).length > 0
      ? { ...raw.custom_day_prices }
      : undefined;

  return {
    price_currency: toPriceCurrency(raw.currency),
    nightly_price:
      typeof raw.nightly_price === 'number' && raw.nightly_price > 0 ? raw.nightly_price : 95,
    cleaning_fee: typeof raw.cleaning_fee === 'number' ? raw.cleaning_fee : 0,
    category: normalizeCategory(raw.category),
    property_type: raw.property_type || 'Entire home',
    bedrooms:
      typeof raw.bedrooms === 'number' && raw.bedrooms > 0
        ? raw.bedrooms
        : Math.max(1, Math.ceil((raw.max_guests || 2) / 2)),
    bathrooms: typeof raw.bathrooms === 'number' && raw.bathrooms > 0 ? raw.bathrooms : 1,
    amenities: Array.isArray(raw.amenities) ? [...raw.amenities] : [],
    cancellation_policy: raw.cancellation_policy ?? 'Flexible',
    host_name: raw.host_name || shortAuthor,
    neighborhood: raw.neighborhood ?? undefined,
    accepts_holofuel: Boolean(raw.accepts_holofuel),
    nightly_price_hf: raw.nightly_price_hf ?? undefined,
    weekend_multiplier: raw.weekend_multiplier ?? undefined,
    custom_day_prices: customDays,
    discounts: convertDiscountsFromDht(raw.discounts),
  };
}

function extrasToZomePayload(extras?: ListingExtras, maxGuests?: number): ListingV2Fields {
  if (!extras) return {};
  return {
    nightly_price: extras.nightly_price,
    currency: extras.price_currency,
    cleaning_fee: extras.cleaning_fee,
    weekend_multiplier: extras.weekend_multiplier ?? null,
    custom_day_prices: extras.custom_day_prices ?? {},
    accepts_holofuel: Boolean(extras.accepts_holofuel),
    nightly_price_hf: extras.accepts_holofuel ? (extras.nightly_price_hf ?? null) : null,
    discounts: convertDiscountsToDht(extras.discounts),
    property_type: extras.property_type,
    bedrooms: extras.bedrooms,
    beds: Math.max(extras.bedrooms, maxGuests ?? extras.bedrooms),
    bathrooms: extras.bathrooms,
    amenities: extras.amenities,
    category: extras.category,
    cancellation_policy: extras.cancellation_policy,
    host_name: extras.host_name || null,
    neighborhood: extras.neighborhood ?? null,
  };
}

function convertPhoto(raw: RawListingPhoto): ListingPhoto {
  return {
    listing_hash: encodeHashToBase64(raw.listing_hash),
    storage_url: raw.storage_url,
    content_hash: raw.content_hash,
    caption: raw.caption,
    sort_order: raw.sort_order,
    is_cover: raw.is_cover,
  };
}

function convertBookingRequest(raw: RawBookingRequest): BookingRequest {
  return {
    listing_hash: encodeHashToBase64(raw.listing_hash),
    check_in: raw.check_in,
    check_out: raw.check_out,
    guests: raw.guests,
    message: raw.message,
  };
}

function convertBookingResponse(raw: RawBookingResponse): BookingResponse {
  return {
    request_hash: encodeHashToBase64(raw.request_hash),
    decision: raw.decision as BookingDecision,
    note: raw.note,
  };
}

function convertBookingView(raw: RawBookingView): BookingView {
  const request = convertBookingRequest(raw.request);
  return {
    request_hash: encodeHashToBase64(raw.request_hash),
    request_record: wrapRecord(raw.request_record, request),
    request,
    response_hash: raw.response_hash ? encodeHashToBase64(raw.response_hash) : null,
    response: raw.response ? convertBookingResponse(raw.response) : null,
    lifecycle: raw.lifecycle
      ? {
          ...raw.lifecycle,
          accepted_response_hash: raw.lifecycle.accepted_response_hash
            ? encodeHashToBase64(raw.lifecycle.accepted_response_hash)
            : null,
        }
      : null,
    payment: raw.payment ?? null,
    review_hash: raw.review_hash ? encodeHashToBase64(raw.review_hash) : null,
  };
}

function convertReview(raw: RawReview): Review {
  return {
    booking_request_hash: encodeHashToBase64(raw.booking_request_hash),
    booking_response_hash: encodeHashToBase64(raw.booking_response_hash),
    rating: raw.rating,
    text: raw.text,
    identity_link_hash: raw.identity_link_hash ? encodeHashToBase64(raw.identity_link_hash) : null,
  };
}

function convertReviewView(raw: RawReviewView): ReviewView {
  return {
    review_hash: encodeHashToBase64(raw.review_hash),
    review: convertReview(raw.review),
    reviewer: encodeHashToBase64(raw.reviewer),
    created_at: raw.created_at,
    flowsta_identity: raw.flowsta_identity ? encodeHashToBase64(raw.flowsta_identity) : null,
  };
}

/**
 * Production Holochain adapter backed by `Api.connect()` (`@holochain/client` +
 * `@msgpack/msgpack`), the v2 `rentals` zomes, and `@flowsta/holochain` identity linking.
 */
export class HolochainAdapter implements HoloHomesAdapter, PrivateLocationAdapter, PrivateMessagingAdapter {
  private meta: LocalClientState;
  private simulatedLatencyMs = 0;

  /** Shared public photographs; transport-less (local only) when the hApp has no `media` role. */
  private readonly sharedMedia: DistributedMediaStorage;

  /** Enabled only after verifying that the connected rentals zome exposes booking agreements v2. */
  agreements?: Agreements;

  constructor(private readonly api: Api) {
    this.meta = loadLocalState(this.myAgent);
    this.sharedMedia = new DistributedMediaStorage({
      local: getMediaStorage(),
      cache: new IndexedDbVariantCache(DEFAULT_SHARED_MEDIA_LIMITS.maxCacheBytes),
      transport: api.hasMediaRole ? new HolochainMediaTransport((fn, payload) => api.callMedia(fn, payload)) : null,
    });
  }

  static async connect(): Promise<HolochainAdapter> {
    const api = await Api.connect();
    const adapter = new HolochainAdapter(api);
    await adapter.detectAgreementsV2();
    return adapter;
  }

  /**
   * Probes whether the connected rentals coordinator implements booking agreements v2.
   * On Alpha 1.3 DNAs `list_booking_projections` is absent, leaving `agreements` undefined.
   */
  async detectAgreementsV2(): Promise<boolean> {
    try {
      const res = await this.api.agreementsCall<unknown[]>('list_booking_projections', { role: 'Guest' });
      if (Array.isArray(res)) {
        this.agreements = this.createAgreementsV2();
        return true;
      }
      this.agreements = undefined;
      return false;
    } catch (err) {
      if (isMissingZomeFnError(err)) {
        this.agreements = undefined;
        return false;
      }
      // Do not silently hide non-version errors, but avoid exposing an unverified v2 adapter.
      this.agreements = undefined;
      return false;
    }
  }

  private async v2Call<K extends keyof ZomeFunctionsV2>(
    fn: AgreementsV2Fn,
    payload: unknown,
  ): Promise<ZomeFunctionsV2[K]['output']> {
    return v2ResponseToUi<ZomeFunctionsV2[K]['output']>(await this.api.agreementsCall(fn, payload));
  }

  private createAgreementsV2(): Agreements {
    return {
      get_booking_policy: (listingHash) =>
        this.v2Call<'get_booking_policy'>('get_booking_policy', decodeHashFromBase64(listingHash)),
      set_booking_policy: (policy) =>
        this.v2Call<'set_booking_policy'>('set_booking_policy', rawBookingPolicy(policy)),
      quote_booking_v2: (input) =>
        this.v2Call<'quote_booking_v2'>('quote_booking_v2', {
          listing_hash: decodeHashFromBase64(input.listing_hash),
          check_in: input.check_in,
          check_out: input.check_out,
          guests: input.guests,
          offer: rawOfferRef(input.offer),
          escrow_service_hash: input.escrow_service_hash ? decodeHashFromBase64(input.escrow_service_hash) : null,
        }),
      request_booking_v2: (input) =>
        this.v2Call<'request_booking_v2'>('request_booking_v2', {
          listing_hash: decodeHashFromBase64(input.listing_hash),
          check_in: input.check_in,
          check_out: input.check_out,
          guests: input.guests,
          message: input.message,
          policy_revision: input.policy_revision ? decodeHashFromBase64(input.policy_revision) : null,
          max_guest_total: input.max_guest_total,
          offer: rawOfferRef(input.offer),
        }),
      retry_auto_accept: (requestHash) =>
        this.v2Call<'retry_auto_accept'>('retry_auto_accept', decodeHashFromBase64(requestHash)),
      get_booking_projection: (requestHash) =>
        this.v2Call<'get_booking_projection'>('get_booking_projection', decodeHashFromBase64(requestHash)),
      list_booking_projections: (input) =>
        this.v2Call<'list_booking_projections'>('list_booking_projections', input),
      accept_booking_v2: (input) =>
        this.v2Call<'accept_booking_v2'>('accept_booking_v2', {
          request_hash: decodeHashFromBase64(input.request_hash),
          escrow_service_hash: input.escrow_service_hash ? decodeHashFromBase64(input.escrow_service_hash) : null,
          note: input.note ?? '',
        }),
      reconfirm_terms: (input) =>
        this.v2Call<'reconfirm_terms'>('reconfirm_terms', {
          request_hash: decodeHashFromBase64(input.request_hash),
          policy_revision: decodeHashFromBase64(input.policy_revision),
          accepted_total: input.accepted_total,
        }),
      publish_promotion: (terms) =>
        this.v2Call<'publish_promotion'>('publish_promotion', rawOfferTerms(terms)),
      send_private_offer: (input) =>
        this.v2Call<'send_private_offer'>('send_private_offer', {
          terms: rawOfferTerms(input.terms),
          request_hash: input.request_hash ? decodeHashFromBase64(input.request_hash) : null,
        }),
      get_listing_promotions: (listingHash) =>
        this.v2Call<'get_listing_promotions'>('get_listing_promotions', decodeHashFromBase64(listingHash)),
      list_my_private_offers: () =>
        this.v2Call<'list_my_private_offers'>('list_my_private_offers', null),
      process_host_duties: () =>
        this.v2Call<'process_host_duties'>('process_host_duties', null),
    };
  }

  private async attachProjections(views: BookingView[], role: 'Guest' | 'Host', listingHash?: ActionHash): Promise<BookingView[]> {
    if (!this.agreements || views.length === 0) return views;
    try {
      const projections = await this.agreements.list_booking_projections({ role });
      const byHash = new Map<string, BookingProjectionV2>();
      for (const p of projections) {
        if (!listingHash || p.listing_hash === listingHash) byHash.set(p.request_hash, p);
      }
      return views.map((v) => {
        const projection = byHash.get(v.request_hash);
        return projection ? { ...v, projection } : v;
      });
    } catch {
      return views;
    }
  }

  get myAgent(): AgentPubKey {
    return encodeHashToBase64(this.api.myAgent);
  }

  private saveMeta(): void {
    saveLocalState(this.myAgent, this.meta);
  }

  private convertListing(raw: RawListing, author?: AgentPubKey): Listing {
    return {
      title: raw.title,
      description: raw.description,
      location: raw.location,
      geohash: raw.geohash,
      h3_cell: raw.h3_cell,
      public_area_resolution: raw.public_area_resolution,
      max_guests: raw.max_guests,
      status: raw.status,
      extras: extrasFromDhtListing(raw, author),
    };
  }

  private convertListingView(raw: RawListingView): ListingView {
    const listingHash = encodeHashToBase64(raw.listing_hash);
    const { author } = extractActionMeta(raw.record);
    const listing = this.convertListing(raw.listing, author);
    return {
      listing_hash: listingHash,
      record: wrapRecord(raw.record, listing),
      listing,
    };
  }

  private convertListingMatch(raw: RawListingMatch): ListingMatch {
    const view = this.convertListingView(raw);
    return {
      ...view,
      haversine_km: raw.haversine_km,
      public_area_radius_km: raw.public_area_radius_km,
      euclidean_km: raw.euclidean_km,
      rating: raw.rating,
      busy_ranges: mergeBusyRanges(raw.busy_ranges),
    };
  }

  // ---------------------------------------------------------------------------
  // Listings and search (Holochain v2 rentals zome)
  // ---------------------------------------------------------------------------

  async createListing(input: {
    title: string;
    description: string;
    location: GeoPoint;
    max_guests: number;
    public_area_resolution?: PublicAreaResolution;
    private_details?: Partial<PrivateDetailsInput>;
    access_details?: AccessDetailsInput;
    extras?: ListingExtras;
  }): Promise<HcRecord<Listing>> {
    const rawRecord = await this.api.createListing({
      title: input.title,
      description: input.description,
      location: input.location,
      max_guests: input.max_guests,
      public_area_resolution: input.public_area_resolution ?? null,
      private_details: input.private_details ? { ...EMPTY_PRIVATE_DETAILS, ...input.private_details } : null,
      access_details: input.access_details ?? null,
      ...extrasToZomePayload(input.extras, input.max_guests),
    });
    const decoded = decodeEntry<RawListing>(rawRecord);
    const listing = this.convertListing(decoded, this.myAgent);
    return wrapRecord(rawRecord, listing);
  }

  async updateListing(input: {
    original_listing_hash: ActionHash;
    previous_listing_hash: ActionHash;
    title: string;
    description: string;
    max_guests: number;
    status: ListingStatus;
    extras?: ListingExtras;
  }): Promise<HcRecord<Listing>> {
    const rawRecord = await this.api.updateListing({
      original_listing_hash: decodeHashFromBase64(input.original_listing_hash),
      previous_listing_hash: decodeHashFromBase64(input.previous_listing_hash),
      title: input.title,
      description: input.description,
      max_guests: input.max_guests,
      status: input.status,
      ...extrasToZomePayload(input.extras, input.max_guests),
    });
    const decoded = decodeEntry<RawListing>(rawRecord);
    const listing = this.convertListing(decoded, this.myAgent);
    return wrapRecord(rawRecord, listing);
  }

  async getListing(listingHash: ActionHash): Promise<HcRecord<Listing> | null> {
    const rawRecord = await this.api.getListing(decodeHashFromBase64(listingHash));
    if (!rawRecord) return null;
    const decoded = decodeEntry<RawListing>(rawRecord);
    const { author } = extractActionMeta(rawRecord);
    const listing = this.convertListing(decoded, author);
    return wrapRecord(rawRecord, listing);
  }

  async getMyListings(): Promise<ListingView[]> {
    const views = await this.api.getMyListings();
    return views.map((v) => this.convertListingView(v));
  }

  async addListingPhoto(input: {
    listing_hash: ActionHash;
    storage_url: string;
    content_hash: string;
    caption: string;
    sort_order: number;
    is_cover: boolean;
    category?: PhotoCategory;
    width?: number;
    height?: number;
  }): Promise<HcRecord<ListingPhoto>> {
    // Send only the 6 canonical Rust entry fields to preserve MessagePack compatibility.
    const rawRecord = await this.api.addListingPhoto({
      listing_hash: decodeHashFromBase64(input.listing_hash),
      storage_url: input.storage_url,
      content_hash: input.content_hash,
      caption: input.caption,
      sort_order: input.sort_order,
      is_cover: input.is_cover,
    });
    if (input.category) {
      saveLocalPhotoCategories(this.myAgent, { [input.content_hash]: input.category });
    }
    const decoded = decodeEntry<RawListingPhoto>(rawRecord);
    const converted = convertPhoto(decoded);
    if (input.category) converted.category = input.category;
    return wrapRecord(rawRecord, converted);
  }

  /**
   * Cover, order, captions, removals and replacements persist for every participant through the
   * rentals DNA's existing validated create/delete rules (no DNA change). Room categories have no
   * field in the DNA yet, so they stay on this device (docs/GALLERY_MUTATION_ARCHITECTURE.md).
   */
  async replaceListingPhotos(listingHash: ActionHash, photos: Omit<ListingPhoto, 'listing_hash'>[]): Promise<ListingPhoto[]> {
    const categories: Record<string, PhotoCategory> = {};
    for (const p of photos) if (p.category) categories[p.content_hash] = p.category;
    if (Object.keys(categories).length) saveLocalPhotoCategories(this.myAgent, categories);
    const coverIdx = Math.max(0, photos.findIndex((p) => p.is_cover));
    const out = await this.api.replaceListingGallery({
      listing_hash: decodeHashFromBase64(listingHash),
      photos: photos.map((p, i) => ({ storage_url: p.storage_url, content_hash: p.content_hash, caption: p.caption, is_cover: i === coverIdx })),
    });
    const localCats = loadLocalPhotoCategoryMap(this.myAgent);
    return out.gallery.map(({ photo }) => {
      const converted = convertPhoto(photo as unknown as RawListingPhoto);
      if (localCats[converted.content_hash]) converted.category = localCats[converted.content_hash];
      return converted;
    });
  }

  async getListingPhotos(listingHash: ActionHash): Promise<ListingPhoto[]> {
    const photos = await this.api.getListingPhotos(decodeHashFromBase64(listingHash));
    const localCats = loadLocalPhotoCategoryMap(this.myAgent);
    return preferNetworkReferences(
      photos.map((raw) => {
        const converted = convertPhoto(raw);
        if (localCats[converted.content_hash]) {
          converted.category = localCats[converted.content_hash];
        }
        return converted;
      }),
    );
  }

  async searchListings(
    input: { center: GeoPoint; radius_km: number; method: SearchMethod } & SearchFilters,
  ): Promise<SearchOutput> {
    const raw = await this.api.searchListings({
      center: input.center,
      radius_km: clampSearchRadiusKm(input.radius_km),
      method: input.method,
      min_guests: input.min_guests ?? null,
      max_guests: input.max_guests ?? null,
      available_check_in: input.available_check_in ?? null,
      available_check_out: input.available_check_out ?? null,
    });
    return {
      matches: raw.matches.map((m) => this.convertListingMatch(m)),
      geohash_precision: raw.geohash_precision,
      geohash_cells: raw.geohash_cells,
      h3_resolution: raw.h3_resolution,
      h3_cells: raw.h3_cells,
      coverage_complete: raw.coverage_complete,
    };
  }

  async encodeLocation(location: GeoPoint, resolution?: PublicAreaResolution): Promise<PublicLocationEncoding> {
    return (await this.api.encodeLocation(location, resolution ?? null)) as PublicLocationEncoding;
  }

  // ---------------------------------------------------------------------------
  // Private property details and arrival information
  // ---------------------------------------------------------------------------

  private async privateCall<T>(fn: PrivateLocationFn, payload: unknown = null): Promise<T> {
    return hashesToBase64<T>(await this.api.privateCall(fn, payload));
  }

  getMyPrivatePropertyDetails(listingHash: ActionHash): Promise<HostPrivateDetails | null> {
    return this.privateCall('get_my_private_property_details', decodeHashFromBase64(listingHash));
  }

  setPrivatePropertyDetails(input: SetPrivateDetailsInput): Promise<HostPrivateDetails> {
    return this.privateCall('set_private_property_details', {
      listing_hash: decodeHashFromBase64(input.listing_hash),
      exact_location: input.exact_location ?? null,
      details: input.details,
    });
  }

  getMyAccessDetails(listingHash: ActionHash): Promise<HostAccessDetails | null> {
    return this.privateCall('get_my_access_details', decodeHashFromBase64(listingHash));
  }

  setAccessDetails(input: SetAccessDetailsInput): Promise<HostAccessDetails> {
    return this.privateCall('set_access_details', {
      listing_hash: decodeHashFromBase64(input.listing_hash),
      details: input.details,
    });
  }

  getArrivalSharingStatus(requestHash: ActionHash): Promise<HostSharingStatus> {
    return this.privateCall('get_arrival_sharing_status', decodeHashFromBase64(requestHash));
  }

  deliverArrivalInfo(requestHash: ActionHash): Promise<HostSharingStatus> {
    return this.privateCall('deliver_arrival_info', decodeHashFromBase64(requestHash));
  }

  deliverDueArrivalInfo(): Promise<HostSharingStatus[]> {
    return this.privateCall('deliver_due_arrival_info');
  }

  async enableArrivalScheduler(): Promise<void> {
    await this.privateCall('enable_arrival_scheduler');
  }

  getArrivalInfo(requestHash: ActionHash): Promise<GuestArrivalInfo> {
    return this.privateCall('get_arrival_info', decodeHashFromBase64(requestHash));
  }

  askHostForArrivalInfo(requestHash: ActionHash): Promise<AskHostResult> {
    return this.privateCall('ask_host_for_arrival_info', decodeHashFromBase64(requestHash));
  }

  acknowledgeArrivalInfo(deliveryHash: ActionHash): Promise<ActionHash> {
    return this.privateCall('acknowledge_arrival_info', decodeHashFromBase64(deliveryHash));
  }

  async getBusyRangesForListing(listingHash: ActionHash): Promise<BusyRange[]> {
    const ranges = await this.api.getBusyRangesForListing(decodeHashFromBase64(listingHash));
    return mergeBusyRanges(ranges);
  }

  // ---------------------------------------------------------------------------
  // Bookings & host manual date blocking (Holochain v2 rentals zome)
  // ---------------------------------------------------------------------------

  async requestBooking(input: BookingRequest): Promise<HcRecord<BookingRequest>> {
    const rawRecord = await this.api.requestBooking({
      listing_hash: decodeHashFromBase64(input.listing_hash),
      check_in: input.check_in,
      check_out: input.check_out,
      guests: input.guests,
      message: input.message,
    });
    const decoded = decodeEntry<RawBookingRequest>(rawRecord);
    return wrapRecord(rawRecord, convertBookingRequest(decoded));
  }

  async withdrawBookingRequest(requestHash: ActionHash): Promise<void> {
    await this.api.withdrawBookingRequest(decodeHashFromBase64(requestHash));
  }

  async cancelBooking(
    bookingRequestHash: ActionHash,
    reason?: string,
  ): Promise<HcRecord<BookingResponse>> {
    const rawRecord = await this.api.cancelBooking({
      booking_request_hash: decodeHashFromBase64(bookingRequestHash),
      reason: reason?.trim() || null,
    });
    const decoded = decodeEntry<RawBookingResponse>(rawRecord);
    return wrapRecord(rawRecord, convertBookingResponse(decoded));
  }

  async recordEscrowCancellation(
    bookingRequestHash: ActionHash,
    reason?: string,
  ): Promise<HcRecord<BookingResponse>> {
    const rawRecord = await this.api.recordEscrowCancellation({
      booking_request_hash: decodeHashFromBase64(bookingRequestHash),
      reason: reason?.trim() || null,
    });
    const decoded = decodeEntry<RawBookingResponse>(rawRecord);
    return wrapRecord(rawRecord, convertBookingResponse(decoded));
  }

  async getBooking(bookingRequestHash: ActionHash): Promise<BookingView | null> {
    const view = await this.api.getBooking(decodeHashFromBase64(bookingRequestHash));
    if (!view) return null;
    const converted = convertBookingView(view);
    if (this.agreements) {
      try {
        const projection = await this.agreements.get_booking_projection(bookingRequestHash);
        if (projection) converted.projection = projection;
      } catch {
        // Projection is optional enrichment when offline/synchronising.
      }
    }
    return converted;
  }

  async respondToBooking(input: {
    request_hash: ActionHash;
    decision: BookingDecision;
    note: string;
  }): Promise<HcRecord<BookingResponse>> {
    const rawRecord = await this.api.respondToBooking({
      request_hash: decodeHashFromBase64(input.request_hash),
      decision: input.decision,
      note: input.note,
    });
    const decoded = decodeEntry<RawBookingResponse>(rawRecord);
    return wrapRecord(rawRecord, convertBookingResponse(decoded));
  }

  async getBookingRequestsForListing(listingHash: ActionHash): Promise<BookingView[]> {
    const views = await this.api.getBookingRequestsForListing(decodeHashFromBase64(listingHash));
    const converted = views
      .filter((v) => v.response?.decision !== 'Withdrawn')
      .map(convertBookingView);
    return this.attachProjections(converted, 'Host', listingHash);
  }

  async getMyBookings(): Promise<BookingView[]> {
    const views = await this.api.getMyBookings();
    const converted = views
      .filter((v) => v.response?.decision !== 'Withdrawn')
      .map(convertBookingView);
    return this.attachProjections(converted, 'Guest');
  }

  async getBookingBusyRangesForListing(listingHash: ActionHash): Promise<BusyRange[]> {
    const ranges = await this.api.getBookingBusyRangesForListing(decodeHashFromBase64(listingHash));
    return mergeBusyRanges(ranges);
  }

  async getHostBlockedRanges(listingHash: ActionHash): Promise<BusyRange[]> {
    const ranges = await this.api.getHostBlockedRanges(decodeHashFromBase64(listingHash));
    return mergeBusyRanges(ranges);
  }

  async blockHostDateRange(listingHash: ActionHash, range: BusyRange): Promise<BusyRange[]> {
    await this.api.blockDates({
      listing_hash: decodeHashFromBase64(listingHash),
      check_in: range.check_in,
      check_out: range.check_out,
    });
    return this.getHostBlockedRanges(listingHash);
  }

  async unblockHostDateRange(listingHash: ActionHash, range: BusyRange): Promise<BusyRange[]> {
    const remaining = await this.api.unblockDates({
      listing_hash: decodeHashFromBase64(listingHash),
      check_in: range.check_in,
      check_out: range.check_out,
    });
    return mergeBusyRanges(remaining);
  }

  // ---------------------------------------------------------------------------
  // Reviews (Holochain rentals zome)
  // ---------------------------------------------------------------------------

  async createReview(input: {
    booking_request_hash: ActionHash;
    rating: number;
    text: string;
  }): Promise<HcRecord<Review>> {
    const rawRecord = await this.api.createReview({
      booking_request_hash: decodeHashFromBase64(input.booking_request_hash),
      rating: input.rating,
      text: input.text,
    });
    const decoded = decodeEntry<RawReview>(rawRecord);
    return wrapRecord(rawRecord, convertReview(decoded));
  }

  async getReviewsForListing(listingHash: ActionHash): Promise<ListingReviews> {
    const raw: RawListingReviews = await this.api.getReviewsForListing(
      decodeHashFromBase64(listingHash),
    );
    return {
      reviews: raw.reviews.map(convertReviewView),
      summary: raw.summary,
    };
  }

  // ---------------------------------------------------------------------------
  // Identity (Holochain agent_linking zome & Flowsta Vault)
  // ---------------------------------------------------------------------------

  async createExternalLink(
    externalAgent: AgentPubKey,
    externalSignature: Uint8Array,
  ): Promise<ActionHash> {
    const hash = await this.api.createExternalLink(
      decodeHashFromBase64(externalAgent),
      externalSignature,
    );
    return encodeHashToBase64(hash);
  }

  async getIdentityLinks(agent: AgentPubKey): Promise<IdentityLink[]> {
    if (!agent) return [];
    const links = await this.api.getIdentityLinks(decodeHashFromBase64(agent));
    return links.map((link) => ({
      action_hash: encodeHashToBase64(link.action_hash),
      linked_agent: encodeHashToBase64(link.linked_agent),
    }));
  }

  async revokeLink(attestationHash: ActionHash): Promise<ActionHash> {
    const hash = await this.api.revokeLink(decodeHashFromBase64(attestationHash));
    return encodeHashToBase64(hash);
  }

  async signInWithVault(): Promise<ActionHash> {
    const hash = await flowstaSignInWithVault(this.api);
    return encodeHashToBase64(hash);
  }

  async signInWithSimulatedVault(): Promise<ActionHash> {
    const hash = await flowstaSignInWithSimulatedVault(this.api);
    return encodeHashToBase64(hash);
  }

  async vaultStatusText(): Promise<string> {
    return flowstaVaultStatusText();
  }

  async simulateFlowstaVaultLink(): Promise<ActionHash> {
    return this.signInWithSimulatedVault();
  }

  // ---------------------------------------------------------------------------
  // Content-addressed photo blob storage
  // ---------------------------------------------------------------------------

  async storePhoto(file: File): Promise<StoredPhotoResult> {
    return storeLocalPhoto(file);
  }

  async storeProcessedPhoto(
    processed: ProcessedPhotoResult,
    options?: { temporary?: boolean },
  ): Promise<StoredPhotoResult> {
    const rec = await getMediaStorage().storeProcessedPhoto(processed, options);
    return { storageUrl: rec.storageUrl, contentHash: rec.contentHash };
  }

  async markPhotosPublished(contentHashes: readonly string[]): Promise<void> {
    await getMediaStorage().markPublished(contentHashes);
  }

  async cleanupTemporaryPhotos(contentHashes: readonly string[]): Promise<number> {
    return getMediaStorage().deleteTemporary(contentHashes);
  }

  async resolvePhoto(
    storageUrl: string,
    variant: PhotoVariantName = 'card',
    opts: { force?: boolean } = {},
  ): Promise<{ url: string; source: 'cache' | 'network' | 'local' } | null> {
    if (storageUrl.startsWith('hhmedia://')) return this.sharedMedia.resolvePhotoUrl(storageUrl, variant, opts);
    const url = await this.resolvePhotoUrl(storageUrl, variant);
    return url ? { url, source: 'local' } : null;
  }

  async resolvePhotoUrl(
    storageUrl: string,
    variant: PhotoVariantName = 'card',
  ): Promise<string | null> {
    if (storageUrl.startsWith('local://')) return resolveLocalPhotoUrl(storageUrl, variant);
    return this.sharedMedia.resolveVariantUrl(storageUrl, variant);
  }

  async publishPhoto(contentHash: string, onProgress?: (p: PublishProgress) => void) {
    const r = await this.sharedMedia.publish(contentHash, onProgress);
    return { storageUrl: r.storageUrl, availability: r.availability };
  }

  async getPhotoAvailability(storageUrl: string): Promise<MediaAvailability> {
    return this.sharedMedia.availability(storageUrl);
  }

  getMediaStorageCapabilities(): MediaStorageCapabilities {
    return sharedMediaCapabilities(this.sharedMedia.hasTransport, this.api.mediaRole);
  }

  // ---------------------------------------------------------------------------
  // Client-local preferences, saved trip lists & host–guest chat (Sprint 3)
  // ---------------------------------------------------------------------------

  async getPreferredCurrency(): Promise<CurrencyCode> {
    const saved = this.meta.preferredCurrency;
    if (saved && CURRENCY_OPTIONS.some((opt) => opt.code === saved)) {
      return saved;
    }
    return 'GBP';
  }

  async setPreferredCurrency(currency: CurrencyCode): Promise<void> {
    this.meta.preferredCurrency = currency;
    this.saveMeta();
  }

  private ensureTripLists(): SavedTripList[] {
    if (!Array.isArray(this.meta.savedTripLists)) {
      this.meta.savedTripLists = [
        {
          id: 'trip-default-wishlist',
          name: 'Saved Stays',
          listingHashes: [...(this.meta.savedListingHashes ?? [])],
          createdAt: nowUs(),
        },
      ];
    }
    return this.meta.savedTripLists;
  }

  private syncSavedUnionFromLists(): ActionHash[] {
    const lists = this.ensureTripLists();
    const union = Array.from(new Set(lists.flatMap((l) => l.listingHashes)));
    this.meta.savedListingHashes = union;
    return union;
  }

  async getSavedListingHashes(): Promise<ActionHash[]> {
    return [...this.syncSavedUnionFromLists()];
  }

  async toggleSavedListingHash(listingHash: ActionHash): Promise<ActionHash[]> {
    const lists = this.ensureTripLists();
    const inAny = lists.some((l) => l.listingHashes.includes(listingHash));
    if (inAny) {
      for (const list of lists) {
        list.listingHashes = list.listingHashes.filter((h) => h !== listingHash);
      }
    } else if (lists.length === 0) {
      lists.push({
        id: `trip-${Date.now()}`,
        name: 'Wishlist',
        listingHashes: [listingHash],
        createdAt: nowUs(),
      });
    } else {
      lists[0].listingHashes = [listingHash, ...lists[0].listingHashes];
    }
    const union = this.syncSavedUnionFromLists();
    this.saveMeta();
    return [...union];
  }

  async getSavedTripLists(): Promise<SavedTripList[]> {
    return this.ensureTripLists().map((l) => ({
      ...l,
      listingHashes: [...l.listingHashes],
    }));
  }

  async createSavedTripList(name: string, datesNote?: string): Promise<SavedTripList> {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new Error('Trip list name cannot be empty');
    }
    const lists = this.ensureTripLists();
    const created: SavedTripList = {
      id: `trip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: trimmed,
      datesNote: datesNote?.trim() ? datesNote.trim() : undefined,
      listingHashes: [],
      createdAt: nowUs(),
    };
    this.meta.savedTripLists = [created, ...lists];
    this.syncSavedUnionFromLists();
    this.saveMeta();
    return { ...created, listingHashes: [] };
  }

  async renameSavedTripList(
    listId: string,
    name: string,
    datesNote?: string,
  ): Promise<SavedTripList[]> {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new Error('Trip list name cannot be empty');
    }
    const lists = this.ensureTripLists();
    this.meta.savedTripLists = lists.map((list) =>
      list.id === listId
        ? {
            ...list,
            name: trimmed,
            datesNote: datesNote !== undefined ? datesNote.trim() || undefined : list.datesNote,
          }
        : list,
    );
    this.saveMeta();
    return this.getSavedTripLists();
  }

  async deleteSavedTripList(listId: string): Promise<SavedTripList[]> {
    const lists = this.ensureTripLists();
    this.meta.savedTripLists = lists.filter((list) => list.id !== listId);
    this.syncSavedUnionFromLists();
    this.saveMeta();
    return this.getSavedTripLists();
  }

  async toggleListingInTripList(
    listId: string,
    listingHash: ActionHash,
  ): Promise<SavedTripList[]> {
    const lists = this.ensureTripLists();
    this.meta.savedTripLists = lists.map((list) => {
      if (list.id !== listId) return list;
      const exists = list.listingHashes.includes(listingHash);
      return {
        ...list,
        listingHashes: exists
          ? list.listingHashes.filter((h) => h !== listingHash)
          : [listingHash, ...list.listingHashes],
      };
    });
    this.syncSavedUnionFromLists();
    this.saveMeta();
    return this.getSavedTripLists();
  }

  getSimulatedLatencyMs(): number {
    return this.simulatedLatencyMs;
  }

  setSimulatedLatencyMs(ms: number): void {
    this.simulatedLatencyMs = Math.max(0, ms);
  }

  // -------------------------------------------------------------------------------------------
  // Private messaging (docs/PRIVATE_MESSAGING.md). The conductor seals, opens and verifies;
  // decrypted text reaches only this tab's memory (lib/messaging/conversationStore.ts).
  // -------------------------------------------------------------------------------------------

  private async messagingCall<T>(fn: PrivateMessagingFn, payload: unknown = null): Promise<T> {
    return normaliseMessageIds(hashesToBase64<T>(await this.api.privateMessagingCall(fn, payload)));
  }

  sendPrivateMessage(target: ConversationTarget, body: string, messageId: string): Promise<PrivateMessageView> {
    const trimmed = body.trim();
    if (!trimmed) return Promise.reject(new Error('Message cannot be empty'));
    return this.messagingCall('send_private_message', {
      target: rawTarget(target),
      body: trimmed,
      message_id: hexToBytes(messageId),
    });
  }

  getConversationMessages(
    target: ConversationTarget,
    opts: { before?: MessageCursor | null; after?: MessageCursor | null; limit?: number } = {},
  ): Promise<ConversationPage> {
    return this.messagingCall('get_conversation_messages', {
      target: rawTarget(target),
      before: rawCursor(opts.before),
      after: rawCursor(opts.after),
      limit: opts.limit ?? null,
    });
  }

  getPrivateConversations(opts: { includePreview?: boolean } = {}): Promise<ConversationSummary[]> {
    return this.messagingCall('get_private_conversations', { include_preview: opts.includePreview ?? false });
  }

  syncPrivateMessages(): Promise<SyncOutcome> {
    return this.messagingCall('sync_private_messages');
  }

  markConversationRead(target: ConversationTarget, messages: ActionHash[], sendReadReceipt = false): Promise<number> {
    return this.messagingCall('mark_conversation_read', {
      target: rawTarget(target),
      messages: messages.map((h) => decodeHashFromBase64(h)),
      send_read_receipt: sendReadReceipt,
    });
  }

  onActivityHint(refresh: () => void) {
    return this.api.onAppSignal(refresh);
  }

  onPrivateMessageHint(callback: (conversationId: string) => void): () => void {
    return this.api.onAppSignal((payload) => {
      const p = payload as { type?: string; conversation_id?: Uint8Array } | null;
      if (p?.type === 'PrivateMessageHint' && p.conversation_id instanceof Uint8Array) {
        callback(encodeHashToBase64(p.conversation_id));
      }
    });
  }

  resetDemoState(): void {
    this.meta = defaultLocalState();
    this.saveMeta();
  }
}
