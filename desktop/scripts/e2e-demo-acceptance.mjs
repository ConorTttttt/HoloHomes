#!/usr/bin/env node
/**
 * Alpha 1.3 local full demo acceptance: runs `npm run demo:full` exactly as a person would, then
 * drives the two real demo windows (packaged desktop app, production UI, real adapters, real
 * conductors and Unyt) through the personal testing workflow of docs/DESKTOP_USER_TESTING.md,
 * stops and resumes the demo, checks everything persisted, and finally resets the demo.
 *
 *   HOLOHOMES_DEMO_DIR=<new dir> node desktop/scripts/e2e-demo-acceptance.mjs [--app <holohomes-desktop>] [--keep]
 *
 * The windows are driven through loopback DevTools ports (HOLOHOMES_DEMO_DEBUG_PORTS), the only
 * difference from a person's run. Results: <demo dir>/../<name>-results.json; screenshots go to
 * HH_DEMO_SCREENSHOTS (default docs/screenshots/desktop-demo). Photographs: HH_MEDIA_PHOTOS_DIR
 * (real camera JPEGs with EXIF) or the UI's sample photographs.
 *
 * Test network only: HHT test credits have no monetary value.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
  REPO,
  collectUntilBalance,
  confirmEscrowAction,
  discoverListing,
  escrowPanelLocator,
  expect,
  listingVisibleInSearch,
  navigateView,
  onboardViaDesktop,
  playwright,
  readAgentKeyFromAccount,
  readLedgerNumber,
  selectTripsTab,
  stubPhotonForLondon,
  waitForLifecycle,
} from './lib/desktop-ui-steps.mjs';

const DEMO_DIR = process.env.HOLOHOMES_DEMO_DIR ? path.resolve(process.env.HOLOHOMES_DEMO_DIR) : null;
if (!DEMO_DIR) throw new Error('Set HOLOHOMES_DEMO_DIR to a NEW directory for this run.');
if (existsSync(DEMO_DIR)) throw new Error(`${DEMO_DIR} already exists; use a new directory for each run.`);
const argv = process.argv.slice(2);
const appArg = argv.includes('--app') ? argv[argv.indexOf('--app') + 1] : null;
const KEEP = argv.includes('--keep');
const SHOTS = path.resolve(process.env.HH_DEMO_SCREENSHOTS ?? path.join(REPO, 'docs', 'screenshots', 'desktop-demo'));
const RESULTS = `${DEMO_DIR}-results.json`;
mkdirSync(SHOTS, { recursive: true });

function photoFiles() {
  const dir = process.env.HH_MEDIA_PHOTOS_DIR;
  if (dir && existsSync(dir)) {
    const jpgs = readdirSync(dir).filter(f => /\.jpe?g$/i.test(f)).sort().slice(0, 3);
    if (jpgs.length >= 2) return jpgs.map(f => path.join(dir, f));
  }
  const img = path.join(REPO, 'ui', 'src', 'assets', 'images');
  return ['cornwall_coastal_cottage_1796428409674.jpg', 'edinburgh_georgian_bedroom_1796428411875.jpg'].map(f => path.join(img, f));
}
const PHOTOS = photoFiles();

const results = { startedAt: new Date().toISOString(), demoDir: DEMO_DIR, photos: PHOTOS.map(p => path.basename(p)), steps: [], metrics: {}, failures: [] };
const step = (name, detail) => {
  results.steps.push({ step: name, at: new Date().toISOString(), ...(detail ? { detail } : {}) });
  console.log(`[demo-e2e] ✓ ${name}${detail ? ` ${JSON.stringify(detail)}` : ''}`);
  writeFileSync(RESULTS, JSON.stringify(results, null, 2));
};
const shot = async (page, name) => {
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }).catch(() => {});
};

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

const ports = [await freePort(), await freePort()];
const demoEnv = { ...process.env, HOLOHOMES_DEMO_DIR: DEMO_DIR, HOLOHOMES_DEMO_DEBUG_PORTS: ports.join(',') };

function demo(cmd, ...extra) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'demo', 'full-demo.mjs'), cmd, ...extra], {
    cwd: REPO,
    env: demoEnv,
    encoding: 'utf8',
    timeout: 900_000,
  });
  const ms = Date.now() - t0;
  writeFileSync(`${DEMO_DIR}-${cmd}-${results.steps.length}.log`, `${r.stdout}\n${r.stderr}`);
  if (r.status !== 0) throw new Error(`demo ${cmd} failed (${r.status}):\n${r.stdout}\n${r.stderr}`);
  return { ms, out: r.stdout };
}

/** Attach to the demo window on a DevTools port (it is the app's only page). */
async function attach(port, label) {
  let browser = null;
  for (let i = 0; i < 120 && !browser; i++) {
    browser = await playwright.chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null);
    if (!browser) await new Promise(r => setTimeout(r, 500));
  }
  if (!browser) throw new Error(`could not attach to the ${label} window on port ${port}`);
  let page = null;
  for (let i = 0; i < 120 && !page; i++) {
    page = browser.contexts().flatMap(c => c.pages()).find(p => p.url().startsWith('http://127.0.0.1')) ?? null;
    if (!page) await new Promise(r => setTimeout(r, 500));
  }
  if (!page) throw new Error(`no HoloHomes page in the ${label} window`);
  await stubPhotonForLondon(page);
  return { browser, page };
}

