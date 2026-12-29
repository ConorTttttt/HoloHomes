/**
 * The one receipt-writing path (`collectIncoming`): used by the escrow panel, recovery, the
 * executor and the wallet's collect button. A fake Unyt client stands in for the conductor; the
 * live check of Unyt's own refusal is in test/live/09-recovery.test.ts.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectIncoming, collectPayouts } from '../../lib/escrow.ts';
import { completeReceipts } from '../../lib/recovery.ts';
import type { UnytClient, UnytTransaction } from '../../lib/transactor.ts';

const rave = (id: string, agreement = 'uhCkkAgreement'): UnytTransaction =>
  ({ id, details: { RAVE: { smart_agreement: agreement, output: { unyt_allocation: [] } } } }) as unknown as UnytTransaction;

/** A Unyt client whose incoming list shrinks as receipts are written, like the real one. */
function fakeUnyt(incoming: UnytTransaction[], opts: { fail?: (id: string) => Error | null; delayMs?: number } = {}) {
  const pending = new Map(incoming.map(tx => [String(tx.id), tx]));
  const receipts: string[] = [];
  const unyt = {
    getIncomingRaves: async () => [...pending.values()],
    createReceiptFromRave: async (id: string) => {
      if (opts.delayMs) await new Promise(r => setTimeout(r, opts.delayMs));
      const err = opts.fail?.(String(id));
      if (err) throw err;
      if (!pending.has(String(id))) throw new Error('source chain error: no such incoming RAVE');
      pending.delete(String(id));
      receipts.push(String(id));
      return `receipt-${id}`;
    },
  } as unknown as UnytClient;
  return { unyt, receipts, pending };
}

test('collects every incoming payout once and reports nothing left on a second pass', async () => {
  const { unyt, receipts } = fakeUnyt([rave('r1'), rave('r2', 'uhCkkOther')]);
  const first = await collectIncoming(unyt);
  assert.deepEqual(first.collected.map(t => t.id), ['r1', 'r2']);
  const second = await collectIncoming(unyt);
  assert.equal(second.collected.length, 0);
  assert.deepEqual(receipts, ['r1', 'r2'], 'one receipt per RAVE');
});

test('concurrent passes in one app (escrow panel, wallet button, recovery) write one receipt', async () => {
  const { unyt, receipts } = fakeUnyt([rave('r1')], { delayMs: 20 });
  const [panel, wallet, recovery] = await Promise.all([
    completeReceipts({ unyt }, 'uhCkkAgreement'),
    collectIncoming(unyt, { ids: ['r1'] }),
    collectPayouts(unyt),
  ]);
  assert.deepEqual(receipts, ['r1'], 'exactly one receipt written');
  const collectedBy = [panel.length, wallet.collected.length, recovery.length].reduce((a, b) => a + b, 0);
  assert.equal(collectedBy, 1, 'exactly one pass reports collecting it');
  assert.ok(wallet.collected.length === 1 || wallet.already.includes('r1'), 'the wallet reports it collected or already collected');
});

test('a failed receipt counts as already collected only when Unyt no longer lists it', async () => {
  // Another device collected r1 between our read and our write: Unyt refuses, the RAVE is gone.
  const state = fakeUnyt([rave('r1'), rave('r2')], {
    fail: id => {
      if (id === 'r1') {
        state.pending.delete('r1');
        return new Error('refused');
      }
      return id === 'r2' ? new Error('timeout contacting conductor (mentions no receipt)') : null;
    },
  });
  const r = await collectIncoming(state.unyt);
  assert.deepEqual(r.already, ['r1']);
  assert.deepEqual(r.failed.map(f => f.tx.id), ['r2'], 'a RAVE still incoming after an error is a failure');
  assert.equal(r.collected.length, 0);
  await assert.rejects(collectPayouts(state.unyt), /timeout/, 'callers that need every payout see the failure');
});

test('an error that mentions "receipt" is not mistaken for a completed collection', async () => {
  const { unyt } = fakeUnyt([rave('r1')], { fail: () => new Error('receipt validation failed') });
  const r = await collectIncoming(unyt);
  assert.equal(r.already.length, 0);
  assert.equal(r.failed.length, 1);
});

test('asking for specific payouts: ones no longer incoming are reported as already collected', async () => {
  const { unyt, receipts } = fakeUnyt([rave('r1'), rave('r2')]);
  const r = await collectIncoming(unyt, { ids: ['r2', 'gone'] });
  assert.deepEqual(receipts, ['r2'], 'only the requested payout');
  assert.deepEqual(r.already, ['gone']);
});
