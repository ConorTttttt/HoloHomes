/**
 * The browser mock's version of the rentals zome's arrival rules (coordinator/src/arrival.rs),
 * for `npm run dev` and the mock e2e suite. Same eligibility table, same release schedule; no
 * encryption or DHT (the mock is one process). Real privacy comes only from the zome.
 */
import { haversineKm } from '../lib/geo';
import type { ActionHash, AgentPubKey, BookingView, GeoPoint } from './HoloHomesAdapter';
import type { MockPrivateProperty } from './seedData';
import type {
  EligibilityView,
  GuestArrivalInfo,
  GuestItemState,
  HostItemStatus,
  HostSharingStatus,
  PrivateDetailsInput,
  ReleaseRule,
  SharingEligibility,
} from './privateLocation';

const HOUR_US = 3_600_000_000;
/** As DELIVERY_GRACE_AFTER_CHECK_OUT in the zome. */
const GRACE_AFTER_CHECK_OUT_US = 24 * HOUR_US;

export function mockEligibility(view: BookingView, nowUs: number): EligibilityView {
  const status = view.lifecycle?.status ?? (view.response?.decision === 'Accepted' ? 'AcceptedNoEscrow' : 'Requested');
  const e = (eligibility: SharingEligibility, reason: string): EligibilityView => ({
    eligibility,
    reason,
    lifecycle_status: status,
  });
  switch (status) {
    case 'Confirmed':
    case 'CheckedIn':
    case 'AcceptedNoEscrow':
      return nowUs > view.request.check_out + GRACE_AFTER_CHECK_OUT_US
        ? e('StayEnded', 'The stay has ended.')
        : e('Eligible', 'The booking is confirmed.');
    case 'Requested':
      return e('PendingRequest', 'The host has not accepted this request yet.');
    case 'AwaitingPayment':
      return e('AwaitingPayment', 'Shared once the payment is locked in escrow.');
    case 'Synchronising':
      return e('Synchronising', 'Waiting for the booking’s payment records to arrive.');
    case 'Declined':
      return e('Declined', 'The host declined this request.');
    case 'Withdrawn':
      return e('Withdrawn', 'The request was withdrawn.');
    case 'Cancelled':
    case 'CancellationPending':
      return e('Cancelled', 'The booking was cancelled.');
    case 'Expired':
      return e('Expired', 'The booking expired before it was paid.');
    case 'Disputed':
      return e('Disputed', 'Nothing new is shared while a dispute is open.');
    default:
      return e('StayEnded', 'The stay has ended.');
  }
}

const CLOSED: SharingEligibility[] = ['Declined', 'Withdrawn', 'Cancelled', 'Expired'];

function releaseAt(rule: ReleaseRule, checkInUs: number): number {
  return rule === 'OnConfirmation' ? 0 : checkInUs - rule.HoursBeforeCheckIn * HOUR_US;
}

export const mockDeliveryHash = (requestHash: ActionHash, kind: 'Address' | 'Access', version: number) =>
  `mock-arrival:${kind}:${version}:${requestHash}`;

export function parseMockDeliveryHash(hash: ActionHash): { requestHash: ActionHash; version: number } | null {
  const m = /^mock-arrival:(Address|Access):(\d+):(.+)$/.exec(hash);
  return m ? { requestHash: m[3], version: Number(m[2]) } : null;
}

type Item = { due: boolean; releaseAt: number; version: number; at: number };

function items(view: BookingView, prop: MockPrivateProperty, nowUs: number) {
  const addressAt = releaseAt(prop.details.address_release, view.request.check_in);
  const address: Item = { due: nowUs >= addressAt, releaseAt: addressAt, version: prop.version, at: prop.updated_at };
  const access: Item | null = prop.access
    ? (() => {
        const at = view.request.check_in - prop.access.release_hours_before_check_in * HOUR_US;
        return { due: nowUs >= at, releaseAt: at, version: 1, at: prop.access.updated_at };
      })()
    : null;
  return { address, access };
}

/** Mirrors `arrival.rs::MATERIAL_MOVE_METRES`. */
const MATERIAL_MOVE_METRES = 30;

