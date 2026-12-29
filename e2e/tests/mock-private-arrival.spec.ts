import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { SCREENSHOTS_DIR, navigateView, dismissWelcomeGuide } from '../helpers/holohomes.ts';

const SHOT_DIR = path.join(SCREENSHOTS_DIR, 'private-arrival');
mkdirSync(SHOT_DIR, { recursive: true });

const feature = (lng: number, lat: number, properties: Record<string, string>) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [lng, lat] },
  properties,
});

async function stubPhoton(context: BrowserContext) {
  await context.route(/photon\.komoot\.io/, async (route) => {
    const url = new URL(route.request().url());
    const json = (body: unknown) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

    if (url.pathname.startsWith('/reverse')) {
      return json({
        features: [
          feature(-4.618, 57.584, {
            name: 'Glen Fictitious Croft',
            osm_value: 'hamlet',
            type: 'hamlet',
            village: 'Ullapool',
            state: 'Highlands',
            country: 'United Kingdom',
            countrycode: 'GB',
          }),
        ],
      });
    }

    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    if (q.includes('ullapool') || q.includes('croft') || q.includes('highlands')) {
      return json({
        features: [
          feature(-5.161, 57.898, {
            name: 'Braeside Croft',
            street: 'Fictional Track Road',
            housenumber: '4',
            postcode: 'IV26 2XX',
            village: 'Ullapool',
            state: 'Highlands',
            country: 'United Kingdom',
            countrycode: 'GB',
            osm_value: 'hamlet',
            type: 'hamlet',
          }),
        ],
      });
    }

    return json({
      features: [
        feature(-9.1303, 38.7118, {
          name: 'Rua Exemplo',
          street: 'Rua Exemplo',
          housenumber: '14',
          postcode: '1100-000',
          district: 'Alfama',
          city: 'Lisbon',
          state: 'Lisbon',
          country: 'Portugal',
          countrycode: 'PT',
          osm_key: 'highway',
          type: 'house',
        }),
      ],
    });
  });
}

async function openApp(context: BrowserContext, urlPath = '/'): Promise<Page> {
  const page = await context.newPage();
  await page.goto(urlPath);
  await expect(page.getByRole('banner')).toBeVisible({ timeout: 20_000 });
  await dismissWelcomeGuide(page, 5000);
  return page;
}

const noHorizontalOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test.describe('Private property locations & encrypted guest arrival UI (mock)', () => {
  test('host wizard: public privacy resolution selection, rural warning, immutability notice, and private fields', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    await stubPhoton(context);
    const page = await openApp(context);
    const consoleLogs: string[] = [];
    page.on('console', (m) => consoleLogs.push(m.text()));

    try {
      await navigateView(page, 'Hosting');
      await page.getByRole('button', { name: 'List your home' }).click();
      const wizard = page.getByTestId('host-listing-wizard');
      await expect(wizard).toBeVisible();

      // Geocoder privacy notice is shown
      await expect(wizard.getByTestId('geocoder-privacy-notice')).toContainText('Photon');

      // Search for a rural Highland hamlet
      await wizard.getByLabel('Listing address search').fill('Braeside Croft Ullapool');
      await wizard.getByRole('button', { name: 'Search', exact: true }).click();
      await wizard.getByTestId('location-search-results').getByRole('button').first().click();

      // Public privacy selector appears with all 3 resolutions + rural + immutability notices
      const selector = wizard.getByTestId('public-privacy-selector');
      await expect(selector).toBeVisible();
      await expect(selector.getByTestId('privacy-resolution-7')).toContainText('approximately 5 km²');
      await expect(selector.getByTestId('privacy-resolution-6')).toContainText('approximately 36 km²');
      await expect(selector.getByTestId('privacy-resolution-5')).toContainText('approximately 250 km²');
      await expect(selector.getByTestId('rural-privacy-notice')).toContainText('sparse');
      await expect(selector.getByTestId('public-area-immutability-notice')).toContainText('replacement listing');

      // Choose resolution 6 (~36 km²) and verify public preview omits street/postcode
      await selector.getByTestId('privacy-resolution-6').click();
      await expect(selector.getByTestId('wizard-public-area-label')).toHaveText('Ullapool, United Kingdom');
      await expect(selector.getByTestId('wizard-public-area-preview-map')).toHaveAttribute('data-map-mode', 'approximate');
      await expect(selector.getByTestId('wizard-exact-pin-preview-map')).toHaveAttribute('data-map-mode', 'host-preview');

      // Expand optional private address fields inside wizard
      await wizard.getByTestId('toggle-wizard-private-details').click();
      await expect(wizard.getByLabel('Street address')).toHaveValue('Fictional Track Road');
      await wizard.getByLabel('Postcode').fill('IV26 2XX');

      await page.screenshot({ path: path.join(SHOT_DIR, '01-host-wizard-privacy-selector.png') });

      // Step 2: title & description
      await wizard.getByTestId('wizard-continue-btn').click();
      const title = `Highland Stone Bothy ${Date.now().toString(36)}`;
      await wizard.getByPlaceholder('e.g. Sunlit Santos Loft with River Terrace').fill(title);
      await wizard.locator('#wizard-desc').fill('Quiet stone cottage overlooking the loch.');

      // Step 3: confirmation shows both public & exact maps + requires explicit confirmation
      await wizard.getByTestId('wizard-continue-btn').click();
      const confirm = wizard.getByTestId('location-confirmation');
      await expect(confirm.getByTestId('location-confirmation-public-map')).toBeVisible();
      await expect(confirm.getByTestId('location-confirmation-map')).toBeVisible();
      await expect(confirm.getByTestId('confirm-location-label')).toHaveText('Ullapool, United Kingdom');
      await expect(confirm.getByTestId('confirm-location-privacy')).toContainText('Wider local area — approximately 36 km²');
      await expect(wizard.getByTestId('wizard-save-btn')).toBeDisabled();
      await confirm.getByTestId('location-ack').check();
      await expect(wizard.getByTestId('wizard-save-btn')).toBeEnabled();
      await wizard.getByTestId('wizard-save-btn').click();
      await expect(wizard).toBeHidden({ timeout: 15_000 });

      // Public listing preview leaks no street, number, postcode or exact coords
      const card = page.locator('article', { hasText: title }).first();
      await expect(card).toContainText('Ullapool, United Kingdom');
      await card.getByRole('button', { name: /^Preview as guest$/ }).click();
      await expect(page.getByTestId('where-youll-be')).toBeVisible();
      const publicBody = await page.locator('body').innerText();
      expect(publicBody).not.toContain('Fictional Track Road');
      expect(publicBody).not.toContain('IV26 2XX');
      expect(publicBody).not.toContain('57.898');
      expect(consoleLogs.join('\n')).not.toContain('IV26 2XX');
    } finally {
      await context.close();
    }
  });

  test('host private details & "Check-in and arrival" modal: concealed codes, previews, 48h default, and no leaks', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    await stubPhoton(context);
    const page = await openApp(context);
    const consoleLogs: string[] = [];
    page.on('console', (m) => consoleLogs.push(m.text()));

    try {
      await navigateView(page, 'Hosting');
      await page
        .locator('article', { hasText: 'Sunlit Alfama Limestone Loft' })
        .first()
        .getByRole('button', { name: /Check-in & arrival/ })
        .click();
      const modal = page.getByTestId('private-property-details-modal');
      await expect(modal).toBeVisible();

      // Edit private address / parking and save
      await modal.getByLabel('Parking instructions').fill('Demo garage bay 4B (verified in test).');
      await modal.getByTestId('save-private-details-btn').click();
      await expect(modal.getByTestId('private-details-save-notice')).toBeVisible();

      // Dedicated Check-in and arrival section with concealed codes by default
      const checkinSection = modal.getByTestId('host-checkin-arrival-section');
      await expect(checkinSection).toContainText('Check-in and arrival');
      await expect(checkinSection).toContainText('48 hours before check-in');
      await expect(modal.locator('#host-door-code')).toHaveAttribute('type', 'password');
      await expect(modal.locator('#host-keysafe-code')).toHaveAttribute('type', 'password');

      // Reveal door code deliberately
      await modal.getByTestId('toggle-host-door-code').click();
      await expect(modal.locator('#host-door-code')).toHaveAttribute('type', 'text');

      // Update and save access details
      await modal.locator('#host-door-code').fill('DEMO-9912#');
      await modal.getByTestId('save-access-details-btn').click();
      await expect(modal.getByTestId('private-details-save-notice')).toBeVisible();

      await page.screenshot({ path: path.join(SHOT_DIR, '02-host-private-details-modal.png') });

      // Check Public preview vs Confirmed guest preview tabs
      await expect(modal.getByTestId('host-public-preview')).toBeVisible();
      await expect(modal.getByTestId('host-public-preview')).not.toContainText('Rua Exemplo');
      await modal.getByTestId('preview-tab-guest').click();
      await expect(modal.getByTestId('host-guest-preview')).toContainText('Rua Exemplo da Colina');
      await expect(modal.getByTestId('host-guest-preview')).toContainText('concealed by default');

      await page.screenshot({ path: path.join(SHOT_DIR, '03-host-confirmed-guest-preview.png') });

      // Ensure URL and console do not contain access codes
      expect(page.url()).not.toContain('DEMO-9912');
      expect(consoleLogs.join('\n')).not.toContain('DEMO-9912');
    } finally {
      await context.close();
    }
  });

  test('host sharing status displays authoritative states for active, upcoming, unpaid, and cancelled stays', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    await stubPhoton(context);
    const page = await openApp(context, '/?arrivalScenario=host-sharing-states');
    try {
      await navigateView(page, 'Hosting');
      await page.getByRole('tab', { name: /Requests/ }).click();

      // Active booking: both address & access available
      const activePanel = page.getByTestId('host-sharing-status-uhCkkHostSharingActive00000000000000000001');
      await expect(activePanel).toBeVisible();
      await expect(page.getByTestId('host-address-status-pill-uhCkkHostSharingActive00000000000000000001')).toHaveText('Available to guest');
      await expect(page.getByTestId('host-access-status-pill-uhCkkHostSharingActive00000000000000000001')).toHaveText('Available to guest');
      await expect(activePanel).toContainText('does not prove the guest has opened or read it yet');

      // Upcoming booking (>48h out): address available, access scheduled
      await expect(page.getByTestId('host-address-status-pill-uhCkkHostSharingUpcoming000000000000000002')).toHaveText('Available to guest');
      await expect(page.getByTestId('host-access-status-pill-uhCkkHostSharingUpcoming000000000000000002')).toHaveText('Scheduled for delivery');

      // Unpaid booking: waiting for payment
      await expect(page.getByTestId('host-address-status-pill-uhCkkHostSharingUnpaid00000000000000000003')).toHaveText('Waiting for payment');

      // Cancelled booking: access withdrawn + irrevocability explanation
      const history = page.locator('details').filter({hasText:'Cancelled & expired'}).first();
      await expect(history).not.toHaveAttribute('open', '');
      await history.locator('summary').first().click();
      const cancelPanel = page.getByTestId('host-sharing-status-uhCkkHostSharingCancelled00000000000000004');
      await expect(page.getByTestId('host-address-status-pill-uhCkkHostSharingCancelled00000000000000004')).toHaveText('Access withdrawn');
      await expect(cancelPanel).toContainText('cannot be withdrawn from a guest’s possession');

      await page.screenshot({ path: path.join(SHOT_DIR, '04-host-booking-sharing-status.png') });
    } finally {
      await context.close();
    }
  });

  test('guest Arrival Guide: confirmed active/upcoming, non-escrow, awaiting payment, sync, cancelled, expired, completed, offline host & identity switch', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    await stubPhoton(context);
    const page = await openApp(context, '/?arrivalScenario=guest-all-states');
    try {
      await navigateView(page, 'Trips');

      // 1. Confirmed active stay: exact address, exact map, concealed code -> reveal, external directions privacy disclosure
      await page.getByTestId('open-arrival-guide-uhCkkMockActiveStay00000000000000000000001').click();
      const guide = page.getByTestId('guest-arrival-guide');
      await expect(guide).toBeVisible();
      await expect(guide.getByTestId('mock-arrival-badge')).toHaveText('Mock preview data');
      await expect(guide.getByTestId('arrival-exact-address')).toContainText('Travessa Fictícia do Jardim');
      await expect(guide.getByTestId('guest-arrival-exact-map')).toHaveAttribute('data-map-mode', 'exact');
      await expect(guide.getByTestId('concealed-access-code')).toBeVisible();
      await guide.getByTestId('reveal-access-code-btn').click();
      await expect(guide.getByTestId('revealed-access-code')).toContainText('DEMO-5824*');

      // External directions opens disclosure first rather than auto-sending coords
      await guide.getByTestId('open-directions-btn').click();
      await expect(guide.getByTestId('external-directions-disclosure')).toContainText('sends the property’s coordinates');
      await page.screenshot({ path: path.join(SHOT_DIR, '05-guest-arrival-guide-confirmed.png') });

      // Identity switching clears all previously displayed private information immediately
      await page.evaluate(() => {
        const helper = (window as unknown as { __HOLOHOMES_MOCK_TEST__?: { switchAgent: (a: string) => void } })
          .__HOLOHOMES_MOCK_TEST__;
        helper?.switchAgent('uhCAkUnrelatedGuest00000000000000000000000099');
      });
      await expect(guide).toBeHidden();
      await expect(page.locator('body')).not.toContainText('DEMO-5824*');
      await expect(page.locator('body')).not.toContainText('Travessa Fictícia do Jardim');
    } finally {
      await context.close();
    }

    // Re-open with guest-all-states to test awaiting payment, upcoming scheduled, sync, cancelled, expired, completed, and non-escrow
    const ctx2 = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    await stubPhoton(ctx2);
    const page2 = await openApp(ctx2, '/?arrivalScenario=guest-all-states');
    try {
      await navigateView(page2, 'Trips');

      // Upcoming stay (>48h out): address Available, access Scheduled
      await page2.getByTestId('open-arrival-guide-uhCkkMockUpcomingStay000000000000000000002').click();
      const g2 = page2.getByTestId('guest-arrival-guide');
      await expect(g2.getByTestId('guest-address-status-badge')).toHaveText('Available');
      await expect(g2.getByTestId('guest-access-status-badge')).toHaveText('Scheduled');
      await g2.getByRole('button', { name: 'Done' }).click();

      // Accepted non-escrow booking: eligible & delivered
      await page2.getByTestId('open-arrival-guide-uhCkkMockNonEscrow000000000000000000000008').click();
      await expect(g2.getByTestId('guest-address-status-badge')).toHaveText('Available');
      await g2.getByRole('button', { name: 'Done' }).click();

      // Awaiting payment: Waiting for payment + recovery guidance
      await page2.getByTestId('open-arrival-guide-uhCkkMockAwaitingPay0000000000000000000003').click();
      await expect(g2.getByTestId('guest-address-status-badge')).toHaveText('Waiting for payment');
      await expect(g2.getByTestId('guest-address-unavailable')).toContainText('complete your escrow payment');
      await g2.getByRole('button', { name: 'Done' }).click();

      // Delayed delivery (Synchronising)
      await page2.getByTestId('open-arrival-guide-uhCkkMockSyncStay0000000000000000000000004').click();
      await expect(g2.getByTestId('guest-address-status-badge')).toHaveText('Delivery pending');
      await g2.getByRole('button', { name: 'Done' }).click();

      // Cancelled & Expired
      await page2.getByRole('tab', { name: /Cancelled & expired/ }).click();
      await page2.getByTestId('open-arrival-guide-uhCkkMockCancelled000000000000000000000005').click();
      await expect(g2.getByTestId('guest-address-status-badge')).toHaveText('Access withdrawn');
      await g2.getByRole('button', { name: 'Done' }).click();

      await page2.getByTestId('open-arrival-guide-uhCkkMockExpired00000000000000000000000006').click();
      await expect(g2.getByTestId('guest-address-status-badge')).toHaveText('Access withdrawn');
      await g2.getByRole('button', { name: 'Done' }).click();

      // Past completed
      await page2.getByRole('tab', { name: /Past/ }).click();
      await page2.getByTestId('open-arrival-guide-uhCkkMockCompleted000000000000000000000007').click();
      await expect(g2.getByTestId('guest-address-status-badge')).toHaveText('Stay ended');
      await g2.getByRole('button', { name: 'Done' }).click();
    } finally {
      await ctx2.close();
    }
  });

  test('address correction notification, acknowledgement, and offline host handling', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    await stubPhoton(context);
    const page = await openApp(context, '/?arrivalScenario=guest-correction');
    try {
      await navigateView(page, 'Trips');
      await expect(page.getByTestId('trip-correction-alert-uhCkkMockCorrection00000000000000000000001')).toBeVisible();
      await page.getByTestId('open-arrival-guide-uhCkkMockCorrection00000000000000000000001').click();
      const guide = page.getByTestId('guest-arrival-guide');
      await expect(guide.getByTestId('arrival-correction-banner')).toBeVisible();
      await expect(guide.getByTestId('arrival-correction-changes')).toContainText('Street address updated');
      await page.screenshot({ path: path.join(SHOT_DIR, '06-guest-address-correction.png') });

      await guide.getByTestId('acknowledge-correction-btn').click();
      await expect(guide.getByTestId('arrival-correction-acknowledged')).toBeVisible();
      await expect(guide.getByTestId('arrival-correction-banner')).toHaveCount(0);
      await guide.getByRole('button', { name: 'Done' }).click();

      // Switch to host (Inês) and verify host sees acknowledged ("Available to guest") status
      await page.evaluate(() => {
        const helper = (window as unknown as { __HOLOHOMES_MOCK_TEST__?: { switchAgent: (a: string) => void } })
          .__HOLOHOMES_MOCK_TEST__;
        helper?.switchAgent('uhCAk2pL8vN4qW9xR1mT7bC5kF3jH6yD0sG8eU4aZ2wP9nQ');
      });
      await navigateView(page, 'Hosting');
      await page.getByRole('tab', { name: /Requests/ }).click();
      await expect(
        page.getByTestId('host-address-status-pill-uhCkkMockCorrection00000000000000000000001'),
      ).toHaveText('Available to guest');
    } finally {
      await context.close();
    }

    // Offline host scenario
    const ctxOffline = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    await stubPhoton(ctxOffline);
    const pageOffline = await openApp(ctxOffline, '/?arrivalScenario=guest-offline-host');
    try {
      await navigateView(pageOffline, 'Trips');
      await pageOffline
        .locator('article', { hasText: 'Chiado Architect’s Corner Flat' })
        .first()
        .getByRole('button', { name: 'Arrival Guide' })
        .click();
      const gOff = pageOffline.getByTestId('guest-arrival-guide');
      await gOff.getByTestId('ask-host-arrival-btn').click();
      await expect(gOff.getByTestId('arrival-host-status-note')).toContainText('offline');
    } finally {
      await ctxOffline.close();
    }
  });

  test('ExploreMap clustering & mobile layouts: multiple stays in one H3 area without coordinate leaks or overflow', async ({ browser }) => {
    // Desktop clustering
    const desktopCtx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    await stubPhoton(desktopCtx);
    const desktopPage = await openApp(desktopCtx);
    try {
      const clusterMarker = desktopPage.getByTestId('map-cluster-marker').first();
      await expect(clusterMarker).toBeVisible({ timeout: 20_000 });
      await expect(clusterMarker).toHaveAttribute('data-cluster-count', '3');
      const aria = (await clusterMarker.getAttribute('aria-label')) ?? '';
      expect(aria).not.toMatch(/\d{2}\.\d{3,}/); // no coordinates in marker aria-label

      await clusterMarker.click();
      const panel = desktopPage.getByTestId('map-cluster-panel');
      await expect(panel).toBeVisible();
      await expect(panel).toContainText('3 stays in this public area');
      await expect(panel).toContainText('Príncipe Real Botanical Terrace');
      await expect(panel).toContainText('Chiado Architect’s Corner Flat');
      await expect(panel).toContainText('Estrela Park Quiet Family Townhouse');
      await desktopPage.screenshot({ path: path.join(SHOT_DIR, '07-explore-map-cluster-desktop.png') });
      expect(await noHorizontalOverflow(desktopPage)).toBe(true);
    } finally {
      await desktopCtx.close();
    }

    // Mobile clustering + Arrival Guide mobile layout
    const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await stubPhoton(mobileCtx);
    const mobilePage = await openApp(mobileCtx, '/?arrivalScenario=guest-all-states');
    try {
      // Open mobile map
      await mobilePage.getByRole('button', { name: /^Map$/ }).click();
      const mCluster = mobilePage.getByTestId('map-cluster-marker').first();
      await expect(mCluster).toBeVisible({ timeout: 20_000 });
      await mCluster.click();
      const mPanel = mobilePage.getByTestId('map-cluster-panel');
      await expect(mPanel).toBeVisible();
      await mobilePage.screenshot({ path: path.join(SHOT_DIR, '08-explore-map-cluster-mobile.png') });
      expect(await noHorizontalOverflow(mobilePage)).toBe(true);

      // Mobile Trips Arrival Guide
      await mobilePage.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('button', { name: 'Trips' }).click();
      await mobilePage.getByTestId('open-arrival-guide-uhCkkMockActiveStay00000000000000000000001').click();
      await expect(mobilePage.getByTestId('guest-arrival-guide')).toBeVisible();
      await mobilePage.screenshot({ path: path.join(SHOT_DIR, '09-guest-arrival-guide-mobile.png') });
      expect(await noHorizontalOverflow(mobilePage)).toBe(true);
    } finally {
      await mobileCtx.close();
    }
  });
});
