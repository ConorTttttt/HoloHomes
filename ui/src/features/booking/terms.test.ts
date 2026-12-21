import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { QuoteV2 } from '../../contracts/bookingAgreementsV2';
import { HostEarnings } from './HostTerms';
import { GuestTerms } from './GuestTerms';
import { feedback } from './agreements';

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
