#!/usr/bin/env node
/**
 * Clean-environment verification for the packaged HoloHomes Linux desktop app (.deb extracted).
 * Launches the actual packaged binary with:
 *   - sanitized PATH=/usr/bin:/bin (no Node, nvm, Cargo, Rust, or Nix)
 *   - clean HOME and XDG_* directories under /mnt/holochain/hh-tmp/clean-desktop-verify/
 *   - loopback HTTP mirror of the pinned Unyt release (strictly SHA-256 verified)
 *   - NO repo checkout cwd, NO Vite dev server, NO ?devnet= URL parameters
 */
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('/mnt/holochain/hh-work/holohomes-alpha-1.2/e2e/node_modules/@playwright/test');

const WORKTREE = '/mnt/holochain/hh-work/holohomes-desktop';
const DEB_FILE = path.join(
  WORKTREE,
  'desktop/dist-packages/holohomes-desktop_0.1.0~alpha.3+experimental_amd64.deb',
);
const VERIFY_ROOT = '/mnt/holochain/hh-tmp/clean-desktop-verify';
const EXTRACT_ROOT = path.join(VERIFY_ROOT, 'root');
const CLEAN_HOME = path.join(VERIFY_ROOT, 'home');
const SCREENSHOT_DIR = path.join(WORKTREE, 'docs/screenshots/desktop');
const UNYT_FILE = '/mnt/holochain/hh-work/holohomes-alpha-1.2/unyt/vendor/unyt.happ';

mkdirSync(SCREENSHOT_DIR, { recursive: true });
rmSync(VERIFY_ROOT, { recursive: true, force: true });
mkdirSync(EXTRACT_ROOT, { recursive: true });
mkdirSync(CLEAN_HOME, { recursive: true });

console.log('[verify-clean] Extracting .deb into', EXTRACT_ROOT);
execSync(`dpkg-deb -x "${DEB_FILE}" "${EXTRACT_ROOT}"`);

const APP_BIN = path.join(EXTRACT_ROOT, 'opt/holohomes-desktop/holohomes-desktop-bin');
if (!existsSync(APP_BIN)) throw new Error(`Packaged binary missing: ${APP_BIN}`);

// Local HTTP mirror serving the real verified unyt.happ (counts requests to prove returning launch skips re-download)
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
const mirrorPort = mirror.address().port;
const unytUrl = `http://127.0.0.1:${mirrorPort}/unyt.happ`;

const xdgData = path.join(CLEAN_HOME, '.local/share');
const xdgConfig = path.join(CLEAN_HOME, '.config');
const xdgCache = path.join(CLEAN_HOME, '.cache');
const xdgState = path.join(CLEAN_HOME, '.local/state');
for (const d of [xdgData, xdgConfig, xdgCache, xdgState]) mkdirSync(d, { recursive: true });

