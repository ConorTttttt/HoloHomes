/**
 * The DEMO price oracle on real Unyt: only the named pricing oracle can publish conversion
 * sheets, participants read the newest one, and the host's acceptance fixes a HoloFuel
 * reference price in the immutable terms, which the escrow agreement then carries.
 *
 * Prices here are fixed fixtures, so the suite does not depend on CoinGecko being reachable.
 * DEMO: HOT stands in for HoloFuel. TODO(release): actual HoloFuel pricing.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { acceptWithEscrowPriced, authorisePayment, verifyEscrowAgreement } from '../../lib/escrow.ts';
import { buildConversionTable, checkHotPrices, convertTotal, latestPriceSheet, publishPrices } from '../../lib/price-oracle.ts';
import type { Stack } from '../../lib/stack.ts';
import { raw } from '../../lib/transactor.ts';
import { createCottage, ctx, DAY, executeUntil, liveStack, nowMicros, paymentView, retry, until } from './helpers.ts';

let stack: Stack;
before(async () => {
  stack = await liveStack('oracle');
});
after(async () => {
  await stack?.stop();
});

const hashOf = (r: unknown) => (r as { signed_action: { hashed: { hash: Uint8Array } } }).signed_action.hashed.hash;
const fixture = () =>
  checkHotPrices({ holotoken: { usd: 0.00028926, gbp: 0.00022377, eur: 0.00026813, last_updated_at: Math.floor(Date.now() / 1000) - 30 } });

test('only the named pricing oracle can publish a conversion sheet', async () => {
  const table = buildConversionTable(fixture(), stack.network.globalDefinition);
  await assert.rejects(stack.host.unyt.call('create_conversion_table', table), /pricing oracle/i);
  await assert.rejects(stack.progenitor.unyt.call('create_conversion_table', table), /pricing oracle/i);
  const sheet = await publishPrices(stack.oracle.unyt, fixture(), stack.network.globalDefinition);
  const seen = await until('host sees the sheet', async () => {
    const s = await latestPriceSheet(stack.host.unyt);
    return s?.sheet === sheet ? s : null;
  });
  assert.equal(seen.data.prices.GBP, '0.00022377');
  assert.equal(seen.data.standInFor, 'HoloFuel');
});

test('accepting fixes the HoloFuel reference price in the terms and the escrow agreement', async () => {
  await until('a sheet is visible to the host', () => latestPriceSheet(stack.host.unyt));
  const sheet = (await latestPriceSheet(stack.host.unyt))!;
  const listing = await createCottage(stack.host, { title: 'Priced cottage' });
  const checkIn = Math.floor(nowMicros() / DAY + 14) * DAY;
  const request = hashOf(
    await retry('request', () =>
      stack.guest.hh.call('request_booking', { listing_hash: listing, check_in: checkIn, check_out: checkIn + 3 * DAY, guests: 2, message: '' }),
    ),
  );
  const accepted = await retry('accept with price', () =>
    acceptWithEscrowPriced(stack.host.hh, stack.host.unyt, { request_hash: request, escrow_service_hash: raw(stack.serviceHash) }),
  );
  const price = accepted.terms.price_reference!;
  assert.ok(price, 'terms carry a price reference');
  assert.equal(price.conversion_sheet, sheet.sheet);
  assert.equal(price.display_currency, 'GBP');
  assert.equal(price.unit_price, sheet.data.prices.GBP);
  assert.equal(price.total_equivalent, convertTotal('205', sheet.data.prices.GBP));
  assert.equal(price.total_equivalent, '916119.229566');
  assert.match(price.asset, /stand-in for HoloFuel/);

  // A price in another currency than the listing's is refused by the zome.
  const other = hashOf(
    await retry('second request', () =>
      stack.guest.hh.call('request_booking', { listing_hash: listing, check_in: checkIn + 10 * DAY, check_out: checkIn + 12 * DAY, guests: 1, message: '' }),
    ),
  );
  await assert.rejects(
    retry('wrong currency', () =>
      stack.host.hh.acceptWithEscrow({
        request_hash: other,
        escrow_service_hash: raw(stack.serviceHash),
        price: { ...price, display_currency: 'USD', unit_price: sheet.data.prices.USD, total_equivalent: undefined } as never,
      }), 2, 500),
    /priced in GBP/,
  );

  // The guest's agreement carries the same reference price, and the escrow runs as before.
  const view = await paymentView(stack.guest, request);
  assert.equal(view.terms.price_reference?.total_equivalent, '916119.229566');
  const { agreement } = await authorisePayment(ctx(stack.guest), view, stack.service);
  const sa = await stack.guest.unyt.getSmartAgreement(agreement);
  assert.deepEqual(verifyEscrowAgreement(view, sa, stack.codeTemplate), []);
  const fixed = sa.input_rules.find(r => r.name === 'terms')!.instruction as { Fixed: { price_reference: { total_equivalent: string } } };
  assert.equal(fixed.Fixed.price_reference.total_equivalent, '916119.229566');
  await executeUntil(stack, request, 'locked');
});
