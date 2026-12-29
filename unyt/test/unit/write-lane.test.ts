/**
 * Per-cell write lanes (lib/writeLane.ts): one write at a time per chain, the person's writes
 * ahead of background work, identical queued background work run once, reads never queued.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HOLOHOMES_BACKGROUND_WRITES, HOLOHOMES_WRITES, laneCall, WriteLane, WriteLanes } from '../../lib/writeLane.ts';

/** A call that finishes when told to, recording when it ran. */
function gate(log: string[], name: string) {
  let open!: (v: string) => void;
  const done = new Promise<string>(r => (open = r));
  return {
    run: () => {
      log.push(`start ${name}`);
      return done.then(v => (log.push(`end ${name}`), v));
    },
    open: () => open(name),
  };
}
const tick = () => new Promise(r => setImmediate(r));

test('one write at a time; the person jumps queued background work but never preempts the running one', async () => {
  const lane = new WriteLane();
  const log: string[] = [];
  const bg1 = gate(log, 'bg1');
  const bg2 = gate(log, 'bg2');
  const user = gate(log, 'user');
  const p1 = lane.run('background', bg1.run);
  const p2 = lane.run('background', bg2.run);
  const p3 = lane.run('user', user.run);
  await tick();
  assert.deepEqual(log, ['start bg1'], 'only one write in flight');
  bg1.open();
  await p1;
  await tick();
  assert.deepEqual(log.slice(-1), ['start user'], 'the person is next, ahead of queued background work');
  user.open();
  await p3;
  await tick();
  assert.deepEqual(log.slice(-1), ['start bg2']);
  bg2.open();
  await p2;
  await tick(); // the lane records completion just after the caller's promise settles
  assert.equal(lane.stats.completed, 3);
});

test('queued background work with the same key runs once and both callers get its result', async () => {
  const lane = new WriteLane();
  const log: string[] = [];
  const running = gate(log, 'running');
  const first = lane.run('user', running.run);
  let syncs = 0;
  const sync = async () => `sync ${++syncs}`;
  const a = lane.run('background', sync, { coalesce: 'sync' });
  const b = lane.run('background', sync, { coalesce: 'sync' });
  running.open();
  await first;
  assert.deepEqual(await Promise.all([a, b]), ['sync 1', 'sync 1']);
  assert.equal(syncs, 1);
  assert.equal(lane.stats.coalesced, 1);
  // Person-initiated writes are never coalesced.
  let writes = 0;
  await Promise.all([lane.run('user', async () => ++writes), lane.run('user', async () => ++writes)]);
  assert.equal(writes, 2);
});

test('a failed write rejects its caller only, and the lane moves on', async () => {
  const lane = new WriteLane();
  const bad = lane.run('user', async () => {
    throw new Error('source chain head has moved');
  });
  const good = lane.run('background', async () => 'ok');
  await assert.rejects(bad, /head has moved/);
  assert.equal(await good, 'ok');
  // A call that throws synchronously is a rejection too.
  await assert.rejects(lane.run('user', (() => {
    throw new Error('sync throw');
  }) as never), /sync throw/);
  assert.equal(await lane.run('user', async () => 'after'), 'after');
});

test('reads bypass the lane; writes are classified by extern and chain', async () => {
  const lanes = new WriteLanes();
  const log: string[] = [];
  const write = gate(log, 'write');
  const kinds = { writes: HOLOHOMES_WRITES, background: HOLOHOMES_BACKGROUND_WRITES };
  const w = laneCall(lanes, 'rentals:me', 'record_booking_event', kinds, write.run);
  const read = await laneCall(lanes, 'rentals:me', 'get_booking', kinds, async () => 'read while a write runs');
  assert.equal(read, 'read while a write runs');
  // Another chain has its own lane.
  assert.equal(await laneCall(lanes, 'rentals:other', 'record_booking_event', kinds, async () => 'other chain'), 'other chain');
  write.open();
  await w;
  // Without lanes (Node tools, the executor), calls run directly.
  assert.equal(await laneCall(null, 'rentals:me', 'record_booking_event', kinds, async () => 'direct'), 'direct');
  assert.ok(HOLOHOMES_BACKGROUND_WRITES.has('sync_private_messages') && HOLOHOMES_WRITES.has('sync_private_messages'));
  for (const fn of HOLOHOMES_BACKGROUND_WRITES) assert.ok(HOLOHOMES_WRITES.has(fn), `${fn} is a write`);
});

test('the person waits for at most the one write already running, however much background work is queued', async () => {
  let t = 0;
  const lane = new WriteLane(() => t);
  const log: string[] = [];
  const running = gate(log, 'bg0');
  const first = lane.run('background', running.run);
  const queued = Array.from({ length: 50 }, (_, i) => lane.run('background', async () => `bg${i + 1}`, { coalesce: `k${i}` }));
  const user = lane.run('user', async () => 'person');
  t = 100;
  running.open();
  await first;
  assert.equal(await user, 'person');
  assert.equal(lane.stats.maxUserWaitMs, 100, 'waited only for bg0');
  assert.ok(lane.queued <= 50);
  await Promise.all(queued);
});
