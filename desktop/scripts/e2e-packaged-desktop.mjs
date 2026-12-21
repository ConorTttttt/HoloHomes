#!/usr/bin/env node
/**
 * Alpha 1.3 Live Packaged Desktop E2E Acceptance (Sections 20, 21, 23).
 *
 * Drives the ACTUAL packaged Linux desktop binary (extracted from the .deb) for two
 * independent isolated participant profiles (`desktop-host` and `desktop-guest`) on a
 * fresh isolated operator test community with shared media enabled (`--media-dist --media-provider`).
 *
 * Reuses the exact verified UI selectors from `e2e/tests/standalone-live-media.spec.ts`
 * and `e2e/helpers/holohomes.ts`.
 */
import { createRequire } from 'node:module';
import { execSync, spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(REPO, 'e2e/package.json'));
const { _electron: electron, expect } = require('@playwright/test');

function cliArg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

// Usage: node desktop/scripts/e2e-packaged-desktop.mjs --app <extracted>/opt/holohomes-desktop/holohomes-desktop-bin --root <new dir>
// (verify-clean-desktop.mjs prints an extracted root). The root must not exist: nothing is deleted.
const WORKTREE = REPO;
const ALPHA12_DIST = path.join(REPO, 'dist');
const UNYT_FILE = path.join(REPO, 'unyt/vendor/unyt.happ');
const APP_BIN = path.resolve(cliArg('--app') ?? process.env.HOLOHOMES_DESKTOP_BIN ?? '');
const E2E_ROOT = path.resolve(cliArg('--root') ?? `/mnt/holochain/hh-tmp/desktop-e2e-${Date.now()}`);
const SCREENSHOT_DIR = path.resolve(cliArg('--screenshots') ?? path.join(E2E_ROOT, 'screenshots'));
const PHOTO_1 = path.join(WORKTREE, 'ui/src/assets/images/cornwall_coastal_cottage_1796428409674.jpg');
const PHOTO_2 = path.join(WORKTREE, 'ui/src/assets/images/edinburgh_georgian_bedroom_1796428411875.jpg');
const OPERATOR_CWD = REPO;

if (!cliArg('--app') && !process.env.HOLOHOMES_DESKTOP_BIN) {
  throw new Error('Pass --app <extracted .deb>/opt/holohomes-desktop/holohomes-desktop-bin');
}
if (!existsSync(APP_BIN)) {
  throw new Error(`Extracted desktop binary not found at ${APP_BIN}.`);
}
if (existsSync(E2E_ROOT)) throw new Error(`${E2E_ROOT} already exists: pass a new --root (this script never deletes).`);

mkdirSync(SCREENSHOT_DIR, { recursive: true });
mkdirSync(E2E_ROOT, { recursive: true });

const results = { startedAt: new Date().toISOString(), steps: [], metrics: {}, failures: [] };
const logStep = (name, detail) => {
  results.steps.push({ step: name, at: new Date().toISOString(), ...(detail !== undefined ? { detail } : {}) });
  console.log(`[desktop-e2e] ✓ ${name}`, detail ? JSON.stringify(detail) : '');
};

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => (typeof addr === 'object' && addr ? resolve(addr.port) : reject(new Error('no port'))));
    });
  });
}

function readTree(rootPid) {
  try {
    const out = execSync('ps -e -o pid=,ppid=,rss=,comm=', { encoding: 'utf8' });
    const children = new Map();
    const rows = new Map();
    for (const line of out.trim().split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line);
      if (!m) continue;
      const pid = Number(m[1]);
      const ppid = Number(m[2]);
      const rssKb = Number(m[3]);
      const comm = m[4].trim();
      rows.set(pid, { rssKb, comm });
      if (!children.has(ppid)) children.set(ppid, []);
      children.get(ppid).push(pid);
    }
    let electronKb = 0;
    let conductorKb = 0;
    const conductorPids = [];
    const queue = [rootPid];
    const seen = new Set();
    while (queue.length) {
      const p = queue.shift();
      if (seen.has(p)) continue;
      seen.add(p);
      const r = rows.get(p);
      if (r) {
        if (r.comm.includes('holochain')) {
          conductorKb += r.rssKb;
          conductorPids.push(p);
        } else {
          electronKb += r.rssKb;
        }
      }
      for (const c of children.get(p) ?? []) queue.push(c);
    }
    return {
      electronMb: Math.round(electronKb / 1024),
      conductorMb: Math.round(conductorKb / 1024),
      totalMb: Math.round((electronKb + conductorKb) / 1024),
      processCount: seen.size,
      conductorPids,
    };
  } catch {
    return null;
  }
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function dirSizeMb(dir) {
  try {
    const out = execSync(`du -sb "${dir}"`, { encoding: 'utf8' }).trim();
    return Math.round((Number(out.split(/\s+/)[0]) / (1024 * 1024)) * 10) / 10;
  } catch {
    return 0;
  }
}

