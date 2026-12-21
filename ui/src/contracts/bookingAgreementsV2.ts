/**
 * Booking agreements v2: the frontend contract (Alpha 1.4, experimental DNA
 * `experimental-booking-agreements-v2-1`).
 *
 * Design and rules: docs/BOOKING_AGREEMENTS_V2.md. These types mirror the rentals coordinator's
 * `projection.rs` exactly, field for field (serde names). Fixtures in `./fixtures/` are produced
 * by the Rust code and checked by `bookingAgreementsV2.test.ts`.
 *
 * Conventions:
 * - Timestamps are Unix **microseconds** (numbers), UTC.
 * - Money is an exact decimal **string** in the escrow unit (6 decimals max), e.g. "435.46".
 *   Never parse it into a float for arithmetic; use `toMicros` below.
 * - Hashes and agent keys are base64 strings in this contract (adapters convert).
 * - Everything is derived per viewer at `evaluated_at`. Re-read after every mutation and on poll;
 *   compare `digest` to know whether anything changed.
 */

// ── Booking policy (listing level, disclosed before a request) ───────────────────────────────

export type PaymentRequirement = 'Escrow' | 'NoEscrow';
export type AcceptanceMode = 'Manual' | 'Automatic' | 'Conditional';
export type CancellationPolicy = 'Flexible' | 'Moderate' | 'Strict';

export interface AutoAcceptConditions {
  /** Minimum time between the request and arrival, in minutes. */
  min_notice_minutes: number;
  min_nights: number;
  max_nights: number;
  max_guests: number;
}

export interface BookingPolicy {
  listing_hash: string;
  /** IANA zone of the property, e.g. "Europe/London". */
  time_zone: string;
  /** Local check-in time, minutes after midnight (900 = 15:00). */
  check_in_minutes: number;
  check_out_minutes: number;
  payment: PaymentRequirement;
  /** Exact amount in the listing currency; "0" = no deposit. */
  security_deposit: string;
  cancellation_policy: CancellationPolicy;
  acceptance: AcceptanceMode;
  conditions: AutoAcceptConditions;
  /** Escrow service automatic acceptance uses (base64 ActionHash), when payment is Escrow. */
  escrow_service: string | null;
  /** Deposit inspection after checkout. Always 24 in v2. */
  inspection_hours: number;
}

export interface BookingPolicyView {
  policy: BookingPolicy;
  /** The revision a request must name (base64 ActionHash). */
  revision: string;
  updated_at: number;
}

// ── Quote (before a request) ─────────────────────────────────────────────────────────────────

export type OfferDiscount = { Percent: number } | { Fixed: string };

export interface OfferTerms {
  host: string;
  /** null = public promotion; otherwise the only agent who may redeem it. */
  recipient: string | null;
  listings: string[];
  discount: OfferDiscount;
  /** Stay window: check-in must be on/after `stay_from` and check-out on/before `stay_until` (UTC-midnight dates). */
  stay_from: number | null;
  stay_until: number | null;
  min_nights: number;
  expires_at: number;
  max_redemptions: number;
  /** Distinguishes otherwise identical offers. */
  nonce: string;
  title: string;
}

/** What a request names to redeem an offer. */
export type OfferRef =
  | { Promotion: { promotion_hash: string } }
  | { Private: { terms: OfferTerms; signature: string } };

export interface AppliedOffer {
  /** Stable id: the promotion hash, or the hash of the private offer's terms. */
  offer_id: string;
  kind: 'Promotion' | 'Private';
  title: string;
  discount: OfferDiscount;
  amount: string;
}

/** Every amount the guest, host and fee receiver will see. Integer-exact. */
export interface MoneyBreakdownV2 {
  terms_version: 1 | 2;
  /** Escrow unit, e.g. "HHT-GBP"; null when no escrow applies. */
  currency: string | null;
  listing_currency: string;
  nights: number;
  accommodation_subtotal: string;
  /** Automatic length-of-stay / listing special-offer discount. */
  automatic_discount: string;
  offer: AppliedOffer | null;
  cleaning_fee: string;
  /** Discounted nights + cleaning fee. */
  accommodation: string;
  security_deposit: string;
  /** HoloHomes application fee. v2: paid by the host out of the accommodation. */
  service_fee: string;
  fee_payer: 'Guest' | 'Host';
  /** What the guest pays into escrow: v2 = accommodation + deposit. */
  guest_total: string;
  /** What the host receives on a completed stay: v2 = accommodation − service fee. */
  host_payout: string;
  /** Underlying Unyt network transaction fees: "0" on every HoloHomes network so far. */
  network_fee: string;
}

