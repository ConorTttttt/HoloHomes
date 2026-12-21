#!/usr/bin/env node
/**
 * HoloHomes local full demo (docs/LOCAL_FULL_DEMO.md): one isolated test community on this computer,
 * run by the production desktop application and the real network tools, so one person can try
 * HoloHomes end to end as a host and as a guest.
 *
 *   npm run demo:full     create the community (first time) or resume it, then open both windows
 *   npm run demo:status   what is running, the community, the participants and the test dates
 *   npm run demo:stop     stop everything cleanly (desktops first, operator last); data is kept
 *   npm run demo:resume   start a stopped demo again on the same data
 *   npm run demo:reset    delete THIS demo's data after an explicit confirmation
 *
 * Components (each its own conductor, keystore, agent key and storage; nothing shared but the
 * community's bootstrap/relay server on 127.0.0.1):
 *
 *   operator        community operator: bootstrap/relay server, Unyt progenitor, escrow executor
 *                   (unyt/devnet/network-node.ts operator; the executor runs in the operator's
 *                   conductor because a lock can name only the one executor key)
 *   media           independent shared-photo provider (network-node.ts media-provider)
 *   sample          optional sample host with an example listing (--sample-listings)
 *   host, guest     the packaged HoloHomes desktop app, each with its own --data-dir
 *
 * Every component runs as a named, memory-capped systemd user service (hh-demo-<id>-<component>),
 * so it survives the terminal closing and is stopped by name only. Nothing outside the demo
 * directory is read for writing, and no other network, identity or keystore is touched.
 *
 * TEST NETWORK ONLY: HHT test credits have no monetary value.
 */
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statfsSync, writeFileSync, lstatSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const STATE_FILE = 'holohomes-demo.json';
const STATE_SCHEMA = 1;
const UNYT_SHA256 = 'e8a283195718bbad94d746ab31cf9a67d452f593ebb67bd8697c36d9aaf72dcd';
const GiB = 1024 ** 3;

const argv = process.argv.slice(2);
const command = argv[0] ?? 'help';
const flag = name => argv.includes(name);
const opt = name => {
  const i = argv.indexOf(name);
  if (i >= 0 && i + 1 < argv.length) return argv[i + 1];
  const eq = argv.find(a => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : undefined;
};

const say = m => console.log(m);
const warn = m => console.log(`  ! ${m}`);
class DemoError extends Error {}
const fail = m => {
  throw new DemoError(m);
};

// ── Where this demo lives ──────────────────────────────────────────────────────────────────

function resolveDemoDir() {
  const raw = process.env.HOLOHOMES_DEMO_DIR || path.join(REPO, '.demo', 'alpha-1.4');
  const dir = path.resolve(raw);
  const home = os.homedir();
  const forbidden = new Set(['/', home, path.dirname(home), REPO, '/tmp', '/mnt', '/mnt/holochain']);
  if (forbidden.has(dir) || dir.split(path.sep).filter(Boolean).length < 2) {
    fail(`HOLOHOMES_DEMO_DIR=${dir} is too broad. Choose a dedicated directory, e.g. ${path.join(REPO, '.demo', 'alpha-1.4')}.`);
  }
  return dir;
}

const DEMO_DIR = resolveDemoDir();
const DEMO_ID = createHash('sha256').update(DEMO_DIR).digest('hex').slice(0, 8);
const UNIT_PREFIX = `hh-demo-${DEMO_ID}-`;
const P = {
  state: path.join(DEMO_DIR, STATE_FILE),
  logs: path.join(DEMO_DIR, 'logs'),
  operator: path.join(DEMO_DIR, 'operator'),
  network: path.join(DEMO_DIR, 'operator', 'network.json'),
  media: path.join(DEMO_DIR, 'media-provider'),
  sample: path.join(DEMO_DIR, 'sample-host'),
  host: path.join(DEMO_DIR, 'host-desktop'),
  guest: path.join(DEMO_DIR, 'guest-desktop'),
  tmp: path.join(DEMO_DIR, 'tmp'),
};

const COMPONENTS = ['operator', 'media', 'sample', 'host', 'guest'];
const LABEL = {
  operator: 'Community operator + escrow executor',
  media: 'Independent photo provider',
  sample: 'Sample host (example listing)',
  host: 'Host desktop app',
  guest: 'Guest desktop app',
};
const MEMORY_MAX = { operator: '3G', media: '2G', sample: '2G', host: '4G', guest: '4G' };
const unitName = c => `${UNIT_PREFIX}${c}`;

function readState() {
  if (!existsSync(P.state)) return null;
  const s = JSON.parse(readFileSync(P.state, 'utf8'));
  if (s.schema !== STATE_SCHEMA || s.id !== DEMO_ID || s.demoDir !== DEMO_DIR) {
    fail(`${P.state} does not belong to this demo (id ${s.id}, dir ${s.demoDir}). It was left untouched.`);
  }
  return s;
}

function writeState(s) {
  writeFileSync(P.state, `${JSON.stringify(s, null, 2)}\n`, { mode: 0o600 });
}

// ── systemd user services ──────────────────────────────────────────────────────────────────

function systemctl(...args) {
  return spawnSync('systemctl', ['--user', ...args], { encoding: 'utf8' });
}

function unitInfo(c) {
  const r = systemctl('show', unitName(c), '-p', 'ActiveState', '-p', 'SubState', '-p', 'MainPID', '-p', 'MemoryCurrent', '-p', 'ActiveEnterTimestamp', '-p', 'Result', '-p', 'LoadState');
  const info = {};
  for (const line of (r.stdout ?? '').trim().split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) info[line.slice(0, i)] = line.slice(i + 1);
  }
  return info;
}