async function stopProcGroup(child, label) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch {} }
  await new Promise(resolve => {
    const t = setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch {}
      resolve();
    }, 15_000);
    child.once('exit', () => { clearTimeout(t); resolve(); });
  });
  console.log(`[desktop-e2e] stopped ${label}`);
}

function startOperator(dataDir, port, seed) {
  const nodeBin = '/home/sf/.nvm/versions/node/v24.21.0/bin/node';
  const child = spawn(
    nodeBin,
    [
      'unyt/devnet/network-node.ts',
      'operator',
      '--public-url', `http://127.0.0.1:${port}`,
      '--listen', `127.0.0.1:${port}`,
      '--seed', seed,
      '--data', dataDir,
      '--happ', path.join(ALPHA12_DIST, 'holo_airbnb.happ'),
      '--manifest', path.join(ALPHA12_DIST, 'holohomes-manifest.json'),
      '--media-dist', ALPHA12_DIST,
      '--media-provider',
    ],
    {
      cwd: OPERATOR_CWD,
      env: { ...process.env, PATH: `/home/sf/.nvm/versions/node/v24.21.0/bin:${process.env.PATH ?? '/usr/bin:/bin'}` },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    },
  );
  let logs = '';
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Operator timed out:\n${logs.slice(-2500)}`)), 240_000);
    const onData = chunk => {
      logs += chunk.toString();
      if (logs.length > 200_000) logs = logs.slice(-100_000);
      if (/test executor running/i.test(logs) && existsSync(path.join(dataDir, 'network.json'))) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Operator exited ${code}:\n${logs.slice(-2500)}`));
    });
  });
  return { child, ready };
}

function makeCleanEnv(profileHome, unytUrl) {
  const xdgData = path.join(profileHome, '.local/share');
  const xdgConfig = path.join(profileHome, '.config');
  const xdgCache = path.join(profileHome, '.cache');
  const xdgState = path.join(profileHome, '.local/state');
  for (const d of [xdgData, xdgConfig, xdgCache, xdgState]) mkdirSync(d, { recursive: true });
  return {
    HOME: profileHome,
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
}

async function stubPhotonForLondon(page) {
  await page.route('https://photon.komoot.io/**', route => {
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [-0.1276, 51.5072] },
            properties: {
              name: 'Regent Canal Row',
              street: 'Fictional Regent Canal Row',
              city: 'London',
              country: 'United Kingdom',
              countrycode: 'GB',
              postcode: 'NW1 8XX',
              osm_type: 'W',
            },
          },
        ],
      }),
    });
  });
}

async function launchPackagedProfile(profileName, profileHome, unytUrl) {
  const t0 = Date.now();
  const app = await electron.launch({
    executablePath: APP_BIN,
    args: ['--no-sandbox', '--profile', profileName],
    cwd: profileHome,
    env: makeCleanEnv(profileHome, unytUrl),
    timeout: 60_000,
  });
  const win = await app.firstWindow();
  await win.waitForLoadState('domcontentloaded');
  await stubPhotonForLondon(win);

  let lifecycle = null;
  for (let i = 0; i < 80; i++) {
    lifecycle = await win.evaluate(async () => (window.__HH_DESKTOP__ ? await window.__HH_DESKTOP__.getLifecycle() : null));
    if (lifecycle && ['ready', 'error', 'degraded', 'keyring_action_required'].includes(lifecycle.phase)) break;
    await win.waitForTimeout(400);
  }
  const launchMs = Date.now() - t0;
  if (lifecycle?.phase !== 'ready') {
    await win.screenshot({ path: path.join(SCREENSHOT_DIR, `fail-${profileName}.png`) }).catch(() => {});
    await app.close().catch(() => {});
    throw new Error(`${profileName} failed to reach ready: ${lifecycle?.phase} — ${lifecycle?.error ?? lifecycle?.message}`);
  }
  return { app, win, lifecycle, launchMs };
}