export interface PaymentWindowRule {
  /** Upper bound of time-before-arrival, in microseconds, for this tier (null = unbounded). */
  up_to_micros: number | null;
  window_micros: number;
}

export interface QuoteV2 {
  listing_hash: string;
  policy: BookingPolicyView | null;
  check_in: number;
  check_out: number;
  /** Exact arrival/departure instants in the property's zone; null without a policy. */
  check_in_at: number | null;
  check_out_at: number | null;
  /** Null when the stay cannot be priced (see `problems`, e.g. POLICY_REQUIRED or ESCROW_TEMPLATE). */
  money: MoneyBreakdownV2 | null;
  /** The full refund deadline if accepted now. Already passed → `free_cancellation_available` false. */
  free_cancellation_until: number | null;
  free_cancellation_available: boolean;
  /** The payment window if the host accepted now (null if acceptance would be refused). */
  payment_window_micros: number | null;
  payment_window_rules: PaymentWindowRule[];
  /** Whether this request would be accepted without waiting for the host. */
  auto_accept: 'Instant' | 'HostReview' | 'NotOffered';
  auto_accept_reason: string | null;
  /** Problems that make this request impossible (each one an ErrorCode message). */
  problems: { code: ErrorCode; message: string }[];
  evaluated_at: number;
}

export interface RequestBookingV2Input {
  listing_hash: string;
  check_in: number;
  check_out: number;
  guests: number;
  message: string;
  /** Must be the revision returned by the quote, or the request is refused. */
  policy_revision: string | null;
  /** The quote's guest_total, the most the guest agrees to pay. */
  max_guest_total: string | null;
  offer: OfferRef | null;
}

export interface RequestBookingV2Output {
  request_hash: string;
  /** What happened to automatic acceptance. */
  auto_accept: 'Accepted' | 'PendingHost' | 'HostOffline' | 'NotOffered' | 'Refused';
  auto_accept_reason: string | null;
}

// ── The lifecycle projection (one per booking per viewer) ───────────────────────────────────

export type LifecycleStatusV2 =
  | 'Requested'
  | 'Withdrawn'
  | 'Declined'
  | 'AcceptedNoEscrow'
  | 'Synchronising'
  | 'AwaitingPayment'
  /** v2: the payment window closed; a payment may still be in flight until `lock_deadline`. */
  | 'PaymentReconciling'
  | 'Confirmed'
  | 'CheckedIn'
  | 'CheckedOut'
  | 'SettlementPending'
  /** v2: accommodation settled; the deposit is held until `inspection_ends`. */
  | 'InspectionPending'
  /** v2: the host claimed part or all of the deposit; the guest may accept or dispute. */
  | 'DepositClaimed'
  /** v2: the guest disputed a deposit claim; the executor decides, at most the claim. */
  | 'DepositDisputed'
  | 'Completed'
  | 'CancellationPending'
  | 'Cancelled'
  | 'Expired'
  | 'Disputed';

export type PaymentStatusV2 =
  | 'Unpaid'
  | 'AuthorisationPending'
  | 'FundsLocked'
  | 'PaymentFailed'
  | 'SettlementPending'
  | 'DepositHeld'
  | 'Settled'
  | 'PartiallyRefunded'
  | 'Refunded'
  | 'Disputed';

export type ViewerRole = 'Guest' | 'Host' | 'Executor' | 'Other';
export type Party = 'Guest' | 'Host';

export interface DeadlinesV2 {
  check_in: number;
  check_out: number;
  check_in_at: number | null;
  check_out_at: number | null;
  /** Pay by this. */
  payment_deadline: number | null;
  /** A payment in flight is still locked until this; the booking expires after it. */
  lock_deadline: number | null;
  free_cancellation_until: number | null;
  host_settle_after: number | null;
  /** The host may claim from the deposit until this; unclaimed, it is returned after it. */
  inspection_ends: number | null;
  /** After a claim, the guest may dispute until this; silence accepts the claim. */
  claim_response_until: number | null;
  review_opens_at: number | null;
  /** When the private arrival information is released to the guest. */
  arrival_release_at: number | null;
}

