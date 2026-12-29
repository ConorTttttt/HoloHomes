import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeHashToBase64 } from '@holochain/client';
import { collectNetworkFacts, deriveNetworkPhase, describeNetworkHealth, kitsuneAgentId, NetworkHealthMonitor, type NetworkFacts } from '../lib/network-health.ts';

const ready: NetworkFacts = {
  conductorRunning: true,
  cellsReady: true,
  websocketConnected: true,
  ownUrl: 'http://relay/abc',
  peersKnown: 2,
  fullArc: true,
  unresponsivePeers: 0,
};

test('a connected websocket alone is never reported as network-ready', () => {
  const phases = [
    [{ ...ready, conductorRunning: false }, 'offline'],
    [{ ...ready, cellsReady: false }, 'process_running'],
    [{ ...ready, websocketConnected: false }, 'cell_ready'],
    [{ ...ready, ownUrl: null }, 'joining'],
    [{ ...ready, peersKnown: 0 }, 'discovering_peers'],
    [{ ...ready, fullArc: false }, 'synchronising'],
    [{ ...ready, unresponsivePeers: 1 }, 'degraded'],
    [ready, 'operational'],
  ] as const;
  for (const [facts, phase] of phases) assert.equal(deriveNetworkPhase(facts), phase, JSON.stringify(facts));
  for (const p of ['offline', 'process_running', 'cell_ready', 'joining', 'discovering_peers', 'synchronising'] as const) {
    const facts = phases.find(([, ph]) => ph === p)![0];
    assert.equal(describeNetworkHealth(facts).networkReady, false, p);
  }
  assert.equal(describeNetworkHealth(ready).networkReady, true);
  assert.equal(describeNetworkHealth({ ...ready, unresponsivePeers: 1 }).networkReady, true);
});

function key(fill: number) {
  const k = new Uint8Array(39);
  k.set([0x84, 0x20, 0x24]);
  k.fill(fill, 3, 35);
  return k;
}
const info = (agent: string, url: string | null, arc: unknown, isTombstone = false, createdAtMs = 0) =>
  JSON.stringify({
    agentInfo: JSON.stringify({ agent, url, storageArc: arc, isTombstone, createdAt: String(createdAtMs * 1000), expiresAt: '2' }),
    signature: 'x',
  });

test('facts come from the conductor: own URL and arc, live peers only, unresponsive marks', async () => {
  const me = encodeHashToBase64(key(1));
  const meK = kitsuneAgentId(me);
  const other = kitsuneAgentId(encodeHashToBase64(key(2)));
  const gone = kitsuneAgentId(encodeHashToBase64(key(3)));
  const admin = {
    agentInfo: async () => [info(meK, 'http://r/me', null), info(other, 'http://r/o', [0, 4294967295]), info(gone, null, null, true)],
    peerMetaInfo: async ({ url }: { url: string }) => (url === 'http://r/o' ? { dna: { 'root:unresponsive': { meta_value: '1', expires_at: null } } } : {}),
  };
  const f = await collectNetworkFacts(admin as never, me, { conductorRunning: true, cellsReady: true, websocketConnected: true });
  assert.deepEqual(f, { conductorRunning: true, cellsReady: true, websocketConnected: true, ownUrl: 'http://r/me', peersKnown: 1, fullArc: false, unresponsivePeers: 1 });
  assert.equal(deriveNetworkPhase(f), 'synchronising', 'an empty own arc after a restart is synchronising, not operational');
});

test('after a restart the previous run\'s own address does not count as joined', async () => {
  const me = encodeHashToBase64(key(1));
  const meK = kitsuneAgentId(me);
  const started = 1_000_000;
  let fresh = false;
  const admin = {
    agentInfo: async () => [
      // The peer store still holds the last run's info: full arc, dead address.
      info(meK, 'http://r/old', [0, 4294967295], false, started - 60_000),
      ...(fresh ? [info(meK, 'http://r/new', null, false, started + 2_000)] : []),
    ],
    peerMetaInfo: async () => ({}),
  };
  const base = { conductorRunning: true, cellsReady: true, websocketConnected: true };
  const before = await collectNetworkFacts(admin as never, me, base, started);
  assert.equal(before.ownUrl, null);
  assert.equal(before.fullArc, false);
  assert.equal(deriveNetworkPhase(before), 'joining');
  fresh = true;
  const after = await collectNetworkFacts(admin as never, me, base, started);
  assert.equal(after.ownUrl, 'http://r/new');
  assert.equal(after.fullArc, false, 'a new join starts at an empty arc');
});

test('network checks never overlap and are reused briefly', async () => {
  let calls = 0;
  let release!: () => void;
  let clock = 0;
  const m = new NetworkHealthMonitor(
    () => {
      calls++;
      return new Promise(r => (release = () => r(describeNetworkHealth(ready, clock))));
    },
    3_000,
    () => clock,
  );
  const a = m.get();
  const b = m.get();
  assert.equal(calls, 1);
  release();
  assert.equal((await a).phase, 'operational');
  assert.equal(await b, await a);
  clock = 1_000;
  await m.get();
  assert.equal(calls, 1, 'reused within the interval');
  clock = 4_000;
  const c = m.get();
  release();
  await c;
  assert.equal(calls, 2);
});