async function navigateView(page, label) {
  await page.locator('header').getByRole('button', { name: new RegExp(label, 'i') }).first().click();
}

async function readAgentKeyFromAccount(page) {
  await navigateView(page, 'Account');
  const techBtn = page.getByRole('button', { name: /Technical identifiers/i }).first();
  await expect(techBtn).toBeVisible({ timeout: 20_000 });
  if ((await techBtn.getAttribute('aria-expanded')) !== 'true') await techBtn.click();
  const keyLoc = page.locator('text=/uhCAk[A-Za-z0-9_-]{20,}/').first();
  await expect(keyLoc).toBeVisible({ timeout: 15_000 });
  return (await keyLoc.innerText()).trim();
}

async function readLedgerNumber(page, symbol) {
  await navigateView(page, 'Wallet');
  await expect(page.getByText('Wallet connected')).toBeVisible({ timeout: 150_000 });
  const refresh = page.getByRole('button', { name: 'Refresh wallet balances and activity' });
  await expect(refresh).toBeEnabled({ timeout: 30_000 });
  await refresh.click();
  await expect(refresh).toHaveText('Refresh', { timeout: 30_000 });
  const card = page.getByTestId(`currency-card-${symbol}`);
  await expect(card).toBeVisible({ timeout: 15_000 });
  return (await card.getByTestId('ledger-balance').innerText()).trim();
}

async function collectUntilBalance(page, symbol, expectedText, timeout = 180_000) {
  await navigateView(page, 'Wallet');
  await expect(async () => {
    const refresh = page.getByRole('button', { name: 'Refresh wallet balances and activity' });
    if (await refresh.isEnabled().catch(() => false)) {
      await refresh.click();
      await expect(refresh).toHaveText('Refresh', { timeout: 25_000 });
    }
    const collectBtn = page.getByTestId('collect-pending-payments-btn');
    if ((await collectBtn.isVisible().catch(() => false)) && (await collectBtn.isEnabled().catch(() => false))) {
      await collectBtn.click();
      await expect(page.getByTestId('payout-collection-result')).toBeVisible({ timeout: 25_000 });
      await expect(refresh).toBeEnabled({ timeout: 20_000 });
      await refresh.click();
      await expect(refresh).toHaveText('Refresh', { timeout: 25_000 });
    }
    const bal = (await page.getByTestId(`currency-card-${symbol}`).getByTestId('ledger-balance').innerText()).trim();
    expect(bal).toBe(expectedText);
  }).toPass({ timeout, intervals: [2500] });
}

function escrowPanelLocator(page, viewer, requestHash) {
  return requestHash
    ? page.locator(`[data-testid="escrow-panel-${viewer}"][data-request-hash="${requestHash}"]`)
    : page.getByTestId(`escrow-panel-${viewer}`).first();
}

async function confirmEscrowAction(panel, label) {
  const dialog = panel.getByRole('alertdialog', { name: 'Confirm' });
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await dialog.getByRole('button', { name: `Confirm: ${label}` }).click();
}

async function selectTripsTab(page, tab) {
  const labelMap = {
    Upcoming: /^Upcoming\b/i,
    Requests: /^Requests/i,
    Past: /^Past/i,
    Cancelled: /Cancelled & expired/i,
  };
  await page.getByRole('tab', { name: labelMap[tab] }).click();
}

async function discoverListing(page, title, hubLabel = 'London') {
  const listingHeading = page.getByRole('heading', { name: title }).first();
  await expect(async () => {
    await navigateView(page, 'Explore');
    const clearBtn = page.getByRole('button', { name: 'Clear destination' });
    if (await clearBtn.isVisible().catch(() => false)) {
      await clearBtn.click();
    } else {
      await page.locator('#search-destination').click();
    }
    await page.getByRole('button', { name: hubLabel, exact: true }).first().click();
    const expandBtn = page.getByRole('button', { name: /Expand to regional \(500 km\)/i });
    if (await expandBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
      await expandBtn.click();
    }
    await expect(listingHeading).toBeVisible({ timeout: 20_000 });
  }).toPass({ timeout: 180_000, intervals: [3000] });
  await listingHeading.click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
}

