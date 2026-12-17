/**
 * Public property areas and private arrival information: mirrors of the Rust types in
 * dnas/rentals/zomes/coordinator/rentals/src/arrival.rs and crates/geo_utils (see
 * docs/PRIVATE_ARRIVAL_INFORMATION.md).
 *
 * Two separate retrieval paths, never mixed:
 *  - public: `Listing` (location = the public area's centre, h3_cell = the public area cell)
 *    and `PublicArea` derived from it. Anyone can read these.
 *  - private: `HostPrivateDetails` (the host's own chain, host only) and `GuestArrivalInfo`
 *    (decrypted on the guest's own conductor, guest only). Components that show public listing
 *    data must not receive these types.
 *
 * Hiding a field in React is not privacy: the zome never publishes the exact location, and the
 * private calls refuse any caller who is not the host or the booking's guest.
 */
import type { ActionHash, AgentPubKey, GeoPoint } from './HoloHomesAdapter';

// ---------------------------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------------------------

/** The H3 resolutions a listing's public area may use: 7 (towns and cities, about 5 km²),
 * 6 (about 36 km², sparse areas) or 5 (about 250 km², remote homes). */
export type PublicAreaResolution = 5 | 6 | 7;
export const DEFAULT_PUBLIC_AREA_RESOLUTION: PublicAreaResolution = 7;

/** `encode_location`'s answer: the public area a point falls in. Nothing here is exact. */
export type PublicLocationEncoding = {
  geohash: string;
  h3_cell: string;
  public_area_resolution: PublicAreaResolution;
  public_centre: GeoPoint;
  radius_km: number;
};

// ---------------------------------------------------------------------------------------------
// Host-side private details (never leave the host's conductor except sealed to a guest)
// ---------------------------------------------------------------------------------------------

/** When a confirmed guest receives a piece of information. Serde's external tagging. */
export type ReleaseRule = 'OnConfirmation' | { HoursBeforeCheckIn: number };

export type PrivateDetailsInput = {
  street_address: string;
  property_number: string;
  unit: string;
  postcode: string;
  locality: string;
  country: string;
  arrival_instructions: string;
  parking_instructions: string;
  directions: string;
  address_release: ReleaseRule;
};

export type AccessDetailsInput = {
  /** Door or key-safe codes, smart-lock instructions: released separately from the address. */
  access_instructions: string;
  /** Defaults to 48 on the zome; at most 720. */
  release_hours_before_check_in?: number;
};

export const EMPTY_PRIVATE_DETAILS: PrivateDetailsInput = {
  street_address: '',
  property_number: '',
  unit: '',
  postcode: '',
  locality: '',
  country: '',
  arrival_instructions: '',
  parking_instructions: '',
  directions: '',
  address_release: 'OnConfirmation',
};

/** Timestamps are Holochain `Timestamp`s: microseconds since the Unix epoch. */
export type Micros = number;

export type HostPrivateDetails = PrivateDetailsInput & {
  listing_hash: ActionHash;
  details_action: ActionHash;
  updated_at: Micros;
  exact_location: GeoPoint;
  /** The public area cell; a corrected exact location must stay inside it. */
  public_cell: string;
};

export type HostAccessDetails = {
  listing_hash: ActionHash;
  details_action: ActionHash;
  updated_at: Micros;
  access_instructions: string;
  release_hours_before_check_in: number;
};

export type SetPrivateDetailsInput = {
  listing_hash: ActionHash;
  /** A corrected point inside the listing's public area; omit to keep the current one. */
  exact_location?: GeoPoint | null;
  details: PrivateDetailsInput;
};

export type SetAccessDetailsInput = {
  listing_hash: ActionHash;
  details: AccessDetailsInput;
};

// ---------------------------------------------------------------------------------------------
// Eligibility and sharing status
// ---------------------------------------------------------------------------------------------

export type SharingEligibility =
  | 'Eligible'
  | 'PendingRequest'
  | 'AwaitingPayment'
  | 'Synchronising'
  | 'Declined'
  | 'Withdrawn'
  | 'Cancelled'
  | 'Expired'
  | 'Disputed'
  | 'StayEnded';

