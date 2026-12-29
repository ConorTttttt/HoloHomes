import { formatDeadline } from './dates';
/**
 * The canonical booking lifecycle, as the rentals coordinator derives it
 * (dnas/rentals/zomes/coordinator/rentals/src/lifecycle.rs), and how the UI presents it.
 *
 * This module does not decide where a booking stands: the zome does, from the signed records,
 * for the calling agent, at call time. Everything here only turns that answer into labels,
 * groupings and sentences, so every screen says the same thing about the same booking.
 */
import type { ActionHash, BookingView } from '../adapters/HoloHomesAdapter';
import type { PaymentStatus } from '../../../unyt/lib/escrow.ts';

export type LifecycleStatus =
  | 'Requested'
  | 'Withdrawn'
  | 'Declined'
  | 'AcceptedNoEscrow'
  | 'Synchronising'
  | 'AwaitingPayment'
  | 'Confirmed'
  | 'CheckedIn'
  | 'CheckedOut'
  | 'SettlementPending'
  | 'Completed'
  | 'CancellationPending'
  | 'Cancelled'
  | 'Expired'
  | 'Disputed'
  // Booking agreements v2 (docs/BOOKING_AGREEMENTS_V2.md §9):
  | 'PaymentReconciling'
  | 'InspectionPending'
  | 'DepositClaimed'
  | 'DepositDisputed';

export const LIFECYCLE_STATUSES: readonly LifecycleStatus[] = [
  'Requested',
  'Withdrawn',
  'Declined',
  'AcceptedNoEscrow',
  'Synchronising',
  'AwaitingPayment',
  'Confirmed',
  'CheckedIn',
  'CheckedOut',
  'SettlementPending',
  'Completed',
  'CancellationPending',
  'Cancelled',
  'Expired',
  'Disputed',
  'PaymentReconciling',
  'InspectionPending',
  'DepositClaimed',
  'DepositDisputed',
];

/** The escrow's money state: one definition, shared with the Unyt client (mirrors the coordinator). */
export type { PaymentStatus };

export type EscrowApplicability = 'NotApplicable' | 'Escrow' | 'Unknown';
export type Party = 'Guest' | 'Host';
export type ViewerRole = 'Guest' | 'Host' | 'Executor' | 'Other';

export type CancellationEstimate = {
  route: 'Ordinary' | 'Escrow';
  cancelled_by: Party;
  currency: string | null;
  held: string | null;
  guest_refund: string | null;
  host_amount: string | null;
  fee_amount: string | null;
  late: boolean;
  requires_executor: boolean;
  money_moves: boolean;
  /** v2: the escrow outcome this cancellation is expected to produce. */
  expected_outcome?: string | null;
};

export type BookingLifecycle = {
  status: LifecycleStatus;
  payment_status: PaymentStatus | null;
  escrow: EscrowApplicability;
  last_outcome: string | null;
  viewer: ViewerRole;
  cancelled_by: Party | null;
  accepted_response_hash: ActionHash | null;
  holds_dates: boolean;
  payment_required: boolean;
  stay_confirmed: boolean;
  stay_completed: boolean;
  synchronising: boolean;
  awaiting_executor: boolean;
  awaiting_executor_since: number | null;
  executor_delayed: boolean;
  deadlines: {
    check_in: number;
    check_out: number;
    payment_deadline: number | null;
    free_cancellation_until: number | null;
    host_settle_after: number | null;
    review_opens_at: number | null;
    /** v2 (always sent by the v2 coordinator; optional for older fixtures): exact arrival/departure instants and the escrow's later deadlines. */
    check_in_at?: number | null;
    check_out_at?: number | null;
    lock_deadline?: number | null;
    inspection_ends?: number | null;
    claim_response_until?: number | null;
  };
  actions: {
    can_withdraw: boolean;
    can_respond: boolean;
    can_cancel: boolean;
    can_escrow_cancel: boolean;
    can_pay: boolean;
    can_check_in: boolean;
    can_check_out: boolean;
    can_dispute: boolean;
    can_review: boolean;
    /** v2 deposit inspection and terms reconfirmation. */
    can_release_deposit?: boolean;
    can_claim_deposit?: boolean;
    can_accept_claim?: boolean;
    can_dispute_claim?: boolean;
    can_reconfirm?: boolean;
  };
  review: { eligible: boolean; reason: string | null; already_reviewed: boolean };
  cancellation: CancellationEstimate | null;
  evaluated_at: number;
};

