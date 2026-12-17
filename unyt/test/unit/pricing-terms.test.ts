/**
 * Agreement versions (docs/UNYT_INTEGRATION.md "Agreement versions"): itemised hh-pricing-v2
 * terms produce agreements whose late-cancellation payout excludes the cleaning fee; legacy terms
 * produce exactly the agreement every booking before hh-pricing-v2 was created with; terms whose
 * pricing is unknown or inconsistent produce no agreement at all. Hand-written fixtures, no network.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildEscrowAgreement,
  escrowLateCancelHostAmount,
  escrowTerms,
  guestShareOfLock,
  verifyEscrowAgreement,
  verifyExecution,
  type BookingPaymentView,
  type EscrowExecution,
} from '../../lib/escrow.ts';
import { addAmounts, type SmartAgreementExt } from '../../lib/transactor.ts';
import { priceStay } from '../../lib/pricing.ts';

const fake = (prefix: string, n: number) => prefix + String(n).padStart(48, 'A');
const HOST = fake('uhCAk', 1);
const GUEST = fake('uhCAk', 2);
const OPS = fake('uhCAk', 3);
const TEMPLATE = fake('uhCkk', 9);
const raw = (s: string) => s as unknown as Uint8Array;
const DAY = 86_400_000_000;
const CHECK_IN = Date.UTC(2027, 0, 6) * 1000; // a Wednesday

// The brief's example: 3 standard nights × 100, 2 weekend nights × 120, 10% promotion, cleaning 40.
const breakdown = priceStay(
  { nightly_price: 100, weekend_multiplier: 1.2, cleaning_fee: 40, discounts: { special_offer: { label: 'Winter', percent: 10 } } },
  { checkInUs: CHECK_IN, checkOutUs: CHECK_IN + 5 * DAY, depositNights: 1, serviceFee: '15', lateCancelHostBps: 5_000 },
);

function view(pricing: BookingPaymentView['pricing']): BookingPaymentView {
  return {
    request_hash: raw(fake('uhCkk', 4)),
    guest: raw(GUEST),
    host: raw(HOST),
    check_in: CHECK_IN,
    check_out: CHECK_IN + 5 * DAY,
    terms_hash: raw(fake('uhCkk', 5)),
    terms: {
      request_hash: raw(fake('uhCkk', 4)),
      accepted_response_hash: raw(fake('uhCkk', 6)),
      escrow_service_hash: raw(fake('uhCkk', 7)),
      executor: raw(OPS),
      fee_receiver: raw(OPS),
      currency: 'HHT-GBP',
      unit_index: 0,
      accommodation: breakdown.host_accommodation,
      deposit: breakdown.deposit,
      service_fee: breakdown.service_fee,
      total: breakdown.total,
      policy: 'flexible_v1',
      late_cancel_host_amount: '263', // integrity: floor(526 × 50%)
      payment_deadline: CHECK_IN - 5 * DAY,
      cancel_deadline: CHECK_IN - DAY,
      host_settle_after: CHECK_IN + 6 * DAY,
    },
    events: [],
    pricing,
    agreed_quote: pricing === 'Legacy' ? null : { listing_hash: raw(fake('uhCkk', 8)), listing_revision: raw(fake('uhCkk', 8)), breakdown },
    quote_problems: pricing === 'Inconsistent' ? ['quoted total 600 differs from the signed 641'] : [],
    late_cancel_host_payout: pricing === 'Itemised' ? breakdown.late_cancel_host_payout : pricing === 'Legacy' ? '263' : null,
    state: {
      booking_status: 'AwaitingPayment',
      payment_status: 'Unpaid',
      last_outcome: null,
      unyt_agreement: null,
      guest_checked_in: false,
      host_checked_in: false,
      guest_checked_out: false,
      host_checked_out: false,
      releases_dates: false,
    },
  };
}

const execution = (outcome: EscrowExecution['outcome'], host: string, fee: string): EscrowExecution => ({
  rave: fake('uhCkk', 20),
  timestamp: 0,
  outcome,
  phase: 'closed',
  paid_host: host,
  paid_guest: '0',
  paid_fee: fee,
  locked: '0',
  output: {
    unyt_allocation: [
      { receiver: HOST, amounts: { '0': host }, sources: [] },
      { receiver: OPS, amounts: { '0': fee }, sources: [] },
    ],
  } as unknown as EscrowExecution['output'],
});

test('the example prices as the brief describes: 641 paid, 526 to the host on settlement', () => {
  assert.equal(breakdown.accommodation_subtotal, '540');
  assert.equal(breakdown.discount?.amount, '54');
  assert.equal(breakdown.total, '641');
  assert.equal(breakdown.host_accommodation, '526');
  assert.equal(breakdown.late_cancel_host_payout, '243');
});

test('itemised terms: the agreement pays the policy share of the nights only on a late cancellation', () => {
  const v = view('Itemised');
  const t = escrowTerms(v);
  assert.equal(t.late_cancel_host_amount, '243');
  assert.equal(t.signed_late_cancel_host_amount, '263');
  assert.equal(t.cleaning_fee, '40');
  assert.equal(t.pricing_version, 'hh-pricing-v2');
  assert.equal(t.accommodation, '526');
  // The guest gets back the cleaning fee, the deposit and the other half of the nights.
  assert.equal(guestShareOfLock(v.terms, 'guest_cancelled_late', '243', escrowLateCancelHostAmount(v)), '383');
  assert.equal(addAmounts('243', '15', '383'), v.terms.total, 'conservation');
  assert.deepEqual(verifyExecution(v, execution('guest_cancelled_late', '243', '15')), []);
  assert.match(verifyExecution(v, execution('guest_cancelled_late', '263', '15')).join(), /should pay the host 243/);
  assert.deepEqual(verifyExecution(v, execution('settled', '526', '15')), []);
});

test('legacy terms produce exactly the original agreement and are never reinterpreted', () => {
  const v = view('Legacy');
  const t = escrowTerms(v);
  assert.equal(t.late_cancel_host_amount, '263');
  assert.equal('pricing_version' in t, false);
  assert.equal('cleaning_fee' in t, false);
  // A view from a coordinator older than hh-pricing-v2 has no pricing fields at all.
  const old = view('Legacy');
  delete old.pricing;
  delete old.agreed_quote;
  delete old.quote_problems;
  delete old.late_cancel_host_payout;
  assert.deepEqual(escrowTerms(old), t);
  // An agreement created under the old rules still verifies against the same booking.
  const sa = buildEscrowAgreement(old, TEMPLATE) as unknown as SmartAgreementExt;
  assert.deepEqual(verifyEscrowAgreement(v, sa, TEMPLATE), []);
  // ...but not against an itemised reading of it, and vice versa: one booking, one set of rules.
  assert.notDeepEqual(verifyEscrowAgreement(view('Itemised'), sa, TEMPLATE), []);
});

test('unknown or inconsistent pricing never produces an agreement', () => {
  assert.throws(() => escrowTerms(view('Unknown')), /not synchronised/);
  assert.throws(() => escrowTerms(view('Inconsistent')), /contradicts/);
  const sa = buildEscrowAgreement(view('Itemised'), TEMPLATE) as unknown as SmartAgreementExt;
  assert.match(verifyEscrowAgreement(view('Unknown'), sa, TEMPLATE).join(), /cannot check/);
});

test('a payout above the signed late-cancellation amount is refused', () => {
  const v = view('Itemised');
  v.late_cancel_host_payout = '263.01';
  assert.throws(() => escrowLateCancelHostAmount(v), /exceeds the signed amount/);
});