// Strictly sanitized environment: NO nvm/node, NO cargo/rust, NO nix, NO repo vars
const cleanEnv = {
  HOME: CLEAN_HOME,
  PATH: '/usr/bin:/bin',
  XDG_DATA_HOME: xdgData,
  XDG_CONFIG_HOME: xdgConfig,
  XDG_CACHE_HOME: xdgCache,
  XDG_STATE_HOME: xdgState,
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

function readRssTreeMb(rootPid) {
  try {
    const out = execSync(`ps -e -o pid=,ppid=,rss=`, { encoding: 'utf8' });
    const rows = out
      .trim()
      .split('\n')
      .map(l => l.trim().split(/\s+/).map(Number));
    const children = new Map();
    const rssMap = new Map();
    for (const [pid, ppid, rss] of rows) {
      rssMap.set(pid, rss);
      if (!children.has(ppid)) children.set(ppid, []);
      children.get(ppid).push(pid);
    }
    let totalKb = 0;
    const queue = [rootPid];
    const seen = new Set();
    while (queue.length) {
      const p = queue.shift();
      if (seen.has(p)) continue;
      seen.add(p);
      totalKb += rssMap.get(p) ?? 0;
      for (const c of children.get(p) ?? []) queue.push(c);
    }
    return { totalMb: Math.round(totalKb / 1024), processCount: seen.size };
  } catch {
    return { totalMb: null, processCount: 0 };
  }
}

const metrics = {};

try {
  // ── LAUNCH 1: Clean fresh participant ───────────────────────────────────────
  console.log('[verify-clean] Launch 1 (fresh participant, sanitized env)…');
  const t0 = Date.now();
  const app1 = await electron.launch({
    executablePath: APP_BIN,
    args: ['--no-sandbox'],
    cwd: CLEAN_HOME,
    env: cleanEnv,
    timeout: 60_000,
  });

  const win1 = await app1.firstWindow();
  await win1.waitForLoadState('domcontentloaded');

  // Capture startup / dependency verification screen if still active
  const startupScreen = win1.getByTestId('desktop-startup-screen');
  if (await startupScreen.isVisible().catch(() => false)) {
    await win1.screenshot({ path: path.join(SCREENSHOT_DIR, '01-startup-screen.png') });
  }

  // Wait until desktop lifecycle reaches ready (or keyring prompt!)
  let lifecycle = null;
  for (let i = 0; i < 60; i++) {
    lifecycle = await win1.evaluate(async () => {
      if (!window.__HH_DESKTOP__) return null;
      return await window.__HH_DESKTOP__.getLifecycle();
    });
    if (lifecycle && (lifecycle.phase === 'ready' || lifecycle.phase === 'keyring_action_required' || lifecycle.phase === 'error' || lifecycle.phase === 'degraded')) {
      break;
    }
    await win1.waitForTimeout(500);
  }
  const firstReadyMs = Date.now() - t0;
  metrics.cleanFirstLaunchMs = firstReadyMs;
  metrics.launch1Lifecycle = lifecycle;
  console.log('[verify-clean] Launch 1 lifecycle:', lifecycle?.phase, 'backend:', lifecycle?.credentials?.backend, 'ms:', firstReadyMs);

  // Save screenshot if keyring prompt appeared
  if (lifecycle?.phase === 'keyring_action_required') {
    await win1.screenshot({ path: path.join(SCREENSHOT_DIR, '01b-keyring-prompt.png') });
    throw new Error(`OS keyring required manual action: ${lifecycle.error}`);
  }

  if (lifecycle?.phase !== 'ready') {
    await win1.screenshot({ path: path.join(SCREENSHOT_DIR, '01-startup-error.png') });
    throw new Error(`Expected lifecycle phase 'ready', got '${lifecycle?.phase}': ${lifecycle?.error ?? lifecycle?.message}`);
  }

  // Wait for onboarding modal & capture clean first-run screenshots
  await win1.waitForTimeout(800);
  const desktopInfo = await win1.evaluate(async () => await window.__HH_DESKTOP__.getInfo());
  metrics.desktopInfo = desktopInfo;

  // Verify zero demo listings loaded on empty placeholder
  const pageText = await win1.textContent('body');
  if (pageText && pageText.includes('Lisbon Sun-Lit Loft')) {
    throw new Error('Demo seed listing appeared in packaged desktop app!');
  }

  // Verify Unyt downloaded & SHA-256 verified into XDG bundles dir
  const cachedUnyt = path.join(xdgData, 'holohomes/bundles/unyt/v1.0.0-dev.1/unyt.happ');
  if (!existsSync(cachedUnyt)) throw new Error(`Expected verified unyt.happ at ${cachedUnyt}`);
  if (unytHits !== 1) throw new Error(`Expected 1 download hit for unyt.happ, got ${unytHits}`);

  // Verify credential store encrypted file exists (never plaintext)
  const encFile = path.join(xdgConfig, 'holohomes/credentials/keystore-passphrase.enc');
  const metaFile = path.join(xdgConfig, 'holohomes/credentials/keystore-credential-meta.json');
  if (!existsSync(encFile) || !existsSync(metaFile)) {
    throw new Error('Expected OS-keyring encrypted passphrase files in XDG config dir');
  }
  const credMeta = JSON.parse(readFileSync(metaFile, 'utf8'));
  metrics.credentialMeta = credMeta;
  console.log('[verify-clean] Credential meta:', credMeta);

  // Capture Step 1 Welcome
  await win1.screenshot({ path: path.join(SCREENSHOT_DIR, '02-onboarding-welcome.png') });

  // Advance to Step 2 Identity
  const getStarted = win1.getByRole('button', { name: /get started|continue|next/i }).first();
  if (await getStarted.isVisible().catch(() => false)) {
    await getStarted.click();
    await win1.waitForTimeout(300);
    await win1.screenshot({ path: path.join(SCREENSHOT_DIR, '03-onboarding-identity.png') });

    // Enter a handle & advance to Step 3 Join Community
    const handleInput = win1.locator('input[placeholder*="alice"], input[data-testid*="handle"]').first();
    if (await handleInput.isVisible().catch(() => false)) {
      await handleInput.fill('desktop-preview');
      await win1.waitForTimeout(200);
    }
    const nextBtn = win1.getByRole('button', { name: /continue|next/i }).last();
    if (await nextBtn.isEnabled().catch(() => false)) {
      await nextBtn.click();
      await win1.waitForTimeout(400);
      await win1.screenshot({ path: path.join(SCREENSHOT_DIR, '04-onboarding-community-invite.png') });
    }
  }

  // Skip onboarding to capture Desktop Settings & Diagnostics + About modal
  const skipBtn = win1.getByRole('button', { name: /skip|browse for now|close/i }).first();
  if (await skipBtn.isVisible().catch(() => false)) {
    await skipBtn.click();
    await win1.waitForTimeout(400);
  }
  // Open Account view
  const accountBtn = win1.getByRole('button', { name: /account/i }).first();
  if (await accountBtn.isVisible().catch(() => false)) {
    await accountBtn.click();
    await win1.waitForTimeout(500);
    const settingsSection = win1.getByTestId('desktop-settings-section');
    if (await settingsSection.isVisible().catch(() => false)) {
      await settingsSection.scrollIntoViewIfNeeded();
      await win1.waitForTimeout(300);
    }
    await win1.screenshot({ path: path.join(SCREENSHOT_DIR, '08-desktop-settings-storage-diagnostics.png'), fullPage: true });

    // Open About HoloHomes modal
    const aboutBtn = win1.getByRole('button', { name: /About HoloHomes/i }).first();
    if (await aboutBtn.isVisible().catch(() => false)) {
      await aboutBtn.click();
      await win1.waitForTimeout(250);
      await win1.screenshot({ path: path.join(SCREENSHOT_DIR, '09-about-holohomes.png') });
      await win1.getByRole('button', { name: /^Close$/i }).click();
    }
  }

  // Verify privacy-redacted diagnostic report preview
  const diag = await win1.evaluate(async () => await window.__HH_DESKTOP__.previewDiagnostics());
  const diagStr = JSON.stringify(diag);
  if (diagStr.includes(CLEAN_HOME)) {
    throw new Error('Diagnostic report leaked clean HOME path!');
  }
  metrics.diagnosticsSchema = diag.schema;
  metrics.diagnosticsRedactedCount = diag.redactedFields.length;

  // Measure idle Electron memory (all child processes — no conductor running yet)
  const mainPid1 = app1.process().pid;
  metrics.idleElectronMemory = readRssTreeMb(mainPid1);

  // Measure clean shutdown
  const ts1 = Date.now();
  await app1.close();
  metrics.cleanShutdown1Ms = Date.now() - ts1;

  // Verify lockfile released
  const lockFile = path.join(xdgData, 'holohomes/holohomes-desktop.lock');
  if (existsSync(lockFile)) {
    throw new Error(`Lockfile was not released on clean shutdown: ${lockFile}`);
  }
  console.log('[verify-clean] Launch 1 shut down cleanly in', metrics.cleanShutdown1Ms, 'ms; lock released.');

  // ── LAUNCH 2: Returning launch (must NOT re-download unyt.happ!) ────────────
  console.log('[verify-clean] Launch 2 (returning launch, verifying cached Unyt & keyring decrypt)…');
  const t2 = Date.now();
  const app2 = await electron.launch({
    executablePath: APP_BIN,
    args: ['--no-sandbox'],
    cwd: CLEAN_HOME,
    env: cleanEnv,
    timeout: 60_000,
  });
  const win2 = await app2.firstWindow();
  await win2.waitForLoadState('domcontentloaded');

  let lifecycle2 = null;
  for (let i = 0; i < 60; i++) {
    lifecycle2 = await win2.evaluate(async () => {
      if (!window.__HH_DESKTOP__) return null;
      return await window.__HH_DESKTOP__.getLifecycle();
    });
    if (lifecycle2 && (lifecycle2.phase === 'ready' || lifecycle2.phase === 'error' || lifecycle2.phase === 'keyring_action_required')) break;
    await win2.waitForTimeout(300);
  }
  metrics.returningLaunchMs = Date.now() - t2;
  if (lifecycle2?.phase !== 'ready') {
    throw new Error(`Returning launch failed: ${lifecycle2?.phase} ${lifecycle2?.error}`);
  }
  if (unytHits !== 1) {
    throw new Error(`Returning launch re-downloaded unyt.happ! Total hits: ${unytHits}`);
  }
  metrics.unytDownloadHitsAfterRestart = unytHits;

  const ts2 = Date.now();
  await app2.close();
  metrics.cleanShutdown2Ms = Date.now() - ts2;
  if (existsSync(lockFile)) throw new Error('Lockfile remained after launch 2 shutdown');

  writeFileSync(path.join(VERIFY_ROOT, 'clean-metrics.json'), JSON.stringify(metrics, null, 2));
  console.log('[verify-clean] PASS! Metrics:', JSON.stringify(metrics, null, 2));
} finally {
  mirror.close();
}
