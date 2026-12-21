/**
 * Generates ui/src/contracts/fixtures/*.json: example BookingProjectionV2 / QuoteV2 values for the
 * frontend, one per lifecycle status and viewer, in GBP, EUR and USD. Amounts come from the v2 rules
 * in unyt/lib/agreementsV2.ts, so every number is exact and consistent with the escrow.
 *
 *   node scripts/contracts/generate-v2-fixtures.ts          # write
 *   node scripts/contracts/generate-v2-fixtures.ts --check  # fail if the files differ
 *
 * The shared rule vectors (unyt/test/fixtures/agreements-v2-vectors.json) are read by the Rust
 * coordinator's `agreement_vectors` test, the TypeScript unit tests and the Rhai harness, so the
 * three implementations of the v2 rules must agree. The UI fixtures themselves are TypeScript-only
 * (hashes are base64 strings here, raw bytes in Rust).
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  deriveDeadlinesV2, ESCROW_POLICIES, fmt, guestTotalV2, hostPayoutV2, lateHostGross, payoutV2, paymentWindow,
  PAYMENT_WINDOW_TIERS, IMMEDIATE_WINDOW_MICROS, MIN_ACCEPT_LEAD_MICROS, MICROS_PER_DAY, MICROS_PER_HOUR, toMicros,
  PAYMENT_START_MARGIN_MICROS, percentOf,
} from '../../unyt/lib/agreementsV2.ts';

const OUT = new URL('../../ui/src/contracts/fixtures/', import.meta.url);
const check = process.argv.includes('--check');

// Fixed, readable fake hashes (53 chars, right prefixes).
const h = (prefix: string, tag: string) => (prefix + (tag + 'A'.repeat(48)).slice(0, 48)).replace(/[^A-Za-z0-9_-]/g, 'x');
const GUEST = h('uhCAk', 'guestGuestGuest');
const HOST = h('uhCAk', 'hostHostHost');
const LISTING = h('uhCkk', 'listingCottage');
const REQUEST = h('uhCkk', 'requestNextDay');
const POLICY_REV = h('uhCkk', 'policyRevision1');
const SERVICE = h('uhCkk', 'escrowService');

// 2026-12-21 10:00 UTC "now"; next-day stay 22→25 Dec, Europe/London 15:00 / 11:00.
const NOW = Date.UTC(2026, 11, 21, 10, 0) * 1000;
const CHECK_IN = Date.UTC(2026, 11, 22) * 1000;
const CHECK_OUT = Date.UTC(2026, 11, 25) * 1000;
const CHECK_IN_AT = CHECK_IN + 15 * MICROS_PER_HOUR;
const CHECK_OUT_AT = CHECK_OUT + 11 * MICROS_PER_HOUR;
const ACCEPTED_AT = NOW - 30 * 60_000_000;

const CURRENCIES = [
  { fiat: 'GBP', unit: 'HHT-GBP', nightly: '89.99', cleaning: '30.5', deposit: '150' },
  { fiat: 'EUR', unit: 'HHT-EUR', nightly: '104.5', cleaning: '35', deposit: '175' },
  { fiat: 'USD', unit: 'HHT-USD', nightly: '119.99', cleaning: '40.01', deposit: '200' },
];

function money(c: (typeof CURRENCIES)[number], withOffer: boolean) {
  const nights = 3n;
  const subtotal = toMicros(c.nightly) * nights;
  const offer = withOffer ? percentOf(subtotal, 10) : 0n; // 10%, half-up to the cent
  const discounted = subtotal - offer;
  const accommodation = discounted + toMicros(c.cleaning);
  const t = { accommodation, deposit: toMicros(c.deposit), service_fee: 5_000_000n, late_host_gross: lateHostGross(discounted, ESCROW_POLICIES.flexible_v1) };
  return {
    t,
    view: {
      terms_version: 2,
      currency: c.unit,
      listing_currency: c.fiat,
      nights: 3,
      accommodation_subtotal: fmt(subtotal),
      automatic_discount: '0',
      offer: withOffer
        ? { offer_id: h('uhCkk', 'privateOfferId'), kind: 'Private', title: 'Returning guest 10%', discount: { Percent: 10 }, amount: fmt(offer) }
        : null,
      cleaning_fee: fmt(toMicros(c.cleaning)),
      accommodation: fmt(accommodation),
      security_deposit: fmt(t.deposit),
      service_fee: fmt(t.service_fee),
      fee_payer: 'Host',
      guest_total: fmt(guestTotalV2(t)),
      host_payout: fmt(hostPayoutV2(t)),
      network_fee: '0',
    },
  };
}

const policy = {
  policy: {
    listing_hash: LISTING,
    time_zone: 'Europe/London',
    check_in_minutes: 900,
    check_out_minutes: 660,
    payment: 'Escrow',
    security_deposit: '150',
    cancellation_policy: 'Flexible',
    acceptance: 'Conditional',
    conditions: { min_notice_minutes: 120, min_nights: 1, max_nights: 14, max_guests: 4 },
    escrow_service: SERVICE,
    inspection_hours: 24,
  },
  revision: POLICY_REV,
  updated_at: NOW - 10 * MICROS_PER_DAY,
};

const d = deriveDeadlinesV2(ESCROW_POLICIES.flexible_v1, CHECK_IN_AT, CHECK_OUT_AT, ACCEPTED_AT)!;
const noActions = {
  can_withdraw: false, can_respond: false, can_cancel: false, can_escrow_cancel: false, can_pay: false, can_check_in: false,
  can_check_out: false, can_dispute: false, can_review: false, can_release_deposit: false, can_claim_deposit: false,
  can_accept_claim: false, can_dispute_claim: false, can_reconfirm: false,
};

interface Spec {
  name: string;
  status: string;
  viewer: 'Guest' | 'Host';
  payment_status: string | null;
  actions?: Partial<typeof noActions>;
  now?: number;
  last_outcome?: string | null;
  inspection?: 'open' | 'claimed' | 'disputed' | 'released';
  cancel?: 'guest_late' | 'host';
  extra?: Record<string, unknown>;
}

const specs: Spec[] = [
  { name: 'requested.guest', status: 'Requested', viewer: 'Guest', payment_status: null, actions: { can_withdraw: true } },
  { name: 'requested.host', status: 'Requested', viewer: 'Host', payment_status: null, actions: { can_respond: true } },
  { name: 'awaiting-payment.guest', status: 'AwaitingPayment', viewer: 'Guest', payment_status: 'Unpaid', actions: { can_pay: true, can_cancel: true } },
  { name: 'awaiting-payment.host', status: 'AwaitingPayment', viewer: 'Host', payment_status: 'Unpaid', actions: { can_cancel: true } },
  { name: 'payment-reconciling.guest', status: 'PaymentReconciling', viewer: 'Guest', payment_status: 'Unpaid', now: d.payment_deadline + 60_000_000 },
  { name: 'confirmed.guest', status: 'Confirmed', viewer: 'Guest', payment_status: 'FundsLocked', last_outcome: 'locked', actions: { can_escrow_cancel: true, can_dispute: true }, cancel: 'guest_late' },
  { name: 'confirmed.host', status: 'Confirmed', viewer: 'Host', payment_status: 'FundsLocked', last_outcome: 'locked', actions: { can_escrow_cancel: true, can_dispute: true }, cancel: 'host' },
  { name: 'checked-in.guest', status: 'CheckedIn', viewer: 'Guest', payment_status: 'FundsLocked', last_outcome: 'locked', now: CHECK_IN_AT + MICROS_PER_HOUR, actions: { can_check_out: true, can_dispute: true } },
  { name: 'inspection.host', status: 'InspectionPending', viewer: 'Host', payment_status: 'DepositHeld', last_outcome: 'accommodation_settled', now: CHECK_OUT_AT + 2 * MICROS_PER_HOUR, inspection: 'open', actions: { can_release_deposit: true, can_claim_deposit: true } },
  { name: 'inspection.guest', status: 'InspectionPending', viewer: 'Guest', payment_status: 'DepositHeld', last_outcome: 'accommodation_settled', now: CHECK_OUT_AT + 2 * MICROS_PER_HOUR, inspection: 'open' },
  { name: 'deposit-claimed.guest', status: 'DepositClaimed', viewer: 'Guest', payment_status: 'DepositHeld', last_outcome: 'deposit_claimed', now: CHECK_OUT_AT + 20 * MICROS_PER_HOUR, inspection: 'claimed', actions: { can_accept_claim: true, can_dispute_claim: true } },
  { name: 'deposit-disputed.host', status: 'DepositDisputed', viewer: 'Host', payment_status: 'Disputed', last_outcome: 'deposit_disputed', now: CHECK_OUT_AT + 30 * MICROS_PER_HOUR, inspection: 'disputed' },
  { name: 'completed.guest', status: 'Completed', viewer: 'Guest', payment_status: 'Settled', last_outcome: 'deposit_released', now: d.inspection_ends + MICROS_PER_HOUR, inspection: 'released', actions: { can_review: true } },
  { name: 'cancellation-pending.guest', status: 'CancellationPending', viewer: 'Guest', payment_status: 'FundsLocked', last_outcome: 'locked', extra: { cancelled_by: 'Guest' } },
  { name: 'cancelled.guest', status: 'Cancelled', viewer: 'Guest', payment_status: 'PartiallyRefunded', last_outcome: 'guest_cancelled_late', extra: { cancelled_by: 'Guest', holds_dates: false } },
  { name: 'expired.guest', status: 'Expired', viewer: 'Guest', payment_status: 'Unpaid', now: d.lock_deadline + 1, extra: { holds_dates: false } },
];

function projection(s: Spec, c: (typeof CURRENCIES)[number]) {
  const now = s.now ?? NOW;
  const { t, view } = money(c, true);
  const deposit = t.deposit;
  const claim = 60_000_000n;
  const stayStarted = now >= CHECK_IN_AT;
  let cancellation = null;
  if (s.cancel === 'guest_late') {
    const p = payoutV2(t, 'guest_cancelled_late');
    cancellation = {
      route: 'Escrow', cancelled_by: 'Guest', currency: c.unit, held: fmt(guestTotalV2(t)), guest_refund: fmt(p.guest),
      non_refundable: fmt(guestTotalV2(t) - p.guest), host_compensation: fmt(p.host), fee_amount: fmt(p.fee), deposit_refund: fmt(deposit),
      late: true, expected_outcome: p.outcome, policy: 'flexible_v1', valid_until: CHECK_IN_AT, requires_executor: true,
    };
  } else if (s.cancel === 'host') {
    const p = payoutV2(t, 'host_cancelled_full_refund');
    cancellation = {
      route: 'Escrow', cancelled_by: 'Host', currency: c.unit, held: fmt(guestTotalV2(t)), guest_refund: fmt(p.guest), non_refundable: '0',
      host_compensation: '0', fee_amount: '0', deposit_refund: fmt(deposit), late: false, expected_outcome: p.outcome, policy: 'flexible_v1',
      valid_until: CHECK_IN_AT, requires_executor: true,
    };
  }
  const inspection = s.inspection
    ? {
        deposit: fmt(deposit),
        held: s.inspection === 'released' ? '0' : fmt(deposit),
        inspection_ends: d.inspection_ends,
        claim: s.inspection === 'claimed' || s.inspection === 'disputed' ? { amount: fmt(claim), category: 'damage', claimed_at: CHECK_OUT_AT + 18 * MICROS_PER_HOUR } : null,
        claim_response_until: s.inspection === 'claimed' || s.inspection === 'disputed' ? d.claim_response_until : null,
        max_claim: fmt(deposit),
        outcome: s.inspection === 'released' ? 'deposit_released' : null,
      }
    : null;
  const requested = s.status === 'Requested';
  const holds = !['Requested', 'Withdrawn', 'Declined', 'Cancelled', 'Expired'].includes(s.status);
  const p: Record<string, unknown> = {
    request_hash: REQUEST,
    listing_hash: LISTING,
    guest: GUEST,
    host: HOST,
    viewer: s.viewer,
    status: s.status,
    payment_status: s.payment_status,
    escrow: requested ? 'NotApplicable' : 'Escrow',
    terms_version: requested ? null : 2,
    last_outcome: s.last_outcome ?? null,
    cancelled_by: null,
    holds_dates: holds,
    stay_confirmed: ['Confirmed', 'CheckedIn', 'CheckedOut', 'SettlementPending', 'InspectionPending', 'DepositClaimed', 'DepositDisputed', 'Completed'].includes(s.status),
    stay_completed: ['Completed', 'InspectionPending', 'DepositClaimed', 'DepositDisputed'].includes(s.status),
    synchronising: false,
    awaiting_executor: ['PaymentReconciling', 'CancellationPending', 'DepositDisputed'].includes(s.status),
    executor_delayed: false,
    payment_window_open: s.status === 'AwaitingPayment' && now + PAYMENT_START_MARGIN_MICROS <= d.payment_deadline,
    deadlines: {
      check_in: CHECK_IN,
      check_out: CHECK_OUT,
      check_in_at: CHECK_IN_AT,
      check_out_at: CHECK_OUT_AT,
      payment_deadline: requested ? null : d.payment_deadline,
      lock_deadline: requested ? null : d.lock_deadline,
      free_cancellation_until: requested ? null : d.cancel_deadline,
      host_settle_after: requested ? null : d.host_settle_after,
      inspection_ends: requested ? null : d.inspection_ends,
      claim_response_until: inspection?.claim ? d.claim_response_until : null,
      review_opens_at: CHECK_OUT,
      arrival_release_at: CHECK_IN_AT - 48 * MICROS_PER_HOUR,
    },
    actions: { ...noActions, ...(s.actions ?? {}), can_check_in: s.status === 'Confirmed' && now >= CHECK_IN_AT - 12 * MICROS_PER_HOUR },
    money: view,
    policy,
    cancellation,
    inspection,
    arrival: {
      eligibility: ['Confirmed', 'CheckedIn'].includes(s.status) ? 'Eligible' : stayStarted ? 'StayEnded' : requested ? 'PendingRequest' : s.status === 'AwaitingPayment' || s.status === 'PaymentReconciling' ? 'AwaitingPayment' : 'Cancelled',
      reason: 'example',
      release_at: CHECK_IN_AT - 48 * MICROS_PER_HOUR,
    },
    problems: [],
    digest: '',
    evaluated_at: now,
    ...(s.extra ?? {}),
  };
  const { evaluated_at: _e, digest: _d, ...rest } = p;
  p.digest = createHash('sha256').update(JSON.stringify(rest)).digest('hex').slice(0, 32);
  return p;
}

function quote(c: (typeof CURRENCIES)[number]) {
  const lead = CHECK_IN_AT - NOW;
  return {
    listing_hash: LISTING,
    policy,
    check_in: CHECK_IN,
    check_out: CHECK_OUT,
    check_in_at: CHECK_IN_AT,
    check_out_at: CHECK_OUT_AT,
    money: money(c, false).view,
    free_cancellation_until: CHECK_IN_AT - MICROS_PER_DAY,
    free_cancellation_available: NOW < CHECK_IN_AT - MICROS_PER_DAY,
    payment_window_micros: paymentWindow(lead),
    payment_window_rules: [
      ...PAYMENT_WINDOW_TIERS.map((t, i) => ({ up_to_micros: i === 0 ? null : PAYMENT_WINDOW_TIERS[i - 1].over, window_micros: t.window })),
      { up_to_micros: MICROS_PER_HOUR, window_micros: IMMEDIATE_WINDOW_MICROS },
      { up_to_micros: MIN_ACCEPT_LEAD_MICROS, window_micros: 0 },
    ],
    auto_accept: 'Instant',
    auto_accept_reason: null,
    problems: [],
    evaluated_at: NOW,
  };
}

const files: Record<string, unknown> = {};
for (const c of CURRENCIES) {
  files[`quote.${c.fiat.toLowerCase()}.json`] = quote(c);
  files[`projections.${c.fiat.toLowerCase()}.json`] = Object.fromEntries(specs.map(s => [s.name, projection(s, c)]));
}
files['quote.too-close.json'] = {
  ...quote(CURRENCIES[0]),
  check_in_at: NOW + 15 * 60_000_000,
  payment_window_micros: null,
  auto_accept: 'NotOffered',
  auto_accept_reason: 'Too close to arrival',
  problems: [{ code: 'TOO_CLOSE_TO_ARRIVAL', message: 'Too close to arrival: there is not enough time for the guest to pay before check-in.' }],
};

// ── Shared rule vectors (unyt/test/fixtures/agreements-v2-vectors.json) ─────────────────────
// Read by unyt/test/unit/agreements-v2.test.ts (this TS module) and by the coordinator's
// `agreement_vectors` test (the Rust integrity module), so both implementations must agree.
const M = 60_000_000;
const leads = [
  -1, 0, MIN_ACCEPT_LEAD_MICROS - 1, MIN_ACCEPT_LEAD_MICROS, 30 * M, MICROS_PER_HOUR, MICROS_PER_HOUR + 1,
  6 * MICROS_PER_HOUR, 6 * MICROS_PER_HOUR + 1, 24 * MICROS_PER_HOUR, 24 * MICROS_PER_HOUR + 1,
  72 * MICROS_PER_HOUR, 72 * MICROS_PER_HOUR + 1, 7 * MICROS_PER_DAY, 7 * MICROS_PER_DAY + 1, 30 * MICROS_PER_DAY,
];
const VEC_CHECK_IN_AT = Date.UTC(2027, 0, 15, 15) * 1000;
const VEC_CHECK_OUT_AT = Date.UTC(2027, 0, 18, 11) * 1000;
const vectors = {
  note: 'Generated by scripts/contracts/generate-v2-fixtures.ts. Times are UTC microseconds; amounts are exact decimal strings.',
  payment_windows: leads.map(lead => ({ lead_micros: lead, window_micros: paymentWindow(lead) })),
  deadlines: Object.values(ESCROW_POLICIES).flatMap(policy =>
    leads.map(lead => ({
      policy: policy.id,
      check_in_at: VEC_CHECK_IN_AT,
      check_out_at: VEC_CHECK_OUT_AT,
      accepted_at: VEC_CHECK_IN_AT - lead,
      deadlines: deriveDeadlinesV2(policy, VEC_CHECK_IN_AT, VEC_CHECK_OUT_AT, VEC_CHECK_IN_AT - lead),
    })),
  ),
  late_shares: Object.values(ESCROW_POLICIES).flatMap(policy =>
    ['0', '0.01', '0.03', '100', '269.97', '313.5', '359.97', '999999.99'].map(nights => ({
      policy: policy.id,
      discounted_nights: nights,
      late_host_gross: fmt(lateHostGross(toMicros(nights), policy)),
    })),
  ),
  payouts: CURRENCIES.flatMap(c =>
    [false, true].flatMap(withOffer => {
      const { t } = money(c, withOffer);
      const amt = (x: bigint) => fmt(x);
      const cases: [Parameters<typeof payoutV2>[1], bigint][] = [
        ['host_cancelled_full_refund', 0n], ['guest_cancelled_full_refund', 0n], ['guest_cancelled_late', 0n],
        ['accommodation_settled', 0n], ['deposit_released', 0n], ['deposit_claim_settled', t.deposit / 3n],
        ['deposit_dispute_resolved', 0n], ['dispute_resolved', t.accommodation / 2n], ['dispute_resolved', 3_000_000n],
      ];
      return cases.map(([outcome, amount]) => {
        const p = payoutV2(t, outcome, amount);
        return {
          currency: c.unit, with_offer: withOffer,
          accommodation: amt(t.accommodation), deposit: amt(t.deposit), service_fee: amt(t.service_fee),
          late_host_gross: amt(t.late_host_gross), outcome, amount: amt(amount),
          host: amt(p.host), fee: amt(p.fee), guest: amt(p.guest), locked: amt(p.locked),
        };
      });
    }),
  ),
};

mkdirSync(OUT, { recursive: true });
let stale = 0;
const targets: [string, URL, unknown][] = [
  ...Object.entries(files).map(([name, value]) => [name, new URL(name, OUT), value] as [string, URL, unknown]),
  ['agreements-v2-vectors.json', new URL('../../unyt/test/fixtures/agreements-v2-vectors.json', import.meta.url), vectors],
];
for (const [name, url, value] of targets) {
  const text = JSON.stringify(value, null, 2) + '\n';
  if (check) {
    let old = '';
    try { old = readFileSync(url, 'utf8'); } catch {}
    if (old !== text) { console.error(`stale: ${name}`); stale += 1; }
  } else writeFileSync(url, text);
}
if (stale) process.exit(1);
console.log(`${check ? 'checked' : 'wrote'} ${targets.length} fixture files`);
