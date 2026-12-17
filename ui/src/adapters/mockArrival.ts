/**
 * The browser mock's version of the rentals zome's arrival rules (coordinator/src/arrival.rs),
 * for `npm run dev` and the mock e2e suite. Same eligibility table, same release schedule; no
 * encryption or DHT (the mock is one process). Real privacy comes only from the zome.
 */
import type { ActionHash, AgentPubKey, BookingView } from './HoloHomesAdapter';
import type { MockPrivateProperty } from './seedData';
import type {
  EligibilityView,
  GuestArrivalInfo,
  GuestItemState,
  HostItemStatus,
  HostSharingStatus,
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

export function mockHostStatus(
  view: BookingView,
  prop: MockPrivateProperty,
  guest: AgentPubKey,
  acknowledged: number,
  nowUs: number,
): HostSharingStatus {
  const eligibility = mockEligibility(view, nowUs);
  const { address, access } = items(view, prop, nowUs);
  const status = (item: Item | null, kind: 'Address' | 'Access'): HostItemStatus => {
    if (!item) return { state: 'NotProvided' };
    if (eligibility.eligibility !== 'Eligible') return { state: 'NotEligible', reason: eligibility.reason };
    if (!item.due) return { state: 'Scheduled', release_at: item.releaseAt };
    const latest = {
      delivery_hash: mockDeliveryHash(view.request_hash, kind, item.version),
      kind,
      version: item.version,
      delivered_at: Math.max(item.at, item.releaseAt),
      acknowledged: item.version <= Math.max(1, acknowledged),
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
  const state = <T,>(item: Item | null, kind: 'Address' | 'Access', info: () => T): GuestItemState<T> => {
    if (CLOSED.includes(eligibility.eligibility)) {
      return { state: 'NoLongerAvailable', reason: eligibility.reason, was_delivered: false };
    }
    if (eligibility.eligibility !== 'Eligible') return { state: 'NotEligible', reason: eligibility.reason };
    if (!item || !item.due) return { state: 'Pending', reason: 'The host will share this before your stay.' };
    return {
      state: 'Delivered',
      info: info(),
      version: item.version,
      delivered_at: Math.max(item.at, item.releaseAt),
      delivery_hash: mockDeliveryHash(view.request_hash, kind, item.version),
      changes: item.version > 1 ? ['The host corrected the address.'] : [],
      needs_acknowledgement: kind === 'Address' && item.version > Math.max(1, acknowledged),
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
