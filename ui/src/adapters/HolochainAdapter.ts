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
  type ListingMatch as RawListingMatch,
  type ListingPhoto as RawListingPhoto,
  type ListingReviews as RawListingReviews,
  type ListingView as RawListingView,
  type Review as RawReview,
  type ReviewView as RawReviewView,
} from '../api';
import {
  signInWithSimulatedVault as flowstaSignInWithSimulatedVault,
  signInWithVault as flowstaSignInWithVault,
  vaultStatusText as flowstaVaultStatusText,
} from '../identity';
import { CURRENCY_OPTIONS, type CurrencyCode } from '../lib/currency';
import {
  resolvePhotoUrl as resolveLocalPhotoUrl,
  storePhoto as storeLocalPhoto,
} from '../lib/photo-storage';
import type {
  ActionHash,
  AgentPubKey,
  BookingDecision,
  BookingMessage,
  BookingRequest,
  BookingResponse,
  BookingView,
  BusyRange,
  GeoPoint,
  HcRecord,
  HoloHomesAdapter,
  IdentityLink,
  Listing,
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

const LOCAL_META_STORAGE_KEY = 'holohomes.hc.v2-meta.v1';

/**
 * Browser-local metadata layer for v2 UI fields that do not yet exist in the
 * Holochain v1 Rust zomes (`dnas/rentals/zomes`).
 *
 * // TODO: move to Rust zome with #[serde(default)]
 */
type LocalV2Metadata = {
  // TODO: move to Rust zome with #[serde(default)] on Listing entry
  listingExtras: Record<ActionHash, ListingExtras>;
  // TODO: move to Rust zome (private source-chain preference entry)
  preferredCurrency: CurrencyCode;
  // TODO: move to Rust zome (private source-chain wishlist entries)
  savedListingHashes: ActionHash[];
  savedTripLists: SavedTripList[];
  // TODO: move to Rust zome (encrypted P2P messaging zome / remote signal)
  messages: Record<ActionHash, BookingMessage[]>;
  // TODO: move to Rust zome (host availability block entry)
  hostBlockedRanges: Record<ActionHash, BusyRange[]>;
  // TODO: move to Rust zome (add withdraw_booking_request zome fn)
  withdrawnBookingHashes: ActionHash[];
};

function nowUs(): number {
  return Date.now() * 1000;
}

function defaultLocalMeta(): LocalV2Metadata {
  return {
    listingExtras: {},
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
    messages: {},
    hostBlockedRanges: {},
    withdrawnBookingHashes: [],
  };
}

function loadLocalMeta(): LocalV2Metadata {
  const fallback = defaultLocalMeta();
  if (typeof localStorage === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(LOCAL_META_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<LocalV2Metadata>;
    return {
      listingExtras: parsed.listingExtras ?? {},
      preferredCurrency: parsed.preferredCurrency ?? 'GBP',
      savedListingHashes: Array.isArray(parsed.savedListingHashes) ? parsed.savedListingHashes : [],
      savedTripLists: Array.isArray(parsed.savedTripLists)
        ? parsed.savedTripLists
        : fallback.savedTripLists,
      messages: parsed.messages ?? {},
      hostBlockedRanges: parsed.hostBlockedRanges ?? {},
      withdrawnBookingHashes: Array.isArray(parsed.withdrawnBookingHashes)
        ? parsed.withdrawnBookingHashes
        : [],
    };
  } catch {
    return fallback;
  }
}

function saveLocalMeta(meta: LocalV2Metadata): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(LOCAL_META_STORAGE_KEY, JSON.stringify(meta));
  } catch {
    // Ignore storage quota / private-mode errors
  }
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

function subtractBusyRange(ranges: BusyRange[], target: BusyRange): BusyRange[] {
  const result: BusyRange[] = [];
  for (const r of ranges) {
    if (r.check_out <= target.check_in || r.check_in >= target.check_out) {
      result.push(r);
    } else {
      if (r.check_in < target.check_in) {
        result.push({ check_in: r.check_in, check_out: target.check_in });
      }
      if (r.check_out > target.check_out) {
        result.push({ check_in: target.check_out, check_out: r.check_out });
      }
    }
  }
  return mergeBusyRanges(result);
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

function defaultExtrasForDhtListing(raw: RawListing, author?: AgentPubKey): ListingExtras {
  const shortAuthor = author ? `${author.slice(0, 8)}...` : 'Holochain Host';
  return {
    // TODO: move to Rust zome with #[serde(default)]
    nightly_price_gbp: 95,
    cleaning_fee_gbp: 20,
    category: 'Unique',
    property_type: 'Entire home',
    bedrooms: Math.max(1, Math.ceil((raw.max_guests || 2) / 2)),
    bathrooms: 1,
    amenities: [],
    cancellation_policy: 'Flexible',
    host_name: shortAuthor,
    accepts_holofuel: false,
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
    decision: raw.decision,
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
 * `@msgpack/msgpack`) and `@flowsta/holochain` identity linking.
 */
export class HolochainAdapter implements HoloHomesAdapter {
  private meta: LocalV2Metadata;
  private simulatedLatencyMs = 0;

  constructor(private readonly api: Api) {
    this.meta = loadLocalMeta();
  }

  static async connect(): Promise<HolochainAdapter> {
    const api = await Api.connect();
    return new HolochainAdapter(api);
  }

  get myAgent(): AgentPubKey {
    return encodeHashToBase64(this.api.myAgent);
  }

  private saveMeta(): void {
    saveLocalMeta(this.meta);
  }

  private enrichListing(
    listingHash: ActionHash,
    raw: RawListing,
    author?: AgentPubKey,
  ): Listing {
    // TODO: move to Rust zome with #[serde(default)]
    const saved = this.meta.listingExtras[listingHash];
    const extras: ListingExtras = saved
      ? { ...defaultExtrasForDhtListing(raw, author), ...saved }
      : defaultExtrasForDhtListing(raw, author);
    return {
      title: raw.title,
      description: raw.description,
      location: raw.location,
      geohash: raw.geohash,
      h3_cell: raw.h3_cell,
      max_guests: raw.max_guests,
      status: raw.status,
      extras,
    };
  }

  private convertListingView(raw: RawListingView): ListingView {
    const listingHash = encodeHashToBase64(raw.listing_hash);
    const { author } = extractActionMeta(raw.record);
    const listing = this.enrichListing(listingHash, raw.listing, author);
    return {
      listing_hash: listingHash,
      record: wrapRecord(raw.record, listing),
      listing,
    };
  }

  private convertListingMatch(raw: RawListingMatch): ListingMatch {
    const view = this.convertListingView(raw);
    const localBlocked = this.meta.hostBlockedRanges[view.listing_hash] ?? [];
    return {
      ...view,
      haversine_km: raw.haversine_km,
      euclidean_km: raw.euclidean_km,
      rating: raw.rating,
      busy_ranges: mergeBusyRanges([...raw.busy_ranges, ...localBlocked]),
    };
  }

  // ---------------------------------------------------------------------------
  // Listings and search (Holochain v1 rentals zome)
  // ---------------------------------------------------------------------------

  async createListing(input: {
    title: string;
    description: string;
    location: GeoPoint;
    max_guests: number;
    // TODO: move to Rust zome with #[serde(default)]
    extras?: ListingExtras;
  }): Promise<HcRecord<Listing>> {
    const rawRecord = await this.api.createListing({
      title: input.title,
      description: input.description,
      location: input.location,
      max_guests: input.max_guests,
    });
    const decoded = decodeEntry<RawListing>(rawRecord);
    const listingHash = encodeHashToBase64(rawRecord.signed_action.hashed.hash);
    if (input.extras) {
      // TODO: move to Rust zome with #[serde(default)]
      this.meta.listingExtras[listingHash] = { ...input.extras };
      this.saveMeta();
    }
    const listing = this.enrichListing(listingHash, decoded, this.myAgent);
    return wrapRecord(rawRecord, listing);
  }

  async updateListing(input: {
    original_listing_hash: ActionHash;
    previous_listing_hash: ActionHash;
    title: string;
    description: string;
    max_guests: number;
    status: ListingStatus;
    // TODO: move to Rust zome with #[serde(default)]
    extras?: ListingExtras;
  }): Promise<HcRecord<Listing>> {
    const rawRecord = await this.api.updateListing({
      original_listing_hash: decodeHashFromBase64(input.original_listing_hash),
      previous_listing_hash: decodeHashFromBase64(input.previous_listing_hash),
      title: input.title,
      description: input.description,
      max_guests: input.max_guests,
      status: input.status,
    });
    const decoded = decodeEntry<RawListing>(rawRecord);
    if (input.extras) {
      // TODO: move to Rust zome with #[serde(default)]
      this.meta.listingExtras[input.original_listing_hash] = { ...input.extras };
      this.saveMeta();
    }
    const listing = this.enrichListing(input.original_listing_hash, decoded, this.myAgent);
    return wrapRecord(rawRecord, listing);
  }

  async getListing(listingHash: ActionHash): Promise<HcRecord<Listing> | null> {
    const rawRecord = await this.api.getListing(decodeHashFromBase64(listingHash));
    if (!rawRecord) return null;
    const decoded = decodeEntry<RawListing>(rawRecord);
    const { author } = extractActionMeta(rawRecord);
    const listing = this.enrichListing(listingHash, decoded, author);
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
  }): Promise<HcRecord<ListingPhoto>> {
    const rawRecord = await this.api.addListingPhoto({
      listing_hash: decodeHashFromBase64(input.listing_hash),
      storage_url: input.storage_url,
      content_hash: input.content_hash,
      caption: input.caption,
      sort_order: input.sort_order,
      is_cover: input.is_cover,
    });
    const decoded = decodeEntry<RawListingPhoto>(rawRecord);
    return wrapRecord(rawRecord, convertPhoto(decoded));
  }

  async getListingPhotos(listingHash: ActionHash): Promise<ListingPhoto[]> {
    const photos = await this.api.getListingPhotos(decodeHashFromBase64(listingHash));
    return photos.map(convertPhoto);
  }

  async searchListings(
    input: { center: GeoPoint; radius_km: number; method: SearchMethod } & SearchFilters,
  ): Promise<SearchOutput> {
    const raw = await this.api.searchListings({
      center: input.center,
      radius_km: input.radius_km,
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

  async encodeLocation(location: GeoPoint): Promise<{ geohash: string; h3_cell: string }> {
    return this.api.encodeLocation(location);
  }

  async getBusyRangesForListing(listingHash: ActionHash): Promise<BusyRange[]> {
    const dhtRanges = await this.api.getBusyRangesForListing(decodeHashFromBase64(listingHash));
    const localBlocked = this.meta.hostBlockedRanges[listingHash] ?? [];
    return mergeBusyRanges([...dhtRanges, ...localBlocked]);
  }

  // ---------------------------------------------------------------------------
  // Bookings (Holochain v1 rentals zome)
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
    // TODO: move to Rust zome (add withdraw_booking_request zome fn)
    if (!this.meta.withdrawnBookingHashes.includes(requestHash)) {
      this.meta.withdrawnBookingHashes = [...this.meta.withdrawnBookingHashes, requestHash];
      this.saveMeta();
    }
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
    const withdrawn = new Set(this.meta.withdrawnBookingHashes);
    return views.map(convertBookingView).filter((b) => !withdrawn.has(b.request_hash));
  }

  async getMyBookings(): Promise<BookingView[]> {
    const views = await this.api.getMyBookings();
    const withdrawn = new Set(this.meta.withdrawnBookingHashes);
    return views.map(convertBookingView).filter((b) => !withdrawn.has(b.request_hash));
  }

  // ---------------------------------------------------------------------------
  // Reviews (Holochain v1 rentals zome)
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
  // Identity (Holochain v1 agent_linking zome & Flowsta Vault)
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

  async resolvePhotoUrl(storageUrl: string): Promise<string | null> {
    return resolveLocalPhotoUrl(storageUrl);
  }

  // ---------------------------------------------------------------------------
  // Client-local preferences & named saved trip lists
  // TODO: move to Rust zome with #[serde(default)] / private source-chain entries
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

  // ---------------------------------------------------------------------------
  // v2 P2P messaging & host date blocking (browser-local until Rust v2 zomes)
  // ---------------------------------------------------------------------------

  getSimulatedLatencyMs(): number {
    return this.simulatedLatencyMs;
  }

  setSimulatedLatencyMs(ms: number): void {
    this.simulatedLatencyMs = Math.max(0, ms);
  }

  async getBookingMessages(bookingRequestHash: ActionHash): Promise<BookingMessage[]> {
    // TODO: move to Rust zome (encrypted P2P messaging)
    return [...(this.meta.messages[bookingRequestHash] ?? [])].sort(
      (a, b) => a.sent_at - b.sent_at,
    );
  }

  async sendBookingMessage(
    bookingRequestHash: ActionHash,
    body: string,
  ): Promise<BookingMessage> {
    // TODO: move to Rust zome (encrypted P2P messaging)
    const trimmed = body.trim();
    if (!trimmed) {
      throw new Error('Message cannot be empty');
    }
    const msg: BookingMessage = {
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      booking_request_hash: bookingRequestHash,
      sender: this.myAgent,
      sender_label: 'You',
      body: trimmed,
      sent_at: nowUs(),
    };
    const existing = this.meta.messages[bookingRequestHash] ?? [];
    this.meta.messages[bookingRequestHash] = [...existing, msg];
    this.saveMeta();
    return msg;
  }

  async getBookingBusyRangesForListing(listingHash: ActionHash): Promise<BusyRange[]> {
    return this.api.getBusyRangesForListing(decodeHashFromBase64(listingHash));
  }

  async getHostBlockedRanges(listingHash: ActionHash): Promise<BusyRange[]> {
    // TODO: move to Rust zome (host availability block entry)
    return [...(this.meta.hostBlockedRanges[listingHash] ?? [])];
  }

  async blockHostDateRange(listingHash: ActionHash, range: BusyRange): Promise<BusyRange[]> {
    // TODO: move to Rust zome (host availability block entry)
    const current = this.meta.hostBlockedRanges[listingHash] ?? [];
    const next = mergeBusyRanges([...current, range]);
    this.meta.hostBlockedRanges[listingHash] = next;
    this.saveMeta();
    return [...next];
  }

  async unblockHostDateRange(listingHash: ActionHash, range: BusyRange): Promise<BusyRange[]> {
    // TODO: move to Rust zome (host availability block entry)
    const current = this.meta.hostBlockedRanges[listingHash] ?? [];
    const next = subtractBusyRange(current, range);
    this.meta.hostBlockedRanges[listingHash] = next;
    this.saveMeta();
    return [...next];
  }

  resetDemoState(): void {
    this.meta = defaultLocalMeta();
    this.saveMeta();
  }
}