export type EligibilityView = {
  eligibility: SharingEligibility;
  /** A sentence to show as is. */
  reason: string;
  /** The canonical lifecycle status the decision was made from (lib/bookingLifecycle.ts). */
  lifecycle_status: string | null;
};

export type ArrivalInfoKind = 'Address' | 'Access';

export type DeliveryRecord = {
  delivery_hash: ActionHash;
  kind: ArrivalInfoKind;
  version: number;
  delivered_at: Micros;
  acknowledged: boolean;
};

export type HostItemStatus =
  | { state: 'NotProvided' }
  | { state: 'NotEligible'; reason: string }
  | { state: 'Scheduled'; release_at: Micros }
  | { state: 'Delivered'; latest: DeliveryRecord }
  | { state: 'AwaitingGuestAcknowledgement'; latest: DeliveryRecord };

export type HostSharingStatus = {
  request_hash: ActionHash;
  listing_hash: ActionHash;
  guest: AgentPubKey;
  eligibility: EligibilityView;
  address: HostItemStatus;
  access: HostItemStatus;
  delivered_now: DeliveryRecord[];
  withdrawn_now: number;
};

// ---------------------------------------------------------------------------------------------
// Guest-side
// ---------------------------------------------------------------------------------------------

export type GuestAddressInfo = Omit<PrivateDetailsInput, 'address_release'> & {
  exact_location: GeoPoint;
};

export type GuestAccessInfo = { access_instructions: string };

export type GuestItemState<T> =
  | { state: 'NotEligible'; reason: string }
  /** Eligible, not delivered yet (scheduled, or the host is offline). */
  | { state: 'Pending'; reason: string }
  | {
      state: 'Delivered';
      info: T;
      version: number;
      delivered_at: Micros;
      delivery_hash: ActionHash;
      changes: string[];
      needs_acknowledgement: boolean;
    }
  /** Cancelled, expired or declined. A copy already opened on a device cannot be recalled. */
  | { state: 'NoLongerAvailable'; reason: string; was_delivered: boolean }
  /** A delivery exists but cannot be opened with this agent's key. */
  | { state: 'Unavailable'; reason: string };

export type GuestArrivalInfo = {
  request_hash: ActionHash;
  eligibility: EligibilityView;
  address: GuestItemState<GuestAddressInfo>;
  access: GuestItemState<GuestAccessInfo>;
};

export type AskHostResult =
  | { result: 'Answered'; outcome: { eligibility: EligibilityView; delivered_now: ArrivalInfoKind[] } }
  | { result: 'HostUnreachable'; reason: string };

/**
 * The private-location half of the adapter. Optional on `HoloHomesAdapter` so older adapters
 * still type-check; both shipped adapters implement it.
 */
export interface PrivateLocationAdapter {
  getMyPrivatePropertyDetails(listingHash: ActionHash): Promise<HostPrivateDetails | null>;
  setPrivatePropertyDetails(input: SetPrivateDetailsInput): Promise<HostPrivateDetails>;
  getMyAccessDetails(listingHash: ActionHash): Promise<HostAccessDetails | null>;
  setAccessDetails(input: SetAccessDetailsInput): Promise<HostAccessDetails>;
  /** Host: where sharing stands for one booking; changes nothing. */
  getArrivalSharingStatus(requestHash: ActionHash): Promise<HostSharingStatus>;
  /** Host: deliver what is due for one booking (and withdraw deliveries of closed bookings). */
  deliverArrivalInfo(requestHash: ActionHash): Promise<HostSharingStatus>;
  /** Host: the same for every booking of every listing; run when the app opens. */
  deliverDueArrivalInfo(): Promise<HostSharingStatus[]>;
  /** Host: let the conductor deliver on its own every 15 minutes while it runs. */
  enableArrivalScheduler(): Promise<void>;
  /** Guest: read (and decrypt, on the guest's own conductor) what was delivered. */
  getArrivalInfo(requestHash: ActionHash): Promise<GuestArrivalInfo>;
  /** Guest: ask the host's conductor to deliver now; never returns private data itself. */
  askHostForArrivalInfo(requestHash: ActionHash): Promise<AskHostResult>;
  /** Guest: acknowledge a corrected address. */
  acknowledgeArrivalInfo(deliveryHash: ActionHash): Promise<ActionHash>;
}