const isActive = c => ['active', 'activating', 'reloading'].includes(unitInfo(c).ActiveState);

function requireSystemd() {
  const r = spawnSync('systemd-run', ['--version'], { encoding: 'utf8' });
  if (r.status !== 0) fail('systemd-run is not available. The demo needs a systemd user session (standard on Ubuntu/Debian desktops).');
  const u = systemctl('is-system-running');
  if (u.error) fail('Cannot reach the systemd user manager (systemctl --user).');
}

function nodeDir() {
  return path.dirname(process.execPath);
}

/** Start one component as a named, memory-capped user service. Its stop is SIGTERM to the main process only. */
function startUnit(c, execArgs, env = {}, cwd = REPO) {
  const unit = unitName(c);
  if (isActive(c)) {
    say(`  = ${LABEL[c]} is already running (${unit}).`);
    return false;
  }
  systemctl('reset-failed', unit);
  const log = path.join(P.logs, `${c}.log`);
  logOffset[c] = logSize(c);
  const baseEnv = {
    HOME: os.homedir(),
    PATH: [nodeDir(), path.join(os.homedir(), '.cargo', 'bin'), '/usr/local/bin', '/usr/bin', '/bin'].join(':'),
    LANG: process.env.LANG ?? 'C.UTF-8',
    TMPDIR: P.tmp,
    HC_TMP: P.tmp,
    HOLOHOMES_DEMO: '1',
    ...env,
  };
  const args = [
    '--user',
    `--unit=${unit}`,
    `--description=HoloHomes demo ${DEMO_ID}: ${LABEL[c]}`,
    `--working-directory=${cwd}`,
    '-p', `MemoryMax=${MEMORY_MAX[c]}`,
    '-p', 'MemorySwapMax=0',
    // Only the main process gets SIGTERM; it stops its own conductor with SIGINT (the only clean
    // stop of holochain 0.7.1, docs/RESTART_RECOVERY.md). Leftovers get SIGKILL after the timeout.
    '-p', 'KillMode=mixed',
    '-p', 'TimeoutStopSec=60',
    '-p', `StandardOutput=append:${log}`,
    '-p', `StandardError=append:${log}`,
  ];
  for (const [k, v] of Object.entries(baseEnv)) if (v !== undefined && v !== '') args.push(`--setenv=${k}=${v}`);
  args.push(...execArgs);
  writeFileSync(log, `\n===== ${new Date().toISOString()} starting ${LABEL[c]} =====\n`, { flag: 'a' });
  const r = spawnSync('systemd-run', args, { encoding: 'utf8' });
  if (r.status !== 0) fail(`Could not start ${LABEL[c]}: ${(r.stderr || r.stdout).trim()}`);
  say(`  + ${LABEL[c]} started (${unit}, memory cap ${MEMORY_MAX[c]}).`);
  return true;
}

