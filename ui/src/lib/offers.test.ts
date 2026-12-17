import test from 'node:test';
import assert from 'node:assert/strict';
import type { ListingExtras } from '../adapters/HoloHomesAdapter';
import { priceStay } from '../../../unyt/lib/pricing.ts';
import { isoDateToUnixUs } from './dates';
import {
  applyDraft,
  checkDraft,
  draftFromExtras,
  loadPausedOffers,
  offerStatus,
  pauseOffer,
  previewStay,
  removeOffer,
  resumeOffer,
  savePausedOffers,
  type PricingDraft,
} from './offers';

const EXTRAS: ListingExtras = {
  price_currency: 'EUR',
  nightly_price: 100,
  cleaning_fee: 30,
  weekend_multiplier: 1.2,
  custom_day_prices: { '2027-03-10': 150 },
  discounts: {
    weekly_percent: 10,
    monthly_percent: 25,
    special_offer: { label: 'Spring escape', percent: 15, valid_from: '2027-03-01', valid_to: '2027-03-31' },
  },
  category: 'City Loft',
  property_type: 'Entire apartment',
  bedrooms: 2,
  bathrooms: 1,
  amenities: ['Fast Wi-Fi'],
  cancellation_policy: 'Flexible',
  host_name: 'You',
  neighborhood: 'Kreuzberg, Berlin, Germany',
  accepts_holofuel: true,
  nightly_price_hf: 900,
};

test('a draft round-trips the listing fields and keeps every other field', () => {
  const d = draftFromExtras(EXTRAS);
  assert.equal(d.weekend_percent, 20);
  assert.equal(d.special_offer?.label, 'Spring escape');
  const back = applyDraft(EXTRAS, d);
  assert.deepEqual(back, { ...EXTRAS, discounts: { ...EXTRAS.discounts } });
  // Details unrelated to pricing are untouched.
  assert.equal(back.neighborhood, 'Kreuzberg, Berlin, Germany');
  assert.equal(back.nightly_price_hf, 900);
});

test('editing an offer changes only that offer', () => {
  const d: PricingDraft = { ...draftFromExtras(EXTRAS), weekly_percent: 12 };
  const back = applyDraft(EXTRAS, d);
  assert.equal(back.discounts?.weekly_percent, 12);
  assert.equal(back.discounts?.monthly_percent, 25);
  assert.equal(back.discounts?.special_offer?.percent, 15);
});

test('pausing takes an offer off the listing and resuming puts it back unchanged', () => {
  const d = draftFromExtras(EXTRAS);
  const p1 = pauseOffer(d, {}, 'special');
  assert.equal(p1.draft.special_offer, null);
  assert.equal(applyDraft(EXTRAS, p1.draft).discounts?.special_offer, undefined, 'no guest is quoted a paused offer');
  assert.equal(offerStatus(p1.draft, p1.paused, 'special', '2027-03-05'), 'paused');
  const r = resumeOffer(p1.draft, p1.paused, 'special');
  assert.deepEqual(r.draft.special_offer, EXTRAS.discounts!.special_offer);
  assert.deepEqual(r.paused, {});

  const w = pauseOffer(d, {}, 'weekly');
  assert.equal(w.draft.weekly_percent, 0);
  assert.equal(w.paused.weekly, 10);
  assert.equal(resumeOffer(w.draft, w.paused, 'weekly').draft.weekly_percent, 10);
});

test('removing an offer removes it from the listing and from the paused offers', () => {
  const d = draftFromExtras(EXTRAS);
  const paused = pauseOffer(d, {}, 'monthly');
  const removed = removeOffer(paused.draft, paused.paused, 'monthly');
  assert.equal(removed.draft.monthly_percent, 0);
  assert.equal(removed.paused.monthly, undefined);
  assert.equal(offerStatus(removed.draft, removed.paused, 'monthly', '2027-01-01'), 'none');
  assert.equal(applyDraft(EXTRAS, removed.draft).discounts?.monthly_percent, undefined);
});

