/**
 * Minimal reproduction (Holochain 0.7.1 / kitsune2 0.5.1): after a conductor restarts, its first
 * network reads can block for the whole request timeout (60 s) although the only other peer is
 * online and healthy (docs/RESTART_RECOVERY.md, sections 3.1, 3.2 and 7).
 *
 * Two conductors, one bootstrap/relay server, one small DNA (the HoloHomes media DNA: put_chunk /
 * get_chunk, nothing else). A stays up. Each trial: B stops; A writes a new chunk; B starts on the
 * same data; B calls get_chunk for the new chunk once a second until it returns it. Because every
 * join starts at an EMPTY storage arc (kitsune2 core_space `local_agent_join`), B is not an
 * authority right after the restart and its get goes to A over the network. Recorded per trial:
 * every get's duration and outcome (gets overlap: one per second, not waiting for the last), when
 * B's own agent info has a URL, when B declares its full arc again, and A's view of B's addresses.
 * MRE_GATE=1 holds the first get until B's transport knows its own address.
 *
 *   HOLOCHAIN_BIN=.../holochain-0.7.1 MRE_DIR=/mnt/holochain/hh-tmp/<new> \
 *   [MRE_TRIALS=5] [HOLOHOMES_CONDUCTOR_STOP_SIGNAL=SIGINT|SIGTERM] [RUST_LOG=...] \
 *   node --import tsx e2e/mre/restart-first-get.ts
 *
 * Writes <MRE_DIR>/mre-report.json. Conductor configuration is the HoloHomes one (unyt/lib/conductor.ts).
 */
import { randomBytes, createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppWebsocket } from '@holochain/client';
import {
  conductorStopSignal,
  connectApp,
  installApp,
  ownTransportUrl,
  parseAgentInfo,
  startBootstrap,
  startLocalConductor,
  type LocalConductor,
  type ParsedAgentInfo,
} from '../../unyt/lib/conductor.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIR = process.env.MRE_DIR!;
if (!DIR) throw new Error('set MRE_DIR to a NEW directory');
if (existsSync(path.join(DIR, 'mre-report.json'))) throw new Error(`${DIR} was already used`);
mkdirSync(DIR, { recursive: true });
const HAPP = process.env.MRE_HAPP ?? path.join(ROOT, 'dist/holo_airbnb_media_provider.happ');
const TRIALS = Number(process.env.MRE_TRIALS ?? 5);
const SEED = `mre-${randomBytes(6).toString('hex')}`;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

type Node = { name: string; conductor: LocalConductor; app: AppWebsocket; agent: Uint8Array };
async function boot(name: string, bootstrapUrl: string, ports?: { adminPort: number; appPort: number }): Promise<Node> {
  const conductor = await startLocalConductor({ dataDir: path.join(DIR, name), bootstrapUrl, logFile: path.join(DIR, `${name}.log`), ...(ports ?? {}) });
  const existing = (await conductor.admin.listApps({})).find(a => a.installed_app_id === 'mre');
  const agent = existing ? existing.agent_pub_key : await conductor.admin.generateAgentPubKey();
  if (!existing) await installApp(conductor.admin, { appId: 'mre', happPath: HAPP, agentKey: agent, networkSeed: SEED, seedRoles: ['media'] });
  const app = await connectApp(conductor.admin, conductor.appPort, 'mre');
  return { name, conductor, app, agent };
}
const call = <T>(n: Node, fn: string, payload: unknown) => n.app.callZome({ role_name: 'media', zome_name: 'media', fn_name: fn, payload }) as Promise<T>;
const kId = (agent: Uint8Array) => Buffer.from(agent.slice(3, 35)).toString('base64url');
async function own(n: Node) {
  const infos = (await n.conductor.admin.agentInfo({ dna_hashes: null })).map(s => JSON.parse(JSON.parse(s).agentInfo));
  return infos.find(i => i.agent === kId(n.agent) && !i.isTombstone) as { url?: string; storageArc?: unknown } | undefined;
}
async function urlsOf(observer: Node, subject: Node) {
  const infos = (await observer.conductor.admin.agentInfo({ dna_hashes: null })).map(s => JSON.parse(JSON.parse(s).agentInfo));
  return infos.filter(i => i.agent === kId(subject.agent)).map(i => ({ url: i.url ?? null, tombstone: !!i.isTombstone }));
}
const putChunk = async (n: Node) => {
  const bytes = new Uint8Array(randomBytes(1024));
  const sha = createHash('sha256').update(bytes).digest('hex');
  const out = await call<{ sha256: string }>(n, 'put_chunk', { bytes });
  if (out.sha256 !== sha) throw new Error('digest mismatch');
  return sha;
};

