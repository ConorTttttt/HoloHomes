/**
 * Preflight for one machine of a supervised HoloHomes Test network (docs/PHYSICAL_NETWORK_TEST.md).
 * Checks, without starting or changing anything, that this machine can run its role:
 *
 *   npm run preflight -w unyt -- --role operator --happ <dir>/holo_airbnb.happ --data <dir> [--listen 0.0.0.0:47300]
 *   npm run preflight -w unyt -- --role host  --network network.json --happ <dir>/holo_airbnb.happ --data <dir>
 *   npm run preflight -w unyt -- --role guest --network network.json --happ <dir>/holo_airbnb.happ --data <dir>
 *
 * Runtime (Node, Holochain 0.7.1, the bootstrap server on the operator), the distributed artefacts
 * (SHA256SUMS, the build manifest, the canonical DNA identity), the pinned Unyt hApp, free storage
 * and memory, the clock, the network (bootstrap reachable from a participant; listen port free on the
 * operator) and the data directory (new, or of this network and build).
 *
 * Read-only: it opens no conductor, never writes into --data, and prints no keys. Exit code 1 if
 * any check fails; warnings do not fail. `--json` prints the results as JSON.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statfsSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { resolveHolochainBin } from '../lib/conductor.ts';
import { UNYT_DIR, UNYT_HAPP } from '../lib/library.ts';
import { identityFile } from '../../scripts/dna-identity.mjs';

const REPO_ROOT = path.resolve(UNYT_DIR, '..');
const SUPPORTED_HOLOCHAIN = '0.7.1';
const MIN_NODE_MAJOR = 24;
const MIN_FREE_DISK_GB = 2;
const MIN_FREE_MEM_GB = 1.5;

const fromCaller = (p: string) => path.resolve(process.env.INIT_CWD ?? process.cwd(), p);
const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const flag = (name: string) => process.argv.includes(name);

type Status = 'pass' | 'warn' | 'fail';
interface Check {
  check: string;
  status: Status;
  detail: string;
}
const results: Check[] = [];
const record = (check: string, status: Status, detail: string) => results.push({ check, status, detail });
const sha256File = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');
const tryRun = (cmd: string, args: string[]) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 }).trim();
  } catch {
    return null;
  }
};
const readJson = (f: string) => JSON.parse(readFileSync(f, 'utf8'));
const short = (h: string | null | undefined) => (h ? `${h.slice(0, 12)}…` : 'none');

const role = arg('--role');
if (!role || !['operator', 'host', 'guest'].includes(role)) {
  console.error('usage: npm run preflight -w unyt -- --role operator|host|guest --happ <file> --data <dir> [--network network.json] [--manifest <file>] [--listen host:port] [--json]');
  process.exit(2);
}
const participant = role !== 'operator';

// ── Runtime ────────────────────────────────────────────────────────────────────────────────
const nodeMajor = Number(process.versions.node.split('.')[0]);
record('Node.js', nodeMajor >= MIN_NODE_MAJOR ? 'pass' : 'fail', `${process.versions.node} (needs ${MIN_NODE_MAJOR} or later)`);

const holochainBin = resolveHolochainBin();
const hcVersion = tryRun(holochainBin, ['--version'])?.replace(/^holochain /, '') ?? null;
record(
  'Holochain conductor',
  hcVersion === SUPPORTED_HOLOCHAIN ? 'pass' : 'fail',
  hcVersion
    ? `${hcVersion}${hcVersion === SUPPORTED_HOLOCHAIN ? '' : ` (needs ${SUPPORTED_HOLOCHAIN}: run inside \`nix develop\`, or set HOLOCHAIN_BIN; scripts/install-holochain-0.7.1.sh installs it)`}`
    : `no working conductor at "${holochainBin}" (needs ${SUPPORTED_HOLOCHAIN}: \`nix develop\`, or HOLOCHAIN_BIN)`,
);

if (!participant) {
  const bootstrap = tryRun('kitsune2-bootstrap-srv', ['--help']);
  record('Bootstrap and relay server', bootstrap !== null ? 'pass' : 'fail', bootstrap !== null ? 'kitsune2-bootstrap-srv found' : 'kitsune2-bootstrap-srv is not on PATH (it is in `nix develop`)');
}

const uiDeps = existsSync(path.join(REPO_ROOT, 'node_modules', 'vite')) && existsSync(path.join(REPO_ROOT, 'node_modules', '@holochain', 'client'));
record('Dependencies installed', uiDeps ? 'pass' : 'fail', uiDeps ? 'node_modules present' : 'run `npm ci` in the checkout');

// ── Unyt ───────────────────────────────────────────────────────────────────────────────────
// The digests fetch-unyt.sh pins are the ones Unyt publishes for the release.
const fetchScript = readFileSync(path.join(UNYT_DIR, 'devnet', 'fetch-unyt.sh'), 'utf8');
const pinned = (name: string) => fetchScript.match(new RegExp(`^${name}="([^"]+)"`, 'm'))?.[1] ?? null;
const unytTag = pinned('UNYT_TAG');
if (!existsSync(UNYT_HAPP)) {
  record('Unyt hApp', 'fail', `not fetched: run \`npm run fetch -w unyt\` (downloads Unyt ${unytTag} and checks its sha256)`);
} else {
  const ok = sha256File(UNYT_HAPP) === pinned('HAPP_SHA256');
  record('Unyt hApp', ok ? 'pass' : 'fail', ok ? `${unytTag}, sha256 matches the pinned release` : `unyt/vendor/unyt.happ is not Unyt ${unytTag}: run \`npm run fetch -w unyt\` again`);
}
const library = path.join(UNYT_DIR, 'vendor', 'smart_agreement_library');
if (!participant) {
  const head = tryRun('git', ['-C', library, 'rev-parse', 'HEAD']);
  const want = pinned('LIBRARY_COMMIT');
  record('Unyt agreement library', head === want ? 'pass' : 'fail', head === want ? `at ${want!.slice(0, 7)}` : 'missing or not at the pinned commit: run `npm run fetch -w unyt`');
}

// ── Distributed HoloHomes artefacts ────────────────────────────────────────────────────────
// release/dna-identity.json unless an experimental identity is declared (scripts/dna-identity.mjs).
const canonical = readJson(identityFile()) as { dnaHash: string; dnaVersion: string };
const happ = fromCaller(arg('--happ') ?? path.join(REPO_ROOT, 'dist', 'holo_airbnb.happ'));
let happSha: string | null = null;
if (!existsSync(happ)) {
  record('HoloHomes hApp', 'fail', `no hApp at ${arg('--happ') ?? 'dist/holo_airbnb.happ'}: pass --happ <distributed holo_airbnb.happ>`);
} else {
  happSha = sha256File(happ);
  // Beside the hApp (a canonical build directory) or one level up (the distribution package).
  const sums = [path.dirname(happ), path.dirname(path.dirname(happ))].map(d => path.join(d, 'SHA256SUMS')).find(f => existsSync(f));
  if (sums) {
    const bad: string[] = [];
    let n = 0;
    for (const line of readFileSync(sums, 'utf8').split('\n')) {
      const m = line.match(/^([0-9a-f]{64})\s+\*?(.+)$/);
      if (!m) continue;
      n++;
      const f = path.join(path.dirname(sums), m[2]);
      if (!existsSync(f) || sha256File(f) !== m[1]) bad.push(m[2]);
    }
    record('SHA256SUMS', bad.length ? 'fail' : 'pass', bad.length ? `mismatch or missing: ${bad.join(', ')}` : `${n} files match`);
  } else {
    record('SHA256SUMS', 'warn', 'no SHA256SUMS beside the hApp or in the package; checked against the manifest only');
  }
  const manifestFile = arg('--manifest') ? fromCaller(arg('--manifest')!) : path.join(path.dirname(happ), 'holohomes-manifest.json');
  if (!existsSync(manifestFile)) {
    record('Build manifest', participant ? 'warn' : 'fail', participant ? 'no holohomes-manifest.json beside the hApp; the network checks the hApp sha256' : 'the operator needs holohomes-manifest.json beside the hApp, or --manifest');
  } else {
    const m = readJson(manifestFile);
    const matches = m.happ?.sha256 === happSha;
    record('Build manifest', matches ? 'pass' : 'fail', matches ? `version ${m.application?.version}, commit ${short(m.source?.commit)}, build ${m.buildConfig?.id}` : `the hApp (sha256 ${short(happSha)}) is not the one the manifest describes (${short(m.happ?.sha256)})`);
    const dnaOk = m.dna?.hash === canonical.dnaHash;
    record('Canonical DNA', dnaOk ? 'pass' : 'fail', dnaOk ? `${canonical.dnaHash} (${canonical.dnaVersion})` : `manifest DNA ${m.dna?.hash} is not the canonical ${canonical.dnaHash} (release/dna-identity.json)`);
    // The tools and UI come from this checkout; they should be the release's.
    const head = tryRun('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD']);
    if (m.source?.commit && head) {
      record('Checkout', head === m.source.commit ? 'pass' : 'warn', head === m.source.commit ? `at the release commit ${short(head)}` : `at ${short(head)}, the hApp was built from ${short(m.source.commit)}: check out the release commit (git checkout ${m.source.commit.slice(0, 12)})`);
    }
    const needs = m.supportedConductor?.holochain;
    if (needs && hcVersion && needs !== hcVersion) record('Conductor for this build', 'fail', `the build supports Holochain ${needs}; this machine has ${hcVersion}`);
  }
}

// ── Network description (participants) ─────────────────────────────────────────────────────
let network: { schema?: number; name?: string; bootstrapUrl?: string; networkSeed?: string; holohomes?: { happSha256?: string; dnaIdentity?: string | null } } | null = null;
if (participant) {
  const nf = arg('--network') ? fromCaller(arg('--network')!) : null;
  if (!nf || !existsSync(nf)) {
    record('network.json', 'fail', 'pass --network <the operator’s network.json>');
  } else {
    network = readJson(nf);
    if ((network!.schema ?? 1) < 2 || !network!.holohomes) {
      record('network.json', 'fail', 'created before canonical builds (format 1); ask the operator for the current network.json');
    } else {
      const sameHapp = happSha !== null && network!.holohomes.happSha256 === happSha;
      const sameDna = network!.holohomes.dnaIdentity === canonical.dnaHash;
      record('network.json', sameHapp && sameDna ? 'pass' : 'fail', [
        `${network!.name ?? 'network'}`,
        sameHapp ? 'hApp matches' : `hApp differs (network runs ${short(network!.holohomes.happSha256)}, this machine has ${short(happSha)})`,
        sameDna ? 'canonical DNA' : `network DNA ${network!.holohomes.dnaIdentity} is not the canonical ${canonical.dnaHash}`,
      ].join('; '));
    }
  }
}

// ── Storage, memory, clock ─────────────────────────────────────────────────────────────────
const dataDir = fromCaller(arg('--data') ?? path.join(UNYT_DIR, '.devnet', participant ? `node-${role}` : 'node-operator'));
{
  // The nearest existing ancestor: the directory may not exist yet.
  let probe = dataDir;
  while (!existsSync(probe)) probe = path.dirname(probe);
  const s = statfsSync(probe);
  const freeGb = (s.bavail * s.bsize) / 1024 ** 3;
  record('Free storage', freeGb >= MIN_FREE_DISK_GB ? 'pass' : freeGb >= 1 ? 'warn' : 'fail', `${freeGb.toFixed(1)} GB free where --data lives (allow ${MIN_FREE_DISK_GB} GB)`);
  // MemAvailable counts reclaimable cache; os.freemem() does not.
  const meminfo = existsSync('/proc/meminfo') ? readFileSync('/proc/meminfo', 'utf8').match(/^MemAvailable:\s+(\d+) kB/m) : null;
  const availGb = meminfo ? Number(meminfo[1]) / 1024 ** 2 : os.freemem() / 1024 ** 3;
  record('Free memory', availGb >= MIN_FREE_MEM_GB ? 'pass' : 'warn', `${availGb.toFixed(1)} GB available (a conductor uses about ${MIN_FREE_MEM_GB} GB)`);
}

// ── Data directory: new, or this network's ────────────────────────────────────────────────
{
  const marker = path.join(dataDir, 'holohomes-node.json');
  const descriptor = path.join(dataDir, 'network.json');
  const shown = arg('--data') ?? path.relative(process.env.INIT_CWD ?? process.cwd(), dataDir);
  if (!existsSync(dataDir) || !existsSync(path.join(dataDir, 'conductor'))) {
    record('Data directory', 'pass', `${shown}: new (this machine's identity and storage will be created there)`);
  } else if (participant && existsSync(marker)) {
    const m = readJson(marker);
    const same = network && m.networkSeed === network.networkSeed && m.happSha256 === network.holohomes?.happSha256 && m.name === role;
    const sameNetwork = network && m.networkSeed === network.networkSeed && m.happSha256 === network.holohomes?.happSha256;
    record(
      'Data directory',
      same ? 'pass' : 'fail',
      same
        ? `${shown}: this machine's ${role} on this network (it will be reused)`
        : sameNetwork
          ? `${shown} is the ${m.name}'s on this network: each participant has its own identity and --data directory`
          : `${shown} belongs to ${m.name} on another network or build: keep it, and use a new --data directory`,
    );
  } else if (!participant && existsSync(descriptor)) {
    const d = readJson(descriptor);
    const same = d.holohomes?.happSha256 === happSha;
    record('Data directory', same ? 'pass' : 'fail', same ? `${shown}: an existing network of this build (it will be restarted, same seed ${d.networkSeed})` : `${shown} holds a network of another build: keep it, and use a new --data directory`);
  } else {
    record('Data directory', 'fail', `${shown} holds a conductor that cannot be identified (from before canonical builds): keep it, and use a new --data directory`);
  }
}

// ── Network reachability ───────────────────────────────────────────────────────────────────
const portFree = (host: string, port: number) =>
  new Promise<boolean>(resolve => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, host, () => srv.close(() => resolve(true)));
  });

async function main() {
  if (!participant) {
    const [host, port] = (arg('--listen') ?? '0.0.0.0:47300').split(':');
    const free = await portFree(host, Number(port));
    record('Listen port', free ? 'pass' : 'fail', free ? `${host}:${port} is free (open it in the firewall for the test machines only)` : `${host}:${port} is in use: is the operator already running?`);
    for (const p of [5173]) {
      const f = await portFree('127.0.0.1', p);
      record(`UI port ${p}`, f ? 'pass' : 'warn', f ? 'free' : 'in use (Vite picks the next free port; use the URL it prints)');
    }
  } else if (network?.bootstrapUrl) {
    const t0 = Date.now();
    try {
      const res = await fetch(`${network.bootstrapUrl.replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(5_000) });
      const ms = Date.now() - t0;
      record('Bootstrap and relay reachable', res.ok ? 'pass' : 'fail', `${network.bootstrapUrl} answered ${res.status} in ${ms} ms`);
      // Holochain records carry timestamps, and payment deadlines are checked against them.
      const date = res.headers.get('date');
      if (date) {
        const skew = Math.round((Date.now() - (new Date(date).getTime() + ms / 2)) / 1000);
        record('Clock', Math.abs(skew) <= 30 ? 'pass' : 'warn', `${skew >= 0 ? '+' : ''}${skew} s against the operator (keep within 30 s: enable time synchronisation)`);
      }
    } catch (e) {
      record('Bootstrap and relay reachable', 'fail', `${network.bootstrapUrl} did not answer (${(e as Error).name}): is the operator running, and is TCP to its port open from this machine?`);
    }
    const f = await portFree('127.0.0.1', 5173);
    record('UI port 5173', f ? 'pass' : 'warn', f ? 'free' : 'in use (Vite picks the next free port; use the URL it prints)');
  }

  if (flag('--json')) {
    console.log(JSON.stringify({ schema: 'holohomes-preflight/1', role, at: new Date().toISOString(), results }, null, 2));
  } else {
    const mark = { pass: 'PASS', warn: 'WARN', fail: 'FAIL' } as const;
    console.log(`HoloHomes preflight (${role})`);
    for (const r of results) console.log(`  ${mark[r.status]}  ${r.check.padEnd(30)} ${r.detail}`);
    const fails = results.filter(r => r.status === 'fail').length;
    const warns = results.filter(r => r.status === 'warn').length;
    console.log(fails ? `\n${fails} check(s) failed: fix them before starting.` : `\nReady${warns ? ` (${warns} warning(s))` : ''}.`);
  }
  process.exit(results.some(r => r.status === 'fail') ? 1 : 0);
}

await main();
