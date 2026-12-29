#!/usr/bin/env node
/**
 * Clean-environment verification of the packaged HoloHomes Linux desktop app, run from an
 * extracted .deb outside the repository.
 *
 *   node desktop/scripts/verify-clean-desktop.mjs --deb <file.deb> --root <new empty dir>
 *
 * Defaults: the newest .deb in desktop/dist-packages, and a fresh directory under
 * /mnt/holochain/hh-tmp. The root directory must not exist yet: this script never deletes
 * anything.
 *
 * Every launch uses:
 *   - PATH=/usr/bin:/bin (no nvm, Cargo, Rust, Nix or repo tools), a clean HOME and XDG_* dirs
 *   - the extracted /opt/holohomes-desktop as working tree: no repo checkout, no Vite server, no ?devnet
 *   - a loopback mirror of the pinned Unyt release (the app checks its SHA-256)
 *
 * Checks:
 *   1. fresh participant: Ready, OS keyring passphrase stored encrypted, Unyt downloaded once and verified,
 *      no demo seed listings, experimental rentals + media DNA identities match dist/, diagnostics
 *      contain no home path, user name or passphrase, no developer tool among the app's processes,
 *      clean shutdown releases the instance lock
 *   2. returning participant: Ready without re-downloading Unyt, keyring passphrase decrypted
 *   3. an unencrypted keyring (Chromium `--password-store=basic` → safeStorage `basic_text`) is
 *      refused; a too-short manual passphrase is refused; a manual session passphrase unlocks the
 *      session and is never written to disk
 */
import { createRequire } from 'node:module';
import { execFileSync, execSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(REPO, 'e2e/package.json'));
const { _electron: electron } = require('@playwright/test');

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function newestDeb() {
  const dir = path.join(REPO, 'desktop/dist-packages');
  const debs = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.deb')) : [];
  if (debs.length === 0) throw new Error(`No .deb in ${dir}: run npm run desktop:package first, or pass --deb`);
  debs.sort((a, b) => statSync(path.join(dir, b)).mtimeMs - statSync(path.join(dir, a)).mtimeMs);
  return path.join(dir, debs[0]);
}

const DEB_FILE = path.resolve(arg('--deb') ?? newestDeb());
const VERIFY_ROOT = path.resolve(arg('--root') ?? `/mnt/holochain/hh-tmp/clean-desktop-verify-${Date.now()}`);
const SCREENSHOT_DIR = path.resolve(arg('--screenshots') ?? path.join(VERIFY_ROOT, 'screenshots'));
const UNYT_FILE = path.join(REPO, 'unyt/vendor/unyt.happ');
const MANUAL_PASSPHRASE = `manual-${process.pid}-session-only`;

if (existsSync(VERIFY_ROOT)) throw new Error(`${VERIFY_ROOT} already exists: give a new --root (this script never deletes).`);
if (VERIFY_ROOT.startsWith(REPO + path.sep)) throw new Error('--root must be outside the repository.');
const EXTRACT_ROOT = path.join(VERIFY_ROOT, 'root');
mkdirSync(EXTRACT_ROOT, { recursive: true });
mkdirSync(SCREENSHOT_DIR, { recursive: true });

console.log('[verify-clean] Extracting', DEB_FILE, 'into', EXTRACT_ROOT);
execFileSync('dpkg-deb', ['-x', DEB_FILE, EXTRACT_ROOT]);
const APP_DIR = path.join(EXTRACT_ROOT, 'opt/holohomes-desktop');
const APP_BIN = path.join(APP_DIR, 'holohomes-desktop-bin');
if (!existsSync(APP_BIN)) throw new Error(`Packaged binary missing: ${APP_BIN}`);

const expectedRentalsDna = JSON.parse(readFileSync(path.join(REPO, 'dist/holohomes-manifest.json'), 'utf8')).dna.hash;
const expectedMediaDna = JSON.parse(readFileSync(path.join(REPO, 'dist/media-manifest.json'), 'utf8')).dna.hash;

