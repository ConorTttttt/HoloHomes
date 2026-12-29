/**
 * Booking agreements v2 — the pure rules, TypeScript twin of the Rust `rentals_integrity::agreement_v2`
 * module (docs/BOOKING_AGREEMENTS_V2.md §2–§3, §6). Integer micro-units (bigint) throughout.
 *
 * Both sides are checked against `unyt/test/fixtures/agreements-v2-vectors.json`.
 */

export const MICROS_PER_MINUTE = 60_000_000;
export const MICROS_PER_HOUR = 60 * MICROS_PER_MINUTE;
export const MICROS_PER_DAY = 24 * MICROS_PER_HOUR;

/** Acceptance is refused when arrival is closer than this. */
export const MIN_ACCEPT_LEAD_MICROS = 20 * MICROS_PER_MINUTE;
/** After the payment deadline, a payment in flight is still locked until this much later. */
export const LOCK_GRACE_MICROS = 10 * MICROS_PER_MINUTE;
/** The guest's client does not start a payment with less than this left. */
export const PAYMENT_START_MARGIN_MICROS = 2 * MICROS_PER_MINUTE;
/** Check-in may be recorded from this long before the arrival instant. */
export const EARLY_CHECK_IN_MICROS = 12 * MICROS_PER_HOUR;
export const INSPECTION_MICROS = 24 * MICROS_PER_HOUR;
export const CLAIM_RESPONSE_MICROS = 72 * MICROS_PER_HOUR;
export const HOST_SETTLE_GRACE_MICROS = MICROS_PER_DAY;

/** [upper bound of time-before-arrival (inclusive), window]. The last tier's bound is the minimum lead. */
export const PAYMENT_WINDOW_TIERS: readonly { over: number; window: number }[] = [
  { over: 7 * MICROS_PER_DAY, window: 24 * MICROS_PER_HOUR },
  { over: 72 * MICROS_PER_HOUR, window: 12 * MICROS_PER_HOUR },
  { over: 24 * MICROS_PER_HOUR, window: 4 * MICROS_PER_HOUR },
  { over: 6 * MICROS_PER_HOUR, window: MICROS_PER_HOUR },
  { over: MICROS_PER_HOUR, window: 30 * MICROS_PER_MINUTE },
];
export const IMMEDIATE_WINDOW_MICROS = 10 * MICROS_PER_MINUTE;

/** The payment window for an acceptance `leadMicros` before arrival, or null when it must be refused. */
export function paymentWindow(leadMicros: number): number | null {
  for (const t of PAYMENT_WINDOW_TIERS) if (leadMicros > t.over) return t.window;
  return leadMicros >= MIN_ACCEPT_LEAD_MICROS ? IMMEDIATE_WINDOW_MICROS : null;
}

export interface PolicyV2 {
  id: string;
  cancel_days_before_check_in: number;
  late_cancel_host_bps: bigint;
}
export const ESCROW_POLICIES: Record<string, PolicyV2> = {
  flexible_v1: { id: 'flexible_v1', cancel_days_before_check_in: 1, late_cancel_host_bps: 5000n },
  moderate_v1: { id: 'moderate_v1', cancel_days_before_check_in: 5, late_cancel_host_bps: 5000n },
  strict_v1: { id: 'strict_v1', cancel_days_before_check_in: 7, late_cancel_host_bps: 10000n },
};

export interface DeadlinesV2 {
  payment_deadline: number;
  lock_deadline: number;
  cancel_deadline: number;
  host_settle_after: number;
  inspection_ends: number;
  claim_response_until: number;
}

export function deriveDeadlinesV2(policy: PolicyV2, checkInAt: number, checkOutAt: number, acceptedAt: number): DeadlinesV2 | null {
  const window = paymentWindow(checkInAt - acceptedAt);
  if (window === null) return null;
  const payment_deadline = acceptedAt + window;
  const inspection_ends = checkOutAt + INSPECTION_MICROS;
  return {
    payment_deadline,
    lock_deadline: payment_deadline + LOCK_GRACE_MICROS,
    cancel_deadline: checkInAt - policy.cancel_days_before_check_in * MICROS_PER_DAY,
    host_settle_after: checkOutAt + HOST_SETTLE_GRACE_MICROS,
    inspection_ends,
    claim_response_until: inspection_ends + CLAIM_RESPONSE_MICROS,
  };
}