const NO_ACTIONS: BookingLifecycle['actions'] = {
  can_withdraw: false,
  can_respond: false,
  can_cancel: false,
  can_escrow_cancel: false,
  can_pay: false,
  can_check_in: false,
  can_check_out: false,
  can_dispute: false,
  can_review: false,
  can_release_deposit: false,
  can_claim_deposit: false,
  can_accept_claim: false,
  can_dispute_claim: false,
  can_reconfirm: false,
};

/**
 * The booking's lifecycle. A view without one (an older coordinator) is shown as
 * "synchronising" with no actions, rather than guessed from the bare decision.
 */
export function lifecycleOf(booking: BookingView): BookingLifecycle {
  if (booking.lifecycle) return booking.lifecycle;
  const decision = booking.response?.decision ?? null;
  const status: LifecycleStatus =
    decision === null
      ? 'Requested'
      : decision === 'Declined'
        ? 'Declined'
        : decision === 'Cancelled'
          ? 'Cancelled'
          : 'Synchronising';
  return {
    status,
    payment_status: null,
    escrow: 'Unknown',
    last_outcome: null,
    viewer: 'Other',
    cancelled_by: null,
    accepted_response_hash: null,
    holds_dates: status === 'Synchronising',
    payment_required: false,
    stay_confirmed: false,
    stay_completed: false,
    synchronising: true,
    awaiting_executor: false,
    awaiting_executor_since: null,
    executor_delayed: false,
    deadlines: {
      check_in: booking.request.check_in,
      check_out: booking.request.check_out,
      payment_deadline: null,
      free_cancellation_until: null,
      host_settle_after: null,
      review_opens_at: null,
      check_in_at: null,
      check_out_at: null,
      lock_deadline: null,
      inspection_ends: null,
      claim_response_until: null,
    },
    actions: NO_ACTIONS,
    review: { eligible: false, reason: 'Booking details are still synchronising', already_reviewed: false },
    cancellation: null,
    evaluated_at: Date.now() * 1000,
  };
}

export type Tone = 'good' | 'wait' | 'action' | 'bad' | 'muted';
export type Viewer = 'guest' | 'host';

export type StatusBadge = { label: string; tone: Tone };

const when = (micros: number | null) =>
  micros === null
    ? 'the deadline'
    : formatDeadline(micros);

/** A short badge for the booking's state, in the viewer's terms. */
export function statusBadge(lc: BookingLifecycle, viewer: Viewer): StatusBadge {
  const p = lc.payment_status;
  switch (lc.status) {
    case 'Requested':
      return viewer === 'guest'
        ? { label: 'Awaiting host decision', tone: 'wait' }
        : { label: 'Needs your decision', tone: 'action' };
    case 'Withdrawn':
      return { label: 'Withdrawn', tone: 'muted' };
    case 'Declined':
      return { label: 'Declined', tone: 'bad' };
    case 'AcceptedNoEscrow':
      return { label: 'Confirmed by host', tone: 'good' };
    case 'Synchronising':
      return { label: 'Accepted · syncing details', tone: 'wait' };
    case 'AwaitingPayment':
      if (p === 'AuthorisationPending') return { label: 'Payment processing', tone: 'wait' };
      if (lc.awaiting_executor) return { label: 'Payment being returned', tone: 'wait' };
      if (p === 'PaymentFailed') return { label: 'Payment failed', tone: 'bad' };
      return viewer === 'guest'
        ? { label: 'Payment required', tone: 'action' }
        : { label: 'Awaiting guest payment', tone: 'wait' };
    case 'Confirmed':
      return { label: 'Confirmed · funds locked', tone: 'good' };
    case 'CheckedIn':
      return { label: 'Checked in', tone: 'good' };
    case 'CheckedOut':
      return { label: 'Checked out', tone: 'wait' };
    case 'SettlementPending':
      return { label: 'Settlement pending', tone: 'wait' };
    case 'Completed':
      return { label: p === 'Settled' ? 'Completed · settled' : 'Completed', tone: 'good' };
    case 'CancellationPending':
      return { label: 'Cancellation pending', tone: 'wait' };
    case 'Cancelled':
      if (p === 'Refunded') return { label: 'Cancelled · refunded', tone: 'muted' };
      if (p === 'PartiallyRefunded') return { label: 'Cancelled · partly refunded', tone: 'muted' };
      return { label: 'Cancelled', tone: 'muted' };
    case 'Expired':
      return { label: 'Expired', tone: 'muted' };
    case 'Disputed':
      return { label: 'Dispute open', tone: 'bad' };
    case 'PaymentReconciling':
      return { label: 'Payment being confirmed', tone: 'wait' };
    case 'InspectionPending':
      return viewer === 'guest'
        ? { label: 'Stay settled · deposit held', tone: 'good' }
        : { label: 'Inspect · deposit held', tone: 'action' };
    case 'DepositClaimed':
      return viewer === 'guest'
        ? { label: 'Deposit claim · respond', tone: 'action' }
        : { label: 'Deposit claim sent', tone: 'wait' };
    case 'DepositDisputed':
      return { label: 'Deposit claim disputed', tone: 'bad' };
  }
}

