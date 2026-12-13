/**
 * One Unyt unit per currency: a EUR listing is quoted, locked and settled in HHT-EUR (unit "1"),
 * GBP balances never move, a payment in another unit is refused by the escrow script, and a host
 * cannot attach an escrow service in the wrong currency.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { authorisePayment, buildEscrowAgreement, collectPayouts, escrowHistory, escrowServiceForBooking, sendEscrowSignal } from '../../lib/escrow.ts';
import { HHT_UNITS } from '../../lib/network.ts';
import type { Stack } from '../../lib/stack.ts';
import { amountEq, raw } from '../../lib/transactor.ts';
import { balances, createCottage, ctx, delta, executeUntil, liveStack, nowMicros, paymentView, requestAndAccept, retry, sleep, until, DAY } from './helpers.ts';

let stack: Stack;
before(async () => {
  stack = await liveStack('currencies');
});
after(async () => {
  await stack?.stop();
});

test('every agent has a separate credit limit in each HHT unit', async () => {
  const limit = await retry('credit limit', () => stack.guest.unyt.getMyCurrentAppliedCreditLimit());
  for (const u of HHT_UNITS) assert.ok(amountEq(limit[u.index], '1000'), `${u.currency} (unit ${u.index}) limit: ${JSON.stringify(limit)}`);
  for (const u of HHT_UNITS) {
    assert.equal(stack.services[u.fiat].service.currency, u.currency);
    assert.equal(stack.services[u.fiat].service.unit_index, Number(u.index));
  }
});

test('a EUR listing is paid, locked and settled in HHT-EUR; GBP balances do not move', async () => {
  const eur = stack.services.EUR;
  const gbpStart = await balances(stack, [], '0');
  const eurStart = await balances(stack, [], '1');

  const listing = await createCottage(stack.host, { title: 'EUR apartment', currency: 'EUR', nightly: 60 });
  const checkIn = Math.floor(nowMicros() / DAY + 10) * DAY;
  await assert.rejects(
    stack.guest.hh.quote({ listing_hash: listing, check_in: checkIn, check_out: checkIn + 3 * DAY, escrow_service_hash: raw(stack.serviceHash) }),
    /priced in EUR: it needs an escrow service in HHT-EUR, not HHT-GBP/,
  );
  const quote = await retry('quote', () =>
    stack.guest.hh.quote({ listing_hash: listing, check_in: checkIn, check_out: checkIn + 3 * DAY, escrow_service_hash: raw(eur.hash) }),
  );
  assert.equal(quote.currency, 'HHT-EUR');
  assert.equal(quote.unit_index, 1);
  assert.ok(amountEq(quote.total, '245'), `3 × 60 + 60 deposit + 5 fee, got ${quote.total}`);

  const { request } = await requestAndAccept(stack, listing, { startAt: checkIn, serviceHash: eur.hash });
  assert.equal((await escrowServiceForBooking(stack.guest.hh, request, stack.ops.key)).service.currency, 'HHT-EUR');
  const view = await paymentView(stack.guest, request);
  assert.equal(view.terms.currency, 'HHT-EUR');
  assert.equal(view.terms.unit_index, 1);

  await authorisePayment(ctx(stack.guest), view, eur.service);
  const locked = await executeUntil(stack, request, 'locked');
  const lockRave = (await escrowHistory(stack.ops.unyt, locked)).at(-1)!;
  assert.deepEqual(lockRave.output.locked, { '1': '245' }, 'the lock is in HHT-EUR only');
  assert.deepEqual(lockRave.problems, []);

  await sendEscrowSignal(ctx(stack.guest), await paymentView(stack.guest, request, v => !!v.state.unyt_agreement), 'checkout');
  await executeUntil(stack, request, 'settled');
  for (const p of [stack.host, stack.guest, stack.ops]) {
    await until(`${p.name} collects`, async () => (await collectPayouts(p.unyt)).length > 0 || null);
  }
  assert.deepEqual(await delta(stack, eurStart, [], '1'), { host: 180, guest: -185, 'holohomes-ops': 5 });
  assert.deepEqual(await delta(stack, gbpStart, [], '0'), { host: 0, guest: 0, 'holohomes-ops': 0 }, 'GBP balances untouched');
});

test('the escrow script refuses to run on a payment parked in another currency', async () => {
  const eur = stack.services.EUR;
  const listing = await createCottage(stack.host, { title: 'EUR studio', currency: 'EUR', nightly: 60 });
  const { request } = await requestAndAccept(stack, listing, { startInDays: 20, serviceHash: eur.hash });
  const view = await paymentView(stack.guest, request);
  const agreement = await stack.guest.unyt.createSmartAgreement(buildEscrowAgreement(view, eur.service.code_template));
  await stack.guest.unyt.createParkedSpend({ ea_id: agreement, ct_role_id: 'guest_spender', amount: { '0': view.terms.total }, executor: view.terms.executor });
  // Retry only until the executor's view has the parked spend; then the script must refuse it.
  let refusal = '';
  for (let i = 0; i < 40 && !refusal; i++) {
    try {
      await stack.ops.unyt.executeRave({ ea_id: agreement, global_definition: eur.service.global_definition, executor_inputs: {} });
      assert.fail('the escrow accepted a payment in HHT-GBP for a HHT-EUR booking');
    } catch (e) {
      const text = String((e as Error).message ?? e);
      if (/escrow: only unit/.test(text)) refusal = text;
      else if (/accepted a payment/.test(text)) throw e;
      else await sleep(1500);
    }
  }
  assert.match(refusal, /only unit 1 \(the booking's currency\) can be committed/);
});

test("a host cannot attach an escrow service in another currency to a EUR booking", async () => {
  const listing = await createCottage(stack.host, { title: 'EUR loft', currency: 'EUR', nightly: 60 });
  const checkIn = Math.floor(nowMicros() / DAY + 30) * DAY;
  const request = await retry('request booking', () =>
    stack.guest.hh.call<{ signed_action: { hashed: { hash: Uint8Array } } }>('request_booking', {
      listing_hash: listing,
      check_in: checkIn,
      check_out: checkIn + 2 * DAY,
      guests: 2,
      message: 'wrong currency',
    }),
  );
  // Wait until the host sees the request, so the refusal below is about the currency.
  await until('host sees the request', async () => (await stack.host.hh.call('get_booking', request.signed_action.hashed.hash)) ?? null);
  await assert.rejects(
    stack.host.hh.acceptWithEscrow({ request_hash: request.signed_action.hashed.hash, escrow_service_hash: raw(stack.services.USD.hash) }),
    /needs an escrow service in HHT-EUR, not HHT-USD/,
  );
});