function conductorPidsFor(dir) {
  const pids = [];
  for (const e of readdirSync('/proc')) {
    if (!/^\d+$/.test(e)) continue;
    try {
      const cmd = readFileSync(`/proc/${e}/cmdline`, 'utf8').replace(/\0/g, ' ');
      if (/holochain/.test(cmd) && cmd.includes(dir)) pids.push(Number(e));
    } catch {
      /* gone */
    }
  }
  return pids;
}

let host = null;
let guest = null;
try {
  // ── Start the demo exactly as documented ──────────────────────────────────────────
  const start = demo('full', ...(appArg ? ['--app', appArg] : []), '--sample-listings');
  results.metrics.demoFullMs = start.ms;
  step('npm run demo:full: operator, executor, media provider, sample host and both windows started', { ms: start.ms });
  const networkJsonText = readFileSync(path.join(DEMO_DIR, 'operator', 'network.json'), 'utf8');
  const network = JSON.parse(networkJsonText);

  host = await attach(ports[0], 'host');
  guest = await attach(ports[1], 'guest');
  const hostStart = await waitForLifecycle(host.page);
  const guestStart = await waitForLifecycle(guest.page);
  for (const [who, s] of [['host', hostStart], ['guest', guestStart]]) {
    if (s.lifecycle?.phase !== 'ready') throw new Error(`${who} window: ${s.lifecycle?.phase} ${s.lifecycle?.error ?? ''}`);
  }
  results.metrics.firstRunStages = { host: hostStart.seen, guest: guestStart.seen };
  step('Both windows show the startup screen and reach Ready (first run)', {
    hostCredential: hostStart.lifecycle.credentials.backend,
    stages: hostStart.lifecycle.stages.map(s => `${s.id}:${s.status}`).join(' '),
  });

  // ── 1–3. Identities, community, wallet balances ───────────────────────────────────
  const hostOn = await onboardViaDesktop(host.page, networkJsonText, 'demo-host', 'Host Clara', 'Start hosting', {
    screenshot: n => shot(host.page, `0${['welcome', 'identity', 'community', 'wallet'].indexOf(n) + 2}-onboarding-${n}`),
  });
  const guestOn = await onboardViaDesktop(guest.page, networkJsonText, 'demo-guest', 'Guest Ben', 'Explore places to stay');
  if (!hostOn.invitePreloaded || !guestOn.invitePreloaded) {
    throw new Error(`the demo invitation was not offered in ${!hostOn.invitePreloaded ? 'the host' : 'the guest'} window`);
  }
  results.metrics.hostProvisionMs = hostOn.provisionMs;
  results.metrics.guestProvisionMs = guestOn.provisionMs;
  step('1-2. Host and guest created identities and joined the community', { host: hostOn.agentKey.slice(0, 14), guest: guestOn.agentKey.slice(0, 14), provisionMs: [hostOn.provisionMs, guestOn.provisionMs] });
  const startBal = { host: await readLedgerNumber(host.page, 'HHT-GBP'), guest: await readLedgerNumber(guest.page, 'HHT-GBP') };
  await shot(guest.page, '06-wallet-balances');
  step('3. Wallet balances visible', startBal);

  // ── 4–7. Create property: photographs, location, pricing and offers ───────────────
  const title = 'Demo Canal Studio';
  await navigateView(host.page, 'Hosting');
  await host.page.getByRole('button', { name: 'List your home' }).first().click();
  const wizard = host.page.getByTestId('host-listing-wizard');
  await expect(wizard).toBeVisible({ timeout: 15_000 });
  await wizard.getByLabel('Listing address search').fill('Fictional Regent Canal Row London');
  await wizard.getByRole('button', { name: 'Search', exact: true }).click();
  await wizard.getByTestId('location-search-results').getByRole('button').first().click();
  await expect(wizard.getByTestId('host-location-picker')).toHaveAttribute('data-location-status', 'confirmed');
  await shot(host.page, '07-host-location');
  await wizard.getByTestId('wizard-continue-btn').click();
  const pricing = wizard.getByTestId('wizard-card-base-pricing');
  await pricing.getByLabel(/Pricing currency/i).selectOption('GBP');
  await pricing.getByLabel(/Base nightly rate/i).fill('50');
  await pricing.getByLabel(/Cleaning fee/i).fill('0');
  await pricing.getByLabel('Weekend surcharge (%)').fill('0');
  await wizard.getByPlaceholder('e.g. Sunlit Santos Loft with River Terrace').fill(title);
  await wizard.locator('#wizard-desc').fill('A quiet studio by the canal, published from the HoloHomes desktop demo.');
  await shot(host.page, '08-host-pricing');
  await wizard.getByTestId('wizard-continue-btn').click();
  await wizard.getByTestId('location-confirmation').getByTestId('location-ack').check();
  const tPhotos = Date.now();
  await wizard.getByTestId('photo-file-input').setInputFiles(PHOTOS);
  await expect(wizard.getByTestId(`managed-photo-${PHOTOS.length - 1}`)).toContainText('Metadata stripped', { timeout: 180_000 });
  results.metrics.photoProcessingMs = Date.now() - tPhotos;
  await shot(host.page, '09-host-photos');
  const tPublish = Date.now();
  await wizard.getByTestId('wizard-save-btn').click();
  await expect(wizard).toBeHidden({ timeout: 180_000 });
  results.metrics.publishMs = Date.now() - tPublish;
  const card = host.page.locator('article', { hasText: title }).first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  step('4-6. Property created with real photographs and a confirmed location', { photos: PHOTOS.length, processingMs: results.metrics.photoProcessingMs, publishMs: results.metrics.publishMs });

  await card.getByRole('button', { name: /Manage pricing & offers/ }).click();
  const mgr = host.page.getByTestId('pricing-offers-manager');
  await expect(mgr).toBeVisible({ timeout: 15_000 });
  // New listings start with the default weekly/monthly offers; change the weekly one so a
  // real pricing update is signed and published (or add it if the defaults ever change).
  const editWeekly = mgr.getByRole('button', { name: 'Edit Weekly discount' });
  const weeklyExisted = await editWeekly.isVisible();
  await (weeklyExisted ? editWeekly : mgr.getByRole('button', { name: 'Add Weekly discount' })).click();
  await mgr.getByLabel('Weekly discount (%)').fill('15');
  await mgr.getByRole('button', { name: 'Apply' }).click();
  await shot(host.page, '10-host-offers');
  await mgr.getByTestId('save-pricing-offers').click();
  await expect(mgr).toBeHidden({ timeout: 30_000 });
  step('7. Pricing and a weekly-discount offer (15%) saved (3-night stays keep the base price)', { weeklyExisted });

  // Private arrival information (released 720 h before check-in, so it is available for this stay).
  await card.getByRole('button', { name: /Check-in & arrival/ }).click();
  const pm = host.page.getByTestId('private-property-details-modal');
  await expect(pm).toBeVisible();
  await pm.getByLabel('Street address').fill('Fictional Regent Canal Row');
  await pm.getByLabel('Property number').fill('18');
  await pm.getByLabel('Town').fill('London');
  await pm.getByLabel('Postcode').fill('NW1 8XX');
  await pm.getByLabel('Country').fill('United Kingdom');
  await pm.getByLabel('Check-in instructions').fill('Ring bell 18 after 15:00');
  await pm.getByTestId('save-private-details-btn').click();
  await expect(pm.getByTestId('private-details-save-notice')).toBeVisible({ timeout: 25_000 });
  await pm.locator('#host-door-code').fill('DEMO-4812');
  await pm.getByLabel(/Hours before check-in/).fill('720');
  await pm.getByTestId('save-access-details-btn').click();
  await expect(pm.getByTestId('private-details-save-notice')).toBeVisible({ timeout: 25_000 });
  await pm.getByRole('button', { name: 'Close private property details' }).click();
  await expect(pm).toBeHidden({ timeout: 10_000 });
  step('Private arrival information saved by the host');

  // ── 9–10. Guest discovers it, approximate location only ───────────────────────────
  const tDisc = Date.now();
  await discoverListing(guest.page, title, 'London');
  results.metrics.discoveryMs = Date.now() - tDisc;
  const tGal = Date.now();
  await expect
    .poll(() => guest.page.evaluate(() => [...document.querySelectorAll('img')].filter(i => i.src.startsWith('blob:') && i.complete && i.naturalWidth > 0).length), { timeout: 240_000, intervals: [2000] })
    .toBeGreaterThanOrEqual(Math.min(2, PHOTOS.length));
  results.metrics.galleryMs = Date.now() - tGal;
  await expect(guest.page.getByTestId('approximate-location-note')).toBeVisible({ timeout: 20_000 });
  const pub = await guest.page.locator('body').innerText();
  if (pub.includes('NW1 8XX') || pub.includes('DEMO-4812') || pub.includes('Regent Canal Row 18')) throw new Error('private details visible on the public listing');
  await shot(guest.page, '11-guest-listing-approximate-location');
  step('9-10. Guest discovered the property, saw its photographs and only its approximate location', { discoveryMs: results.metrics.discoveryMs, galleryMs: results.metrics.galleryMs });

  // ── 8. Hide and republish (the guest's search must follow) ────────────────────────
  await navigateView(host.page, 'Hosting');
  const hcard = host.page.locator('article', { hasText: title }).first();
  await expect(hcard).toHaveAttribute('data-listing-status', 'Active', { timeout: 20_000 });
  await hcard.locator('[role="switch"]').click();
  const hide = host.page.getByTestId('hide-property-modal');
  await expect(hide).toBeVisible();
  await hide.getByTestId('confirm-hide-property').click();
  await expect(hide).toBeHidden({ timeout: 20_000 });
  await expect(hcard).toHaveAttribute('data-listing-status', 'Archived', { timeout: 20_000 });
  const tHidden = Date.now();
  await expect.poll(() => listingVisibleInSearch(guest.page, title), { timeout: 180_000, intervals: [3000] }).toBe(false);
  results.metrics.hideSeenByGuestMs = Date.now() - tHidden;
  await hcard.getByRole('button', { name: 'Show property again' }).click();
  await expect(hcard).toHaveAttribute('data-listing-status', 'Active', { timeout: 20_000 });
  const tShown = Date.now();
  await expect.poll(() => listingVisibleInSearch(guest.page, title), { timeout: 180_000, intervals: [3000] }).toBe(true);
  results.metrics.republishSeenByGuestMs = Date.now() - tShown;
  step('8. Property hidden and shown again; the guest search followed both', { hiddenMs: results.metrics.hideSeenByGuestMs, shownMs: results.metrics.republishSeenByGuestMs });

  // ── 11. Contact the host privately ────────────────────────────────────────────────
  await discoverListing(guest.page, title, 'London');
  const enquiry = 'Hi Clara, arriving around 17:00. Is the studio quiet at night?';
  const reply = 'Hi Ben, yes, very quiet. See you then.';
  await guest.page.getByTestId('contact-host').click();
  const gd = guest.page.getByTestId('private-conversation');
  await expect(gd).toBeVisible({ timeout: 15_000 });
  await gd.getByLabel('Message text').fill(enquiry);
  const tMsg = Date.now();
  await gd.getByRole('button', { name: 'Send message' }).click();
  await expect(gd.getByTestId('private-message').filter({ hasText: enquiry })).toBeVisible({ timeout: 25_000 });
  await gd.getByRole('button', { name: 'Close messages drawer' }).click();
  await navigateView(host.page, 'Messages');
  await expect(host.page.getByTestId('conversation-row').first()).toBeVisible({ timeout: 120_000 });
  await host.page.getByTestId('conversation-row').first().click();
  const hd = host.page.getByTestId('private-conversation');
  await expect(hd).toContainText(enquiry, { timeout: 90_000 });
  results.metrics.messageDeliveryMs = Date.now() - tMsg;
  await hd.getByLabel('Message text').fill(reply);
  await hd.getByRole('button', { name: 'Send message' }).click();
  await expect(hd.getByTestId('private-message').filter({ hasText: reply })).toBeVisible({ timeout: 25_000 });
  await shot(host.page, '12-private-messages');
  await hd.getByRole('button', { name: 'Close messages drawer' }).click();
  step('11. Guest contacted the host privately; the host replied', { deliveryMs: results.metrics.messageDeliveryMs });

  // ── 12–15. Request, accept, authorise the full quoted HHT, escrow locked ──────────
  await discoverListing(guest.page, title, 'London');
  const cal = guest.page.getByTestId('property-availability-calendar');
  await expect(cal).toBeVisible();
  await guest.page.getByRole('button', { name: 'Next availability month' }).click();
  const days = cal.locator('button:not([disabled])');
  await days.nth(2).click();
  await days.nth(5).click();
  await expect(guest.page.getByTestId('listing-escrow-quote')).toContainText('205 HHT-GBP', { timeout: 20_000 });
  await shot(guest.page, '13-guest-booking-quote');
  await guest.page.getByPlaceholder('Introduce yourself and share your arrival plans...').fill('Demo stay, 3 nights');
  await guest.page.getByRole('button', { name: /^Request Booking/i }).click();
  await expect(guest.page.getByRole('button', { name: 'View in My Trips' })).toBeVisible({ timeout: 25_000 });
  step('12. Booking requested (3 nights: 150 + 50 refundable deposit + 5 fee = 205 HHT-GBP quoted)');

  await navigateView(host.page, 'Hosting');
  await host.page.getByRole('tab', { name: /Requests/i }).click();
  const req = host.page.locator('article', { hasText: title }).first();
  await expect(req).toBeVisible({ timeout: 90_000 });
  await shot(host.page, '14-host-booking-request');
  await req.getByRole('button', { name: 'Accept with HHT escrow' }).click();
  await expect(host.page.getByTestId('escrow-panel-host').first()).toBeVisible({ timeout: 30_000 });
  step('13. Host accepted the booking with HHT escrow');

  await navigateView(guest.page, 'Trips');
  await selectTripsTab(guest.page, 'Upcoming');
  const gPanel = guest.page.locator('[data-testid="escrow-panel-guest"]').filter({ has: guest.page.getByTestId('escrow-payment-breakdown') }).first();
  await expect(gPanel).toBeVisible({ timeout: 90_000 });
  const reqHash = await gPanel.getAttribute('data-request-hash');
  await expect(gPanel.getByTestId('escrow-payment-breakdown').getByTestId('breakdown-total')).toHaveText('205 HHT-GBP');
  await shot(guest.page, '15-guest-authorise-payment');
  const tPay = Date.now();
  await gPanel.getByRole('button', { name: 'Pay 205 HHT-GBP' }).click();
  await confirmEscrowAction(gPanel, 'Pay');
  await expect(escrowPanelLocator(guest.page, 'guest', reqHash)).toContainText(/Confirmed: your payment is locked/i, { timeout: 180_000 });
  results.metrics.authoriseToLockMs = Date.now() - tPay;
  await shot(guest.page, '16-escrow-locked');
  step('14-15. Guest authorised the full 205 HHT-GBP; escrow locked', { reqHash, ms: results.metrics.authoriseToLockMs });

  // ── 16. Private arrival information ───────────────────────────────────────────────
  await guest.page.getByTestId(`open-arrival-guide-${reqHash}`).click();
  const guide = guest.page.getByTestId('guest-arrival-guide');
  await expect(guide).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => {
      if (await guide.getByTestId('concealed-access-code').isVisible().catch(() => false)) return true;
      const ask = guide.getByTestId('ask-host-arrival-btn');
      if (await ask.isVisible({ timeout: 500 }).catch(() => false)) await ask.click();
      else await guide.getByTestId('refresh-arrival-btn').click();
      return guide.getByTestId('concealed-access-code').isVisible().catch(() => false);
    }, { timeout: 180_000, intervals: [2000, 3000, 4000] })
    .toBe(true);
  await expect(guide.getByTestId('arrival-exact-address')).toContainText('NW1 8XX');
  await guide.getByTestId('reveal-access-code-btn').click();
  await expect(guide.getByTestId('revealed-access-code')).toContainText('DEMO-4812');
  await shot(guest.page, '17-guest-arrival-guide');
  await guide.getByRole('button', { name: 'Close arrival guide' }).click();
  step('16. Guest received the private arrival information');

  // ── 17–19. Complete the stay, settle, collect payout ──────────────────────────────
  await navigateView(guest.page, 'Trips');
  await selectTripsTab(guest.page, 'Upcoming');
  const ge = escrowPanelLocator(guest.page, 'guest', reqHash);
  await ge.getByRole('button', { name: "I've arrived" }).click();
  await expect
    .poll(async () => (await ge.innerText()).includes('Check-in noted') || ((await ge.getByRole('button', { name: "I've arrived" }).count()) === 0 && (await ge.getByRole('button', { name: 'Check out' }).count()) > 0), { timeout: 60_000 })
    .toBe(true);
  const tSettle = Date.now();
  await ge.getByRole('button', { name: 'Check out' }).click();
  await confirmEscrowAction(ge, 'checkout');
  await expect(async () => {
    await selectTripsTab(guest.page, 'Past');
    await expect(escrowPanelLocator(guest.page, 'guest', reqHash)).toContainText(/Stay complete/i, { timeout: 2000 });
  }).toPass({ timeout: 180_000 });
  results.metrics.checkoutToSettledMs = Date.now() - tSettle;
  await collectUntilBalance(host.page, 'HHT-GBP', '150 HHT-GBP', 240_000);
  results.metrics.checkoutToHostPayoutMs = Date.now() - tSettle;
  await collectUntilBalance(guest.page, 'HHT-GBP', '-155 HHT-GBP', 240_000);
  expect(await readLedgerNumber(guest.page, 'HHT-EUR')).toBe('0 HHT-EUR');
  await shot(host.page, '18-host-payout-collected');
  await shot(guest.page, '19-guest-wallet-settled');
  step('17-19. Stay completed, escrow settled, host payout collected (host +150, guest -155 incl. deposit back, EUR untouched)', { settledMs: results.metrics.checkoutToSettledMs, payoutMs: results.metrics.checkoutToHostPayoutMs });

  // ── 20. Review: offered only after the check-out date (integrity rule) ────────────
  await navigateView(guest.page, 'Trips');
  await selectTripsTab(guest.page, 'Past');
  const locked = guest.page.getByTestId('review-locked-note').first();
  await expect(locked).toBeVisible({ timeout: 30_000 });
  results.metrics.reviewLockedNote = (await locked.innerText()).trim();
  await shot(guest.page, '20-review-opens-after-checkout');
  step('20. Review: before the check-out date the trip explains reviews open after check-out (the review itself needs the real date)', { note: results.metrics.reviewLockedNote });

  // ── Stop, resume, persistence ─────────────────────────────────────────────────────
  const conductorsBefore = conductorPidsFor(DEMO_DIR);
  // Leave the windows to demo:stop (a DevTools browser.close() could close the app itself).
  host = guest = null;
  const stop = demo('stop');
  results.metrics.demoStopMs = stop.ms;
  await new Promise(r => setTimeout(r, 2000));
  const left = conductorPidsFor(DEMO_DIR);
  if (left.length) throw new Error(`conductors still running after demo:stop: ${left.join(', ')}`);
  step('npm run demo:stop: everything stopped, no conductor left running', { ms: stop.ms, conductorsStopped: conductorsBefore.length });

  const resume = demo('resume');
  results.metrics.demoResumeMs = resume.ms;
  host = await attach(ports[0], 'host');
  guest = await attach(ports[1], 'guest');
  let startupShot = false;
  const hr = await waitForLifecycle(host.page, {
    onSnapshot: async (lc, ms) => {
      if (!startupShot && ms > 1500 && lc.stages.some(s => s.id === 'sync' && s.status === 'active')) {
        startupShot = true;
        await shot(host.page, '01-startup-screen');
      }
    },
  });
  const gr = await waitForLifecycle(guest.page);
  for (const [who, s] of [['host', hr], ['guest', gr]]) {
    if (s.lifecycle?.phase !== 'ready') throw new Error(`${who} after resume: ${s.lifecycle?.phase} ${s.lifecycle?.error ?? ''}`);
  }
  results.metrics.returningStages = { host: hr.seen, guest: gr.seen };
  results.metrics.returningReadyMs = { host: hr.ms, guest: gr.ms };
  step('npm run demo:resume: both returning windows went through every startup step to Ready', {
    resumeMs: resume.ms,
    hostReadyMs: hr.ms,
    guestReadyMs: gr.ms,
    hostStages: hr.lifecycle.stages.map(s => `${s.id}:${s.status}`).join(' '),
  });

  await expect(host.page.getByTestId('onboarding-modal')).toBeHidden({ timeout: 30_000 });
  expect(await readAgentKeyFromAccount(host.page)).toBe(hostOn.agentKey);
  expect(await readAgentKeyFromAccount(guest.page)).toBe(guestOn.agentKey);
  expect(await readLedgerNumber(host.page, 'HHT-GBP')).toBe('150 HHT-GBP');
  expect(await readLedgerNumber(guest.page, 'HHT-GBP')).toBe('-155 HHT-GBP');
  await navigateView(host.page, 'Hosting');
  await expect(host.page.getByText(title).first()).toBeVisible({ timeout: 60_000 });
  await navigateView(guest.page, 'Trips');
  await selectTripsTab(guest.page, 'Past');
  await expect(escrowPanelLocator(guest.page, 'guest', reqHash)).toContainText(/Stay complete/i, { timeout: 90_000 });
  await navigateView(guest.page, 'Messages');
  // The host's reply belongs to the enquiry conversation (the booking has its own thread).
  const enquiryRow = guest.page.getByTestId('conversation-row').filter({ hasText: /Enquiry/ }).first();
  await expect(enquiryRow).toBeVisible({ timeout: 90_000 });
  await enquiryRow.click();
  await expect(guest.page.getByTestId('private-conversation')).toContainText(reply, { timeout: 90_000 });
  await guest.page.getByRole('button', { name: 'Close messages drawer' }).click();
  const tPhotoBack = Date.now();
  await discoverListing(guest.page, title, 'London');
  await expect
    .poll(() => guest.page.evaluate(() => [...document.querySelectorAll('img')].filter(i => i.src.startsWith('blob:') && i.complete && i.naturalWidth > 0).length), { timeout: 240_000, intervals: [2000] })
    .toBeGreaterThanOrEqual(Math.min(2, PHOTOS.length));
  results.metrics.photosAfterResumeMs = Date.now() - tPhotoBack;
  step('Persistence after resume: same identities, balances, listing, booking, messages and photographs', { photosMs: results.metrics.photosAfterResumeMs });

  host = guest = null;
  demo('stop');
  if (!KEEP) {
    demo('reset', '--confirm', JSON.parse(readFileSync(path.join(DEMO_DIR, 'holohomes-demo.json'), 'utf8')).id);
    if (existsSync(DEMO_DIR)) throw new Error('demo:reset left the demo directory in place');
    step('npm run demo:reset --confirm <id>: removed only this demo');
  }
  results.network = { name: network.name, seed: network.networkSeed, rentalsDna: network.holohomes?.dnaIdentity, mediaDna: network.media?.dnaIdentity };
  results.finishedAt = new Date().toISOString();
  results.passed = true;
  writeFileSync(RESULTS, JSON.stringify(results, null, 2));
  console.log(`[demo-e2e] PASSED ${results.steps.length} steps. Metrics: ${JSON.stringify(results.metrics.authoriseToLockMs)} ms authorise→lock; results ${RESULTS}`);
} catch (err) {
  results.failures.push(err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err));
  for (const [who, h] of [['host', host], ['guest', guest]]) if (h) await h.page.screenshot({ path: `${DEMO_DIR}-fail-${who}.png` }).catch(() => {});
  writeFileSync(RESULTS, JSON.stringify(results, null, 2));
  console.error('[demo-e2e] FAILED:', err);
  process.exitCode = 1;
} finally {
  if (existsSync(path.join(DEMO_DIR, 'holohomes-demo.json'))) {
    try {
      demo('stop');
    } catch (e) {
      console.error(String(e));
    }
  }
}
process.exit(process.exitCode ?? 0);