/** Every action the viewer may take now. The UI shows exactly these. */
export interface ActionsV2 {
  can_withdraw: boolean;
  can_respond: boolean;
  /** No money held: `cancel_booking`. */
  can_cancel: boolean;
  /** Money held: the escrow cancel signal, then `record_escrow_cancellation`. */
  can_escrow_cancel: boolean;
  can_pay: boolean;
  can_check_in: boolean;
  can_check_out: boolean;
  can_dispute: boolean;
  can_review: boolean;
  /** Host, during inspection: return the whole deposit now. */
  can_release_deposit: boolean;
  /** Host, during inspection: claim up to `max_claim`. */
  can_claim_deposit: boolean;
  /** Guest, after a claim. */
  can_accept_claim: boolean;
  can_dispute_claim: boolean;
  /** Guest, when a host proposes changed terms. */
  can_reconfirm: boolean;
}

/** The exact result of cancelling now, computed with the escrow's own rules. */
export interface CancellationQuoteV2 {
  route: 'Ordinary' | 'Escrow';
  cancelled_by: Party;
  currency: string | null;
  held: string | null;
  guest_refund: string;
  /** Non-refundable part of what the guest paid. */
  non_refundable: string;
  host_compensation: string;
  fee_amount: string;
  deposit_refund: string;
  late: boolean;
  /** "host_cancelled_full_refund", "guest_cancelled_full_refund", "guest_cancelled_late", … */
  expected_outcome: string;
  /** The signed policy the numbers follow, e.g. "flexible_v1". */
  policy: string | null;
  /** The quote holds only if the executor runs before this (the free-cancellation deadline). */
  valid_until: number | null;
  requires_executor: boolean;
}

export interface InspectionView {
  deposit: string;
  /** Still held in escrow. */
  held: string;
  inspection_ends: number;
  claim: { amount: string; category: string; claimed_at: number } | null;
  claim_response_until: number | null;
  max_claim: string;
  /** The outcome so far: null while open. */
  outcome: 'deposit_released' | 'deposit_claim_settled' | 'deposit_dispute_resolved' | null;
}

export type ArrivalEligibility =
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

export interface BookingProjectionV2 {
  request_hash: string;
  listing_hash: string;
  guest: string;
  host: string | null;
  viewer: ViewerRole;
  status: LifecycleStatusV2;
  payment_status: PaymentStatusV2 | null;
  escrow: 'NotApplicable' | 'Escrow' | 'Unknown';
  terms_version: 1 | 2 | null;
  last_outcome: string | null;
  cancelled_by: Party | null;
  holds_dates: boolean;
  stay_confirmed: boolean;
  stay_completed: boolean;
  synchronising: boolean;
  awaiting_executor: boolean;
  executor_delayed: boolean;
  /** Payment may be started now (window open and ≥ 2 min left). */
  payment_window_open: boolean;
  deadlines: DeadlinesV2;
  actions: ActionsV2;
  money: MoneyBreakdownV2 | null;
  policy: BookingPolicyView | null;
  cancellation: CancellationQuoteV2 | null;
  inspection: InspectionView | null;
  arrival: { eligibility: ArrivalEligibility; reason: string; release_at: number | null };
  /** Problems a reader found with the signed records (never empty while `status` is unsafe). */
  problems: string[];
  /** Hex hash of everything above except `evaluated_at`: changes iff the projection changes. */
  digest: string;
  evaluated_at: number;
}

// ── Mutations the frontend calls (rentals zome) ─────────────────────────────────────────────

export interface ZomeFunctionsV2 {
  set_booking_policy: { input: Omit<BookingPolicy, never>; output: BookingPolicyView };
  get_booking_policy: { input: string /* listing_hash */; output: BookingPolicyView | null };
  quote_booking_v2: {
    input: { listing_hash: string; check_in: number; check_out: number; guests: number; offer: OfferRef | null; escrow_service_hash: string | null };
    output: QuoteV2;
  };
  request_booking_v2: { input: RequestBookingV2Input; output: RequestBookingV2Output };
  get_booking_projection: { input: string /* request_hash */; output: BookingProjectionV2 | null };
  list_booking_projections: { input: { role: 'Guest' | 'Host' }; output: BookingProjectionV2[] };
  /** Host: accept now (escrow chosen from the policy). Refused with an ErrorCode when impossible. */
  accept_booking_v2: {
    input: { request_hash: string; escrow_service_hash: string | null; note?: string };
    /** `terms` is the signed PaymentTerms (with `v2`); null for a NoEscrow policy. */
    output: { response_hash: string; terms_hash: string | null; terms: unknown | null };
  };
  /** Guest: sign changed terms the host proposed. */
  reconfirm_terms: { input: { request_hash: string; policy_revision: string; accepted_total: string }; output: string };
  publish_promotion: { input: OfferTerms; output: string };
  /** Host: sign a private offer for one guest and send it through the encrypted conversation. */
  send_private_offer: { input: { terms: OfferTerms; request_hash: string | null }; output: { terms: OfferTerms; signature: string } };
  /** Public promotions linked from a listing: `[promotion_hash, terms]`. */
  get_listing_promotions: { input: string /* listing_hash */; output: [string, OfferTerms][] };
  /**
   * Guest: the private offers sent to me in my encrypted conversations, signature-checked and
   * addressed to my agent key, newest first. Pass one as `OfferRef.Private` to quote/request.
   */
  list_my_private_offers: { input: null; output: { terms: OfferTerms; signature: string; from: string; offer_id: string; received_at: number }[] };
  /**
   * Guest: ask the host's device again to run automatic acceptance (e.g. after `PendingHost`
   * because the request had not reached it yet). The host's conductor decides.
   */
  retry_auto_accept: { input: string /* request_hash */; output: RequestBookingV2Output };
  /** Host: auto-accept and deliver due arrival info. Call on every poll while online. */
  process_host_duties: { input: null; output: { accepted: string[]; left_for_host: string[]; arrival_delivered: string[] } };
}