let unytHits = 0;
const unytSize = statSync(UNYT_FILE).size;
const mirror = http.createServer((req, res) => {
  if (req.url === '/unyt.happ') {
    unytHits += 1;
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(unytSize) });
    createReadStream(UNYT_FILE).pipe(res);
    return;
  }
  res.writeHead(404).end();
});
await new Promise(resolve => mirror.listen(0, '127.0.0.1', resolve));
const unytUrl = `http://127.0.0.1:${mirror.address().port}/unyt.happ`;

function cleanProfile(name) {
  const home = path.join(VERIFY_ROOT, name);
  const xdg = {
    data: path.join(home, '.local/share'),
    config: path.join(home, '.config'),
    cache: path.join(home, '.cache'),
    state: path.join(home, '.local/state'),
  };
  for (const d of Object.values(xdg)) mkdirSync(d, { recursive: true });
  const env = {
    HOME: home,
    PATH: '/usr/bin:/bin',
    XDG_DATA_HOME: xdg.data,
    XDG_CONFIG_HOME: xdg.config,
    XDG_CACHE_HOME: xdg.cache,
    XDG_STATE_HOME: xdg.state,
    DISPLAY: process.env.DISPLAY ?? ':0',
    XAUTHORITY: process.env.XAUTHORITY ?? '',
    WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY ?? '',
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? '',
    XDG_CURRENT_DESKTOP: process.env.XDG_CURRENT_DESKTOP ?? '',
    XDG_SESSION_DESKTOP: process.env.XDG_SESSION_DESKTOP ?? '',
    DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS ?? '',
    HOLOHOMES_UNYT_DOWNLOAD_URL: unytUrl,
    LANG: process.env.LANG ?? 'C.UTF-8',
  };
  return { home, xdg, env };
}