function normField(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Computes human-readable changes and materiality between two private-property snapshots,
 * mirroring `arrival.rs::address_changes` for the browser mock.
 */
export function computeMockAddressChanges(
  before: { exact_location: GeoPoint; details: PrivateDetailsInput },
  after: { exact_location: GeoPoint; details: PrivateDetailsInput },
): { changes: string[]; material: boolean } {
  const changes: string[] = [];
  let material = false;

  const movedMetres = haversineKm(before.exact_location, after.exact_location) * 1000;
  if (movedMetres > MATERIAL_MOVE_METRES) {
    changes.push(`Exact pin moved by about ${Math.round(movedMetres)} m`);
    material = true;
  } else if (movedMetres > 1) {
    changes.push('Exact pin adjusted slightly');
  }

  const materialFields: [keyof PrivateDetailsInput, string][] = [
    ['street_address', 'Street address'],
    ['property_number', 'Property number'],
    ['unit', 'Unit or apartment'],
    ['postcode', 'Postcode'],
    ['locality', 'Town or city'],
    ['country', 'Country'],
  ];
  for (const [key, label] of materialFields) {
    if (normField(String(before.details[key] ?? '')) !== normField(String(after.details[key] ?? ''))) {
      changes.push(`${label} updated`);
      material = true;
    }
  }

  const nonMaterialFields: [keyof PrivateDetailsInput, string][] = [
    ['arrival_instructions', 'Arrival instructions'],
    ['parking_instructions', 'Parking instructions'],
    ['directions', 'Directions'],
  ];
  for (const [key, label] of nonMaterialFields) {
    if (normField(String(before.details[key] ?? '')) !== normField(String(after.details[key] ?? ''))) {
      changes.push(`${label} changed`);
    }
  }

  return { changes, material };
}

export function mockHostStatus(
  view: BookingView,
  prop: MockPrivateProperty,
  guest: AgentPubKey,
  acknowledged: number,
  nowUs: number,
): HostSharingStatus {
  const eligibility = mockEligibility(view, nowUs);
  const { address, access } = items(view, prop, nowUs);
  const materialVer = prop.materialVersion ?? prop.version;
  const status = (item: Item | null, kind: 'Address' | 'Access'): HostItemStatus => {
    if (!item) return { state: 'NotProvided' };
    if (eligibility.eligibility !== 'Eligible') return { state: 'NotEligible', reason: eligibility.reason };
    if (!item.due) return { state: 'Scheduled', release_at: item.releaseAt };
    const isAcked = kind === 'Access' ? true : materialVer <= Math.max(1, acknowledged);
    const latest = {
      delivery_hash: mockDeliveryHash(view.request_hash, kind, item.version),
      kind,
      version: item.version,
      delivered_at: Math.max(item.at, item.releaseAt),
      acknowledged: isAcked,
    };
    return kind === 'Address' && !latest.acknowledged
      ? { state: 'AwaitingGuestAcknowledgement', latest }
      : { state: 'Delivered', latest };
  };
  return {
    request_hash: view.request_hash,
    listing_hash: view.request.listing_hash,
    guest,
    eligibility,
    address: status(address, 'Address'),
    access: status(access, 'Access'),
    delivered_now: [],
    withdrawn_now: 0,
  };
}

export function mockGuestInfo(
  view: BookingView,
  prop: MockPrivateProperty | undefined,
  acknowledged: number,
  nowUs: number,
): GuestArrivalInfo {
  const eligibility = mockEligibility(view, nowUs);
  const materialVer = prop ? (prop.materialVersion ?? prop.version) : 1;
  const state = <T,>(item: Item | null, kind: 'Address' | 'Access', info: () => T): GuestItemState<T> => {
    if (CLOSED.includes(eligibility.eligibility)) {
      const wasAcceptedBeforeClose =
        view.response?.decision === 'Cancelled' || Boolean(view.lifecycle?.accepted_response_hash);
      return {
        state: 'NoLongerAvailable',
        reason: eligibility.reason,
        was_delivered: Boolean(item?.due && wasAcceptedBeforeClose),
      };
    }
    if (eligibility.eligibility !== 'Eligible') return { state: 'NotEligible', reason: eligibility.reason };
    if (!item || !item.due) {
      const pendingReason =
        item && !item.due
          ? `Scheduled for release on ${new Date(Math.round(item.releaseAt / 1000)).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.`
          : 'The host has not added these details yet.';
      return { state: 'Pending', reason: pendingReason };
    }
    const needsAck = kind === 'Address' && materialVer > Math.max(1, acknowledged);
    const changes =
      kind === 'Address' && item.version > 1
        ? (prop?.changes && prop.changes.length > 0 ? prop.changes : ['The host corrected the address.'])
        : [];
    return {
      state: 'Delivered',
      info: info(),
      version: item.version,
      delivered_at: Math.max(item.at, item.releaseAt),
      delivery_hash: mockDeliveryHash(view.request_hash, kind, item.version),
      changes,
      needs_acknowledgement: needsAck,
    };
  };
  const { address, access } = prop ? items(view, prop, nowUs) : { address: null, access: null };
  return {
    request_hash: view.request_hash,
    eligibility,
    address: state(address, 'Address', () => {
      const { address_release: _release, ...rest } = prop!.details;
      return { ...rest, exact_location: prop!.exact_location };
    }),
    access: state(access, 'Access', () => ({ access_instructions: prop!.access!.access_instructions })),
  };
}
