import {
  euclideanKm,
  geohashCellsForRadius,
  h3CellsForRadius,
  haversineKm,
} from '../lib/geo';
import { hasBusyConflict, mergeBusyRanges, subtractBusyRange } from '../lib/dates';
import { CURRENCY_OPTIONS, type CurrencyCode } from '../lib/currency';
import { mockNonEscrowLifecycle } from './mockLifecycle';
import { MockMessaging, type MockParties } from './mockMessaging';
import type {
  ConversationContext,
  ConversationPage,
  ConversationSummary,
  ConversationTarget,
  MessageCursor,
  MessageKind,
  PrivateMessageView,
  PrivateMessagingAdapter,
  SyncOutcome,
} from './privateMessaging';
import { DistributedMediaStorage } from '../features/media/shared/distributedMediaStorage';
import type { PublishProgress } from '../features/media/shared/distributedMediaStorage';
import { preferNetworkReferences, sharedMediaCapabilities } from '../features/media/shared/adapterGlue';
import { MemoryMediaNetwork } from '../features/media/shared/memoryMediaNetwork';
import { MemoryVariantCache } from '../features/media/shared/variantCache';
import type { MediaAvailability } from '../features/media/shared/mediaTransport';
import {
  getMediaStorage,
  resolvePhotoUrl as resolveLocalPhotoUrl,
  storePhoto as storeLocalPhoto,
} from '../lib/photo-storage';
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
  ListingExtras,
  ListingMatch,
  ListingPhoto,
  ListingReviews,
  ListingStatus,
  ListingView,
  RatingOverview,
  Review,
  ReviewView,
  SavedTripList,
  SearchFilters,
  SearchMethod,
  SearchOutput,
  StoredPhotoResult,
} from './HoloHomesAdapter';
import {
  buildInitialSeedState,
  MY_AGENT_PUBKEY,
  SEED_CONVERSATION_MESSAGES,
  SEED_STORAGE_VERSION,
  type MockPrivateProperty,
  type PersistedMockState,
} from './seedData';
import { computeMockAddressChanges, mockGuestInfo, mockHostStatus, parseMockDeliveryHash } from './mockArrival';
import { isWithinPublicArea, publicAreaOfCell, publicLocationEncoding } from '../lib/publicArea';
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

const STORAGE_KEY = 'holohomes:dht-mock:v3';

function randomHash(prefix: 'uhCkk' | 'uhCAk'): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = prefix;
  for (let i = 0; i < 42; i++) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

function nowUs(): number {
  return Date.now() * 1000;
}

function makeRecord<T>(hash: ActionHash, author: AgentPubKey, entry: T): HcRecord<T> {
  return {
    signed_action: {
      hashed: {
        hash,
        content: {
          author,
          timestamp: nowUs(),
        },
      },
    },
    entry: {
      Present: entry,
    },
  };
}

export const mockMediaNetwork = new MemoryMediaNetwork();

export class MockHolochainAdapter implements HoloHomesAdapter, PrivateLocationAdapter, PrivateMessagingAdapter {
  private _myAgent: AgentPubKey = MY_AGENT_PUBKEY;
  private state: PersistedMockState;
  private latencyMs = 0;
  private readonly persistToStorage: boolean;

  constructor(options?: { persist?: boolean; initialState?: PersistedMockState; myAgent?: AgentPubKey }) {
    this.persistToStorage = options?.persist ?? typeof window !== 'undefined';
    this.state = options?.initialState ?? this.loadState();
    if (options?.myAgent) this._myAgent = options.myAgent;
    this.messaging = new MockMessaging(() => this.myAgent, (context) => this.conversationParties(context));
    for (const m of SEED_CONVERSATION_MESSAGES) {
      const parties = this.conversationParties({ type: 'Booking', request_hash: m.request_hash });
      if (!parties) continue;
      const [from, to] = m.from === 'guest' ? [parties.guest, parties.host] : [parties.host, parties.guest];
      this.messaging.seed({ type: 'Booking', request_hash: m.request_hash }, from, to, m.body, m.kind, nowUs() - m.ago_us, true);
    }
  }

  get myAgent(): AgentPubKey {
    return this._myAgent;
  }

  /** Mock-only helper: switch the active simulated agent identity in browser previews & tests. */
  switchMockAgent(agent: AgentPubKey): void {
    this._myAgent = agent;
  }

  private mockNextUpdateListingError: string | null = null;

  /** Mock-only helper: simulate the host conductor being offline when a guest asks for arrival info. */
  setMockHostOffline(offline: boolean): void {
    this.state.mockHostOffline = offline;
    this.saveState();
  }

  /** Mock-only helper: cause the next `updateListing` call to fail once before mutating state. */
  setMockNextUpdateListingError(message: string | null): void {
    this.mockNextUpdateListingError = message;
  }

  /** Mock-only helper: mutate persisted mock state for deterministic scenario fixtures. */
  applyMockStateMutator(mutator: (state: PersistedMockState) => void): void {
    mutator(this.state);
    this.saveState();
  }