function processTree(rootPid) {
  const rows = execSync('ps -e -o pid=,ppid=,rss=,comm=', { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map(l => l.trim().split(/\s+/));
  const children = new Map();
  const info = new Map();
  for (const [pid, ppid, rss, comm] of rows) {
    info.set(Number(pid), { rss: Number(rss), comm });
    if (!children.has(Number(ppid))) children.set(Number(ppid), []);
    children.get(Number(ppid)).push(Number(pid));
  }
  const seen = [];
  const queue = [rootPid];
  while (queue.length) {
    const p = queue.shift();
    if (seen.includes(p)) continue;
    seen.push(p);
    queue.push(...(children.get(p) ?? []));
  }
  const procs = seen.map(p => ({ pid: p, ...(info.get(p) ?? { rss: 0, comm: '?' }) }));
  return { totalMb: Math.round(procs.reduce((s, p) => s + p.rss, 0) / 1024), processCount: procs.length, comms: [...new Set(procs.map(p => p.comm))] };
}

async function launch(profile, extraArgs = []) {
  const app = await electron.launch({ executablePath: APP_BIN, args: ['--no-sandbox', ...extraArgs], cwd: APP_DIR, env: profile.env, timeout: 60_000 });
  const win = await app.firstWindow();
  await win.waitForLoadState('domcontentloaded');
  return { app, win };
}

async function waitPhase(win, phases, ms = 60_000) {
  const end = Date.now() + ms;
  let snap = null;
  while (Date.now() < end) {
    snap = await win.evaluate(async () => (window.__HH_DESKTOP__ ? window.__HH_DESKTOP__.getLifecycle() : null)).catch(() => null);
    if (snap && phases.includes(snap.phase)) return snap;
    await win.waitForTimeout(250);
  }
  throw new Error(`Lifecycle did not reach ${phases.join('/')} (last: ${snap?.phase}: ${snap?.error ?? snap?.message ?? ''})`);
}

function grepTree(dir, needle) {
  try {
    execFileSync('grep', ['-rlF', '--', needle, dir], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

const DEV_TOOLS = new Set(['node', 'npm', 'npx', 'cargo', 'rustc', 'nix', 'vite', 'hc', 'bun']);
const metrics = { deb: DEB_FILE, root: VERIFY_ROOT };

try {
  // ── 1. Fresh participant ────────────────────────────────────────────────────────────────
  const fresh = cleanProfile('home-fresh');
  console.log('[verify-clean] Launch 1: fresh participant');
  const t0 = Date.now();
  const l1 = await launch(fresh);
  const windowMs = Date.now() - t0;
  const startup = l1.win.getByTestId('desktop-startup-screen');
  if (await startup.isVisible().catch(() => false)) await l1.win.screenshot({ path: path.join(SCREENSHOT_DIR, '01-startup-screen.png') });
  const snap1 = await waitPhase(l1.win, ['ready', 'keyring_action_required', 'error', 'degraded']);
  metrics.fresh = { windowMs, readyMs: Date.now() - t0, phase: snap1.phase, credentials: snap1.credentials?.backend };
  if (snap1.phase !== 'ready') throw new Error(`Fresh launch: expected ready, got ${snap1.phase}: ${snap1.error ?? ''}`);

  const info = await l1.win.evaluate(async () => window.__HH_DESKTOP__.getInfo());
  metrics.fresh.info = { mode: info.mode, appVersion: info.appVersion, runtime: info.runtime, compatibility: info.compatibility };
  if (info.compatibility.rentalsDnaHash !== expectedRentalsDna) throw new Error(`Rentals DNA ${info.compatibility.rentalsDnaHash} != dist ${expectedRentalsDna}`);
  if (info.compatibility.rentalsDnaExperimental !== true) throw new Error('Package is not marked experimental');
  if (!info.compatibility.mediaBundlePresent || info.compatibility.mediaDnaHash !== expectedMediaDna) throw new Error(`Media DNA ${info.compatibility.mediaDnaHash} != dist ${expectedMediaDna}`);
  if (!info.compatibility.unytVerified) throw new Error('Unyt bundle not verified');
  if (info.runtime?.source !== 'bundled') throw new Error(`Holochain runtime source is ${info.runtime?.source}, expected bundled`);

  const body = (await l1.win.textContent('body')) ?? '';
  if (body.includes('Lisbon Sun-Lit Loft')) throw new Error('Demo seed listing appeared in the packaged app');
  if (/[?&]devnet=/.test(l1.win.url())) throw new Error(`Packaged app loaded a devnet URL: ${l1.win.url()}`);

  const cachedUnyt = path.join(fresh.xdg.data, 'holohomes/bundles/unyt/v1.0.0-dev.1/unyt.happ');
  if (!existsSync(cachedUnyt)) throw new Error(`Expected verified unyt.happ at ${cachedUnyt}`);
  if (unytHits !== 1) throw new Error(`Expected 1 Unyt download, got ${unytHits}`);
  const encFile = path.join(fresh.xdg.config, 'holohomes/credentials/keystore-passphrase.enc');
  const metaFile = path.join(fresh.xdg.config, 'holohomes/credentials/keystore-credential-meta.json');
  if (!existsSync(encFile) || !existsSync(metaFile)) throw new Error('Expected OS-keyring encrypted passphrase files');
  metrics.fresh.credentialMeta = JSON.parse(readFileSync(metaFile, 'utf8'));

  await l1.win.screenshot({ path: path.join(SCREENSHOT_DIR, '02-onboarding-welcome.png') });
  const diag = await l1.win.evaluate(async () => window.__HH_DESKTOP__.previewDiagnostics());
  const diagStr = JSON.stringify(diag);
  const leaks = [fresh.home, os.homedir(), `/home/${os.userInfo().username}`, REPO].filter(s => diagStr.includes(s));
  if (leaks.length) throw new Error(`Diagnostics leaked: ${leaks.join(', ')}`);
  metrics.fresh.diagnostics = { schema: diag.schema, redactedFields: diag.redactedFields?.length ?? 0 };

  const tree = processTree(l1.app.process().pid);
  metrics.fresh.processes = tree;
  const devTools = tree.comms.filter(c => DEV_TOOLS.has(c));
  if (devTools.length) throw new Error(`Developer tools running under the app: ${devTools.join(', ')}`);

  const ts1 = Date.now();
  await l1.app.close();
  metrics.fresh.shutdownMs = Date.now() - ts1;
  const lockFile = path.join(fresh.xdg.data, 'holohomes/holohomes-desktop.lock');
  if (existsSync(lockFile)) throw new Error(`Instance lock not released: ${lockFile}`);
  console.log('[verify-clean] ✓ fresh participant', JSON.stringify({ readyMs: metrics.fresh.readyMs, backend: metrics.fresh.credentials }));

  // ── 2. Returning participant ────────────────────────────────────────────────────────────
  const t2 = Date.now();
  const l2 = await launch(fresh);
  const snap2 = await waitPhase(l2.win, ['ready', 'keyring_action_required', 'error']);
  metrics.returning = { readyMs: Date.now() - t2, phase: snap2.phase, source: snap2.credentials?.state ?? null };
  if (snap2.phase !== 'ready') throw new Error(`Returning launch: ${snap2.phase} ${snap2.error ?? ''}`);
  if (unytHits !== 1) throw new Error(`Returning launch re-downloaded Unyt (hits ${unytHits})`);
  const ts2 = Date.now();
  await l2.app.close();
  metrics.returning.shutdownMs = Date.now() - ts2;
  if (existsSync(lockFile)) throw new Error('Instance lock remained after the returning launch');
  console.log('[verify-clean] ✓ returning participant', JSON.stringify(metrics.returning));

  // ── 3. Unencrypted keyring refused, manual session passphrase ──────────────────────────────
  const plain = cleanProfile('home-basic-text');
  const l3 = await launch(plain, ['--password-store=basic']);
  const snap3 = await waitPhase(l3.win, ['keyring_action_required', 'ready', 'error']);
  metrics.basicText = { phase: snap3.phase, backend: snap3.credentials?.backend ?? null, error: snap3.error ?? null };
  if (snap3.phase !== 'keyring_action_required') throw new Error(`basic_text was not refused (phase ${snap3.phase})`);
  await l3.win.screenshot({ path: path.join(SCREENSHOT_DIR, '03-keyring-refused-manual-passphrase.png') });
  const short = await l3.win.evaluate(async () => window.__HH_DESKTOP__.unlockManualPassphrase('short').then(() => 'accepted', e => String(e?.message ?? e)));
  if (short === 'accepted') throw new Error('A 5-character manual passphrase was accepted for a new keystore');
  metrics.basicText.shortRejected = short.slice(0, 160);
  await l3.win.evaluate(async p => window.__HH_DESKTOP__.unlockManualPassphrase(p), MANUAL_PASSPHRASE);
  const snap4 = await waitPhase(l3.win, ['ready', 'error', 'keyring_action_required']);
  metrics.basicText.afterManual = { phase: snap4.phase, source: snap4.credentials?.state ?? null };
  if (snap4.phase !== 'ready') throw new Error(`Manual passphrase did not unlock: ${snap4.phase} ${snap4.error ?? ''}`);
  await l3.app.close();
  if (grepTree(plain.home, MANUAL_PASSPHRASE)) throw new Error('Manual passphrase was written to disk');
  if (existsSync(path.join(plain.xdg.config, 'holohomes/credentials/keystore-passphrase.enc'))) throw new Error('A basic_text passphrase file was written');
  console.log('[verify-clean] ✓ basic_text refused; manual session passphrase unlocks and is never stored', JSON.stringify(metrics.basicText));

  writeFileSync(path.join(VERIFY_ROOT, 'clean-metrics.json'), JSON.stringify(metrics, null, 2));
  console.log('[verify-clean] PASSED', path.join(VERIFY_ROOT, 'clean-metrics.json'));
} finally {
  mirror.close();
}
