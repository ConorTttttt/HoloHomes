/**
 * The example booking end to end on real Unyt: Example HoloHomes Cottage, 3 nights × 50 HHT,
 * 50 HHT deposit, 5 HHT fee, 205 HHT total. Settles host +150, guest deposit back, fee +5.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { authorisePayment, collectPayouts, escrowHistory, sendEscrowSignal } from '../../lib/escrow.ts';
import type { Stack } from '../../lib/stack.ts';
import { amountEq, raw } from '../../lib/transactor.ts';
import { balances, createCottage, ctx, executeUntil, liveStack, nowMicros, paymentView, requestAndAccept, retry, until, DAY } from './helpers.ts';

let stack: Stack;
before(async () => {
  stack = await liveStack('happy');
});
after(async () => {
  await stack?.stop();
});

test('example booking: quote, accept, lock 205 HHT, settle 150 / 50 / 5', async () => {
  const start = await balances(stack);
  for (const v of Object.values(start)) assert.ok(amountEq(v, '0'), `fresh accounts start at 0, got ${JSON.stringify(start)}`);

  const listing = await createCottage(stack.host);
  const checkIn = Math.floor(nowMicros() / DAY + 10) * DAY;
  const quote = await retry('quote', () =>
    stack.guest.hh.quote({ listing_hash: listing, check_in: checkIn, check_out: checkIn + 3 * DAY, escrow_service_hash: raw(stack.serviceHash) }),
  );
  assert.equal(quote.nights, 3);
  assert.ok(amountEq(quote.accommodation, '150'));
  assert.ok(amountEq(quote.deposit, '50'));
  assert.ok(amountEq(quote.service_fee, '5'));
  assert.ok(amountEq(quote.total, '205'));
  assert.equal(quote.test_network, true);

  const { request } = await requestAndAccept(stack, listing, { startAt: checkIn });
  const view = await paymentView(stack.guest, request);
  assert.equal(view.state.booking_status, 'AwaitingPayment');
  assert.equal(view.state.payment_status, 'Unpaid');
  assert.ok(amountEq(view.terms.total, '205'));

  const { agreement } = await authorisePayment(ctx(stack.guest), view, stack.service);
  assert.ok(agreement.startsWith('uhCkk'));

  const locked = await executeUntil(stack, request, 'locked');
  assert.equal(locked.state.booking_status, 'Confirmed');
  assert.equal(locked.state.payment_status, 'FundsLocked');
  const lockRave = (await escrowHistory(stack.ops.unyt, locked)).at(-1)!;
  assert.equal(lockRave.outcome, 'locked');
  assert.ok(amountEq(lockRave.locked, '205'), 'the Unyt RAVE itself carries a 205 HHT lock');
  assert.deepEqual(lockRave.problems, []);

  await sendEscrowSignal(ctx(stack.guest), await paymentView(stack.guest, request, v => !!v.state.unyt_agreement), 'checkout');
  const settled = await executeUntil(stack, request, 'settled');
  assert.equal(settled.state.booking_status, 'Completed');
  assert.equal(settled.state.payment_status, 'Settled');

  for (const p of [stack.host, stack.guest, stack.ops]) {
    await until(`${p.name} collects`, async () => (await collectPayouts(p.unyt)).length > 0 || null);
  }
  const end = await balances(stack);
  assert.deepEqual(
    Object.fromEntries(Object.entries(end).map(([k, v]) => [k, Number(v)])),
    { host: 150, guest: -155, 'holohomes-ops': 5 },
    `ledgers after settlement: ${JSON.stringify(end)}`,
  );

  // Running the executor again changes nothing: the escrow is closed.
  const again = await executeUntil(stack, request, 'settled');
  assert.equal((await escrowHistory(stack.ops.unyt, again)).length, 2);
});