/** Money actions run through the Unyt agreement (unyt/lib/escrow.ts), then record an event. */
export type EscrowSignalKindV2 =
  | 'cancel'
  | 'checkout'
  | 'dispute'
  | 'release_deposit'
  | 'claim_deposit'
  | 'accept_claim';

// ── Errors (stable codes; the message is for people) ───────────────────────────────────────

export const ERROR_CODES = {
  TOO_CLOSE_TO_ARRIVAL: 'Too close to arrival: there is not enough time for the guest to pay before check-in.',
  ARRIVAL_PASSED: 'The check-in time has already passed.',
  PAYMENT_WINDOW_CLOSED: 'The payment deadline has passed; this reservation is no longer payable.',
  PAYMENT_TOO_LATE_TO_START: 'Less than 2 minutes of the payment window remain; a payment started now might not lock in time.',
  POLICY_CHANGED: 'The listing\'s booking policy changed since the quote; review the new terms.',
  POLICY_REQUIRED: 'This listing has no booking policy; escrow terms were never disclosed for this request.',
  ESCROW_NOT_DISCLOSED: 'This request was made without escrow; the guest must reconfirm before escrow terms apply.',
  PRICE_ABOVE_AGREED: 'The total is above what the guest agreed to pay; the guest must reconfirm.',
  DEPOSIT_MISMATCH: 'The deposit differs from the disclosed security deposit.',
  OFFER_INVALID: 'This offer does not apply to this stay.',
  OFFER_EXPIRED: 'This offer has expired.',
  OFFER_NOT_FOR_YOU: 'This offer was made for someone else.',
  OFFER_EXHAUSTED: 'This offer has already been redeemed the maximum number of times.',
  DATES_UNAVAILABLE: 'These dates overlap a booking that holds them.',
  CHECK_IN_TOO_EARLY: 'Check-in opens 12 hours before the arrival time.',
  CHECK_OUT_BEFORE_CHECK_IN: 'Check in before checking out.',
  NOT_CONFIRMED: 'Check-in and check-out need a confirmed booking.',
  CANCEL_AFTER_ARRIVAL: 'The stay has started; use checkout (or a dispute) instead of cancelling.',
  CANCEL_DURING_DISPUTE: 'A dispute is open; the executor\'s resolution decides the money.',
  ARRIVAL_BAND: 'An arrival or departure time must be a local time on its calendar date.',
  ESCROW_TEMPLATE: 'This escrow service runs a different escrow template than these terms (v2 terms need a version-2 service).',
  QUOTE_INCONSISTENT: 'The price breakdown contradicts the signed terms; nothing can be paid against it.',
  CLAIM_TOO_LARGE: 'A claim cannot exceed the security deposit.',
  INSPECTION_OVER: 'The inspection period has ended; the deposit is returned to the guest.',
  ALREADY_DONE: 'This has already been done.',
} as const;
export type ErrorCode = keyof typeof ERROR_CODES;

/** Extracts the code from a zome error ("[TOO_CLOSE_TO_ARRIVAL] Too close…"). */
export function errorCodeOf(e: unknown): ErrorCode | null {
  const m = /\[([A-Z_]+)\]/.exec(String((e as Error)?.message ?? e));
  return m && m[1] in ERROR_CODES ? (m[1] as ErrorCode) : null;
}

// ── Transitions (what moves a booking from one status to the next) ─────────────────────────