function stopUnit(c) {
  const unit = unitName(c);
  if (!unit.startsWith(UNIT_PREFIX)) fail(`refusing to stop ${unit}`);
  if (!isActive(c)) return null;
  const t0 = Date.now();
  const r = systemctl('stop', unit);
  if (r.status !== 0) warn(`stopping ${unit}: ${(r.stderr || r.stdout).trim()}`);
  return Date.now() - t0;
}

// ── Checks before starting ─────────────────────────────────────────────────────────────────

function sha256File(f) {
  return createHash('sha256').update(readFileSync(f)).digest('hex');
}

function memAvailableBytes() {
  const m = /MemAvailable:\s+(\d+) kB/.exec(readFileSync('/proc/meminfo', 'utf8'));
  return m ? Number(m[1]) * 1024 : 0;
}

function freeDiskBytes(dir) {
  let d = dir;
  while (!existsSync(d)) d = path.dirname(d);
  const s = statfsSync(d);
  return s.bavail * s.bsize;
}

/** The packaged desktop app built from this source (portable folder), the installed .deb, or HOLOHOMES_DESKTOP_APP. */
function findDesktopApp() {
  const candidates = [];
  if (opt('--app')) candidates.push(path.resolve(opt('--app')));
  if (process.env.HOLOHOMES_DESKTOP_APP) candidates.push(path.resolve(process.env.HOLOHOMES_DESKTOP_APP));
  const pk = path.join(REPO, 'desktop', 'dist-packages');
  if (existsSync(pk)) {
    for (const e of readdirSync(pk)) {
      const w = path.join(pk, e, 'holohomes-desktop');
      if (e.endsWith('-linux-x64') && existsSync(w)) candidates.push(w);
    }
  }
  candidates.push('/opt/holohomes-desktop/holohomes-desktop');
  for (const c of candidates) {
    if (!existsSync(c)) continue;
    const dir = path.dirname(realpathSync(c));
    const res = path.join(dir, 'resources', 'holohomes');
    if (existsSync(path.join(res, 'app-meta.json'))) return { wrapper: c, dir, res };
  }
  return null;
}

