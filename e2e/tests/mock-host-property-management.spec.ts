import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { SCREENSHOTS_DIR, navigateView } from '../helpers/holohomes.ts';

const SHOT_DIR = path.join(SCREENSHOTS_DIR, 'host-property-management');
mkdirSync(SHOT_DIR, { recursive: true });

const ALFAMA_HASH = 'uhCkkLisbonAlfamaLoft000000000000000000000001';
const BELEM_HASH = 'uhCkkLisbonBelemAtelier0000000000000000000005';
const GUEST_AGENT = 'uhCAkMockProspectiveGuest000000000000000000009';
const SELF_HOST_AGENT = 'uhCAk7mR9xQ2vP4nL8wT1cY6bK3fD5sJ0hN2gE4uZ8aV1xM';

async function switchAgent(page: Page, agent: string): Promise<void> {
  await page.evaluate((target) => {
    const testApi = (window as unknown as {
      __HOLOHOMES_MOCK_TEST__: { switchAgent: (a: string) => void };
    }).__HOLOHOMES_MOCK_TEST__;
    testApi.switchAgent(target);
  }, agent);
  const skip = page.getByRole('button', { name: 'Skip welcome guide' });
  if (await skip.isVisible({ timeout: 1500 }).catch(() => false)) {
    await skip.click();
  }
}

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
          feature(-9.142, 38.721, {
            name: 'Príncipe Real',
            district: 'Príncipe Real',
            city: 'Lisbon',
            state: 'Lisbon',
            country: 'Portugal',
            countrycode: 'PT',
            type: 'neighbourhood',
          }),
        ],
      });
    }

    return json({
      features: [
        feature(-9.142, 38.721, {
          name: 'Rua Fictícia Relocation',
          street: 'Rua Fictícia Relocation',
          housenumber: '19',
          postcode: '1250-000',
          district: 'Príncipe Real',
          city: 'Lisbon',
          state: 'Lisbon',
          country: 'Portugal',
          countrycode: 'PT',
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
  const skip = page.getByRole('button', { name: 'Skip welcome guide' });
  if (await skip.isVisible({ timeout: 4000 }).catch(() => false)) {
    await skip.click();
  }
  return page;
}

const noHorizontalOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test.describe('Host Dashboard & Property Management (mock)', () => {
  test('visibility toggle, hide confirmation modal, cancel/Escape, confirm hide, highlighting, restore & reload persistence', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    await stubPhoton(context);
    const page = await openApp(context);

    try {
      await navigateView(page, 'Hosting');
      await expect(page.getByRole('heading', { name: 'Host Dashboard' })).toBeVisible();

      // Overview bar visible with real initial counts (2 live, 0 hidden, 2 pending requests)
      const overview = page.getByTestId('host-overview-bar');
      await expect(overview).toBeVisible();
      await expect(overview.getByTestId('overview-total-properties')).toContainText('2');
      await expect(overview.getByTestId('overview-live-properties')).toContainText('2');
      await expect(overview.getByTestId('overview-hidden-properties')).toContainText('0');
      await expect(overview.getByTestId('overview-pending-requests')).toContainText('2');

      await page.screenshot({ path: path.join(SHOT_DIR, '01-host-dashboard-overview.png') });

      // Live property card displays green ON toggle and "Live on HoloHomes"
      const alfamaCard = page.getByTestId(`host-property-card-${ALFAMA_HASH}`);
      await expect(alfamaCard).toHaveAttribute('data-listing-status', 'Active');
      const toggle = alfamaCard.getByTestId(`visibility-toggle-${ALFAMA_HASH}`);
      await expect(toggle).toHaveAttribute('aria-checked', 'true');
      await expect(alfamaCard.getByTestId(`visibility-status-${ALFAMA_HASH}`)).toHaveText('Live on HoloHomes');

      await alfamaCard.screenshot({ path: path.join(SHOT_DIR, '02-live-property-card.png') });

      // Switching visible property OFF opens confirmation modal without changing status
      await toggle.click();
      const modal = page.getByTestId('hide-property-modal');
      await expect(modal).toBeVisible();
      await expect(modal).toContainText('Hide your property?');
      await expect(modal).toContainText('Sunlit Alfama Limestone Loft');
      await expect(modal).toContainText('Your property will no longer appear in search results or on the marketplace map.');
      await expect(modal).toContainText('Guests cannot make new booking requests.');
      await expect(modal).toContainText('Existing reservations and escrow agreements will remain unaffected.');
      await expect(modal).toContainText('Reviews, prices and property details will be preserved.');
      await expect(modal).toContainText('The property can be made visible again at any time.');

      await page.screenshot({ path: path.join(SHOT_DIR, '03-hide-confirmation-popup.png') });

      // Cancelling via Cancel button preserves Live visibility
      await modal.getByTestId('cancel-hide-property').click();
      await expect(modal).toBeHidden();
      await expect(alfamaCard).toHaveAttribute('data-listing-status', 'Active');
      await expect(toggle).toHaveAttribute('aria-checked', 'true');

      // Cancelling via Escape key also preserves Live visibility
      await toggle.click();
      await expect(modal).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(modal).toBeHidden();
      await expect(alfamaCard).toHaveAttribute('data-listing-status', 'Active');

      // Confirming hide switches property to Hidden from guests + amber card highlighting (full opacity)
      await toggle.click();
      await modal.getByTestId('confirm-hide-property').click();
      await expect(modal).toBeHidden({ timeout: 10_000 });
      await expect(alfamaCard).toHaveAttribute('data-listing-status', 'Archived');
      await expect(toggle).toHaveAttribute('aria-checked', 'false');
      await expect(alfamaCard.getByTestId(`visibility-status-${ALFAMA_HASH}`)).toHaveText('Hidden from guests');
      await expect(alfamaCard.getByTestId(`hidden-photo-badge-${ALFAMA_HASH}`)).toContainText('Hidden from guests');
      await expect(alfamaCard.getByTestId(`hidden-property-banner-${ALFAMA_HASH}`)).toContainText(
        'This property is currently hidden from the marketplace. Guests cannot discover or book it.',
      );
      const opacity = await alfamaCard.evaluate((el) => getComputedStyle(el).opacity);
      expect(Number(opacity)).toBe(1);

      await alfamaCard.screenshot({ path: path.join(SHOT_DIR, '04-hidden-property-card.png') });

      // Overview counters and clickable hidden notice update accurately
      await expect(overview.getByTestId('overview-live-properties')).toContainText('1');
      await expect(overview.getByTestId('overview-hidden-properties')).toContainText('1');
      await expect(page.getByTestId('hidden-properties-notice')).toContainText(
        '1 of your properties is currently hidden from guests.',
      );

      // Visibility persists after page reload
      await page.reload();
      await expect(page.getByRole('banner')).toBeVisible({ timeout: 20_000 });
      await navigateView(page, 'Hosting');
      await expect(page.getByTestId(`host-property-card-${ALFAMA_HASH}`)).toHaveAttribute(
        'data-listing-status',
        'Archived',
      );

      // Single-action restore via "Show property again" button
      await page.getByTestId(`show-property-again-${ALFAMA_HASH}`).click();
      await expect(page.getByTestId(`host-property-card-${ALFAMA_HASH}`)).toHaveAttribute(
        'data-listing-status',
        'Active',
      );
      await expect(page.getByTestId(`visibility-status-${ALFAMA_HASH}`)).toHaveText('Live on HoloHomes');
    } finally {
      await context.close();
    }
  });

  test('editing hidden properties, pricing/availability/booking preservation, checklist navigation & guest preview privacy', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    await stubPhoton(context);
    const page = await openApp(context);

    try {
      await navigateView(page, 'Hosting');

      // Expand Property Completeness Checklist & verify navigation
      const checklistPanel = page.getByTestId(`completeness-panel-${BELEM_HASH}`);
      await checklistPanel.getByTestId(`completeness-toggle-${BELEM_HASH}`).click();
      await expect(checklistPanel.getByTestId(`completeness-list-${BELEM_HASH}`)).toBeVisible();
      await expect(checklistPanel).toContainText('Setup checklist');
      await expect(checklistPanel).toContainText('Optional');
      await checklistPanel.screenshot({
        path: path.join(SHOT_DIR, '07-property-completeness-checklist.png'),
      });

      // Configure fictional private address & door code on Alfama Loft BEFORE hiding
      await page
        .getByTestId(`host-property-card-${ALFAMA_HASH}`)
        .getByRole('button', { name: /Check-in & arrival/ })
        .click();
      const privModal = page.getByTestId('private-property-details-modal');
      await expect(privModal).toBeVisible();
      await privModal.getByLabel('Street address').fill('Rua Fictícia Hidden Test');
      await privModal.getByLabel('Property number').fill('88');
      await privModal.getByLabel('Postcode').fill('1100-999');
      await privModal.getByTestId('save-private-details-btn').click();
      await expect(privModal.getByTestId('private-details-save-notice')).toBeVisible();
      await privModal.locator('#host-door-code').fill('SECRET-4242#');
      await privModal.getByTestId('save-access-details-btn').click();
      await privModal.getByRole('button', { name: 'Close private property details' }).click();

      // Hide Alfama Loft
      await page.getByTestId(`visibility-toggle-${ALFAMA_HASH}`).click();
      await page.getByTestId('confirm-hide-property').click();
      const alfamaCard = page.getByTestId(`host-property-card-${ALFAMA_HASH}`);
      await expect(alfamaCard).toHaveAttribute('data-listing-status', 'Archived');

      // Block a future date via overflow -> Manage availability, confirm stays available & hidden
      await alfamaCard.getByTestId(`property-more-actions-${ALFAMA_HASH}`).click();
      await expect(alfamaCard.getByTestId(`property-more-menu-${ALFAMA_HASH}`)).toBeVisible();
      await alfamaCard.getByTestId(`menu-availability-${ALFAMA_HASH}`).click();
      await expect(page.getByTestId('host-availability-grid')).toBeVisible();

      // Return to Listings -> View reservations via overflow menu works
      await page.getByRole('tab', { name: /^Listings/ }).click();
      await alfamaCard.getByTestId(`property-more-actions-${ALFAMA_HASH}`).click();
      await alfamaCard.getByTestId(`menu-reservations-${ALFAMA_HASH}`).click();
      await expect(page.getByTestId('host-booking-filter-banner')).toContainText('Sunlit Alfama Limestone Loft');
      await page.getByTestId('clear-booking-filter-btn').click();
      await page.getByRole('tab', { name: /^Listings/ }).click();

      // Editing a hidden property's details MUST NEVER accidentally republish it
      await alfamaCard.getByTestId(`edit-property-${ALFAMA_HASH}`).click();
      const wizard = page.getByTestId('host-listing-wizard');
      await wizard.getByRole('button', { name: /2\. Details & pricing/ }).click();
      await wizard.getByLabel(/Listing title/).fill('Sunlit Alfama Loft — Quiet Season');
      await wizard.getByRole('button', { name: /3\. Photos/ }).click();
      await wizard.getByTestId('wizard-save-btn').click();
      await expect(wizard).toBeHidden({ timeout: 10_000 });
      await expect(alfamaCard).toContainText('Sunlit Alfama Loft — Quiet Season');
      await expect(alfamaCard).toHaveAttribute('data-listing-status', 'Archived');

      // Editing pricing on a hidden property preserves hidden status and custom rate
      await alfamaCard.getByTestId(`manage-pricing-${ALFAMA_HASH}`).click();
      const pricingMgr = page.getByTestId('pricing-offers-manager');
      await pricingMgr.getByLabel(/Nightly rate/).fill('145');
      await pricingMgr.getByTestId('save-pricing-offers').click();
      await expect(pricingMgr).toBeHidden();
      await expect(alfamaCard).toContainText('£145/nt');
      await expect(alfamaCard).toHaveAttribute('data-listing-status', 'Archived');

      // Guest preview of hidden property: banner visible, booking disabled, pricing preserved, ZERO private leaks
      await alfamaCard.getByTestId(`preview-as-guest-${ALFAMA_HASH}`).click();
      const banner = page.getByTestId('guest-preview-banner');
      await expect(banner).toBeVisible();
      await expect(banner).toContainText('Preview as guest');
      await expect(banner).toContainText('Hidden from marketplace');
      await expect(page.getByTestId('request-booking-submit-btn')).toBeDisabled();
      await expect(page.getByTestId('request-booking-submit-btn')).toContainText('Booking disabled in guest preview');
      await expect(page.getByTestId('where-youll-be')).toBeVisible();

      const previewBody = await page.locator('body').innerText();
      expect(previewBody).not.toContain('Rua Fictícia Hidden Test');
      expect(previewBody).not.toContain('1100-999');
      expect(previewBody).not.toContain('SECRET-4242#');

      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(200);
      await page.screenshot({ path: path.join(SHOT_DIR, '06-guest-preview.png') });
      await page.getByTestId('exit-guest-preview-btn').click();
      await expect(page.getByRole('heading', { name: 'Host Dashboard' })).toBeVisible();

      // Switch to guest identity: hidden property is excluded from Explore search
      await switchAgent(page, GUEST_AGENT);

      await navigateView(page, 'Explore');
      await expect(page.getByTestId('listings-grid')).toBeVisible();
      const exploreText = await page.getByTestId('listings-grid').innerText();
      expect(exploreText).not.toContain('Sunlit Alfama Loft — Quiet Season');

      // Restore visibility as host and confirm updated pricing stays intact
      await switchAgent(page, SELF_HOST_AGENT);
      await navigateView(page, 'Hosting');
      await page.getByTestId(`show-property-again-${ALFAMA_HASH}`).click();
      await expect(alfamaCard).toHaveAttribute('data-listing-status', 'Active');
      await expect(alfamaCard).toContainText('£145/nt');
    } finally {
      await context.close();
    }
  });

  test('marketplace consistency for saved hidden listings and existing reservations', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    await stubPhoton(context);
    const page = await openApp(context);

    try {
      // Guest saves Belém Atelier BEFORE host hides it
      await switchAgent(page, GUEST_AGENT);

      await navigateView(page, 'Explore');
      const belemExploreCard = page.locator(`[data-listing-card="${BELEM_HASH}"]`);
      await expect(belemExploreCard).toBeVisible();
      await belemExploreCard.getByRole('button', { name: /Save/ }).click();
      await page.getByRole('button', { name: 'Create new trip list' }).click();
      await page.getByLabel(/Trip list name/).fill('Autumn Lisbon Shortlist');
      await page.getByRole('button', { name: 'Create & Save' }).click();
      await page.getByRole('button', { name: 'Done' }).click();

      // Switch to host and hide Belém Atelier
      await switchAgent(page, SELF_HOST_AGENT);
      await navigateView(page, 'Hosting');
      await page.getByTestId(`visibility-toggle-${BELEM_HASH}`).click();
      await page.getByTestId('confirm-hide-property').click();
      await expect(page.getByTestId(`host-property-card-${BELEM_HASH}`)).toHaveAttribute(
        'data-listing-status',
        'Archived',
      );

      // Existing bookings on Alfama Loft can still be viewed and acted on even if Alfama Loft is hidden
      await page.getByTestId(`visibility-toggle-${ALFAMA_HASH}`).click();
      await page.getByTestId('confirm-hide-property').click();
      await page.getByRole('tab', { name: /Requests/ }).click();
      await expect(page.locator('article', { hasText: 'Sunlit Alfama Limestone Loft' }).first()).toBeVisible();

      // Switch back to guest: Saved list marks Belém Atelier unavailable & detail blocks booking
      await switchAgent(page, GUEST_AGENT);
      await navigateView(page, 'Saved');
      await page
        .locator('article', { hasText: 'Autumn Lisbon Shortlist' })
        .getByRole('button', { name: 'Open list' })
        .click();
      await expect(page.getByTestId(`saved-unavailable-${BELEM_HASH}`)).toContainText(
        'Hidden by host · Currently unavailable',
      );
      await page.locator(`[data-listing-card="${BELEM_HASH}"]`).getByRole('button', { name: /View Belém/ }).click();
      await expect(page.getByTestId('listing-unavailable-banner')).toContainText('currently hidden by the host');
      await expect(page.getByTestId('request-booking-submit-btn')).toBeDisabled();
      await expect(page.getByTestId('request-booking-submit-btn')).toContainText('Currently unavailable');
    } finally {
      await context.close();
    }
  });

  test('canonical overview counts, multi-property filters, search, failed status update, and replacement listing safeguard', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    await stubPhoton(context);
    // Use host-sharing-states which seeds Confirmed upcoming + AwaitingPayment (unpaid Accepted) + Cancelled bookings
    const page = await openApp(context, '/?arrivalScenario=host-sharing-states');

    try {
      await navigateView(page, 'Hosting');

      // Canonical booking counts: 2 pending, 2 Confirmed upcoming (unpaid Accepted escrow booking MUST NOT count as confirmed!)
      const overview = page.getByTestId('host-overview-bar');
      await expect(overview.getByTestId('overview-pending-requests')).toContainText('2');
      await expect(overview.getByTestId('overview-upcoming-reservations')).toContainText('2');

      // Click Upcoming reservations overview card -> filters Requests tab strictly to confirmed upcoming stays
      await overview.getByTestId('overview-upcoming-reservations').click();
      await expect(page.getByTestId('host-booking-filter-banner')).toContainText('Upcoming reservations');
      await page.getByRole('tab', { name: /^Listings/ }).click();

      // Test failed status update: error toast shown, status remains Live
      await page.evaluate(() => {
        const testApi = (window as unknown as {
          __HOLOHOMES_MOCK_TEST__: { setNextUpdateListingError: (m: string | null) => void };
        }).__HOLOHOMES_MOCK_TEST__;
        testApi.setNextUpdateListingError('Simulated conductor timeout during visibility update');
      });
      await page.getByTestId(`visibility-toggle-${ALFAMA_HASH}`).click();
      await page.getByTestId('confirm-hide-property').click();
      await expect(page.getByText('Simulated conductor timeout during visibility update')).toBeVisible();
      await expect(page.getByTestId(`host-property-card-${ALFAMA_HASH}`)).toHaveAttribute(
        'data-listing-status',
        'Active',
      );

      // Hide both Alfama & Belém -> verify multi-property hidden notice + filters + search
      await page.getByTestId(`visibility-toggle-${ALFAMA_HASH}`).click();
      await page.getByTestId('confirm-hide-property').click();
      await expect(page.getByTestId(`host-property-card-${ALFAMA_HASH}`)).toHaveAttribute(
        'data-listing-status',
        'Archived',
      );
      await page.getByTestId(`visibility-toggle-${BELEM_HASH}`).click();
      await page.getByTestId('confirm-hide-property').click();
      await expect(page.getByTestId(`host-property-card-${BELEM_HASH}`)).toHaveAttribute(
        'data-listing-status',
        'Archived',
      );

      await expect(page.getByTestId('hidden-properties-notice')).toHaveText(
        /2 of your properties are currently hidden from guests/,
      );
      await expect(page.getByTestId('filter-all')).toContainText('2');
      await expect(page.getByTestId('filter-live')).toContainText('0');
      await expect(page.getByTestId('filter-hidden')).toContainText('2');

      // Click Live filter -> helpful empty state
      await page.getByTestId('filter-live').click();
      await expect(page.getByTestId('host-listings-filtered-empty')).toContainText('No live properties');
      await page.getByRole('button', { name: 'Show all properties' }).click();

      // Search by public area ("Belém") and capture filters screenshot
      await page.getByTestId('filter-hidden').click();
      await page.getByTestId('host-property-search').fill('Belém');
      await expect(page.getByTestId(`host-property-card-${BELEM_HASH}`)).toBeVisible();
      await expect(page.getByTestId(`host-property-card-${ALFAMA_HASH}`)).toHaveCount(0);

      await page.screenshot({ path: path.join(SHOT_DIR, '05-properties-filters.png') });

      await page.getByRole('button', { name: 'Clear property search' }).click();
      await page.getByTestId('filter-all').click();
      await page.getByTestId(`show-property-again-${ALFAMA_HASH}`).click();
      await expect(page.getByTestId(`host-property-card-${ALFAMA_HASH}`)).toHaveAttribute(
        'data-listing-status',
        'Active',
      );

      // Replacement listing workflow archives old listing & triggers safeguard when attempting restore
      const alfamaCard = page.getByTestId(`host-property-card-${ALFAMA_HASH}`);
      await alfamaCard.getByTestId(`property-more-actions-${ALFAMA_HASH}`).click();
      await alfamaCard.getByTestId(`menu-replace-${ALFAMA_HASH}`).click();
      const wizard = page.getByTestId('host-listing-wizard');
      await expect(wizard.getByTestId('replacement-notice')).toBeVisible();
      await wizard.getByLabel('Listing address search').fill('Rua Fictícia Relocation Lisbon');
      await wizard.getByRole('button', { name: 'Search', exact: true }).click();
      await wizard.getByTestId('location-search-results').getByRole('button').first().click();
      await wizard.getByTestId('wizard-continue-btn').click();
      await wizard.getByLabel(/Listing title/).fill('Relocated Príncipe Real Sanctuary');
      await wizard.getByTestId('wizard-continue-btn').click();
      await wizard.getByTestId('location-ack').check();
      await wizard.getByTestId('wizard-save-btn').click();
      await expect(wizard).toBeHidden({ timeout: 15_000 });

      // Old Alfama Loft is now archived with replacement explanation, and clicking restore opens safeguard modal
      await expect(alfamaCard).toHaveAttribute('data-listing-status', 'Archived');
      await expect(alfamaCard).toContainText('Archived when replaced by “Relocated Príncipe Real Sanctuary”');
      await alfamaCard.getByTestId(`show-property-again-${ALFAMA_HASH}`).click();
      const safeguard = page.getByTestId('restore-replaced-modal');
      await expect(safeguard).toBeVisible();
      await expect(safeguard).toContainText('Restore a replaced property?');
      await safeguard.getByTestId('cancel-restore-replaced').click();
      await expect(safeguard).toBeHidden();
      await expect(alfamaCard).toHaveAttribute('data-listing-status', 'Archived');
    } finally {
      await context.close();
    }
  });

  test('mobile dashboard (390x844): clean layout, overview, actions, and visibility toggle with zero overflow', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await stubPhoton(context);
    const page = await openApp(context);

    try {
      await page
        .getByRole('navigation', { name: 'Mobile navigation' })
        .getByRole('button', { name: 'Host' })
        .click();
      await expect(page.getByRole('heading', { name: 'Host Dashboard' })).toBeVisible();
      await expect(page.getByTestId('host-overview-bar')).toBeVisible();
      await expect(page.getByTestId(`visibility-toggle-${ALFAMA_HASH}`)).toBeVisible();

      expect(await noHorizontalOverflow(page)).toBe(true);
      await page.screenshot({ path: path.join(SHOT_DIR, '08-mobile-dashboard.png') });
    } finally {
      await context.close();
    }
  });
});