async function onboardViaDesktop(page, networkJsonText, handle, displayName, focus) {
  await expect(page.getByTestId('onboarding-modal')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('onboarding-next-btn').click();
  await page.getByTestId('onboarding-handle-input').fill(handle);
  await page.getByTestId('onboarding-displayname-input').fill(displayName);
  await page.getByTestId('onboarding-next-btn').click();

  await page.getByTestId('invite-text-input').fill(networkJsonText);
  await page.getByRole('button', { name: /Verify invitation/i }).click();
  const trustSummary = page.getByTestId('invite-trust-summary');
  await expect(trustSummary).toBeVisible({ timeout: 20_000 });
  await expect(trustSummary).toContainText(/(Experimental|Canonical) DNA verified/i);
  await page.getByTestId('onboarding-next-btn').click();

  const tProv = Date.now();
  await page.getByTestId('provision-wallet-btn').click();
  await expect(page.getByTestId('onboarding-step-badge')).toContainText('Step 5 of 6', { timeout: 240_000 });
  const provisionMs = Date.now() - tProv;
  await expect(page.getByTestId('test-credit-onboarding-card')).toContainText('Test credits active', { timeout: 90_000 });
  if (focus === 'Start hosting') {
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '05-onboarding-wallet-and-ledger.png') });
  }
  await page.getByTestId('onboarding-next-btn').click();
  await page.getByRole('radio', { name: new RegExp(focus, 'i') }).click();
  await page.getByTestId('onboarding-complete-btn').click();
  await expect(page.getByTestId('onboarding-modal')).toBeHidden();
  const agentKey = await readAgentKeyFromAccount(page);
  return { agentKey, provisionMs };
}

// Local HTTP mirror serving real unyt.happ
const unytSize = statSync(UNYT_FILE).size;
const mirror = http.createServer((req, res) => {
  if (req.url === '/unyt.happ') {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(unytSize) });
    createReadStream(UNYT_FILE).pipe(res);
    return;
  }
  res.writeHead(404).end();
});
await new Promise(resolve => mirror.listen(0, '127.0.0.1', resolve));
const unytUrl = `http://127.0.0.1:${mirror.address().port}/unyt.happ`;

const operatorPort = await freePort();
const operatorDir = path.join(E2E_ROOT, 'operator');
// Leave room for the keystore Unix socket under each isolated profile.
const hostHome = path.join(E2E_ROOT, 'h');
const guestHome = path.join(E2E_ROOT, 'g');
mkdirSync(hostHome, { recursive: true });
mkdirSync(guestHome, { recursive: true });

let operator = null;
let host = null;
let guest = null;