/** One or two sentences: what is going on and what happens next, for this viewer. */
export function statusExplanation(lc: BookingLifecycle, viewer: Viewer): string {
  const p = lc.payment_status;
  const d = lc.deadlines;
  const g = viewer === 'guest';
  const delay = lc.executor_delayed
    ? ' The escrow service is temporarily unavailable; we will check again automatically. Nothing has been released or refunded yet, and only this agreement\'s original executor can complete the next step.'
    : '';
  switch (lc.status) {
    case 'Requested':
      return g
        ? 'Your request was sent. The host has not decided yet; the dates are not held.'
        : 'Accept or decline this request. The dates are not held until you accept.';
    case 'Withdrawn':
      return g ? 'You withdrew this request.' : 'The guest withdrew this request.';
    case 'Declined':
      return g ? 'The host declined this request. Nothing was charged.' : 'You declined this request.';
    case 'AcceptedNoEscrow':
      return g
        ? 'Your host accepted. Payment is arranged directly with the host; HoloHomes holds no money for this stay.'
        : 'You accepted without escrow. The dates are reserved; payment is arranged directly with the guest.';
    case 'Synchronising':
      return 'The booking was accepted. Its payment details have not reached this device yet, so nothing can be paid or cancelled until they do.';
    case 'AwaitingPayment':
      if (p === 'AuthorisationPending') {
        return (
          (g
            ? 'Your payment is parked in the escrow agreement and waits for the escrow executor to lock it. Your stay is not confirmed until then.'
            : 'The guest has paid into the escrow agreement. It is not confirmed until the escrow executor locks the funds.') +
          delay
        );
      }
      if (lc.awaiting_executor) {
        return `The payment deadline (${when(d.payment_deadline)}) has passed. The escrow executor returns what was parked; nothing has been refunded yet.${delay}`;
      }
      if (g && p === 'PaymentFailed') return 'Payment did not lock. Check your wallet and payment status before taking further action.';
      return g
        ? `The host accepted. Payment is due by ${when(d.payment_deadline)}.`
        : `Waiting for the guest to pay by ${when(d.payment_deadline)}. The dates are held until then.`;
    case 'Confirmed':
      return g
        ? 'Your payment is locked in escrow and your stay is confirmed. When you leave, check out to release the host\'s payment and your deposit.'
        : 'The guest\'s payment is locked in escrow; the stay is confirmed.';
    case 'CheckedIn':
      return g ? 'You are checked in. Check out when you leave.' : 'The stay is in progress.';
    case 'CheckedOut':
      return g
        ? 'The host recorded your checkout. Check out yourself to settle now, or it settles automatically after ' + when(d.host_settle_after) + '.'
        : `You recorded checkout. The escrow settles when the guest checks out, or after ${when(d.host_settle_after)}.`;
    case 'SettlementPending':
      return `The stay is over and settlement is due. The escrow executor pays out the stay, deposit and fee; nothing is settled until it does.${delay}`;
    case 'Completed':
      if (lc.last_outcome === 'dispute_resolved') return 'The dispute was resolved by the escrow executor and the funds were paid out.';
      if (p === 'Settled') return 'Stay complete. Escrow settled. Check your wallet for the receipt.';
      return 'Stay complete.';
    case 'CancellationPending':
      return `${lc.cancelled_by === (g ? 'Guest' : 'Host') ? 'You' : g ? 'The host' : 'The guest'} cancelled. The money is still held in escrow; the refund follows the cancellation policy when the escrow executor runs. Nothing has been refunded yet.${delay}`;
    case 'Cancelled':
      if (p === 'Refunded') return g ? 'Cancelled. Your payment was refunded in full.' : 'Cancelled. The guest was refunded in full.';
      if (p === 'PartiallyRefunded') return 'Cancelled after the free-cancellation deadline. The escrow paid out under the cancellation policy.';
      if (p === 'Unpaid') return 'Cancelled before any payment. Nothing was charged and the dates are free again.';
      return 'Cancelled. The dates are free again.';
    case 'Expired':
      return p === 'Refunded'
        ? 'The payment was not locked before the deadline, so the reservation expired and the escrow returned the payment. The dates are free again.'
        : 'Not paid by the deadline, so the reservation expired. Nothing was charged and the dates are free again.';
    case 'Disputed':
      return `A dispute is open. The funds stay locked until the escrow executor resolves it; nothing has been settled.${delay}`;
    case 'PaymentReconciling':
      return `The payment window closed at ${when(d.payment_deadline)}. A payment already on its way still locks until ${when(d.lock_deadline ?? null)}; after that the reservation expires and anything parked is returned.${delay}`;
    case 'InspectionPending':
      return g
        ? `Your stay is settled. Your deposit is held until ${when(d.inspection_ends ?? null)} for the host's inspection, then comes back to you automatically unless the host claims part of it.${delay}`
        : `You were paid for the stay. Inspect the property: release the deposit, or claim up to the deposit before ${when(d.inspection_ends ?? null)}. If you do nothing, it goes back to the guest.${delay}`;
    case 'DepositClaimed':
      return g
        ? `The host claimed part of your deposit. Accept it or dispute it by ${when(d.claim_response_until ?? null)}; without an answer the claim is paid.${delay}`
        : `You claimed from the deposit. The guest can accept or dispute it until ${when(d.claim_response_until ?? null)}; without an answer the claim is paid.${delay}`;
    case 'DepositDisputed':
      return `The deposit claim is disputed. The escrow executor decides, at most the amount claimed; the rest of the deposit goes back to the guest.${delay}`;
  }
}