function preflight({ resuming }) {
  say('Checking this computer…');
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 24) fail(`Node.js 24 or later is needed for the demo tools (this is ${process.version}).`);
  requireSystemd();
  if (!flag('--no-desktops') && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    fail('No graphical session found (DISPLAY / WAYLAND_DISPLAY unset). Run this from a terminal on your desktop.');
  }
  const avail = memAvailableBytes();
  const need = flag('--no-desktops') ? 3 * GiB : 6 * GiB;
  if (avail < need) {
    fail(`Only ${(avail / GiB).toFixed(1)} GiB of memory is available; the demo needs about ${need / GiB} GiB. Close some applications and retry.`);
  }
  const disk = freeDiskBytes(DEMO_DIR);
  if (disk < 5 * GiB) fail(`Only ${(disk / GiB).toFixed(1)} GiB free at ${DEMO_DIR}; the demo needs at least 5 GiB.`);
  say(`  ok memory available ${(avail / GiB).toFixed(1)} GiB, disk free ${(disk / GiB).toFixed(0)} GiB at the demo directory`);

  const dist = path.join(REPO, 'dist');
  const need_ = ['holo_airbnb.happ', 'holohomes-manifest.json', 'holo_airbnb_media.happ', 'holo_airbnb_media_provider.happ', 'media-manifest.json'];
  const missing = need_.filter(f => !existsSync(path.join(dist, f)));
  if (missing.length) fail(`Built hApps are missing in dist/ (${missing.join(', ')}). Run: npm run build:canonical`);
  const rentalsSha = sha256File(path.join(dist, 'holo_airbnb.happ'));
  const mediaSha = sha256File(path.join(dist, 'holo_airbnb_media.happ'));
  const unyt = path.join(REPO, 'unyt', 'vendor', 'unyt.happ');
  if (!existsSync(unyt) || sha256File(unyt) !== UNYT_SHA256) fail('unyt/vendor/unyt.happ is missing or not the pinned v1.0.0-dev.1. Run: npm run fetch -w unyt');
  say(`  ok hApps rentals ${rentalsSha.slice(0, 12)}…, rentals+media ${mediaSha.slice(0, 12)}…; Unyt v1.0.0-dev.1 verified`);

  let app = null;
  if (!flag('--no-desktops')) {
    app = findDesktopApp();
    if (!app) fail('No packaged HoloHomes desktop app found. Build it with: npm run desktop:package   (or install the .deb).');
    const bundled = path.join(app.res, 'bundles', 'holo_airbnb.happ');
    const bundledMedia = path.join(app.res, 'bundles', 'holo_airbnb_media.happ');
    if (!existsSync(bundled) || sha256File(bundled) !== rentalsSha || !existsSync(bundledMedia) || sha256File(bundledMedia) !== mediaSha) {
      fail(`The desktop app at ${app.dir} bundles different hApps than dist/ (it was built from another source). Rebuild it with: npm run desktop:package`);
    }
    const meta = JSON.parse(readFileSync(path.join(app.res, 'app-meta.json'), 'utf8'));
    say(`  ok desktop app ${meta.version ?? '?'}${meta.experimental ? ' (EXPERIMENTAL test build)' : ''} at ${app.dir}`);
  }
  const holochain = app ? path.join(app.res, 'bin', 'holochain') : process.env.HOLOCHAIN_BIN;
  if (!holochain || !existsSync(holochain)) fail('No Holochain 0.7.1 binary found (set HOLOCHAIN_BIN when running without desktops).');
  const v = execFileSync(holochain, ['--version'], { encoding: 'utf8' }).trim();
  if (!/0\.7\.(1|[2-9])/.test(v)) fail(`${holochain} is ${v}; Holochain 0.7.1 is needed.`);
  if (!existsSync(path.join(os.homedir(), '.cargo', 'bin', 'kitsune2-bootstrap-srv')) && spawnSync('which', ['kitsune2-bootstrap-srv']).status !== 0) {
    fail('kitsune2-bootstrap-srv (the community bootstrap/relay server) is not installed. See docs/LOCAL_FULL_DEMO.md, "Requirements".');
  }
  say(`  ok ${v}`);
  if (!resuming) say(`  ok demo directory ${DEMO_DIR} (new)`);
  return { app, holochain, rentalsSha, mediaSha };
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function portFree(port) {
  return new Promise(resolve => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

function tail(file, n = 25) {
  try {
    return readFileSync(file, 'utf8').trimEnd().split('\n').slice(-n).join('\n');
  } catch {
    return '(no log yet)';
  }
}

/** Wait until `test()` is true while the unit is running; fail with the log's tail otherwise. */
async function waitFor(c, what, test, timeoutMs) {
  const t0 = Date.now();
  let last = 0;
  while (Date.now() - t0 < timeoutMs) {
    if (await test()) {
      say(`    ${what}: ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      return Date.now() - t0;
    }
    const info = unitInfo(c);
    if (info.ActiveState === 'failed' || info.ActiveState === 'inactive') {
      fail(`${LABEL[c]} stopped while starting (${info.Result}). Last log lines (${path.join(P.logs, `${c}.log`)}):\n${tail(path.join(P.logs, `${c}.log`))}`);
    }
    if (Date.now() - last > 30_000) {
      last = Date.now();
      if (Date.now() - t0 > 1000) say(`    still waiting: ${what} (${((Date.now() - t0) / 1000).toFixed(0)} s)…`);
    }
    await sleep(1000);
  }
  fail(`Timed out after ${timeoutMs / 1000} s waiting for ${what}. Last log lines:\n${tail(path.join(P.logs, `${c}.log`))}`);
}

/** Log offsets at each component's latest start, so readiness is read from this start only. */
const logOffset = {};
const logSize = c => {
  try {
    return readFileSync(path.join(P.logs, `${c}.log`)).length;
  } catch {
    return 0;
  }
};
const logSince = c => {
  try {
    return readFileSync(path.join(P.logs, `${c}.log`)).subarray(logOffset[c] ?? 0).toString('utf8');
  } catch {
    return '';
  }
};

// ── Starting ───────────────────────────────────────────────────────────────────────────────

async function startAll({ resuming }) {
  const env = preflight({ resuming });
  mkdirSync(P.logs, { recursive: true });
  mkdirSync(P.tmp, { recursive: true });
  let state = readState();
  if (!state) {
    state = {
      schema: STATE_SCHEMA,
      id: DEMO_ID,
      demoDir: DEMO_DIR,
      createdAt: new Date().toISOString(),
      operatorPort: await freePort(),
      networkSeed: `holohomes-demo-${DEMO_ID}-${Date.now().toString(36)}`,
      sampleListings: flag('--sample-listings'),
      desktops: !flag('--no-desktops'),
      warning: 'HoloHomes local demo. TEST NETWORK ONLY: HHT test credits have no monetary value.',
    };
    writeState(state);
  } else {
    if (flag('--sample-listings')) state.sampleListings = true;
    if (flag('--no-desktops')) state.desktops = false;
    else if (!state.desktops && !flag('--no-desktops')) state.desktops = true;
    writeState(state);
  }
  state.lastStartedAt = new Date().toISOString();
  state.desktopApp = env.app?.dir ?? state.desktopApp ?? null;
  writeState(state);

  const holochainEnv = { HOLOCHAIN_BIN: env.holochain };
  const nodeBin = process.execPath;

  // 1. Community operator (bootstrap/relay, Unyt progenitor, escrow executor). Always on the
  //    same port: network.json carries this bootstrap URL, so a resumed community keeps it.
  say('\nStarting the community…');
  if (!isActive('operator')) {
    if (!(await portFree(state.operatorPort))) {
      fail(`Port ${state.operatorPort} (this demo's community address) is in use by another program. Free it and run npm run demo:resume.`);
    }
    startUnit(
      'operator',
      [
        nodeBin,
        'unyt/devnet/network-node.ts',
        'operator',
        '--public-url', `http://127.0.0.1:${state.operatorPort}`,
        '--listen', `127.0.0.1:${state.operatorPort}`,
        '--seed', state.networkSeed,
        '--data', P.operator,
        '--happ', path.join(REPO, 'dist', 'holo_airbnb.happ'),
        '--manifest', path.join(REPO, 'dist', 'holohomes-manifest.json'),
        '--media-dist', path.join(REPO, 'dist'),
      ],
      holochainEnv,
    );
    await waitFor('operator', 'community operator and escrow executor ready', () => existsSync(P.network) && /test executor running/i.test(logSince('operator')), 360_000);
  } else {
    say(`  = ${LABEL.operator} is already running.`);
  }
  const network = JSON.parse(readFileSync(P.network, 'utf8'));

  // 2. Independent media provider: own conductor and key, media DNA only.
  if (!isActive('media')) {
    startUnit(
      'media',
      [nodeBin, 'unyt/devnet/network-node.ts', 'media-provider', '--network', P.network, '--media-dist', path.join(REPO, 'dist'), '--data', P.media, '--name', 'demo-photos'],
      holochainEnv,
    );
    await waitFor('media', 'photo provider online', () => /media provider .* on /.test(logSince('media')), 300_000);
  } else {
    say(`  = ${LABEL.media} is already running.`);
  }

  // 3. Optional sample host with an example listing (rentals only, no photos, no UI).
  if (state.sampleListings) {
    if (!isActive('sample')) {
      startUnit(
        'sample',
        [
          nodeBin, 'unyt/devnet/network-node.ts', 'join',
          '--network', P.network, '--name', 'sample-host', '--data', P.sample,
          '--connection-file', path.join(P.sample, 'connection.json'),
          '--happ', path.join(REPO, 'dist', 'holo_airbnb.happ'), '--example-listing',
        ],
        holochainEnv,
      );
      await waitFor('sample', 'sample host joined with its example listing', () => /connection file for this machine/.test(logSince('sample')), 420_000);
    } else {
      say(`  = ${LABEL.sample} is already running.`);
    }
  }

  // 4. Host and guest desktop apps: the production packaged app, each with its own data directory.
  if (state.desktops) {
    say('\nOpening the desktop apps…');
    const gui = {};
    for (const k of ['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_CURRENT_DESKTOP', 'XDG_SESSION_TYPE', 'XDG_SESSION_DESKTOP', 'XAUTHORITY', 'DESKTOP_SESSION']) {
      if (process.env[k]) gui[k] = process.env[k];
    }
    const app = env.app;
    // Automated acceptance only (desktop/scripts/e2e-demo-acceptance.mjs): a loopback DevTools
    // port per window so a test can drive the real demo windows. Never set for normal use.
    const debugPorts = (process.env.HOLOHOMES_DEMO_DEBUG_PORTS ?? '').split(',').map(Number).filter(n => n > 1024);
    if (debugPorts.length) warn(`automated-test mode: DevTools on 127.0.0.1:${debugPorts.join(', ')} (HOLOHOMES_DEMO_DEBUG_PORTS)`);
    for (const [idx, [c, label, dir]] of [['host', 'Demo host', P.host], ['guest', 'Demo guest', P.guest]].entries()) {
      if (isActive(c)) {
        say(`  = ${LABEL[c]} is already open.`);
        continue;
      }
      mkdirSync(dir, { recursive: true });
      startUnit(
        c,
        [
          app.wrapper, '--data-dir', dir, '--invite', P.network, '--label', label,
          ...(debugPorts[idx] ? [`--remote-debugging-port=${debugPorts[idx]}`, '--remote-debugging-address=127.0.0.1'] : []),
        ],
        { ...gui, HOLOHOMES_UNYT_HAPP: path.join(REPO, 'unyt', 'vendor', 'unyt.happ'), PATH: '/usr/local/bin:/usr/bin:/bin' },
        dir,
      );
    }
    await sleep(4000);
    for (const c of ['host', 'guest']) {
      const i = unitInfo(c);
      if (i.ActiveState !== 'active') fail(`${LABEL[c]} did not stay open (${i.ActiveState}/${i.Result}). Log:\n${tail(path.join(P.logs, `${c}.log`))}`);
    }
  }

  printSummary(state, network);
}

// ── Status ─────────────────────────────────────────────────────────────────────────────────

function testDates() {
  const DAY = 86_400_000;
  const today = Math.floor(Date.now() / DAY) * DAY;
  const iso = ms => new Date(ms).toISOString().slice(0, 10);
  return {
    checkIn: iso(today + DAY),
    checkOut: iso(today + 2 * DAY),
    reviewFrom: `${iso(today + 2 * DAY)} 00:00 UTC`,
    hostSettleFrom: `${iso(today + 3 * DAY)} 00:00 UTC`,
    freeCancelCheckIn: iso(today + 21 * DAY),
  };
}

function readJson(f) {
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

function participantOf(dir) {
  const p = readJson(path.join(dir, 'data', 'participant', 'participant-profile.json'));
  const pending = readJson(path.join(dir, 'data', 'participant', 'pending-identity.json'));
  if (p?.handle) return `@${p.handle}${p.displayName && p.displayName !== p.handle ? ` (${p.displayName})` : ''}, joined, agent ${String(p.agentPubKey ?? '').slice(0, 12)}…`;
  if (pending?.handle) return `@${pending.handle}, identity created, not joined yet`;
  return 'no identity yet (create it in the window)';
}

function duBytes(dir) {
  const r = spawnSync('du', ['-sb', dir], { encoding: 'utf8' });
  return r.status === 0 ? Number(r.stdout.split('\t')[0]) : null;
}

function printSummary(state, network) {
  const d = testDates();
  say(`
HoloHomes local demo is running.  (demo ${DEMO_ID}, data in ${DEMO_DIR})

  TEST NETWORK ONLY: HHT test credits have no monetary value.

  Community:    ${network?.name ?? '?'} at http://127.0.0.1:${state.operatorPort}
  Invitation:   ${P.network}
                (already offered to both windows; "Choose invitation file…" also accepts it)
  Test credit:  every participant who joins gets a ${network?.creditLimit ?? '5000'} HHT credit line per currency
                (${(network?.currencies ?? []).map(c => c.symbol).join(', ') || 'HHT-GBP, HHT-EUR, HHT-USD'}): balances start at 0 and may go negative.

  Windows:      "HoloHomes — Demo host" and "HoloHomes — Demo guest".
                If a window was closed: npm run demo:resume

  Test dates for a full escrowed stay (UTC):
    check in ${d.checkIn}, check out ${d.checkOut} (1 night; payment must happen before check-in)
    review possible from ${d.reviewFrom}   (rule: reviews only after check-out)
    host-only settlement from ${d.hostSettleFrom} (the guest's checkout settles at any time)
    free cancellation: book further ahead, e.g. check in ${d.freeCancelCheckIn}

  npm run demo:status    what is running
  npm run demo:stop      stop everything (data is kept)
  npm run demo:resume    start again
  Guide: docs/DESKTOP_USER_TESTING.md
`);
}

function status() {
  const state = readState();
  if (!state) {
    say(`No demo has been created at ${DEMO_DIR}. Start one with: npm run demo:full`);
    return;
  }
  const network = readJson(P.network);
  say(`HoloHomes local demo ${DEMO_ID}   (TEST NETWORK ONLY: HHT test credits have no monetary value)`);
  say(`  data:      ${DEMO_DIR}${(() => { const b = duBytes(DEMO_DIR); return b ? ` (${(b / GiB).toFixed(2)} GiB)` : ''; })()}`);
  say(`  created:   ${state.createdAt}; last started ${state.lastStartedAt ?? 'never'}`);
  say(`  community: ${network?.name ?? 'not created yet'} at http://127.0.0.1:${state.operatorPort}${network ? `, seed ${network.networkSeed}` : ''}`);
  if (network) {
    say(`  DNA:       rentals ${network.holohomes?.dnaIdentity ?? '?'} (experimental)${network.media ? `, media ${network.media.dnaIdentity}` : ''}`);
    say(`  executor:  ${String(network.executor).slice(0, 16)}…  credit line ${network.creditLimit} HHT per currency`);
  }
  say('\n  Components:');
  for (const c of COMPONENTS) {
    if (c === 'sample' && !state.sampleListings) continue;
    if ((c === 'host' || c === 'guest') && !state.desktops) continue;
    const i = unitInfo(c);
    const mem = Number(i.MemoryCurrent);
    const memTxt = Number.isFinite(mem) && mem > 0 && mem < 2 ** 60 ? `, ${(mem / GiB).toFixed(2)} GiB` : '';
    const since = i.ActiveState === 'active' && i.ActiveEnterTimestamp ? `, since ${i.ActiveEnterTimestamp}` : '';
    say(`   ${i.ActiveState === 'active' ? '●' : '○'} ${LABEL[c].padEnd(38)} ${(i.ActiveState ?? 'unknown').padEnd(9)}${memTxt}${since}`);
    if (c === 'media') {
      const st = readJson(path.join(P.media, 'media-provider-status.json'));
      if (st) say(`       photo provider ${st.ready ? 'READY' : 'not ready'}, known peers ${st.knownPeers ?? '?'}${st.storage ? `, ${(st.storage.dhtBytesOnDisk / 1e6).toFixed(1)} MB stored` : ''}`);
    }
    if (c === 'host') say(`       ${participantOf(P.host)}`);
    if (c === 'guest') say(`       ${participantOf(P.guest)}`);
  }
  const d = testDates();
  say(`\n  Test dates (UTC): check in ${d.checkIn}, out ${d.checkOut}; review from ${d.reviewFrom}.`);
  say(`  Logs: ${P.logs}`);
}

// ── Stopping, resetting ────────────────────────────────────────────────────────────────────

function stopAll() {
  const state = readState();
  if (!state) {
    say(`No demo at ${DEMO_DIR}.`);
    return;
  }
  say('Stopping the HoloHomes demo (data is kept)…');
  let any = false;
  for (const c of ['guest', 'host', 'sample', 'media', 'operator']) {
    const ms = stopUnit(c);
    if (ms !== null) {
      any = true;
      say(`  - ${LABEL[c]} stopped in ${(ms / 1000).toFixed(1)} s`);
    }
  }
  if (!any) say('  Nothing was running.');
  state.lastStoppedAt = new Date().toISOString();
  writeState(state);
  say('Resume with: npm run demo:resume');
}

async function reset() {
  const state = readState();
  if (!state) {
    say(`No demo at ${DEMO_DIR}; nothing to delete.`);
    return;
  }
  const st = lstatSync(DEMO_DIR);
  if (st.isSymbolicLink()) fail(`${DEMO_DIR} is a symbolic link; refusing to delete through it.`);
  say(`This permanently deletes this demo's identities, listings, bookings, photos, messages and test balances:`);
  say(`  ${DEMO_DIR}  (demo ${DEMO_ID}${(() => { const b = duBytes(DEMO_DIR); return b ? `, ${(b / GiB).toFixed(2)} GiB` : ''; })()})`);
  say('Nothing else is touched: no other HoloHomes data, network, identity or keystore.');
  let answer = opt('--confirm');
  if (!answer) {
    if (!process.stdin.isTTY) fail(`Not confirmed. Re-run with --confirm ${DEMO_ID}, or run it in a terminal.`);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    answer = (await rl.question(`Type the demo id (${DEMO_ID}) to delete it: `)).trim();
    rl.close();
  }
  if (answer !== DEMO_ID) {
    say('Not confirmed; nothing was deleted.');
    return;
  }
  for (const c of ['guest', 'host', 'sample', 'media', 'operator']) {
    const ms = stopUnit(c);
    if (ms !== null) say(`  - ${LABEL[c]} stopped`);
    systemctl('reset-failed', unitName(c));
  }
  for (const c of COMPONENTS) if (isActive(c)) fail(`${unitName(c)} is still running; nothing was deleted.`);
  // Only the directory this state file names, and only if it still holds this demo's state.
  const again = readState();
  if (!again || again.id !== DEMO_ID) fail('Demo state changed; nothing was deleted.');
  rmSync(DEMO_DIR, { recursive: true, force: false });
  say(`Deleted ${DEMO_DIR}. Start a new demo with: npm run demo:full`);
}

// ── Main ───────────────────────────────────────────────────────────────────────────────────

const HELP = `HoloHomes local full demo   (TEST NETWORK ONLY: HHT test credits have no monetary value)

  npm run demo:full     [-- --sample-listings] [-- --no-desktops] [-- --app <holohomes-desktop>]
  npm run demo:status
  npm run demo:stop
  npm run demo:resume
  npm run demo:reset    [-- --confirm <demo id>]

Demo directory: ${DEMO_DIR} (set HOLOHOMES_DEMO_DIR to use another). Guide: docs/LOCAL_FULL_DEMO.md`;

try {
  switch (command) {
    case 'full':
      if (readState()) say(`A demo already exists at ${DEMO_DIR}: resuming it (your data is kept).`);
      await startAll({ resuming: Boolean(readState()) });
      break;
    case 'resume':
      if (!readState()) fail(`No demo to resume at ${DEMO_DIR}. Create one with: npm run demo:full`);
      await startAll({ resuming: true });
      break;
    case 'status':
      status();
      break;
    case 'stop':
      stopAll();
      break;
    case 'reset':
      await reset();
      break;
    default:
      say(HELP);
  }
} catch (err) {
  if (err instanceof DemoError) {
    console.error(`\nHoloHomes demo: ${err.message}`);
    process.exit(1);
  }
  throw err;
}
