/**
 * Alpha 1.2 Primary Acceptance Test:
 * Complete live booking, private messaging, encrypted arrival information, Unyt escrow settlement,
 * cancellation/refund (EUR), multi-currency isolation, restart persistence, and network
 * reconnection measurements across TWO independent standalone participant launchers serving the
 * production `ui/dist/` bundle (ZERO `?devnet=`, ZERO Vite dev server, ZERO predefined identities).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  acceptBookingWithEscrow,
  confirmEscrowAction,
  discoverListing,
  escrowPanelLocator,
  navigateView,
  reviewBreakdownAndAuthorisePayment,
  selectAvailableDatesAndRequestBooking,
  selectTripsTab,
  submitBookingRequest,
  waitForBookingInTripsTab,
  waitForEscrowPanelText,
} from '../helpers/holohomes.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const RUN_DIR = process.env.HOLOHOMES_STANDALONE_E2E_RUN_DIR || '/tmp/holohomes-standalone-e2e';
const NETWORK_JSON_PATH = process.env.HOLOHOMES_OPERATOR_NETWORK_JSON || '';
const OPERATOR_LOG_PATH = path.join(RUN_DIR, 'operator.log');
const METRICS_PATH = path.join(RUN_DIR, 'reconnection-metrics.json');

interface StandaloneProc {
  url: string;
  stop: () => Promise<void>;
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => (typeof addr === 'object' && addr ? resolve(addr.port) : reject(new Error('no port'))));
    });
  });
}

async function startStandaloneServer(dataDir: string, port: number): Promise<StandaloneProc> {
  const child: ChildProcess = spawn(
    'node',
    [
      path.join(REPO_ROOT, 'standalone', 'server.ts'),
      '--data',
      dataDir,
      '--port',
      String(port),
      '--happ',
      path.join(REPO_ROOT, 'dist', 'holo_airbnb.happ'),
      '--manifest',
      path.join(REPO_ROOT, 'dist', 'holohomes-manifest.json'),
      '--ui-dist',
      path.join(REPO_ROOT, 'ui', 'dist'),
    ],
    {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  let logs = '';
  const url = `http://127.0.0.1:${port}`;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Standalone server timed out starting:\n${logs.slice(-2000)}`)),
      120_000,
    );
    const onData = (chunk: Buffer) => {
      logs += chunk.toString();
      if (logs.includes('HoloHomes Standalone ready at')) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Standalone server exited with code ${code}:\n${logs.slice(-2000)}`));
    });
  });

  return {
    url,
    stop: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill('SIGTERM');
      await new Promise<void>(resolve => {
        // The launcher stops its conductor cleanly first (up to 15 s, docs/RESTART_RECOVERY.md).
        const t = setTimeout(() => {
          child.kill('SIGKILL');
          resolve();
        }, 30_000);
        child.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    },
  };
}

async function stubPhotonForLondon(context: BrowserContext): Promise<void> {
  await context.route(/photon\.komoot\.io/, async route => {
    const url = new URL(route.request().url());
    const json = (body: unknown) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname.startsWith('/reverse')) {
      return json({
        features: [
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [-0.1419, 51.5392] },
            properties: {
              name: 'Camden Town',
              district: 'Camden',
              city: 'London',
              country: 'United Kingdom',
              countrycode: 'GB',
              type: 'house',
            },
          },
        ],
      });
    }
    return json({
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-0.1419, 51.5392] },
          properties: {
            name: 'Fictional Regent Canal Row',
            street: 'Fictional Regent Canal Row',
            housenumber: '18',
            postcode: 'NW1 8XX',
            district: 'Camden',
            city: 'London',
            country: 'United Kingdom',
            countrycode: 'GB',
            osm_key: 'highway',
          },
        },
      ],
    });
  });
}

async function onboardStandaloneParticipant(
  page: Page,
  url: string,
  handle: string,
  displayName: string,
  focus: 'Explore places to stay' | 'Start hosting' | 'Explore both',
): Promise<string> {
  await page.goto(url);
  await expect(page.getByTestId('onboarding-modal')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('onboarding-next-btn').click(); // Step 2: Identity
  await page.getByTestId('onboarding-handle-input').fill(handle);
  await page.getByTestId('onboarding-displayname-input').fill(displayName);
  await page.getByTestId('onboarding-next-btn').click(); // Step 3: Join community
  await page.getByTestId('invite-file-input').setInputFiles(NETWORK_JSON_PATH);
  const trustSummary = page.getByTestId('invite-trust-summary');
  await expect(trustSummary).toBeVisible({ timeout: 15_000 });
  await expect(trustSummary).toContainText(/(Experimental|Canonical) DNA verified/i);
  await page.getByTestId('onboarding-next-btn').click(); // Step 4: Wallet setup
  await page.getByTestId('provision-wallet-btn').click();
  await expect(page.getByTestId('onboarding-step-badge')).toContainText('Step 5 of 6', {
    timeout: 180_000,
  });
  await expect(page.getByTestId('test-credit-onboarding-card')).toContainText('Test credits active', {
    timeout: 45_000,
  });
  await page.getByTestId('onboarding-next-btn').click(); // Step 6: Ready
  await page.getByRole('radio', { name: new RegExp(focus, 'i') }).click();
  await page.getByTestId('onboarding-complete-btn').click();
  await expect(page.getByTestId('onboarding-modal')).toBeHidden();

  return readAgentKeyFromAccount(page);
}

async function readAgentKeyFromAccount(page: Page): Promise<string> {
  await navigateView(page, 'Account');
  const techBtn = page.getByRole('button', { name: 'Technical identifiers' });
  await expect(techBtn).toBeVisible({ timeout: 20_000 });
  if ((await techBtn.getAttribute('aria-expanded')) !== 'true') {
    await techBtn.click();
  }
  const keyLoc = page.locator('text=/uhCAk[A-Za-z0-9_-]{20,}/').first();
  await expect(keyLoc).toBeVisible({ timeout: 15_000 });
  return (await keyLoc.innerText()).trim();
}

async function readLedgerNumber(page: Page, symbol: string): Promise<string> {
  await navigateView(page, 'Wallet');
  await expect(page.getByText('Wallet connected')).toBeVisible({ timeout: 30_000 });
  const refresh = page.getByRole('button', { name: 'Refresh wallet balances and activity' });
  await expect(refresh).toBeEnabled({ timeout: 30_000 });
  await refresh.click();
  await expect(refresh).toHaveText('Refresh', { timeout: 30_000 });
  const card = page.getByTestId(`currency-card-${symbol}`);
  await expect(card).toBeVisible({ timeout: 15_000 });
  return (await card.getByTestId('ledger-balance').innerText()).trim();
}

async function collectUntilBalance(page: Page, symbol: string, expectedText: string, timeout = 120_000) {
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

async function createPropertyViaWizard(
  hPage: Page,
  opts: { title: string; description: string; nightlyPrice: string; currency: 'GBP' | 'EUR' },
): Promise<void> {
  await navigateView(hPage, 'Hosting');
  await hPage.getByRole('button', { name: 'List your home' }).first().click();
  const wizard = hPage.getByTestId('host-listing-wizard');
  await expect(wizard).toBeVisible({ timeout: 15_000 });

  await wizard.getByLabel('Listing address search').fill('Fictional Regent Canal Row London');
  await wizard.getByRole('button', { name: 'Search', exact: true }).click();
  await wizard.getByTestId('location-search-results').getByRole('button').first().click();
  await expect(wizard.getByTestId('host-location-picker')).toHaveAttribute('data-location-status', 'confirmed');
  await wizard.getByTestId('wizard-continue-btn').click();

  // Step 2: Pricing currency, base nightly rate (zero cleaning fee & weekend surcharge), title & description
  const pricingCard = wizard.getByTestId('wizard-card-base-pricing');
  await expect(pricingCard).toBeVisible({ timeout: 10_000 });
  await pricingCard.getByLabel(/Pricing currency/i).selectOption(opts.currency);
  await pricingCard.getByLabel(/Base nightly rate/i).fill(opts.nightlyPrice);
  await pricingCard.getByLabel(/Cleaning fee/i).fill('0');
  await pricingCard.getByLabel('Weekend surcharge (%)').fill('0');
  await wizard.getByPlaceholder('e.g. Sunlit Santos Loft with River Terrace').fill(opts.title);
  await wizard.locator('#wizard-desc').fill(opts.description);
  await wizard.getByTestId('wizard-continue-btn').click();

  // Step 3: Location confirmation
  const confirm = wizard.getByTestId('location-confirmation');
  await expect(confirm).toBeVisible();
  await confirm.getByTestId('location-ack').check();
  await wizard.getByTestId('wizard-save-btn').click();
  await expect(wizard).toBeHidden({ timeout: 30_000 });
  await expect(hPage.locator('article', { hasText: opts.title }).first()).toBeVisible({ timeout: 30_000 });
}

test.describe('Alpha 1.2 Live Standalone Booking, Cancellation/Refund, Private Data & Reconnection', () => {
  test.setTimeout(840_000);

  test('runs complete 20-step GBP booking, EUR cancel/refund, restart persistence, and measures reconnection', async ({
    browser,
  }) => {
    expect(NETWORK_JSON_PATH, 'HOLOHOMES_OPERATOR_NETWORK_JSON must be set').toBeTruthy();
    const realNetwork = JSON.parse(readFileSync(NETWORK_JSON_PATH, 'utf8')) as {
      creditLimit: string;
    };
    expect(Number(realNetwork.creditLimit)).toBeGreaterThanOrEqual(500);

    const hostDir = path.join(RUN_DIR, 'participant-host-clara');
    const guestDir = path.join(RUN_DIR, 'participant-guest-liam');
    const hostPort = await getFreePort();
    const guestPort = await getFreePort();

    let hostProc: StandaloneProc | null = await startStandaloneServer(hostDir, hostPort);
    let guestProc: StandaloneProc | null = await startStandaloneServer(guestDir, guestPort);

    const hostCtx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    const guestCtx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    await stubPhotonForLondon(hostCtx);

    const hPage = await hostCtx.newPage();
    const gPage = await guestCtx.newPage();

    const metrics: Record<string, number | string | null> = {
      measuredAt: new Date().toISOString(),
      networkOperatorLogPresent: true,
    };

    try {
      // Steps 2–3: Host & Guest join via independent 6-step standalone onboarding (zero ?devnet)
      const hostKey = await onboardStandaloneParticipant(hPage, hostProc.url, 'host-clara', 'Clara', 'Start hosting');
      const guestKey = await onboardStandaloneParticipant(gPage, guestProc.url, 'guest-liam', 'Liam', 'Explore both');
      expect(hostKey).toMatch(/^uhCAk/);
      expect(guestKey).toMatch(/^uhCAk/);
      expect(hostKey).not.toBe(guestKey);

      // Step 4: Host creates GBP listing & configures private arrival details (eligible immediately on confirmation)
      const gbpTitle = 'Canal Row Standalone Townhouse';
      await createPropertyViaWizard(hPage, {
        title: gbpTitle,
        description: 'Standalone verification property in London.',
        nightlyPrice: '50',
        currency: 'GBP',
      });

      const hostCard = hPage.locator('article', { hasText: gbpTitle }).first();
      await hostCard.getByRole('button', { name: /Check-in & arrival/ }).click();
      const hostModal = hPage.getByTestId('private-property-details-modal');
      await expect(hostModal).toBeVisible();
      await hostModal.getByLabel('Street address').fill('Fictional Regent Canal Row');
      await hostModal.getByLabel('Property number').fill('18');
      await hostModal.getByLabel('Town').fill('London');
      await hostModal.getByLabel('Postcode').fill('NW1 8XX');
      await hostModal.getByLabel('Country').fill('United Kingdom');
      await hostModal.getByLabel('Parking instructions').fill('Fictional bay C');
      await hostModal.getByLabel('Check-in instructions').fill('Ring bell 18 after 15:00');
      await hostModal.getByTestId('save-private-details-btn').click();
      await expect(hostModal.getByTestId('private-details-save-notice')).toBeVisible({ timeout: 25_000 });

      await hostModal.getByLabel('Key collection').fill('Lockbox by green gate');
      await hostModal.locator('#host-door-code').fill('STANDALONE-9421');
      // Make access code eligible immediately upon payment confirmation (720h = MAX_RELEASE_HOURS = 30d)
      await hostModal.getByLabel(/Hours before check-in/).fill('720');
      await hostModal.getByTestId('save-access-details-btn').click();
      await expect(hostModal.getByTestId('private-details-save-notice')).toBeVisible({ timeout: 25_000 });
      await hostModal.getByRole('button', { name: 'Close private property details' }).click();

      // Step 5: Guest discovers the property; private street, postcode & code MUST NOT appear publicly
      await discoverListing(gPage, gbpTitle, 'London');
      const publicText = await gPage.locator('body').innerText();
      expect(publicText).not.toContain('Fictional Regent Canal Row');
      expect(publicText).not.toContain('NW1 8XX');
      expect(publicText).not.toContain('STANDALONE-9421');

      // Step 6: Guest sends a private enquiry
      const enquiryText = 'Hi Clara, is early bag drop possible for our standalone test stay?';
      await gPage.getByTestId('contact-host').click();
      const gDrawer = gPage.getByTestId('private-conversation');
      await expect(gDrawer).toBeVisible({ timeout: 15_000 });
      await expect(gDrawer.getByTestId('private-indicator')).toBeVisible();
      await gDrawer.getByLabel('Message text').fill(enquiryText);
      await gDrawer.getByRole('button', { name: 'Send message' }).click();
      await expect(gDrawer.getByTestId('private-message').filter({ hasText: enquiryText })).toBeVisible({
        timeout: 25_000,
      });
      await gDrawer.getByRole('button', { name: 'Close messages drawer' }).click();

      // Step 7: Host receives private enquiry and replies
      const replyText = 'Hi Liam, yes — bag drop from 11:00 works cleanly.';
      await navigateView(hPage, 'Messages');
      await expect(hPage.getByTestId('conversation-row').first()).toBeVisible({ timeout: 60_000 });
      await hPage.getByTestId('conversation-row').first().click();
      const hDrawer = hPage.getByTestId('private-conversation');
      await expect(hDrawer).toContainText(enquiryText, { timeout: 30_000 });
      await hDrawer.getByLabel('Message text').fill(replyText);
      await hDrawer.getByRole('button', { name: 'Send message' }).click();
      await expect(hDrawer.getByTestId('private-message').filter({ hasText: replyText })).toBeVisible({
        timeout: 25_000,
      });
      await hDrawer.getByRole('button', { name: 'Close messages drawer' }).click();

      // Step 8: Guest requests accommodation (3 nights @ 50 GBP = 150 + 50 deposit + 5 fee = 205 HHT-GBP)
      await discoverListing(gPage, gbpTitle, 'London');
      await selectAvailableDatesAndRequestBooking(gPage, 3, 2, 'Standalone 20-step GBP stay');
      await expect(gPage.getByTestId('listing-escrow-quote')).toContainText('205 HHT-GBP');
      await submitBookingRequest(gPage);

      // Step 9: Host accepts using Unyt escrow
      await acceptBookingWithEscrow(hPage, gbpTitle);

      // Step 10–11: Guest reviews authoritative quote breakdown & authorises payment
      await navigateView(gPage, 'Trips');
      await selectTripsTab(gPage, 'Upcoming');
      const gPanel = gPage
        .locator('[data-testid="escrow-panel-guest"]')
        .filter({ has: gPage.getByTestId('escrow-payment-breakdown') })
        .first();
      await expect(gPanel).toBeVisible({ timeout: 45_000 });
      const gbpReqHash = (await gPanel.getAttribute('data-request-hash'))!;
      await reviewBreakdownAndAuthorisePayment(gPage, '205 HHT-GBP', gbpReqHash);

      // Step 12–13: Executor locks funds; booking becomes confirmed
      await waitForEscrowPanelText(gPage, 'guest', /Confirmed: your payment is locked/i, 90_000, gbpReqHash);
      await navigateView(hPage, 'Hosting');
      await hPage.getByRole('tab', { name: /Requests/i }).click();
      await waitForEscrowPanelText(hPage, 'host', /Confirmed:/i, 60_000, gbpReqHash);

      // Step 14: Guest requests/refreshes & decrypts eligible private arrival information (must NOT show mock badge)
      // Uses the same bounded ask-host/refresh polling pattern as live-06-private-arrival.spec.ts
      await navigateView(gPage, 'Trips');
      await selectTripsTab(gPage, 'Upcoming');
      await gPage.getByTestId(`open-arrival-guide-${gbpReqHash}`).click();
      const arrivalGuide = gPage.getByTestId('guest-arrival-guide');
      await expect(arrivalGuide).toBeVisible({ timeout: 30_000 });
      await expect(arrivalGuide.getByTestId('mock-arrival-badge')).toHaveCount(0);
      await expect
        .poll(
          async () => {
            const hasAddr = await arrivalGuide.getByTestId('arrival-exact-address').isVisible().catch(() => false);
            const hasCode = await arrivalGuide.getByTestId('concealed-access-code').isVisible().catch(() => false);
            if (hasAddr && hasCode) return true;
            const askBtn = arrivalGuide.getByTestId('ask-host-arrival-btn');
            if (await askBtn.isVisible({ timeout: 500 }).catch(() => false)) {
              await askBtn.click();
            } else {
              await arrivalGuide.getByTestId('refresh-arrival-btn').click();
            }
            return (
              (await arrivalGuide.getByTestId('arrival-exact-address').isVisible().catch(() => false)) &&
              (await arrivalGuide.getByTestId('concealed-access-code').isVisible().catch(() => false))
            );
          },
          { timeout: 90_000, intervals: [2000, 3000, 4000] },
        )
        .toBe(true);
      await expect(arrivalGuide.getByTestId('arrival-exact-address')).toContainText('Fictional Regent Canal Row');
      await expect(arrivalGuide.getByTestId('arrival-exact-address')).toContainText('NW1 8XX');
      await arrivalGuide.getByTestId('reveal-access-code-btn').click();
      await expect(arrivalGuide.getByTestId('revealed-access-code')).toContainText('STANDALONE-9421');
      await arrivalGuide.getByRole('button', { name: 'Close arrival guide' }).click();

      // Keep Host on Wallet while Guest sends a concurrent private message & completes checkout
      await navigateView(hPage, 'Wallet');

      // Step 15: Guest completes check-in & checkout; send a concurrent private message to verify
      // messaging receipts and financial writes proceed cleanly under sharedWriteLanes
      await navigateView(gPage, 'Trips');
      await selectTripsTab(gPage, 'Upcoming');
      const gEscrow = escrowPanelLocator(gPage, 'guest', gbpReqHash);
      await gEscrow.getByRole('button', { name: "I've arrived" }).click();
      // Recorded: the transient "Check-in noted" notice may already have been replaced by the refreshed
      // panel, which then offers only Check out. Settlement amounts are verified exactly below.
      await expect
        .poll(async () => (await gEscrow.innerText()).includes('Check-in noted') || ((await gEscrow.getByRole('button', { name: "I've arrived" }).count()) === 0 && (await gEscrow.getByRole('button', { name: 'Check out' }).count()) > 0), { timeout: 30_000 })
        .toBe(true);
      await gEscrow.getByRole('button', { name: 'Check out' }).click();
      await confirmEscrowAction(gEscrow, 'checkout');
      await waitForBookingInTripsTab(gPage, 'Past', gbpReqHash, /Stay complete/i, 60_000);

      // Concurrent private message on the settled booking right as wallets settle/collect
      const concurrentMsg = 'Checked out — thanks Clara!';
      await gPage.getByTestId(`open-arrival-guide-${gbpReqHash}`).click();
      await expect(gPage.getByTestId('guest-arrival-guide')).toBeVisible({ timeout: 20_000 });
      await gPage.getByTestId('arrival-contact-host-btn').click();
      const gConcDrawer = gPage.getByTestId('private-conversation');
      await expect(gConcDrawer).toBeVisible({ timeout: 15_000 });
      await gConcDrawer.getByLabel('Message text').fill(concurrentMsg);
      await gConcDrawer.getByRole('button', { name: 'Send message' }).click();
      await expect(gConcDrawer.getByTestId('private-message').filter({ hasText: concurrentMsg })).toBeVisible({
        timeout: 25_000,
      });
      await gConcDrawer.getByRole('button', { name: 'Close messages drawer' }).click();

      // Step 16–18: Executor settles; Host collects 150 HHT-GBP & Guest collects deposit return -> -155 HHT-GBP
      await collectUntilBalance(hPage, 'HHT-GBP', '150 HHT-GBP', 120_000);
      await collectUntilBalance(gPage, 'HHT-GBP', '-155 HHT-GBP', 120_000);

      // Step 19: Verify retries / refresh never duplicate financial operations & verify USD isolation
      expect(await readLedgerNumber(hPage, 'HHT-GBP')).toBe('150 HHT-GBP');
      expect(await readLedgerNumber(gPage, 'HHT-GBP')).toBe('-155 HHT-GBP');
      expect(await readLedgerNumber(gPage, 'HHT-USD')).toBe('0 HHT-USD');

      // Scenario 2: Separate EUR Cancellation & Refund Scenario
      const eurTitle = 'Canal Row EUR Refund Studio';
      await createPropertyViaWizard(hPage, {
        title: eurTitle,
        description: 'EUR cancellation & refund verification.',
        nightlyPrice: '60',
        currency: 'EUR',
      });
      await discoverListing(gPage, eurTitle, 'London');
      await selectAvailableDatesAndRequestBooking(gPage, 2, 10, 'Standalone EUR refund test');
      await expect(gPage.getByTestId('listing-escrow-quote')).toContainText('185 HHT-EUR');
      await submitBookingRequest(gPage);
      await acceptBookingWithEscrow(hPage, eurTitle);

      await navigateView(gPage, 'Trips');
      await selectTripsTab(gPage, 'Upcoming');
      const eurPanel = gPage
        .locator('[data-testid="escrow-panel-guest"]')
        .filter({ hasText: '185 HHT-EUR' })
        .first();
      await expect(eurPanel).toBeVisible({ timeout: 45_000 });
      const eurReqHash = (await eurPanel.getAttribute('data-request-hash'))!;
      await reviewBreakdownAndAuthorisePayment(gPage, '185 HHT-EUR', eurReqHash);
      await waitForEscrowPanelText(gPage, 'guest', /Confirmed: your payment is locked/i, 90_000, eurReqHash);

      // Exercise a controlled 5s executor interruption (SIGSTOP/SIGCONT on operator process group)
      const opPid = Number(process.env.HOLOHOMES_OPERATOR_PID || '0');
      const execInterruptT0 = Date.now();
      let stoppedOp = false;
      try {
        if (opPid > 1) {
          process.kill(-opPid, 'SIGSTOP');
          stoppedOp = true;
        }
        await eurPanel.getByRole('button', { name: /More options and details/i }).click();
        await eurPanel.getByRole('button', { name: /Cancel stay \(full refund/i }).click();
        await gPage.getByTestId('confirm-cancel-booking-btn').click();
        if (stoppedOp) {
          await gPage.waitForTimeout(5_000);
          process.kill(-opPid, 'SIGCONT');
          stoppedOp = false;
        }
      } finally {
        if (stoppedOp && opPid > 1) {
          process.kill(-opPid, 'SIGCONT');
        }
      }
      await waitForBookingInTripsTab(gPage, 'Cancelled', eurReqHash, /Cancelled: full refund/i, 90_000);

      // Guest collects EUR refund -> returns to 0 HHT-EUR; GBP remains isolated at -155 / +150
      await collectUntilBalance(gPage, 'HHT-EUR', '0 HHT-EUR', 120_000);
      metrics.executorInterruptionSettlementMs = Date.now() - execInterruptT0;
      expect(await readLedgerNumber(hPage, 'HHT-EUR')).toBe('0 HHT-EUR');
      expect(await readLedgerNumber(gPage, 'HHT-GBP')).toBe('-155 HHT-GBP');
      expect(await readLedgerNumber(hPage, 'HHT-GBP')).toBe('150 HHT-GBP');

      // Helper: target the exact GBP Enquiry conversation on both sides (avoid newest-first ambiguity)
      const enquiryRow = (page: Page) =>
        page.getByTestId('conversation-row').filter({ hasText: /Enquiry/i }).first();

      // Phase 20a: Full restart of BOTH standalone launchers on the exact SAME --data dirs
      const restartT0 = Date.now();
      await guestProc.stop();
      guestProc = null;
      await hostProc.stop();
      hostProc = null;
      hostProc = await startStandaloneServer(hostDir, hostPort);
      guestProc = await startStandaloneServer(guestDir, guestPort);
      metrics.dualParticipantRestartStartupMs = Date.now() - restartT0;

      // Install controllable WebSocket proxy on Guest BEFORE reloading to measure temporary disconnect/reconnect
      let blockWs = false;
      const openSockets = new Set<{ close: (o?: { code?: number; reason?: string }) => Promise<void> }>();
      await gPage.routeWebSocket(/ws:\/\/(127\.0\.0\.1|localhost):\d+/, ws => {
        if (blockWs) {
          void ws.close({ code: 1011, reason: 'temporary connectivity loss' });
          return;
        }
        ws.connectToServer();
        openSockets.add(ws);
        ws.onClose(() => openSockets.delete(ws));
      });

      // Measure returning participant wallet restoration time
      const restoreT0 = Date.now();
      await gPage.goto(guestProc.url);
      await hPage.goto(hostProc.url);
      await expect(gPage.getByRole('banner')).toBeVisible({ timeout: 30_000 });
      await expect(hPage.getByRole('banner')).toBeVisible({ timeout: 30_000 });
      await navigateView(gPage, 'Wallet');
      await expect(gPage.getByText('Wallet connected')).toBeVisible({ timeout: 150_000 });
      await expect(gPage.getByTestId('currency-card-HHT-GBP')).toContainText('-155 HHT-GBP', { timeout: 30_000 });
      metrics.returningParticipantWalletReadyMs = Date.now() - restoreT0;

      // Measure temporary WebSocket connectivity loss -> wallet reconnect
      blockWs = true;
      await Promise.allSettled(
        [...openSockets].map(ws => ws.close({ code: 1011, reason: 'temporary connectivity loss' })),
      );
      const reconnectBtn = gPage.getByTestId('diagnostics-reconnect-btn');
      if (!(await reconnectBtn.isVisible().catch(() => false))) {
        const refreshBtn = gPage.getByRole('button', { name: 'Refresh wallet balances and activity' });
        if (await refreshBtn.isVisible({ timeout: 3_000 }).catch(() => false)) {
          await refreshBtn.click();
        }
      }
      await expect(reconnectBtn).toBeVisible({ timeout: 25_000 });
      const wsReconnectT0 = Date.now();
      blockWs = false;
      await reconnectBtn.click();
      await expect(gPage.getByText('Wallet connected')).toBeVisible({ timeout: 45_000 });
      metrics.wsDisconnectReconnectMs = Date.now() - wsReconnectT0;

      // Verify exact persisted identities
      expect(await readAgentKeyFromAccount(hPage)).toBe(hostKey);
      expect(await readAgentKeyFromAccount(gPage)).toBe(guestKey);

      // Verify persisted private arrival history
      await navigateView(gPage, 'Trips');
      await selectTripsTab(gPage, 'Past');
      await gPage.getByTestId(`open-arrival-guide-${gbpReqHash}`).click();
      const persistedGuide = gPage.getByTestId('guest-arrival-guide');
      await expect(persistedGuide).toBeVisible({ timeout: 30_000 });
      await expect(persistedGuide.getByTestId('mock-arrival-badge')).toHaveCount(0);
      await expect
        .poll(
          async () => {
            if (await persistedGuide.getByTestId('concealed-access-code').isVisible().catch(() => false)) {
              return true;
            }
            const askBtn = persistedGuide.getByTestId('ask-host-arrival-btn');
            if (await askBtn.isVisible({ timeout: 500 }).catch(() => false)) {
              await askBtn.click();
            } else {
              await persistedGuide.getByTestId('refresh-arrival-btn').click();
            }
            return await persistedGuide.getByTestId('concealed-access-code').isVisible().catch(() => false);
          },
          { timeout: 60_000, intervals: [2000, 3000, 4000] },
        )
        .toBe(true);
      await persistedGuide.getByTestId('reveal-access-code-btn').click();
      await expect(persistedGuide.getByTestId('revealed-access-code')).toContainText('STANDALONE-9421');
      await persistedGuide.getByRole('button', { name: 'Close arrival guide' }).click();

      // Verify persisted messaging history on the exact GBP Enquiry thread & measure live post-restart delivery
      await navigateView(hPage, 'Messages');
      await expect(enquiryRow(hPage)).toBeVisible({ timeout: 90_000 });
      await enquiryRow(hPage).click();
      const hAfterDrawer = hPage.getByTestId('private-conversation');
      await expect(hAfterDrawer).toContainText(replyText, { timeout: 60_000 });

      await navigateView(gPage, 'Messages');
      await expect(enquiryRow(gPage)).toBeVisible({ timeout: 90_000 });
      await enquiryRow(gPage).click();
      const gAfterDrawer = gPage.getByTestId('private-conversation');
      await expect(gAfterDrawer).toContainText(replyText, { timeout: 60_000 });

      const postRestartMsg = `Live post-restart message ${Date.now()}`;
      const liveMsgT0 = Date.now();
      await hAfterDrawer.getByLabel('Message text').fill(postRestartMsg);
      await hAfterDrawer.getByRole('button', { name: 'Send message' }).click();
      // Diagnostic override only (HH_POST_RESTART_MSG_TIMEOUT_MS); the acceptance bound stays 90 s.
      await expect(gAfterDrawer).toContainText(postRestartMsg, { timeout: Number(process.env.HH_POST_RESTART_MSG_TIMEOUT_MS ?? 90_000) });
      metrics.postRestartMessageDeliveryMs = Date.now() - liveMsgT0;

      // Phase 20b: True offline message catch-up (Guest stops while Host stays online and writes a message)
      await gAfterDrawer.getByRole('button', { name: 'Close messages drawer' }).click();
      await guestProc.stop();
      guestProc = null;

      const offlineMsg = `Catch-up message sent while guest offline ${Date.now()}`;
      await hAfterDrawer.getByLabel('Message text').fill(offlineMsg);
      await hAfterDrawer.getByRole('button', { name: 'Send message' }).click();
      await expect(hAfterDrawer.getByTestId('private-message').filter({ hasText: offlineMsg })).toBeVisible({
        timeout: 25_000,
      });

      const guestCatchupT0 = Date.now();
      guestProc = await startStandaloneServer(guestDir, guestPort);
      await gPage.goto(guestProc.url);
      await expect(gPage.getByRole('banner')).toBeVisible({ timeout: 30_000 });
      await navigateView(gPage, 'Messages');
      await expect(enquiryRow(gPage)).toBeVisible({ timeout: 90_000 });
      await enquiryRow(gPage).click();
      await expect(gPage.getByTestId('private-conversation')).toContainText(offlineMsg, { timeout: 150_000 });
      metrics.offlineMessageCatchUpMs = Date.now() - guestCatchupT0;

      // Verify localStorage holds zero secrets
      const storageDump = await gPage.evaluate(() => JSON.stringify(window.localStorage));
      expect(storageDump).not.toContain('privateKey');
      expect(storageDump).not.toContain('signingKey');
      expect(storageDump).not.toContain('capSecret');
      expect(storageDump).not.toContain('APP_INTERFACE_TOKEN');

      // Record operator log status and save reconnection metrics JSON
      metrics.operatorExecutorHealthy = Boolean(
        readFileSync(OPERATOR_LOG_PATH, 'utf8').includes('test executor running'),
      );
      writeFileSync(METRICS_PATH, JSON.stringify(metrics, null, 2));
    } finally {
      await hostCtx.close().catch(() => {});
      await guestCtx.close().catch(() => {});
      if (hostProc) await hostProc.stop();
      if (guestProc) await guestProc.stop();
    }
  });
});