const report: Record<string, unknown> = { holochain: process.env.HOLOCHAIN_BIN, stopSignal: conductorStopSignal(), gate: process.env.MRE_GATE === '1', seed: SEED, trials: [] as unknown[] };
const bootstrap = await startBootstrap();
const a = await boot('a', bootstrap.url);
let b = await boot('b', bootstrap.url);
try {
  // Initial sync: B can read a chunk A wrote.
  const first = await putChunk(a);
  for (let i = 0; i < 240; i++) {
    if (await call(b, 'get_chunk', first).catch(() => null)) break;
    await sleep(500);
  }
  for (let t = 0; t < TRIALS; t++) {
    const trial: Record<string, unknown> = { trial: t };
    const oldUrl = (await own(b))?.url ?? null;
    const ports = { adminPort: b.conductor.adminPort, appPort: b.conductor.appPort };
    const stopT = Date.now();
    await b.conductor.stop();
    trial.stop_ms = Date.now() - stopT;
    await sleep(2_000);
    trial.a_view_of_old_b_after_stop = (await urlsOf(a, b)).map(u => ({ ...u, isOld: u.url === oldUrl }));
    const sha = await putChunk(a);
    const launch = Date.now();
    b = await boot('b', bootstrap.url, ports);
    trial.b_answers_ms = Date.now() - launch;
    // MRE_GATE=1: first wait until B's transport knows its own address (the HoloHomes mitigation).
    if (process.env.MRE_GATE === '1') trial.gate = await b.conductor.awaitOwnTransportUrl();
    // Gets are fired once a second WITHOUT waiting for the previous one, so a request lost in
    // transit (it blocks for the whole request timeout) does not hide whether later ones get through.
    const gets: { at: number; ms: number; found: boolean; error: string | null }[] = [];
    const inflight = new Set<Promise<void>>();
    let ownUrlAt: number | null = null;
    let fullArcAt: number | null = null;
    let foundAt: number | null = null;
    while (Date.now() - launch < 300_000) {
      const t0 = Date.now();
      const g = (async () => {
        let found = false;
        let error: string | null = null;
        try {
          found = !!(await call(b, 'get_chunk', sha));
        } catch (e) {
          error = String(e).slice(0, 200);
        }
        gets.push({ at: t0 - launch, ms: Date.now() - t0, found, error });
        if (found && foundAt === null) foundAt = t0 - launch;
      })();
      inflight.add(g);
      void g.finally(() => inflight.delete(g));
      const infos = (await b.conductor.admin.agentInfo({ dna_hashes: null }).catch(() => [])).map(parseAgentInfo).filter((x): x is ParsedAgentInfo => !!x);
      const url = ownTransportUrl(infos, new Set([kId(b.agent)]), b.conductor.spawnedAt);
      if (ownUrlAt === null && url) ownUrlAt = Date.now() - launch;
      const mine = infos.find(i => i.agent === kId(b.agent) && i.url === url);
      if (fullArcAt === null && JSON.stringify(mine?.storageArc) === '[0,4294967295]') fullArcAt = Date.now() - launch;
      if (foundAt !== null && fullArcAt !== null) break;
      await sleep(1_000);
    }
    // Let the stuck requests finish (bounded by the request timeout) so their outcome is recorded.
    await Promise.race([Promise.all([...inflight]), sleep(65_000)]);
    gets.sort((x, y) => x.at - y.at);
    Object.assign(trial, {
      first_found_ms: foundAt,
      // Requests sent before the first one that found the chunk, and how long each blocked.
      lost_before_found: gets.filter(g => foundAt !== null && g.at < foundAt && !g.found).map(g => ({ at: g.at, ms: g.ms, error: g.error })),
      slowest_get_ms: Math.max(...gets.map(g => g.ms)),
      own_url_ms: ownUrlAt,
      full_arc_ms: fullArcAt,
      gets,
    });
    (report.trials as unknown[]).push(trial);
    console.log(JSON.stringify({ trial: t, stop_ms: trial.stop_ms, first_found_ms: trial.first_found_ms, slowest_get_ms: trial.slowest_get_ms, own_url_ms: ownUrlAt, full_arc_ms: fullArcAt }));
    writeFileSync(path.join(DIR, 'mre-report.json'), JSON.stringify(report, null, 2));
    await sleep(20_000);
  }
} finally {
  writeFileSync(path.join(DIR, 'mre-report.json'), JSON.stringify(report, null, 2));
  await b.conductor.stop().catch(() => {});
  await a.conductor.stop().catch(() => {});
  await bootstrap.stop();
}
