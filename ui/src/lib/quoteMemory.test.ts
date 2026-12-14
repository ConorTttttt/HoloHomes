import test from 'node:test';
import assert from 'node:assert/strict';
import { quoteChanges, quoteMemoryKey, rememberShownQuote, shownQuote } from './quoteMemory';

function memoryStorage() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
}
const quote = { currency: 'HHT-EUR', accommodation: '359.96', deposit: '89.99', service_fee: '4.5', total: '454.45' };

test('a shown quote is remembered per identity and request', () => {
  const storage = memoryStorage();
  rememberShownQuote('agentA', 'req1', quote, storage, 1);
  assert.deepEqual(shownQuote('agentA', 'req1', storage), { ...quote, shownAt: 1 });
  assert.equal(shownQuote('agentB', 'req1', storage), null, 'another identity never sees it');
  assert.equal(shownQuote('agentA', 'req2', storage), null);
  assert.ok(storage.data.has(quoteMemoryKey('agentA')));
});

test('identical signed terms show no change, compared exactly (trailing zeros do not count)', () => {
  assert.deepEqual(quoteChanges(quote, { ...quote, service_fee: '4.50', total: '454.450000' }), []);
});

test('every changed part is reported, so the guest sees the updated breakdown before paying', () => {
  const terms = { ...quote, service_fee: '5', total: '454.95' };
  assert.deepEqual(quoteChanges(quote, terms), [
    { part: 'service_fee', was: '4.5', now: '5' },
    { part: 'total', was: '454.45', now: '454.95' },
  ]);
  assert.deepEqual(quoteChanges(quote, { ...quote, currency: 'HHT-GBP' })[0], { part: 'currency', was: 'HHT-EUR', now: 'HHT-GBP' });
});

test('memory is bounded and keeps the most recent quotes; unreadable data is ignored', () => {
  const storage = memoryStorage();
  for (let i = 0; i < 60; i++) rememberShownQuote('a', `r${i}`, quote, storage, i);
  assert.equal(shownQuote('a', 'r0', storage), null);
  assert.ok(shownQuote('a', 'r59', storage));
  storage.setItem(quoteMemoryKey('b'), 'not json');
  assert.equal(shownQuote('b', 'r1', storage), null);
});
