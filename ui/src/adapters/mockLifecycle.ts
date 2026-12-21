import type { AgentPubKey, BookingView } from './HoloHomesAdapter';
import type { BookingLifecycle, LifecycleStatus, Party, ViewerRole } from '../lib/bookingLifecycle';

/**
 * The browser-preview mock has no escrow, so it reproduces only the coordinator's non-escrow
 * branch of `derive_lifecycle` (lifecycle.rs), so that screens built on `booking.lifecycle`
 * behave the same against the mock. It is not used with a conductor: there the zome
 * derives the lifecycle.
 */
export function mockNonEscrowLifecycle(
  booking: BookingView,
  me: AgentPubKey,
  host: AgentPubKey | null,
  reviewed: boolean,
  nowMicros: number,
): BookingLifecycle {
  const guest = booking.request_record.signed_action.hashed.content.author;
  const viewer: ViewerRole = me === guest ? 'Guest' : host !== null && me === host ? 'Host' : 'Other';
  const party: Party | null = viewer === 'Guest' ? 'Guest' : viewer === 'Host' ? 'Host' : null;
  const { check_in, check_out } = booking.request;
  const decision = booking.response?.decision ?? null;

  const lc: BookingLifecycle = {
    status: 'Requested',
    payment_status: null,
    escrow: 'NotApplicable',
    last_outcome: null,
    viewer,
    cancelled_by: null,
    accepted_response_hash: null,
    holds_dates: false,
    payment_required: false,
    stay_confirmed: false,
    stay_completed: false,
    synchronising: false,
    awaiting_executor: false,
    awaiting_executor_since: null,
    executor_delayed: false,
    deadlines: {
      check_in,
      check_out,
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
    actions: {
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
    },
    review: { eligible: false, reason: null, already_reviewed: reviewed },
    cancellation: null,
    evaluated_at: nowMicros,
  };

  const status = (s: LifecycleStatus) => {
    lc.status = s;
  };
  if (decision === null) {
    status('Requested');
    lc.actions.can_withdraw = viewer === 'Guest';
    lc.actions.can_respond = viewer === 'Host';
  } else if (decision === 'Declined') {
    status('Declined');
  } else {
    lc.accepted_response_hash = booking.response_hash;
    if (decision === 'Cancelled') {
      status('Cancelled');
    } else if (nowMicros >= check_out) {
      status('Completed');
      lc.holds_dates = true;
      lc.stay_confirmed = true;
      lc.stay_completed = true;
    } else {
      status('AcceptedNoEscrow');
      lc.holds_dates = true;
      lc.stay_confirmed = true;
      if (party) {
        lc.actions.can_cancel = true;
        lc.cancellation = {
          route: 'Ordinary',
          cancelled_by: party,
          currency: null,
          held: null,
          guest_refund: null,
          host_amount: null,
          fee_amount: null,
          late: false,
          requires_executor: false,
          money_moves: false,
          expected_outcome: null,
        };
      }
    }
    if (lc.stay_confirmed) lc.deadlines.review_opens_at = check_out;
  }

  lc.review = mockReviewEligibility(lc, reviewed, nowMicros);
  lc.actions.can_review = lc.review.eligible;
  return lc;
}

function mockReviewEligibility(
  lc: BookingLifecycle,
  reviewed: boolean,
  nowMicros: number,
): BookingLifecycle['review'] {
  const no = (reason: string) => ({ eligible: false, reason, already_reviewed: reviewed });
  if (lc.viewer !== 'Guest') return no('You can only review your own bookings');
  if (lc.status === 'Requested') return no('The host has not responded to this booking yet');
  if (lc.status === 'Declined' || lc.status === 'Withdrawn') return no('Only accepted bookings can be reviewed');
  if (reviewed) return no('You have already reviewed this booking');
  if (lc.status === 'Cancelled') return no('This booking was cancelled before a stay took place');
  if (nowMicros < lc.deadlines.check_out) return no('You can only leave a review after your stay has checked out.');
  return { eligible: true, reason: null, already_reviewed: false };
}
