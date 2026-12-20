import assert from 'node:assert/strict';
import { test } from 'node:test';
import { awaitOwnTransportUrl, kitsuneAgentIdOf, ownTransportUrl, parseAgentInfo } from '../../lib/conductor.ts';

const key = (fill: number) => {
  const k = new Uint8Array(39);
  k.set([0x84, 0x20, 0x24]);
  k.fill(fill, 3, 35);
  return k;
};
const raw = (agent: string, url: string | null, createdAtMs: number, isTombstone = false) =>
  JSON.stringify({
    agentInfo: JSON.stringify({ agent, space: 's', createdAt: String(createdAtMs * 1000), expiresAt: '0', isTombstone, url, storageArc: null }),
    signature: 'x',
  });

test('only an own agent info signed since start-up gives the own URL', () => {
  const me = kitsuneAgentIdOf(key(1));
  const peer = kitsuneAgentIdOf(key(2));
  const since = 5_000_000;
  const infos = [
    raw(me, 'http://relay/old', since - 30_000),
    raw(peer, 'http://relay/peer', since + 100),
    raw(me, null, since + 200, true),
  ].map(r => parseAgentInfo(r)!);
  assert.equal(ownTransportUrl(infos, new Set([me]), since), null, 'old address, a peer\'s address and a tombstone do not count');
  infos.push(parseAgentInfo(raw(me, 'http://relay/new', since + 1_500))!);
  assert.equal(ownTransportUrl(infos, new Set([me]), since), 'http://relay/new');
  assert.equal(parseAgentInfo('not json'), null);
});

test('the wait is bounded and returns as soon as the address is signed', async () => {
  const me = key(1);
  const since = Date.now();
  let polls = 0;
  const admin = {
    listApps: async () => [{ agent_pub_key: me }],
    agentInfo: async () => (++polls >= 3 ? [raw(kitsuneAgentIdOf(me), 'http://relay/new', Date.now())] : []),
  };
  const ok = await awaitOwnTransportUrl(admin as never, since, { timeoutMs: 2_000, intervalMs: 10 });
  assert.equal(ok.url, 'http://relay/new');
  assert.equal(polls, 3);

  const never = { listApps: async () => [{ agent_pub_key: me }], agentInfo: async () => [] };
  const t0 = Date.now();
  const late = await awaitOwnTransportUrl(never as never, since, { timeoutMs: 100, intervalMs: 10 });
  assert.equal(late.url, null);
  assert.ok(Date.now() - t0 < 1_000);

  const empty = await awaitOwnTransportUrl({ listApps: async () => [], agentInfo: async () => [] } as never, since);
  assert.deepEqual([empty.url, empty.ms < 100], [null, true], 'no agents: nothing to wait for');
});

test('warm-up: a lost first read does not hold the start-up; later probes overlap it', async () => {
  const { firstAnswer } = await import('../../lib/conductor.ts');
  let n = 0;
  // The first probe never answers (a lost request); the second fails fast; the third answers.
  const r = await firstAnswer(
    () => {
      n++;
      if (n === 1) return new Promise<string>(() => {});
      if (n === 2) return Promise.reject(new Error('not yet'));
      return Promise.resolve('ok');
    },
    { everyMs: 20, maxMs: 1_000 },
  );
  assert.deepEqual([r.answered, r.value, r.attempts, r.unanswered], [true, 'ok', 3, 1]);
  assert.ok(r.ms < 500);
  const never = await firstAnswer(() => new Promise<string>(() => {}), { everyMs: 20, maxMs: 100 });
  assert.equal(never.answered, false);
  assert.ok(never.attempts >= 4 && never.attempts <= 7, String(never.attempts));
  // A cell still starting fails fast: retried quickly, not after the 3 s cadence.
  let k = 0;
  const fast = await firstAnswer(() => (++k < 4 ? Promise.reject(new Error('cell starting')) : Promise.resolve(k)), { everyMs: 10_000, maxMs: 5_000, retryAfterErrorMs: 5 });
  assert.deepEqual([fast.answered, fast.value, fast.unanswered], [true, 4, 0]);
  assert.ok(fast.ms < 1_000, String(fast.ms));
});

test('full arc counts only infos signed since start-up, in every space the agent joined', async () => {
  const { ownFullArc } = await import('../../lib/conductor.ts');
  const me = kitsuneAgentIdOf(key(1));
  const since = 9_000_000;
  const info = (arc: unknown, createdAtMs: number, space = 's') =>
    parseAgentInfo(JSON.stringify({ agentInfo: JSON.stringify({ agent: me, space, createdAt: String(createdAtMs * 1000), expiresAt: '0', isTombstone: false, url: 'http://r/x', storageArc: arc }), signature: 'x' }))!;
  const FULL = [0, 4294967295];
  assert.equal(ownFullArc([info(FULL, since - 60_000)], new Set([me]), since), false, 'the last run\'s full arc does not count');
  assert.equal(ownFullArc([info(null, since + 1_000)], new Set([me]), since), false, 'a new join starts empty');
  assert.equal(ownFullArc([info(FULL, since + 3_000), info(null, since + 1_000, 'unyt')], new Set([me]), since), false, 'one space still empty');
  assert.equal(ownFullArc([info(FULL, since + 3_000), info(FULL, since + 2_000, 'unyt')], new Set([me]), since), true);
  assert.equal(ownFullArc([], new Set(), since), false);
});