test('offer status follows the offer dates', () => {
  const d = draftFromExtras(EXTRAS);
  assert.equal(offerStatus(d, {}, 'special', '2027-02-01'), 'scheduled');
  assert.equal(offerStatus(d, {}, 'special', '2027-03-15'), 'active');
  assert.equal(offerStatus(d, {}, 'special', '2027-04-01'), 'expired');
  assert.equal(offerStatus(d, {}, 'weekly', '2027-04-01'), 'active');
});

test('the preview is the canonical quote: the same breakdown as priceStay for the saved listing', () => {
  const d = draftFromExtras(EXTRAS);
  // Fri 2027-03-05 for 7 nights: weekend nights, a custom date (03-10), the promotion and the weekly discount compete.
  const p = previewStay(d, '2027-03-05', 7, { depositNights: 1, serviceFee: '5' });
  assert.ok(p.ok);
  const canonical = priceStay(
    {
      nightly_price: 100,
      weekend_multiplier: 1.2,
      custom_day_prices: { '2027-03-10': 150 },
      cleaning_fee: 30,
      discounts: EXTRAS.discounts,
    },
    { checkInUs: isoDateToUnixUs('2027-03-05'), checkOutUs: isoDateToUnixUs('2027-03-12'), depositNights: 1, serviceFee: '5', lateCancelHostBps: 0 },
  );
  assert.deepEqual(p.breakdown, canonical);
  // 2 weekend nights at 120, one custom at 150, four at 100: 790; the 15% promotion (118.5) beats weekly 10% (79).
  assert.equal(p.breakdown.accommodation_subtotal, '790');
  assert.equal(p.breakdown.discount?.kind, 'Promotion');
  assert.equal(p.breakdown.discount?.amount, '118.5');
  // Host entitlement: discounted nights + cleaning. Guest pays that + deposit (one nightly) + fee.
  assert.equal(p.breakdown.host_accommodation, '701.5');
  assert.equal(p.breakdown.total, '806.5');
});

test('the preview without escrow adds no fee or deposit', () => {
  const p = previewStay(draftFromExtras(EXTRAS), '2027-01-11', 3, null);
  assert.ok(p.ok);
  assert.equal(p.breakdown.deposit, '0');
  assert.equal(p.breakdown.service_fee, '0');
  assert.equal(p.breakdown.total, p.breakdown.host_accommodation);
});

test('an invalid draft is refused by the shared validation, and cannot be previewed', () => {
  const bad: PricingDraft = { ...draftFromExtras(EXTRAS), nightly_price: 0 };
  assert.ok(checkDraft('EUR', bad).errors.length > 0);
  assert.equal(previewStay(bad, '2027-01-11', 3, null).ok, false);
  const backwards: PricingDraft = {
    ...draftFromExtras(EXTRAS),
    special_offer: { label: 'X', percent: 10, valid_from: '2027-05-01', valid_to: '2027-04-01' },
  };
  assert.ok(checkDraft('EUR', backwards).errors.some((e) => /end date is before/.test(e)));
  assert.ok(checkDraft('EUR', { ...draftFromExtras(EXTRAS), weekend_percent: 12.5 }).errors.length > 0);
});

test('paused offers are kept per host and listing', () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  savePausedOffers('host-a', 'listing-1', { weekly: 10 }, storage);
  savePausedOffers('host-b', 'listing-1', { monthly: 20 }, storage);
  assert.deepEqual(loadPausedOffers('host-a', 'listing-1', storage), { weekly: 10 });
  assert.deepEqual(loadPausedOffers('host-b', 'listing-1', storage), { monthly: 20 });
  savePausedOffers('host-a', 'listing-1', {}, storage);
  assert.deepEqual(loadPausedOffers('host-a', 'listing-1', storage), {});
  assert.deepEqual(loadPausedOffers('nobody', 'x', { getItem: () => '{not json', setItem: () => undefined }), {});
});
