import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { QuoteV2 } from '../../contracts/bookingAgreementsV2';
import { HostEarnings } from './HostTerms';
import { GuestTerms } from './GuestTerms';
import { feedback, resolvePublicPromotionCode } from './agreements';
import type { OfferTerms } from '../../contracts/bookingAgreementsV2';
import { base64ToBytes, bytesToBase64, HolochainAdapter } from '../../adapters/HolochainAdapter';

const quote: QuoteV2 = JSON.parse(
  readFileSync(new URL('../../contracts/fixtures/quote.gbp.json', import.meta.url), 'utf8'),
);
test('the two roles see exact coordinator amounts, including the fee payer and separate deposit', () => {
  assert.ok(quote.money, 'quote fixture must include money breakdown');
  const host = renderToStaticMarkup(createElement(HostEarnings, { money: quote.money }));
  assert.match(host, /295.47 HHT-GBP/);
  assert.match(host, /Service fee \(host\)/);
  const guest = renderToStaticMarkup(
    createElement(GuestTerms, {
      enabled: true,
      terms: {
        quote,
        offer: null,
        apply: () => {},
        offers: [],
        promotions: [],
        unavailable: false,
        error: '',
        blocked: false,
      },
    }),
  );
  assert.match(guest, /450.47 HHT-GBP/);
  assert.match(guest, /Refundable deposit 150/);
  assert.doesNotMatch(guest, /295.47|Guest fee/);
});
test('offer feedback displays contract messages without private error details', () => {
  assert.match(feedback(new Error('[OFFER_EXPIRED] private data')), /expired/);
  assert.doesNotMatch(feedback(new Error('[OFFER_NOT_FOR_YOU] private data')), /private data/);
});

test('public promotion resolver supports exact hash, unambiguous title/prefix, and rejects ambiguous or expired codes', () => {
  const now = 1_700_000_000_000_000;
  const make = (title: string, expiresAt = now + 10_000_000): OfferTerms => ({
    host: 'uhCAkHost',
    recipient: null,
    listings: ['uhCkkListing'],
    discount: { Percent: 10 },
    stay_from: null,
    stay_until: null,
    min_nights: 1,
    expires_at: expiresAt,
    max_redemptions: 5,
    nonce: 'n1',
    title,
  });
  const promos: [string, OfferTerms][] = [
    ['uhCkkPromoSummer1', make('SUMMER10')],
    ['uhCkkPromoWinter1', make('Winter Deal')],
    ['uhCkkPromoWinter2', make('Winter Deal')],
    ['uhCkkPromoExpired1', make('OLD', now - 1000)],
  ];
  assert.deepEqual(
    resolvePublicPromotionCode(promos, 'summer10', now),
    { ok: true, promotion_hash: 'uhCkkPromoSummer1', terms: promos[0][1] },
  );
  assert.deepEqual(
    resolvePublicPromotionCode(promos, 'uhCkkPromoSummer1', now),
    { ok: true, promotion_hash: 'uhCkkPromoSummer1', terms: promos[0][1] },
  );
  assert.deepEqual(
    resolvePublicPromotionCode(promos, 'uhCkkPromoS', now),
    { ok: true, promotion_hash: 'uhCkkPromoSummer1', terms: promos[0][1] },
  );
  assert.equal(resolvePublicPromotionCode(promos, 'winter deal', now).ok, false);
  assert.equal(resolvePublicPromotionCode(promos, 'OLD', now).ok, false);
  assert.equal(resolvePublicPromotionCode(promos, 'SECRET-PRIVATE', now).ok, false);
});

test('HolochainAdapter gates agreements capability on live zome probe and round-trips 64-byte signatures', async () => {
  const sig = new Uint8Array(64);
  for (let i = 0; i < 64; i++) sig[i] = (i * 7 + 3) & 0xff;
  assert.deepEqual(base64ToBytes(bytesToBase64(sig)), sig);

  const makeAdapter = (impl: () => Promise<unknown>) =>
    new HolochainAdapter({
      myAgent: new Uint8Array(39),
      hasMediaRole: false,
      agreementsCall: impl,
    } as never);

  const v13 = makeAdapter(async () => {
    throw new Error("Zome function 'list_booking_projections' not found in zome 'rentals'");
  });
  assert.equal(await v13.detectAgreementsV2(), false);
  assert.equal(v13.agreements, undefined);

  const v2 = makeAdapter(async () => []);
  assert.equal(await v2.detectAgreementsV2(), true);
  assert.ok(v2.agreements);
});
