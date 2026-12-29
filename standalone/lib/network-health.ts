/**
 * Distributed-network readiness, separate from "the local app websocket is connected"
 * (docs/RESTART_RECOVERY.md, section "Connection phases").
 *
 * A websocket to the local conductor proves only that the conductor answers. Whether this
 * participant can reach anyone, and whether its own store is trustworthy for reads, are separate
 * facts the launcher reads from the conductor's admin API:
 *
 *   own agent info with a URL     relay registered, agent info signed (joined the network)
 *   other agents known            peer discovery through the bootstrap server or gossip
 *   own declared storage arc      kitsune2 0.5.1 starts every join (restarts included) at an EMPTY
 *                                 arc and declares its full arc only after a gossip round matched a
 *                                 peer. Until then this node is no authority: peers do not publish
 *                                 to it and its reads go to the network (synchronising)
 *   unresponsive marks            peers this node currently skips after a failed connection
 *
 * Read only; never changes conductor state, never touches participant data.
 */
import { decodeHashFromBase64, type AdminWebsocket } from '@holochain/client';
import { ownTransportUrl, parseAgentInfo, type ParsedAgentInfo } from '../../unyt/lib/conductor.ts';

export type NetworkPhase =
  | 'offline' // no conductor process answering
  | 'process_running' // conductor up, cells not answering yet
  | 'cell_ready' // cells answer; no app websocket for the page yet
  | 'websocket_connected' // the page is connected to the local conductor (network not yet known)
  | 'joining' // no own transport URL yet (relay registration, agent info)
  | 'discovering_peers' // joined, no other participant known yet
  | 'synchronising' // peers known, own arc not yet declared full: reads go out, may be slow
  | 'operational' // full arc, every known peer reachable
  | 'degraded'; // full arc, but some known peers are being skipped as unresponsive

export interface NetworkFacts {
  conductorRunning: boolean;
  cellsReady: boolean;
  /** The page's app websocket (known to the browser, not the launcher). */
  websocketConnected: boolean;
  ownUrl: string | null;
  /** Live (non-tombstone) agent infos of other agents, all spaces. */
  peersKnown: number;
  /** Every own agent declares a full storage arc. */
  fullArc: boolean;
  /** Other agents' URLs this node has marked unresponsive. */
  unresponsivePeers: number;
}

export interface NetworkHealth extends NetworkFacts {
  phase: NetworkPhase;
  label: string;
  /** True once reads and writes can be expected to reach others promptly. */
  networkReady: boolean;
  checkedAt: number;
}

const LABELS: Record<NetworkPhase, string> = {
  offline: 'Offline: the local HoloHomes node is not running',
  process_running: 'Starting: the local node is running, its cells are not ready yet',
  cell_ready: 'Local node ready; connecting this page',
  websocket_connected: 'Connected to your local node; checking the network',
  joining: 'Joining the network (registering with the relay)',
  discovering_peers: 'Looking for other participants',
  synchronising: 'Synchronising with the network: new records may take a moment to appear',
  operational: 'Connected to the network',
  degraded: 'Connected, but some participants are not reachable right now',
};

/** Pure: the phase for a set of facts (unit-tested). */
export function deriveNetworkPhase(f: NetworkFacts): NetworkPhase {
  if (!f.conductorRunning) return 'offline';
  if (!f.cellsReady) return 'process_running';
  if (!f.websocketConnected) return 'cell_ready';
  if (!f.ownUrl) return 'joining';
  if (f.peersKnown === 0) return 'discovering_peers';
  if (!f.fullArc) return 'synchronising';
  if (f.unresponsivePeers > 0) return 'degraded';
  return 'operational';
}

export function describeNetworkHealth(f: NetworkFacts, checkedAt = Date.now()): NetworkHealth {
  const phase = deriveNetworkPhase(f);
  return { ...f, phase, label: LABELS[phase], networkReady: phase === 'operational' || phase === 'degraded', checkedAt };
}

/** kitsune2's agent id for a Holochain agent key: its 32 core bytes, base64url, no padding. */
export function kitsuneAgentId(agentPubKeyB64: string): string {
  return Buffer.from(decodeHashFromBase64(agentPubKeyB64).slice(3, 35)).toString('base64url');
}

/** kitsune2 serialises a full arc as [0, u32::MAX]. */
const isFullArc = (arc: unknown) => Array.isArray(arc) && arc.length === 2 && arc[0] === 0 && arc[1] === 0xffffffff;

/** Reads the network facts for `agentPubKey` from the conductor (agent infos and peer meta). */
export async function collectNetworkFacts(
  admin: Pick<AdminWebsocket, 'agentInfo' | 'peerMetaInfo'>,
  agentPubKey: string,
  base: Pick<NetworkFacts, 'conductorRunning' | 'cellsReady' | 'websocketConnected'>,
  /**
   * When this conductor process started: the peer store keeps the previous run's own agent
   * infos, whose address died with that process, so only infos signed since then count.
   */
  sinceMs = 0,
): Promise<NetworkFacts> {
  const me = kitsuneAgentId(agentPubKey);
  const infos = (await admin.agentInfo({ dna_hashes: null })).map(parseAgentInfo).filter((x): x is ParsedAgentInfo => !!x && !x.tombstone);
  const ownUrl = ownTransportUrl(infos, new Set([me]), sinceMs);
  const mine = infos.filter(i => i.agent === me && i.createdAtMs >= sinceMs - 1_000);
  const others = infos.filter(i => i.agent !== me);
  const fullArc = mine.length > 0 && mine.every(i => isFullArc(i.storageArc));
  const urls = [...new Set(others.map(i => i.url).filter((u): u is string => !!u))];
  let unresponsive = 0;
  for (const url of urls) {
    const meta = await admin.peerMetaInfo({ url }).catch(() => ({}));
    if (Object.values(meta as Record<string, Record<string, unknown>>).some(perDna => Object.keys(perDna).some(k => k.includes('unresponsive')))) unresponsive++;
  }
  return { ...base, ownUrl, peersKnown: new Set(others.map(i => i.agent)).size, fullArc, unresponsivePeers: unresponsive };
}

/**
 * One check at a time, reused for `minIntervalMs`: a page polling every few seconds, or several
 * tabs, never stack admin calls on a conductor that is busy recovering.
 */
export class NetworkHealthMonitor {
  private inflight: Promise<NetworkHealth> | null = null;
  private last: NetworkHealth | null = null;
  private readonly check: () => Promise<NetworkHealth>;
  private readonly minIntervalMs: number;
  private readonly now: () => number;
  constructor(check: () => Promise<NetworkHealth>, minIntervalMs = 3_000, now: () => number = Date.now) {
    this.check = check;
    this.minIntervalMs = minIntervalMs;
    this.now = now;
  }
  get(): Promise<NetworkHealth> {
    if (this.last && this.now() - this.last.checkedAt < this.minIntervalMs) return Promise.resolve(this.last);
    if (this.inflight) return this.inflight;
    this.inflight = this.check()
      .then(h => (this.last = h))
      .finally(() => {
        this.inflight = null;
      });
    return this.inflight;
  }
}