try {
  // ── 1. Start isolated test community operator (with media provider) ────────
  const tOp = Date.now();
  const seed = `hh-desktop-e2e-${Date.now()}`;
  console.log('[desktop-e2e] Starting isolated operator on port', operatorPort);
  operator = startOperator(operatorDir, operatorPort, seed);
  await operator.ready;
  const networkJsonText = readFileSync(path.join(operatorDir, 'network.json'), 'utf8');
  results.metrics.operatorReadyMs = Date.now() - tOp;
  logStep('1. Isolated test community started', { port: operatorPort, ms: results.metrics.operatorReadyMs });

  // ── 2–7. Host packaged desktop launch & onboarding ─────────────────────────
  host = await launchPackagedProfile('desktop-host', hostHome, unytUrl);
  results.metrics.hostFirstLaunchMs = host.launchMs;
  const hostOnboard = await onboardViaDesktop(host.win, networkJsonText, 'host-desktop', 'Host Clara', 'Start hosting');
  results.metrics.hostProvisionMs = hostOnboard.provisionMs;
  results.metrics.hostMemoryWithConductor = readTree(host.app.process().pid);
  logStep('2-7. Host launched & onboarded', {
    launchMs: host.launchMs,
    provisionMs: hostOnboard.provisionMs,
    credBackend: host.lifecycle.credentials.backend,
    agentPrefix: hostOnboard.agentKey.slice(0, 14),
    memory: results.metrics.hostMemoryWithConductor,
  });

  // ── 8. Host publishes property with 2 stripped photos + private arrival ────
  const listingTitle = 'Desktop Canal Studio London';
  await navigateView(host.win, 'Hosting');
  await host.win.getByRole('button', { name: 'List your home' }).first().click();
  const wizard = host.win.getByTestId('host-listing-wizard');
  await expect(wizard).toBeVisible({ timeout: 15_000 });
  await wizard.getByLabel('Listing address search').fill('Fictional Regent Canal Row London');
  await wizard.getByRole('button', { name: 'Search', exact: true }).click();
  await wizard.getByTestId('location-search-results').getByRole('button').first().click();
  await expect(wizard.getByTestId('host-location-picker')).toHaveAttribute('data-location-status', 'confirmed');
  await wizard.getByTestId('wizard-continue-btn').click();
  const pricingCard = wizard.getByTestId('wizard-card-base-pricing');
  await pricingCard.getByLabel(/Pricing currency/i).selectOption('GBP');
  await pricingCard.getByLabel(/Base nightly rate/i).fill('50');
  await pricingCard.getByLabel(/Cleaning fee/i).fill('0');
  await pricingCard.getByLabel('Weekend surcharge (%)').fill('0');
  await wizard.getByPlaceholder('e.g. Sunlit Santos Loft with River Terrace').fill(listingTitle);
  await wizard.locator('#wizard-desc').fill('Published directly from HoloHomes packaged Linux desktop.');
  await wizard.getByTestId('wizard-continue-btn').click();
  await wizard.getByTestId('location-confirmation').getByTestId('location-ack').check();
  await wizard.getByTestId('photo-file-input').setInputFiles([PHOTO_1, PHOTO_2]);
  await expect(wizard.getByTestId('managed-photo-1')).toContainText('Metadata stripped', { timeout: 120_000 });
  await wizard.getByTestId('wizard-save-btn').click();
  await expect(wizard).toBeHidden({ timeout: 180_000 });
  const hostCard = host.win.locator('article', { hasText: listingTitle }).first();
  await expect(hostCard).toBeVisible({ timeout: 30_000 });

  // Private arrival setup with exact standalone-live-media selectors, then close modal cleanly!
  await hostCard.getByRole('button', { name: /Check-in & arrival/ }).click();
  const hostModal = host.win.getByTestId('private-property-details-modal');
  await expect(hostModal).toBeVisible();
  await hostModal.getByLabel('Street address').fill('Fictional Regent Canal Row');
  await hostModal.getByLabel('Property number').fill('18');
  await hostModal.getByLabel('Town').fill('London');
  await hostModal.getByLabel('Postcode').fill('NW1 8XX');
  await hostModal.getByLabel('Country').fill('United Kingdom');
  await hostModal.getByLabel('Check-in instructions').fill('Ring bell 18 after 15:00');
  await hostModal.getByTestId('save-private-details-btn').click();
  await expect(hostModal.getByTestId('private-details-save-notice')).toBeVisible({ timeout: 25_000 });
  await hostModal.locator('#host-door-code').fill('DESKTOP-4812');
  await hostModal.getByLabel(/Hours before check-in/).fill('720');
  await hostModal.getByTestId('save-access-details-btn').click();
  await expect(hostModal.getByTestId('private-details-save-notice')).toBeVisible({ timeout: 25_000 });
  await hostModal.getByRole('button', { name: 'Close private property details' }).click();
  await expect(hostModal).toBeHidden({ timeout: 10_000 });
  // Set v2 booking policy (Escrow, Europe/London, deposit 50, Manual, Flexible)
  await hostCard.getByText('Booking preferences & promotions').click();
  const prefs = hostCard.locator('details', { hasText: 'Booking preferences & promotions' });
  await prefs.getByLabel('Property time zone').fill('Europe/London');
  await prefs.getByLabel('Payment').selectOption('Escrow');
  await prefs.getByLabel(/Refundable deposit/i).fill('50');
  await prefs.getByRole('button', { name: 'Save preferences' }).click();
  await expect(prefs).toContainText('Booking preferences saved.', { timeout: 30_000 });
  logStep('8. Host published property, 2 stripped photos, private arrival details & v2 booking policy');

  // ── Guest packaged desktop launch & onboarding ─────────────────────────────
  guest = await launchPackagedProfile('desktop-guest', guestHome, unytUrl);
  results.metrics.guestFirstLaunchMs = guest.launchMs;
  const guestOnboard = await onboardViaDesktop(guest.win, networkJsonText, 'guest-desktop', 'Guest Ben', 'Explore places to stay');
  results.metrics.guestProvisionMs = guestOnboard.provisionMs;
  const guestStartBal = await readLedgerNumber(guest.win, 'HHT-GBP');
  const hostStartBal = await readLedgerNumber(host.win, 'HHT-GBP');
  logStep('3-7b. Guest launched, onboarded & initial HHT balances confirmed', {
    launchMs: guest.launchMs,
    provisionMs: guestOnboard.provisionMs,
    guestStartBal,
    hostStartBal,
  });

  // ── 9. Guest discovers property & views distributed photos ─────────────────
  const tDisc = Date.now();
  await discoverListing(guest.win, listingTitle, 'London');
  results.metrics.guestDiscoveryMs = Date.now() - tDisc;
  await expect
    .poll(async () => {
      return await guest.win.evaluate(() => {
        const imgs = [...document.querySelectorAll('img')].filter(i => i.src.startsWith('blob:') || i.src.startsWith('data:'));
        return imgs.filter(i => i.complete && i.naturalWidth > 0).length;
      });
    }, { timeout: 180_000, intervals: [3000] })
    .toBeGreaterThanOrEqual(2);
  const publicText = await guest.win.locator('body').innerText();
  expect(publicText).not.toContain('NW1 8XX');
  expect(publicText).not.toContain('DESKTOP-4812');
  results.metrics.guestActiveGalleryMemory = readTree(guest.app.process().pid);
  await guest.win.screenshot({ path: path.join(SCREENSHOT_DIR, '06-explore-and-distributed-gallery.png') });
  logStep('9. Guest discovered listing & loaded distributed photos (private details hidden)', {
    discoveryMs: results.metrics.guestDiscoveryMs,
    galleryMemory: results.metrics.guestActiveGalleryMemory,
  });

  // ── 10. Private enquiry & reply ────────────────────────────────────────────
  const enquiry = 'Hi Clara, arriving around 17:00 — are the photos from the studio?';
  const reply = 'Hi Ben, yes — both photos are from the canal-view studio.';
  await guest.win.getByTestId('contact-host').click();
  const gDrawer = guest.win.getByTestId('private-conversation');
  await expect(gDrawer).toBeVisible({ timeout: 15_000 });
  await gDrawer.getByLabel('Message text').fill(enquiry);
  await gDrawer.getByRole('button', { name: 'Send message' }).click();
  await expect(gDrawer.getByTestId('private-message').filter({ hasText: enquiry })).toBeVisible({ timeout: 25_000 });
  await gDrawer.getByRole('button', { name: 'Close messages drawer' }).click();

  await navigateView(host.win, 'Messages');
  await expect(host.win.getByTestId('conversation-row').first()).toBeVisible({ timeout: 90_000 });
  await host.win.getByTestId('conversation-row').first().click();
  const hDrawer = host.win.getByTestId('private-conversation');
  await expect(hDrawer).toContainText(enquiry, { timeout: 60_000 });
  await hDrawer.getByLabel('Message text').fill(reply);
  await hDrawer.getByRole('button', { name: 'Send message' }).click();
  await expect(hDrawer.getByTestId('private-message').filter({ hasText: reply })).toBeVisible({ timeout: 25_000 });
  await hDrawer.getByRole('button', { name: 'Close messages drawer' }).click();
  logStep('10. Private enquiry sent & host replied');

  // ── 11-13. Request booking, escrow accept, HHT payment, confirmed ──────────
  await discoverListing(guest.win, listingTitle, 'London');
  const calendar = guest.win.getByTestId('property-availability-calendar');
  await expect(calendar).toBeVisible();
  await guest.win.getByRole('button', { name: 'Next availability month' }).click();
  const enabledDays = calendar.locator('button:not([disabled])');
  await enabledDays.nth(2).click();
  await enabledDays.nth(5).click();
  await expect(guest.win.getByText(/Escrow required · HHT-GBP/i).first()).toBeVisible({ timeout: 25_000 });
  await expect(guest.win.getByText(/Total 200 HHT-GBP/i).first()).toBeVisible({ timeout: 20_000 });
  await expect(guest.win.getByText(/paid by host/i).first()).toBeVisible({ timeout: 20_000 });
  await guest.win.getByPlaceholder('Introduce yourself and share your arrival plans...').fill('Desktop E2E stay');
  await guest.win.getByRole('button', { name: /^Request Booking/i }).click();
  await expect(guest.win.getByRole('button', { name: 'View in My Trips' })).toBeVisible({ timeout: 25_000 });

  await navigateView(host.win, 'Hosting');
  await host.win.getByRole('tab', { name: /Requests/i }).click();
  const reqCard = host.win.locator('article', { hasText: listingTitle }).first();
  await expect(reqCard).toBeVisible({ timeout: 45_000 });
  await reqCard.getByRole('button', { name: /Accept agreed terms|Accept with HHT escrow/i }).first().click();
  await expect(host.win.getByTestId('escrow-panel-host').first()).toBeVisible({ timeout: 30_000 });

  await navigateView(guest.win, 'Trips');
  await selectTripsTab(guest.win, 'Upcoming');
  const gPanel = guest.win.locator('[data-testid="escrow-panel-guest"]').filter({ has: guest.win.getByTestId('escrow-payment-breakdown') }).first();
  await expect(gPanel).toBeVisible({ timeout: 60_000 });
  const reqHash = await gPanel.getAttribute('data-request-hash');
  const tPay = Date.now();
  await gPanel.getByRole('button', { name: /^Pay / }).click();
  await expect(gPanel.getByRole('button', { name: /^Pay / })).toHaveCount(0);
  await confirmEscrowAction(gPanel, 'Pay');
  await expect(gPanel.getByRole('button', { name: 'Confirm: Pay' })).toHaveCount(0);
  await expect(escrowPanelLocator(guest.win, 'guest', reqHash)).toContainText(/Confirmed: your payment is locked/i, { timeout: 120_000 });
  results.metrics.authoriseToLockMs = Date.now() - tPay;
  logStep('11-13. Booking requested, accepted with escrow, paid & confirmed', { reqHash, authoriseToLockMs: results.metrics.authoriseToLockMs });

  // ── 14. Guest accesses eligible private arrival info ───────────────────────
  await guest.win.getByTestId(`open-arrival-guide-${reqHash}`).click();
  const guide = guest.win.getByTestId('guest-arrival-guide');
  await expect(guide).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(
      async () => {
        if (await guide.getByTestId('concealed-access-code').isVisible().catch(() => false)) return true;
        const ask = guide.getByTestId('ask-host-arrival-btn');
        if (await ask.isVisible({ timeout: 500 }).catch(() => false)) await ask.click();
        else await guide.getByTestId('refresh-arrival-btn').click();
        return guide.getByTestId('concealed-access-code').isVisible().catch(() => false);
      },
      { timeout: 120_000, intervals: [2000, 3000, 4000] },
    )
    .toBe(true);
  await expect(guide.getByTestId('arrival-exact-address')).toContainText('NW1 8XX');
  await guide.getByTestId('reveal-access-code-btn').click();
  await expect(guide.getByTestId('revealed-access-code')).toContainText('DESKTOP-4812');
  await guide.getByRole('button', { name: 'Close arrival guide' }).click();
  logStep('14. Guest accessed eligible private arrival information & door code');

  // ── 15-17. Verify production date gating, then guest cancels & receives full refund ──
  await navigateView(guest.win, 'Trips');
  await selectTripsTab(guest.win, 'Upcoming');
  const gEscrow = escrowPanelLocator(guest.win, 'guest', reqHash);
  // Future stay (>12 h ahead): production EARLY_CHECK_IN_MICROS rule hides check-in and checkout.
  await expect(gEscrow.getByRole('button', { name: "I've arrived" })).toHaveCount(0);
  await expect(gEscrow.getByRole('button', { name: 'Check out' })).toHaveCount(0);
  await gEscrow.getByRole('button', { name: /More options and details/i }).click();
  await gEscrow.getByRole('button', { name: /Cancel stay \(full refund/i }).click();
  await guest.win.getByTestId('confirm-cancel-booking-btn').click();
  await expect(async () => {
    await selectTripsTab(guest.win, 'Cancelled');
    await expect(escrowPanelLocator(guest.win, 'guest', reqHash)).toContainText(/Cancelled: full refund/i, { timeout: 2000 });
  }).toPass({ timeout: 90_000 });

  await collectUntilBalance(guest.win, 'HHT-GBP', '0 HHT-GBP', 180_000);
  expect(await readLedgerNumber(host.win, 'HHT-GBP')).toBe('0 HHT-GBP');
  expect(await readLedgerNumber(guest.win, 'HHT-GBP')).toBe('0 HHT-GBP');
  expect(await readLedgerNumber(guest.win, 'HHT-EUR')).toBe('0 HHT-EUR');
  await guest.win.getByTestId('currency-card-HHT-GBP').scrollIntoViewIfNeeded();
  await guest.win.screenshot({ path: path.join(SCREENSHOT_DIR, '07-travel-wallet-and-refund.png') });
  logStep('15-17. Production date gating confirmed, guest cancelled with full refund (host 0, guest 0, EUR 0)');

  // ── 18-19. Disk usage, clean shutdown & zero-orphan verification ───────────
  results.metrics.hostDiskMb = dirSizeMb(hostHome);
  results.metrics.guestDiskMb = dirSizeMb(guestHome);
  const hostTreeBefore = readTree(host.app.process().pid);
  const guestTreeBefore = readTree(guest.app.process().pid);
  const ownedConductorPids = [...(hostTreeBefore?.conductorPids ?? []), ...(guestTreeBefore?.conductorPids ?? [])];

  const tsh = Date.now();
  await host.app.close();
  results.metrics.hostShutdownMs = Date.now() - tsh;
  const tsg = Date.now();
  await guest.app.close();
  results.metrics.guestShutdownMs = Date.now() - tsg;
  host = null;
  guest = null;

  await new Promise(r => setTimeout(r, 1500));
  const survivingPids = ownedConductorPids.filter(isPidAlive);
  if (survivingPids.length > 0) {
    throw new Error(`Orphaned conductor PIDs survived shutdown: ${survivingPids.join(', ')}`);
  }
  const hostLock = path.join(hostHome, '.local/share/holohomes/profiles/desktop-host/holohomes-desktop.lock');
  const guestLock = path.join(guestHome, '.local/share/holohomes/profiles/desktop-guest/holohomes-desktop.lock');
  if (existsSync(hostLock) || existsSync(guestLock)) {
    throw new Error('Desktop lockfile remained after clean shutdown');
  }
  logStep('18-19. Clean shutdown verified (zero orphaned conductors, locks released)', {
    hostShutdownMs: results.metrics.hostShutdownMs,
    guestShutdownMs: results.metrics.guestShutdownMs,
    verifiedExitedConductorPids: ownedConductorPids,
  });

  // ── 20-22. Restart BOTH packaged profiles & verify full persistence ────────
  host = await launchPackagedProfile('desktop-host', hostHome, unytUrl);
  results.metrics.hostRestartMs = host.launchMs;
  guest = await launchPackagedProfile('desktop-guest', guestHome, unytUrl);
  results.metrics.guestRestartMs = guest.launchMs;

  expect(await readAgentKeyFromAccount(host.win)).toBe(hostOnboard.agentKey);
  expect(await readAgentKeyFromAccount(guest.win)).toBe(guestOnboard.agentKey);
  expect(await readLedgerNumber(host.win, 'HHT-GBP')).toBe('0 HHT-GBP');
  expect(await readLedgerNumber(guest.win, 'HHT-GBP')).toBe('0 HHT-GBP');

  await navigateView(host.win, 'Hosting');
  await expect(host.win.getByText(listingTitle).first()).toBeVisible({ timeout: 60_000 });
  await navigateView(guest.win, 'Trips');
  await selectTripsTab(guest.win, 'Cancelled');
  await expect(escrowPanelLocator(guest.win, 'guest', reqHash)).toContainText(/Cancelled: full refund/i, { timeout: 60_000 });

  await navigateView(guest.win, 'Messages');
  await expect(guest.win.getByTestId('conversation-row').first()).toBeVisible({ timeout: 60_000 });
  await guest.win.getByTestId('conversation-row').first().click();
  const showEnquiryBtn = guest.win.getByRole('button', { name: /Show the enquiry before this booking/i });
  await showEnquiryBtn.waitFor({ state: 'visible', timeout: 30_000 });
  await showEnquiryBtn.click();
  await expect(guest.win.getByTestId('private-conversation')).toContainText(reply, { timeout: 60_000 });
  await guest.win.screenshot({ path: path.join(SCREENSHOT_DIR, '10-returning-participant-persisted.png') });
  logStep('20-22. Both profiles restarted with identical keys, balances, bookings & messages', {
    hostRestartMs: results.metrics.hostRestartMs,
    guestRestartMs: results.metrics.guestRestartMs,
  });

  results.finishedAt = new Date().toISOString();
  writeFileSync(path.join(E2E_ROOT, 'results.json'), JSON.stringify(results, null, 2));
  console.log('[desktop-e2e] ALL 22 STEPS PASSED! Metrics:', JSON.stringify(results.metrics, null, 2));
} catch (err) {
  results.failures.push(err instanceof Error ? err.message : String(err));
  writeFileSync(path.join(E2E_ROOT, 'results.json'), JSON.stringify(results, null, 2));
  console.error('[desktop-e2e] FAILED:', err);
  process.exitCode = 1;
} finally {
  if (host) await host.app.close().catch(() => {});
  if (guest) await guest.app.close().catch(() => {});
  if (operator) await stopProcGroup(operator.child, 'operator');
  mirror.close();
}