  /** Private conversations: held in memory only, never in the mock's localStorage state. */
  private readonly messaging: MockMessaging;

  private loadState(): PersistedMockState {
    if (this.persistToStorage && typeof window !== 'undefined' && window.localStorage) {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as PersistedMockState;
          if (parsed && parsed.version === SEED_STORAGE_VERSION && Array.isArray(parsed.listings)) {
            return parsed;
          }
        }
      } catch {
        // Ignore corrupted localStorage and fall back to fresh seed
      }
    }
    const seeded = buildInitialSeedState();
    this.saveState(seeded);
    return seeded;
  }

  private saveState(next: PersistedMockState = this.state): void {
    this.state = next;
    if (this.persistToStorage && typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Storage quota exceeded — keep in-memory state working
      }
    }
  }

  private async maybeDelay(): Promise<void> {
    if (this.latencyMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.latencyMs));
    }
  }

  getSimulatedLatencyMs(): number {
    return this.latencyMs;
  }

  setSimulatedLatencyMs(ms: number): void {
    this.latencyMs = Math.max(0, ms);
  }

  resetDemoState(): void {
    const fresh = buildInitialSeedState();
    this.saveState(fresh);
  }

  private computeBookingBusyRanges(listingHash: ActionHash): BusyRange[] {
    return this.state.bookings
      .filter(
        (b) => b.request.listing_hash === listingHash && b.response?.decision === 'Accepted',
      )
      .map((b) => ({
        check_in: b.request.check_in,
        check_out: b.request.check_out,
      }))
      .sort((a, b) => a.check_in - b.check_in);
  }

  private computeBusyRanges(listingHash: ActionHash): BusyRange[] {
    const booked = this.computeBookingBusyRanges(listingHash);
    const hostBlocked = this.state.hostBlockedRanges?.[listingHash] ?? [];
    return mergeBusyRanges([...booked, ...hostBlocked]);
  }

  private computeRating(listingHash: ActionHash): RatingOverview {
    const list = this.state.reviews[listingHash] ?? [];
    if (list.length === 0) {
      return { review_count: 0, average_rating: null };
    }
    const sum = list.reduce((acc, item) => acc + item.review.rating, 0);
    return {
      review_count: list.length,
      average_rating: Math.round((sum / list.length) * 100) / 100,
    };
  }

  async encodeLocation(location: GeoPoint, resolution?: PublicAreaResolution): Promise<PublicLocationEncoding> {
    return publicLocationEncoding(location, resolution);
  }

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
    await this.maybeDelay();
    // As the zome: publish the public area only; the exact point goes to the host's private store.
    const area = publicLocationEncoding(input.location, input.public_area_resolution);
    const hash = randomHash('uhCkk');
    this.privateProperties()[hash] = {
      host: this.myAgent,
      public_cell: area.h3_cell,
      exact_location: { lat: input.location.lat, lng: input.location.lng },
      details: { ...EMPTY_PRIVATE_DETAILS, ...input.private_details },
      version: 1,
      updated_at: Date.now() * 1000,
      access: input.access_details
        ? {
            access_instructions: input.access_details.access_instructions,
            release_hours_before_check_in: input.access_details.release_hours_before_check_in ?? 48,
            updated_at: Date.now() * 1000,
          }
        : null,
    };
    const listing: Listing = {
      title: input.title.trim(),
      description: input.description.trim(),
      location: area.public_centre,
      geohash: area.geohash,
      h3_cell: area.h3_cell,
      public_area_resolution: area.public_area_resolution,
      max_guests: Math.max(1, Math.round(input.max_guests)),
      status: 'Active',
      extras: input.extras,
    };
    const record = makeRecord(hash, this.myAgent, listing);
    this.state.listings.unshift({
      listing_hash: hash,
      record,
      listing,
    });
    this.state.photos[hash] = [];
    this.state.reviews[hash] = [];
    this.saveState();
    return record;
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
    await this.maybeDelay();
    if (this.mockNextUpdateListingError) {
      const msg = this.mockNextUpdateListingError;
      this.mockNextUpdateListingError = null;
      throw new Error(msg);
    }
    const idx = this.state.listings.findIndex(
      (item) => item.listing_hash === input.original_listing_hash,
    );
    if (idx === -1) {
      throw new Error('Listing not found on DHT');
    }
    const existing = this.state.listings[idx];
    const updatedListing: Listing = {
      ...existing.listing,
      title: input.title.trim(),
      description: input.description.trim(),
      max_guests: Math.max(1, Math.round(input.max_guests)),
      status: input.status,
      extras: input.extras ?? existing.listing.extras,
    };
    const newActionHash = randomHash('uhCkk');
    const record = makeRecord(newActionHash, existing.record.signed_action.hashed.content.author, updatedListing);
    this.state.listings[idx] = {
      listing_hash: existing.listing_hash,
      record,
      listing: updatedListing,
    };
    this.saveState();
    return record;
  }

  async getListing(listingHash: ActionHash): Promise<HcRecord<Listing> | null> {
    await this.maybeDelay();
    const found = this.state.listings.find((l) => l.listing_hash === listingHash);
    return found ? found.record : null;
  }

  async getMyListings(): Promise<ListingView[]> {
    await this.maybeDelay();
    return this.state.listings
      .filter((l) => l.record.signed_action.hashed.content.author === this.myAgent)
      .map((l) => ({ ...l }));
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
    await this.maybeDelay();
    const existing = this.state.photos[input.listing_hash] ?? [];
    const photo: ListingPhoto = { ...input };
    const nextPhotos = input.is_cover
      ? [...existing.map((p) => ({ ...p, is_cover: false })), photo]
      : [...existing, photo];
    nextPhotos.sort((a, b) => Number(b.is_cover) - Number(a.is_cover) || a.sort_order - b.sort_order);
    this.state.photos[input.listing_hash] = nextPhotos;
    this.saveState();
    return makeRecord(randomHash('uhCkk'), this.myAgent, photo);
  }

  async replaceListingPhotos(
    listingHash: ActionHash,
    photos: Omit<ListingPhoto, 'listing_hash'>[],
  ): Promise<ListingPhoto[]> {
    await this.maybeDelay();
    const hasExplicitCover = photos.some((p) => p.is_cover);
    const firstCoverIdx = hasExplicitCover ? photos.findIndex((p) => p.is_cover) : 0;
    const cleaned: ListingPhoto[] = photos.map((p, idx) => ({
      ...p,
      listing_hash: listingHash,
      sort_order: idx,
      is_cover: photos.length > 0 && idx === firstCoverIdx,
    }));
    this.state.photos[listingHash] = cleaned;
    this.saveState();
    return [...cleaned];
  }

  async getListingPhotos(listingHash: ActionHash): Promise<ListingPhoto[]> {
    await this.maybeDelay();
    const photos = this.state.photos[listingHash] ?? [];
    return preferNetworkReferences([...photos]).sort((a, b) => Number(b.is_cover) - Number(a.is_cover) || a.sort_order - b.sort_order);
  }

  async searchListings(
    input: { center: GeoPoint; radius_km: number; method: SearchMethod } & SearchFilters,
  ): Promise<SearchOutput> {
    await this.maybeDelay();

    const includeGeo = input.method === 'Geohash' || input.method === 'Both';
    const includeH3 = input.method === 'H3' || input.method === 'Both';

    const geoIndex = includeGeo ? geohashCellsForRadius(input.center, input.radius_km) : null;
    const h3Index = includeH3 ? h3CellsForRadius(input.center, input.radius_km) : null;

    const matches: ListingMatch[] = [];

    for (const view of this.state.listings) {
      if (view.listing.status !== 'Active') continue;

      const distHav = haversineKm(input.center, view.listing.location);
      if (distHav > input.radius_km) continue;

      if (input.min_guests != null && view.listing.max_guests < input.min_guests) continue;
      if (input.max_guests != null && view.listing.max_guests > input.max_guests) continue;

      const busy_ranges = this.computeBusyRanges(view.listing_hash);

      if (
        input.available_check_in != null &&
        input.available_check_out != null &&
        input.available_check_out > input.available_check_in
      ) {
        if (hasBusyConflict(input.available_check_in, input.available_check_out, busy_ranges)) {
          continue;
        }
      }

      matches.push({
        ...view,
        haversine_km: Math.round(distHav * 10) / 10,
        public_area_radius_km: publicAreaOfCell(view.listing.h3_cell)?.radiusKm,
        euclidean_km: Math.round(euclideanKm(input.center, view.listing.location) * 10) / 10,
        rating: this.computeRating(view.listing_hash),
        busy_ranges,
      });
    }

    matches.sort((a, b) => a.haversine_km - b.haversine_km);
    const limitedMatches =
      input.limit != null && input.limit > 0 ? matches.slice(0, input.limit) : matches;

    return {
      matches: limitedMatches,
      geohash_precision: geoIndex ? geoIndex.precision : null,
      geohash_cells: geoIndex ? geoIndex.cells : [],
      h3_resolution: h3Index ? h3Index.resolution : null,
      h3_cells: h3Index ? h3Index.cells : [],
      coverage_complete:
        (geoIndex ? geoIndex.coverageComplete : true) && (h3Index ? h3Index.coverageComplete : true),
    };
  }

  async getBusyRangesForListing(listingHash: ActionHash): Promise<BusyRange[]> {
    await this.maybeDelay();
    return this.computeBusyRanges(listingHash);
  }

  async requestBooking(input: BookingRequest): Promise<HcRecord<BookingRequest>> {
    await this.maybeDelay();
    const listingView = this.state.listings.find((l) => l.listing_hash === input.listing_hash);
    if (!listingView) {
      throw new Error('Listing not found');
    }
    if (listingView.listing.status !== 'Active') {
      throw new Error('This listing is not accepting bookings');
    }
    if (input.check_out <= input.check_in) {
      throw new Error('Check-out must be after check-in');
    }
    if (input.guests < 1 || input.guests > listingView.listing.max_guests) {
      throw new Error(`Guests must be between 1 and ${listingView.listing.max_guests}`);
    }
    const busy = this.computeBusyRanges(input.listing_hash);
    if (hasBusyConflict(input.check_in, input.check_out, busy)) {
      throw new Error('Selected dates overlap an already accepted booking');
    }

    const requestHash = randomHash('uhCkk');
    const record = makeRecord(requestHash, this.myAgent, { ...input });
    const bookingView: BookingView = {
      request_hash: requestHash,
      request_record: record,
      request: { ...input },
      response_hash: null,
      response: null,
    };
    // As the zome: the public request carries no free text; the note goes into the private
    // booking conversation.
    bookingView.request = { ...input, message: '' };
    bookingView.request_record = makeRecord(requestHash, this.myAgent, { ...input, message: '' });
    this.state.bookings.unshift(bookingView);
    this.messaging.sendNote(requestHash, 'BookingRequestNote', input.message);
    this.saveState();
    return record;
  }

  async withdrawBookingRequest(requestHash: ActionHash): Promise<void> {
    await this.maybeDelay();
    const idx = this.state.bookings.findIndex((b) => b.request_hash === requestHash);
    if (idx === -1) {
      throw new Error('Booking request not found');
    }
    const booking = this.state.bookings[idx];
    if (booking.request_record.signed_action.hashed.content.author !== this.myAgent) {
      throw new Error('Only the guest who created this request can withdraw it');
    }
    if (booking.response !== null) {
      throw new Error('Only pending booking requests can be withdrawn');
    }
    this.state.bookings.splice(idx, 1);
    this.saveState();
  }

  async cancelBooking(
    bookingRequestHash: ActionHash,
    reason?: string,
  ): Promise<HcRecord<BookingResponse>> {
    await this.maybeDelay();
    const booking = this.state.bookings.find((b) => b.request_hash === bookingRequestHash);
    if (!booking) {
      throw new Error('Booking request not found');
    }
    if (!booking.response || booking.response.decision !== 'Accepted') {
      throw new Error('Only accepted bookings can be cancelled');
    }
    if (nowUs() >= booking.request.check_out) {
      throw new Error('Cannot cancel a booking after check-out has already passed');
    }
    const listingView = this.state.listings.find((l) => l.listing_hash === booking.request.listing_hash);
    const isGuest = booking.request_record.signed_action.hashed.content.author === this.myAgent;
    const isHost = listingView?.record.signed_action.hashed.content.author === this.myAgent;
    if (!isGuest && !isHost) {
      throw new Error('Only the booking guest or listing host can cancel an accepted booking');
    }

    const responseHash = randomHash('uhCkk');
    const response: BookingResponse = {
      request_hash: bookingRequestHash,
      decision: 'Cancelled',
      note: '',
    };
    const record = makeRecord(responseHash, this.myAgent, response);
    booking.response_hash = responseHash;
    booking.response = response;
    this.messaging.sendNote(bookingRequestHash, 'CancellationReason', reason ?? '');
    this.saveState();
    return record;
  }

  async respondToBooking(input: {
    request_hash: ActionHash;
    decision: BookingDecision;
    note: string;
  }): Promise<HcRecord<BookingResponse>> {
    await this.maybeDelay();
    const booking = this.state.bookings.find((b) => b.request_hash === input.request_hash);
    if (!booking) {
      throw new Error('Booking request not found');
    }
    if (booking.response) {
      throw new Error('Booking request has already been decided');
    }
    if (input.decision === 'Accepted') {
      const busy = this.computeBusyRanges(booking.request.listing_hash);
      if (hasBusyConflict(booking.request.check_in, booking.request.check_out, busy)) {
        throw new Error(
          'Cannot accept: these dates overlap an already accepted stay on your source chain.',
        );
      }
    }

    const responseHash = randomHash('uhCkk');
    const response: BookingResponse = {
      request_hash: input.request_hash,
      decision: input.decision,
      note: '',
    };
    const record = makeRecord(responseHash, this.myAgent, response);
    booking.response_hash = responseHash;
    booking.response = response;
    this.messaging.sendNote(
      input.request_hash,
      input.decision === 'Accepted' ? 'AcceptanceNote' : 'DeclineNote',
      input.note,
    );
    this.saveState();
    return record;
  }

  /** A copy of the stored booking with the lifecycle the coordinator would derive for me now. */
  // ---------------------------------------------------------------------------
  // Private property details and arrival information (mirrors arrival.rs)
  // ---------------------------------------------------------------------------

  private privateProperties(): Record<ActionHash, MockPrivateProperty> {
    return (this.state.privateProperties ??= {});
  }

  private myProperty(listingHash: ActionHash): MockPrivateProperty | null {
    const listing = this.state.listings.find((l) => l.listing_hash === listingHash);
    if (!listing || listing.record.signed_action.hashed.content.author !== this.myAgent) {
      throw new Error("Only the listing's host can do this.");
    }
    return this.privateProperties()[listingHash] ?? null;
  }

  private hostPrivate(listingHash: ActionHash, p: MockPrivateProperty): HostPrivateDetails {
    return {
      ...p.details,
      listing_hash: listingHash,
      details_action: `mock-private:${p.version}:${listingHash}`,
      updated_at: p.updated_at,
      exact_location: p.exact_location,
      public_cell: p.public_cell,
    };
  }

  async getMyPrivatePropertyDetails(listingHash: ActionHash): Promise<HostPrivateDetails | null> {
    const p = this.myProperty(listingHash);
    return p ? this.hostPrivate(listingHash, p) : null;
  }

  async setPrivatePropertyDetails(input: SetPrivateDetailsInput): Promise<HostPrivateDetails> {
    const p = this.myProperty(input.listing_hash);
    const listing = this.state.listings.find((l) => l.listing_hash === input.listing_hash)!;
    const exact = input.exact_location ?? p?.exact_location;
    if (!exact) throw new Error('Give the exact location of the property.');
    if (!isWithinPublicArea(exact, listing.listing.h3_cell)) {
      throw new Error(
        "That location is outside this listing's public area. A move to another area needs a new listing.",
      );
    }
    const nextVersion = (p?.version ?? 0) + 1;
    const diff = p
      ? computeMockAddressChanges(
          { exact_location: p.exact_location, details: p.details },
          { exact_location: exact, details: input.details },
        )
      : { changes: [], material: false };
    const nextMaterialVersion = !p
      ? 1
      : diff.material
        ? nextVersion
        : (p.materialVersion ?? 1);
    const next: MockPrivateProperty = {
      host: this.myAgent,
      public_cell: listing.listing.h3_cell,
      exact_location: exact,
      details: { ...input.details },
      version: nextVersion,
      materialVersion: nextMaterialVersion,
      changes: diff.changes,
      updated_at: Date.now() * 1000,
      access: p?.access ?? null,
    };
    this.privateProperties()[input.listing_hash] = next;
    this.saveState();
    return this.hostPrivate(input.listing_hash, next);
  }

  async getMyAccessDetails(listingHash: ActionHash): Promise<HostAccessDetails | null> {
    const p = this.myProperty(listingHash);
    return p?.access ? { listing_hash: listingHash, details_action: `mock-access:${listingHash}`, ...p.access } : null;
  }

  async setAccessDetails(input: SetAccessDetailsInput): Promise<HostAccessDetails> {
    const p = this.myProperty(input.listing_hash);
    if (!p) throw new Error('Add the property’s private address first.');
    p.access = {
      access_instructions: input.details.access_instructions,
      release_hours_before_check_in: input.details.release_hours_before_check_in ?? 48,
      updated_at: Date.now() * 1000,
    };
    this.saveState();
    return { listing_hash: input.listing_hash, details_action: `mock-access:${input.listing_hash}`, ...p.access };
  }

  private bookingFor(requestHash: ActionHash): BookingView {
    const booking = this.state.bookings.find((b) => b.request_hash === requestHash);
    if (!booking) throw new Error('Booking not found.');
    return this.withLifecycle(booking);
  }

  async getArrivalSharingStatus(requestHash: ActionHash): Promise<HostSharingStatus> {
    const view = this.bookingFor(requestHash);
    const p = this.myProperty(view.request.listing_hash);
    if (!p) throw new Error('This listing has no private details yet.');
    const ack = this.state.arrivalAcknowledgements?.[requestHash] ?? 1;
    return mockHostStatus(view, p, view.request_record.signed_action.hashed.content.author, ack, Date.now() * 1000);
  }

  deliverArrivalInfo(requestHash: ActionHash): Promise<HostSharingStatus> {
    // The mock computes deliveries on read; there is nothing to publish.
    return this.getArrivalSharingStatus(requestHash);
  }

  async deliverDueArrivalInfo(): Promise<HostSharingStatus[]> {
    // Like the zome, report only bookings where this pass delivered or withdrew something. The
    // mock computes deliveries on read, so a pass never changes anything.
    return [];
  }

  async enableArrivalScheduler(): Promise<void> {}

  async getArrivalInfo(requestHash: ActionHash): Promise<GuestArrivalInfo> {
    const view = this.bookingFor(requestHash);
    if (view.request_record.signed_action.hashed.content.author !== this.myAgent) {
      throw new Error("Only the booking's guest can read its arrival information.");
    }
    const ack = this.state.arrivalAcknowledgements?.[requestHash] ?? 1;
    return mockGuestInfo(view, this.privateProperties()[view.request.listing_hash], ack, Date.now() * 1000);
  }

  async askHostForArrivalInfo(requestHash: ActionHash): Promise<AskHostResult> {
    if (this.state.mockHostOffline) {
      return {
        result: 'HostUnreachable',
        reason: 'The host conductor is currently offline; arrival details will arrive when they reconnect.',
      };
    }
    const info = await this.getArrivalInfo(requestHash);
    return { result: 'Answered', outcome: { eligibility: info.eligibility, delivered_now: [] } };
  }

  async acknowledgeArrivalInfo(deliveryHash: ActionHash): Promise<ActionHash> {
    const parsed = parseMockDeliveryHash(deliveryHash);
    if (!parsed) throw new Error('Unknown delivery.');
    await this.getArrivalInfo(parsed.requestHash); // guest only
    (this.state.arrivalAcknowledgements ??= {})[parsed.requestHash] = parsed.version;
    this.saveState();
    return `mock-ack:${deliveryHash}`;
  }

  private withLifecycle(booking: BookingView): BookingView {
    const listing = this.state.listings.find((l) => l.listing_hash === booking.request.listing_hash);
    const host = listing?.record.signed_action.hashed.content.author ?? null;
    const myReview = (this.state.reviews[booking.request.listing_hash] ?? []).find(
      (r) => r.review.booking_request_hash === booking.request_hash && r.reviewer === this.myAgent,
    );
    const override = this.state.mockLifecycleOverrides?.[booking.request_hash];
    const computed = mockNonEscrowLifecycle(booking, this.myAgent, host, !!myReview, nowUs());
    return {
      ...booking,
      lifecycle: override
        ? {
            ...override,
            viewer: computed.viewer,
          }
        : computed,
      payment: null,
      review_hash: myReview?.review_hash ?? null,
    };
  }

  async getBooking(bookingRequestHash: ActionHash): Promise<BookingView | null> {
    await this.maybeDelay();
    const booking = this.state.bookings.find((b) => b.request_hash === bookingRequestHash);
    return booking ? this.withLifecycle(booking) : null;
  }

  async getBookingRequestsForListing(listingHash: ActionHash): Promise<BookingView[]> {
    await this.maybeDelay();
    return this.state.bookings
      .filter((b) => b.request.listing_hash === listingHash)
      .map((b) => this.withLifecycle(b))
      .sort(
        (a, b) =>
          b.request_record.signed_action.hashed.content.timestamp -
          a.request_record.signed_action.hashed.content.timestamp,
      );
  }

  async getMyBookings(): Promise<BookingView[]> {
    await this.maybeDelay();
    return this.state.bookings
      .filter((b) => b.request_record.signed_action.hashed.content.author === this.myAgent)
      .map((b) => this.withLifecycle(b))
      .sort(
        (a, b) =>
          b.request_record.signed_action.hashed.content.timestamp -
          a.request_record.signed_action.hashed.content.timestamp,
      );
  }

  async createReview(input: {
    booking_request_hash: ActionHash;
    rating: number;
    text: string;
  }): Promise<HcRecord<Review>> {
    await this.maybeDelay();
    const booking = this.state.bookings.find(
      (b) => b.request_hash === input.booking_request_hash,
    );
    if (!booking) {
      throw new Error('Booking request not found');
    }
    const existingList = this.state.reviews[booking.request.listing_hash] ?? [];
    if (existingList.some((r) => r.review.booking_request_hash === input.booking_request_hash)) {
      throw new Error('You have already reviewed this booking');
    }
    // The same eligibility rules the coordinator enforces (non-escrow branch).
    const eligibility = this.withLifecycle(booking).lifecycle!.review;
    if (!eligibility.eligible || !booking.response_hash) {
      throw new Error(eligibility.reason ?? 'Only accepted bookings can be reviewed');
    }

    const myLinks = this.state.identityLinks[this.myAgent] ?? [];
    const activeLink = myLinks[0] ?? null;

    const review: Review = {
      booking_request_hash: input.booking_request_hash,
      booking_response_hash: booking.response_hash,
      rating: Math.max(1, Math.min(5, Math.round(input.rating))),
      text: input.text.trim(),
      identity_link_hash: activeLink ? activeLink.action_hash : null,
    };

    const reviewHash = randomHash('uhCkk');
    const createdAt = nowUs();
    const record = makeRecord(reviewHash, this.myAgent, review);

    const view: ReviewView = {
      review_hash: reviewHash,
      review,
      reviewer: this.myAgent,
      created_at: createdAt,
      flowsta_identity: activeLink ? activeLink.linked_agent : null,
    };

    this.state.reviews[booking.request.listing_hash] = [view, ...existingList];
    this.saveState();
    return record;
  }

  async getReviewsForListing(listingHash: ActionHash): Promise<ListingReviews> {
    await this.maybeDelay();
    const list = [...(this.state.reviews[listingHash] ?? [])].sort(
      (a, b) => b.created_at - a.created_at,
    );
    const review_count = list.length;
    const average_rating =
      review_count === 0
        ? null
        : Math.round((list.reduce((s, r) => s + r.review.rating, 0) / review_count) * 100) / 100;
    const verified_review_count = list.filter((r) => r.flowsta_identity !== null).length;

    return {
      reviews: list,
      summary: {
        review_count,
        average_rating,
        verified_review_count,
      },
    };
  }

  async createExternalLink(
    externalAgent: AgentPubKey,
    _externalSignature: Uint8Array,
  ): Promise<ActionHash> {
    await this.maybeDelay();
    const attestationHash = randomHash('uhCkk');
    const current = this.state.identityLinks[this.myAgent] ?? [];
    this.state.identityLinks[this.myAgent] = [
      { action_hash: attestationHash, linked_agent: externalAgent },
      ...current.filter((link) => link.linked_agent !== externalAgent),
    ];
    this.saveState();
    return attestationHash;
  }

  async getIdentityLinks(agent: AgentPubKey): Promise<IdentityLink[]> {
    await this.maybeDelay();
    return [...(this.state.identityLinks[agent] ?? [])];
  }

  async revokeLink(attestationHash: ActionHash): Promise<ActionHash> {
    await this.maybeDelay();
    const current = this.state.identityLinks[this.myAgent] ?? [];
    this.state.identityLinks[this.myAgent] = current.filter(
      (link) => link.action_hash !== attestationHash,
    );
    this.saveState();
    return randomHash('uhCkk');
  }

  async simulateFlowstaVaultLink(): Promise<ActionHash> {
    const simulatedVaultPubKey = randomHash('uhCAk');
    const fakeEd25519Sig = new Uint8Array(64);
    for (let i = 0; i < 64; i++) fakeEd25519Sig[i] = (i * 17 + 7) & 0xff;
    return this.createExternalLink(simulatedVaultPubKey, fakeEd25519Sig);
  }

  // ---------------------------------------------------------------------------
  // Private messaging (mirrors coordinator/src/message.rs; no encryption in the mock)
  // ---------------------------------------------------------------------------

  private conversationParties(context: ConversationContext): MockParties | null {
    const listingHost = (listingHash: ActionHash) =>
      this.state.listings.find((l) => l.listing_hash === listingHash)?.record.signed_action.hashed.content.author ?? null;
    if (context.type === 'Enquiry') {
      const host = listingHost(context.listing_hash);
      return host ? { host, guest: context.guest, listing_hash: context.listing_hash, check_out: null } : null;
    }
    const booking = this.state.bookings.find((b) => b.request_hash === context.request_hash);
    if (!booking) return null;
    const host = listingHost(booking.request.listing_hash);
    if (!host) return null;
    return {
      host,
      guest: booking.request_record.signed_action.hashed.content.author,
      listing_hash: booking.request.listing_hash,
      check_out: booking.request.check_out,
    };
  }

  async sendPrivateMessage(target: ConversationTarget, body: string, messageId: string): Promise<PrivateMessageView> {
    await this.maybeDelay();
    return this.messaging.send(target, body, messageId);
  }

  async getConversationMessages(
    target: ConversationTarget,
    opts: { before?: MessageCursor | null; after?: MessageCursor | null; limit?: number } = {},
  ): Promise<ConversationPage> {
    await this.maybeDelay();
    return this.messaging.page(target, opts);
  }

  async getPrivateConversations(opts: { includePreview?: boolean } = {}): Promise<ConversationSummary[]> {
    await this.maybeDelay();
    return this.messaging.conversations(opts.includePreview ?? false);
  }

  async syncPrivateMessages(): Promise<SyncOutcome> {
    await this.maybeDelay();
    return this.messaging.sync();
  }

  async markConversationRead(target: ConversationTarget, messages: ActionHash[], sendReadReceipt = false): Promise<number> {
    await this.maybeDelay();
    return this.messaging.markRead(target, messages, sendReadReceipt);
  }

  /** Test helper: a message from the other participant, as if it had arrived over the network. */
  receiveMockMessage(requestHash: ActionHash, body: string, kind: MessageKind = 'Text') {
    const parties = this.conversationParties({ type: 'Booking', request_hash: requestHash });
    if (!parties) throw new Error('Booking request not found');
    const from = parties.host === this.myAgent ? parties.guest : parties.host;
    this.messaging.seed({ type: 'Booking', request_hash: requestHash }, from, this.myAgent, body, kind, nowUs());
  }

  async getBookingBusyRangesForListing(listingHash: ActionHash): Promise<BusyRange[]> {
    await this.maybeDelay();
    return this.computeBookingBusyRanges(listingHash);
  }

  async getHostBlockedRanges(listingHash: ActionHash): Promise<BusyRange[]> {
    await this.maybeDelay();
    return [...(this.state.hostBlockedRanges?.[listingHash] ?? [])];
  }

  async blockHostDateRange(listingHash: ActionHash, range: BusyRange): Promise<BusyRange[]> {
    await this.maybeDelay();
    if (!this.state.hostBlockedRanges) {
      this.state.hostBlockedRanges = {};
    }
    const current = this.state.hostBlockedRanges[listingHash] ?? [];
    const next = mergeBusyRanges([...current, range]);
    this.state.hostBlockedRanges[listingHash] = next;
    this.saveState();
    return [...next];
  }

  async storePhoto(file: File): Promise<StoredPhotoResult> {
    await this.maybeDelay();
    return storeLocalPhoto(file);
  }

  async storeProcessedPhoto(
    processed: ProcessedPhotoResult,
    options?: { temporary?: boolean },
  ): Promise<StoredPhotoResult> {
    await this.maybeDelay();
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
    if (storageUrl.startsWith('hhmedia://')) return this.media().resolvePhotoUrl(storageUrl, variant, opts);
    const url = await this.resolvePhotoUrl(storageUrl, variant);
    return url ? { url, source: 'local' } : null;
  }

  async resolvePhotoUrl(
    storageUrl: string,
    variant: PhotoVariantName = 'card',
  ): Promise<string | null> {
    if (storageUrl.startsWith('hhmedia://')) return this.media().resolveVariantUrl(storageUrl, variant);
    return resolveLocalPhotoUrl(storageUrl, variant);
  }

  /**
   * Mock-only shared network (in-process). Every MockHolochainAdapter in this page shares it, which
   * models several participants; it proves UI behaviour, not real replication (see the live suite).
   */
  private sharedMedia?: DistributedMediaStorage;
  private media(): DistributedMediaStorage {
    this.sharedMedia ??= new DistributedMediaStorage({
      local: getMediaStorage(),
      cache: new MemoryVariantCache(64 * 1024 * 1024),
      transport: mockMediaNetwork.connect(),
    });
    return this.sharedMedia;
  }

  async publishPhoto(contentHash: string, onProgress?: (p: PublishProgress) => void) {
    const r = await this.media().publish(contentHash, onProgress);
    return { storageUrl: r.storageUrl, availability: r.availability };
  }

  async getPhotoAvailability(storageUrl: string): Promise<MediaAvailability> {
    return this.media().availability(storageUrl);
  }

  getMediaStorageCapabilities(): MediaStorageCapabilities {
    return sharedMediaCapabilities(true);
  }

  async getPreferredCurrency(): Promise<CurrencyCode> {
    const saved = this.state.preferredCurrency;
    if (saved && CURRENCY_OPTIONS.some((opt) => opt.code === saved)) {
      return saved;
    }
    return 'GBP';
  }

  async setPreferredCurrency(currency: CurrencyCode): Promise<void> {
    this.state.preferredCurrency = currency;
    this.saveState();
  }

  private ensureTripLists(): SavedTripList[] {
    if (!Array.isArray(this.state.savedTripLists)) {
      const legacy = this.state.savedListingHashes ?? [];
      this.state.savedTripLists = [
        {
          id: 'trip-default-wishlist',
          name: 'Saved Stays',
          listingHashes: [...legacy],
          createdAt: nowUs(),
        },
      ];
    }
    return this.state.savedTripLists;
  }

  private syncSavedUnionFromLists(): ActionHash[] {
    const lists = this.ensureTripLists();
    const union = Array.from(new Set(lists.flatMap((l) => l.listingHashes)));
    this.state.savedListingHashes = union;
    return union;
  }

  async getSavedListingHashes(): Promise<ActionHash[]> {
    const union = this.syncSavedUnionFromLists();
    return [...union];
  }

  async toggleSavedListingHash(listingHash: ActionHash): Promise<ActionHash[]> {
    const lists = this.ensureTripLists();
    const inAny = lists.some((l) => l.listingHashes.includes(listingHash));
    if (inAny) {
      for (const list of lists) {
        list.listingHashes = list.listingHashes.filter((h) => h !== listingHash);
      }
    } else {
      if (lists.length === 0) {
        lists.push({
          id: `trip-${Date.now()}`,
          name: 'Wishlist',
          listingHashes: [listingHash],
          createdAt: nowUs(),
        });
      } else {
        lists[0].listingHashes = [listingHash, ...lists[0].listingHashes];
      }
    }
    const union = this.syncSavedUnionFromLists();
    this.saveState();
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
    this.state.savedTripLists = [created, ...lists];
    this.syncSavedUnionFromLists();
    this.saveState();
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
    this.state.savedTripLists = lists.map((list) =>
      list.id === listId
        ? {
            ...list,
            name: trimmed,
            datesNote: datesNote !== undefined ? (datesNote.trim() || undefined) : list.datesNote,
          }
        : list,
    );
    this.saveState();
    return this.getSavedTripLists();
  }

  async deleteSavedTripList(listId: string): Promise<SavedTripList[]> {
    const lists = this.ensureTripLists();
    this.state.savedTripLists = lists.filter((list) => list.id !== listId);
    this.syncSavedUnionFromLists();
    this.saveState();
    return this.getSavedTripLists();
  }

  async toggleListingInTripList(
    listId: string,
    listingHash: ActionHash,
  ): Promise<SavedTripList[]> {
    const lists = this.ensureTripLists();
    this.state.savedTripLists = lists.map((list) => {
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
    this.saveState();
    return this.getSavedTripLists();
  }

  async unblockHostDateRange(listingHash: ActionHash, range: BusyRange): Promise<BusyRange[]> {
    await this.maybeDelay();
    if (!this.state.hostBlockedRanges) {
      this.state.hostBlockedRanges = {};
    }
    const current = this.state.hostBlockedRanges[listingHash] ?? [];
    const next = subtractBusyRange(current, range);
    this.state.hostBlockedRanges[listingHash] = next;
    this.saveState();
    return [...next];
  }
}