/** A plain-language payment line, or null when no escrow is involved. */
export function paymentLabel(lc: BookingLifecycle): string | null {
  if (lc.escrow === 'Unknown') return 'Payment details syncing';
  switch (lc.payment_status) {
    case null:
      return null;
    case 'Unpaid':
      return 'Not paid';
    case 'AuthorisationPending':
      return 'Paid · waiting to lock';
    case 'FundsLocked':
      return lc.status === 'CancellationPending' ? 'Locked · refund pending' : 'Funds locked';
    case 'PaymentFailed':
      return 'Payment not locked';
    case 'SettlementPending':
      return 'Settlement pending';
    case 'Settled':
      return 'Settled';
    case 'PartiallyRefunded':
      return 'Partly refunded';
    case 'Refunded':
      return 'Refunded';
    case 'Disputed':
      return 'Held for dispute';
    case 'DepositHeld':
      return lc.status === 'DepositClaimed' ? 'Deposit claimed' : lc.status === 'DepositDisputed' ? 'Deposit disputed' : 'Deposit held for inspection';
  }
}

export type TripGroup = 'Upcoming' | 'Requests' | 'Past' | 'Cancelled';
export const TRIP_GROUPS: readonly TripGroup[] = ['Upcoming', 'Requests', 'Past', 'Cancelled'];

/**
 * Trips grouping. Anything with money or a decision still in motion stays under Upcoming,
 * even after its dates have passed, so financially important states are never hidden in Past.
 */
export function tripGroup(lc: BookingLifecycle): TripGroup {
  switch (lc.status) {
    case 'Requested':
      return 'Requests';
    case 'Completed':
      return 'Past';
    case 'Cancelled':
      return lc.stay_completed ? 'Past' : 'Cancelled';
    case 'Expired':
      return lc.awaiting_executor ? 'Upcoming' : 'Cancelled';
    case 'Declined':
    case 'Withdrawn':
      return 'Cancelled';
    default:
      return 'Upcoming';
  }
}

export type HostGroup = 'Active' | 'Past' | 'Closed';

/** Host bookings that have been decided: active (anything in motion), past stays, closed. */
export function hostGroup(lc: BookingLifecycle): HostGroup {
  const g = tripGroup(lc);
  return g === 'Past' ? 'Past' : g === 'Cancelled' ? 'Closed' : 'Active';
}

/**
 * The notification for a status change, from this viewer's side, or null for changes not
 * worth interrupting for. Refund wording appears only once the escrow's outcome is recorded.
 */