// ── Exact amounts ────────────────────────────────────────────────────────────────────────────

export function toMicros(amount: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(amount);
  if (!m) throw new Error(`not an exact amount: ${amount}`);
  return BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? '').padEnd(6, '0') || '0');
}

export function fmt(micros: bigint): string {
  if (micros < 0n) throw new Error(`negative amount ${micros}`);
  const whole = micros / 1_000_000n;
  const frac = (micros % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

const min = (a: bigint, b: bigint) => (a < b ? a : b);

export interface TermsAmountsV2 {
  /** Discounted nights + cleaning fee. */
  accommodation: bigint;
  deposit: bigint;
  service_fee: bigint;
  /** The policy's share of the discounted nights only (what a late cancellation pays the host, gross). */
  late_host_gross: bigint;
}

export const guestTotalV2 = (t: TermsAmountsV2) => t.accommodation + t.deposit;
export const hostPayoutV2 = (t: TermsAmountsV2) => t.accommodation - t.service_fee;

export interface Payout {
  outcome: string;
  host: bigint;
  fee: bigint;
  guest: bigint;
  /** What stays locked after this run. */
  locked: bigint;
}

/** Every v2 payout (§3 table). `locked` before the run is `guestTotalV2` unless noted. */
export function payoutV2(
  t: TermsAmountsV2,
  outcome:
    | 'host_cancelled_full_refund'
    | 'guest_cancelled_full_refund'
    | 'guest_cancelled_late'
    | 'accommodation_settled'
    | 'deposit_released'
    | 'deposit_claim_settled'
    | 'deposit_dispute_resolved'
    | 'dispute_resolved',
  amount = 0n,
): Payout {
  const total = guestTotalV2(t);
  switch (outcome) {
    case 'host_cancelled_full_refund':
    case 'guest_cancelled_full_refund':
      return { outcome, host: 0n, fee: 0n, guest: total, locked: 0n };
    case 'guest_cancelled_late': {
      const fee = min(t.service_fee, t.late_host_gross);
      return { outcome, host: t.late_host_gross - fee, fee, guest: total - t.late_host_gross, locked: 0n };
    }
    case 'accommodation_settled':
      return { outcome: t.deposit > 0n ? outcome : 'settled', host: t.accommodation - t.service_fee, fee: t.service_fee, guest: 0n, locked: t.deposit };
    case 'deposit_released':
      return { outcome, host: 0n, fee: 0n, guest: t.deposit, locked: 0n };
    case 'deposit_claim_settled':
    case 'deposit_dispute_resolved':
      if (amount < 0n || amount > t.deposit) throw new Error('a deposit award is between 0 and the deposit');
      return { outcome, host: amount, fee: 0n, guest: t.deposit - amount, locked: 0n };
    case 'dispute_resolved': {
      if (amount < 0n || amount > total) throw new Error('a dispute award is between 0 and accommodation + deposit');
      const fee = min(t.service_fee, amount);
      return { outcome, host: amount - fee, fee, guest: total - amount, locked: 0n };
    }
  }
}

/** The late-cancellation share of the discounted nights, rounded down to the micro-unit. */
export function lateHostGross(discountedNights: bigint, policy: PolicyV2): bigint {
  return (discountedNights * policy.late_cancel_host_bps) / 10000n;
}

/** `percent` % of `micros`, rounded half-up to the cent (same rule as the coordinator's `percent_of`). */
export function percentOf(micros: bigint, percent: number): bigint {
  const step = 100n * 10_000n;
  return ((micros * BigInt(percent) + step / 2n) / step) * step / 100n;
}