export interface Transition {
  from: LifecycleStatusV2;
  to: LifecycleStatusV2;
  by: 'guest' | 'host' | 'executor' | 'time' | 'guest or host';
  via: string;
}

export const TRANSITIONS: Transition[] = [
  { from: 'Requested', to: 'Withdrawn', by: 'guest', via: 'withdraw_booking_request' },
  { from: 'Requested', to: 'Declined', by: 'host', via: 'respond_to_booking (Declined)' },
  { from: 'Requested', to: 'AcceptedNoEscrow', by: 'host', via: 'accept_booking_v2 (NoEscrow policy) or auto-acceptance' },
  { from: 'Requested', to: 'AwaitingPayment', by: 'host', via: 'accept_booking_v2 (Escrow policy) or auto-acceptance' },
  { from: 'Requested', to: 'Synchronising', by: 'host', via: 'acceptance seen before its terms' },
  { from: 'Synchronising', to: 'AwaitingPayment', by: 'time', via: 'terms arrive' },
  { from: 'AwaitingPayment', to: 'Cancelled', by: 'guest or host', via: 'cancel_booking (unpaid)' },
  { from: 'AwaitingPayment', to: 'PaymentReconciling', by: 'time', via: 'payment_deadline passes' },
  { from: 'AwaitingPayment', to: 'Confirmed', by: 'executor', via: 'locked' },
  { from: 'PaymentReconciling', to: 'Confirmed', by: 'executor', via: 'locked (payment was in flight)' },
  { from: 'PaymentReconciling', to: 'Expired', by: 'time', via: 'lock_deadline passes with nothing locked' },
  { from: 'AwaitingPayment', to: 'CancellationPending', by: 'guest or host', via: 'escrow cancel while payment parked' },
  { from: 'Confirmed', to: 'CheckedIn', by: 'guest or host', via: 'CheckedIn (from check_in_at − 12 h)' },
  { from: 'Confirmed', to: 'CancellationPending', by: 'guest or host', via: 'escrow cancel (before check_in_at)' },
  { from: 'CheckedIn', to: 'SettlementPending', by: 'guest', via: 'CheckedOutV2 + checkout signal' },
  { from: 'CheckedIn', to: 'CheckedOut', by: 'host', via: 'CheckedOutV2 + checkout signal, before host_settle_after' },
  { from: 'CheckedOut', to: 'SettlementPending', by: 'time', via: 'host_settle_after passes' },
  { from: 'SettlementPending', to: 'InspectionPending', by: 'executor', via: 'accommodation_settled' },
  { from: 'SettlementPending', to: 'Completed', by: 'executor', via: 'accommodation_settled with no deposit' },
  { from: 'InspectionPending', to: 'Completed', by: 'host', via: 'release_deposit → deposit_released' },
  { from: 'InspectionPending', to: 'Completed', by: 'time', via: 'inspection_ends passes → deposit_released' },
  { from: 'InspectionPending', to: 'DepositClaimed', by: 'host', via: 'claim_deposit (≤ deposit) → deposit_claimed' },
  { from: 'DepositClaimed', to: 'Completed', by: 'guest', via: 'accept_claim → deposit_claim_settled' },
  { from: 'DepositClaimed', to: 'Completed', by: 'time', via: 'claim_response_until passes → deposit_claim_settled' },
  { from: 'DepositClaimed', to: 'DepositDisputed', by: 'guest', via: 'dispute → deposit_disputed' },
  { from: 'DepositDisputed', to: 'Completed', by: 'executor', via: 'award ≤ claim → deposit_dispute_resolved' },
  { from: 'Confirmed', to: 'Disputed', by: 'guest or host', via: 'dispute' },
  { from: 'CheckedIn', to: 'Disputed', by: 'guest or host', via: 'dispute' },
  { from: 'Disputed', to: 'Completed', by: 'executor', via: 'dispute_resolved' },
  { from: 'CancellationPending', to: 'Cancelled', by: 'executor', via: 'refund by the signed policy' },
];

// ── Exact money helpers ──────────────────────────────────────────────────────────────────────

/** "12.5" → 12_500_000n. Throws on anything that is not a non-negative ≤6-decimal amount. */
export function toMicros(amount: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(amount);
  if (!m) throw new Error(`not an exact amount: ${amount}`);
  return BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? '').padEnd(6, '0') || '0');
}

export function fromMicros(micros: bigint): string {
  const neg = micros < 0n;
  const abs = neg ? -micros : micros;
  const whole = abs / 1_000_000n;
  const frac = (abs % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`;
}