export function transitionMessage(
  from: LifecycleStatus | null,
  lc: BookingLifecycle,
  viewer: Viewer,
  title: string,
  dates: string,
): string | null {
  const to = lc.status;
  if (from === to) return null;
  const at = `${title} (${dates})`;
  const g = viewer === 'guest';
  switch (to) {
    case 'Requested':
      return g ? null : `New booking request for ${at}`;
    case 'AcceptedNoEscrow':
      return g ? `Booking accepted for ${at}!` : null;
    case 'AwaitingPayment':
      if (lc.payment_status === 'AuthorisationPending') return g ? null : `The guest paid for ${at}; waiting for the escrow to lock it.`;
      return g ? `Booking accepted for ${at}. Pay by ${when(lc.deadlines.payment_deadline)} to confirm.` : null;
    case 'Declined':
      return g ? `Booking declined for ${at}.` : null;
    case 'Confirmed':
      return g ? `Payment locked: your stay at ${at} is confirmed.` : `Payment locked: ${at} is confirmed.`;
    case 'CancellationPending':
      return `Cancellation sent for ${at}. The refund follows when the escrow executor runs.`;
    case 'Cancelled':
      if (lc.payment_status === 'Refunded') return `Booking cancelled and refunded: ${at}.`;
      if (lc.payment_status === 'PartiallyRefunded') return `Booking cancelled and paid out under the policy: ${at}.`;
      return g ? `Booking cancelled: ${at}.` : `Booking cancelled: ${at} — dates are now open again`;
    case 'Expired':
      return g ? `Reservation expired unpaid: ${at}. Nothing was charged.` : `Reservation expired unpaid: ${at}. The dates are open again.`;
    case 'Disputed':
      return `A dispute was opened on ${at}. Funds stay locked until it is resolved.`;
    case 'Completed':
      return lc.payment_status === 'Settled' ? `Settled: ${at}.` : null;
    default:
      return null;
  }
}

/**
 * A one-off notice when the escrow step a booking waits for has been delayed past the
 * lifecycle's threshold. An observation, never a claim that money moved or that the executor is gone.
 */
export function executorDelayMessage(lc: BookingLifecycle, viewer: Viewer, title: string, dates: string): string | null {
  if (!lc.executor_delayed) return null;
  const at = `${title} (${dates})`;
  const g = viewer === 'guest';
  switch (lc.status) {
    case 'SettlementPending':
      return g
        ? `Your payment for ${at} is locked. Settlement is waiting for the escrow service to reconnect.`
        : `Your payout for ${at} is waiting for the escrow service to reconnect.`;
    case 'CancellationPending':
      return `The cancellation of ${at} is recorded. The refund waits for the escrow service to reconnect; nothing has been refunded yet.`;
    case 'AwaitingPayment':
      return g
        ? `Your payment for ${at} is parked and waits for the escrow service to lock it.`
        : `The guest's payment for ${at} waits for the escrow service to lock it.`;
    case 'Disputed':
      return `The dispute on ${at} waits for the escrow service. Funds stay locked.`;
    default:
      return `The escrow service is temporarily unavailable for ${at}. We will check again automatically.`;
  }
}

export const TONE_TEXT: Record<Tone, string> = {
  good: 'text-[#1F6E4A]',
  wait: 'text-[#B86B21]',
  action: 'text-[#B86B21]',
  bad: 'text-[#C83E37]',
  muted: 'text-[#6B625C]',
};

export const TONE_PILL: Record<Tone, string> = {
  good: 'border-[#C5E5D4] bg-[#E7F4ED] text-[#1F6E4A]',
  wait: 'border-[#E8E2D9] bg-[#FBF8F4] text-[#9A5718]',
  action: 'border-[#B86B21]/40 bg-[#FFF8EF] text-[#9A5718]',
  bad: 'border-[#C83E37]/30 bg-[#FDF2F1] text-[#C83E37]',
  muted: 'border-[#E8E2D9] bg-[#FAF9F6] text-[#6B625C]',
};


/** Split the in-flight group for navigation without changing wallet lifecycle semantics. */
export type StaySection = TripGroup | 'Active';
export function staySection(lc: BookingLifecycle, now = Date.now() * 1000): StaySection {
  const group = tripGroup(lc);
  if (group !== 'Upcoming') return group;
  if (lc.status === 'Expired') return 'Cancelled';
  if (['CheckedIn', 'CheckedOut', 'SettlementPending', 'CancellationPending', 'Disputed', 'InspectionPending', 'DepositClaimed', 'DepositDisputed'].includes(lc.status)
    || (lc.stay_confirmed && now >= lc.deadlines.check_in)) return 'Active';
  return group;
}

export function hostAttention(bookings: BookingView[], unseen: ReadonlySet<string>) {
  return bookings.filter(b => {
    const status = lifecycleOf(b).status;
    return status === 'Requested' ||
      (unseen.has(b.request_hash) && (status === 'Cancelled' || status === 'CancellationPending'));
  });
}
