/**
 * Property location, the approximate area map, host offers and payment wording, in the browser
 * preview (mock adapter, no conductor). The geocoder (Photon) is answered from fixtures, so no
 * test depends on, or sends anything to, the real service.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { navigateView, dismissWelcomeGuide } from '../helpers/holohomes.ts';

type ReverseMode = 'ok' | 'fail' | 'sea';

const feature = (lng: number, lat: number, properties: Record<string, string>) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [lng, lat] },
  properties,
});

/** Answers Photon requests from fixtures; records every reverse lookup. */
async function stubGeocoder(context: BrowserContext, mode: { reverse: ReverseMode }) {
  const reverseCalls: { lat: number; lon: number }[] = [];
  await context.route(/photon\.komoot\.io/, async (route) => {
    const url = new URL(route.request().url());
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname.startsWith('/reverse')) {
      const lat = Number(url.searchParams.get('lat'));
      const lon = Number(url.searchParams.get('lon'));
      reverseCalls.push({ lat, lon });
      if (mode.reverse === 'fail') return json({ message: 'unavailable' }, 503);
      if (mode.reverse === 'sea') return json({ type: 'FeatureCollection', features: [] });
      if (lat > 34 && lat < 36) {
        return json({ features: [feature(lon, lat, { district: 'Higashiyama', city: 'Kyoto', country: 'Japan', countrycode: 'JP', type: 'house' })] });
      }
      if (lat > 48 && lat < 49) {
        return json({ features: [feature(lon, lat, { district: 'Le Marais', city: 'Paris', country: 'France', countrycode: 'FR', type: 'house' })] });
      }
      return json({ features: [] });
    }
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    if (q.includes('gion') || q.includes('kyoto')) {
      return json({
        features: [
          feature(135.77523, 35.00374, {
            name: 'Hanamikoji Street',
            street: 'Hanamikoji-dori',
            district: 'Gion',
            city: 'Kyoto',
            country: 'Japan',
            countrycode: 'JP',
            osm_key: 'highway',
          }),
        ],
      });
    }
    return json({ features: [] });
  });
  return reverseCalls;
}

async function openApp(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.getByRole('banner')).toBeVisible({ timeout: 20_000 });
  await dismissWelcomeGuide(page, 6000);
  return page;
}

async function openNewListingWizard(page: Page) {
  await navigateView(page, 'Hosting');
  await page.getByRole('button', { name: 'List your home' }).click();
  const wizard = page.getByTestId('host-listing-wizard');
  await expect(wizard).toBeVisible();
  return wizard;
}

/** The Hosting view, from the header on a desktop or the bottom bar on a phone. */
async function openHosting(page: Page) {
  // On a phone an open listing takes the bottom bar's place, so leave the listing first.
  if ((page.viewportSize()?.width ?? 0) < 768) {
    const back = page.getByRole('button', { name: 'Back to Explore' });
    if (await back.isVisible()) {
      await back.click();
      await expect(back).toBeHidden();
    }
  }
  const mobileHost = page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('button', { name: 'Host' });
  if (await mobileHost.isVisible().catch(() => false)) await mobileHost.click();
  else await navigateView(page, 'Hosting');
  await expect(page.getByRole('heading', { name: 'Host Dashboard' })).toBeVisible();
}

const noHorizontalOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test.describe('Property location', () => {
  test('a new listing has no default location; a property in Japan is found, dragged, confirmed and published', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    const reverseCalls = await stubGeocoder(context, { reverse: 'ok' });
    const page = await openApp(context);
    try {
      const wizard = await openNewListingWizard(page);
      const picker = wizard.getByTestId('host-location-picker');

      // No default city: no pin, nothing publishable.
      await expect(picker).toHaveAttribute('data-location-status', 'empty');
      await expect(wizard.getByTestId('host-location-pin')).toHaveCount(0);
      await expect(wizard.getByLabel('Listing address search')).toHaveValue('');
      await wizard.getByTestId('wizard-continue-btn').click();
      await expect(wizard.getByTestId('location-step-error')).toContainText("Set your home's location");

      // Search and select: the pin and the area label come from the same result.
      await wizard.getByLabel('Listing address search').fill('Hanamikoji Gion Kyoto');
      await wizard.getByRole('button', { name: 'Search', exact: true }).click();
      const results = wizard.getByTestId('location-search-results');
      await expect(results).toContainText('Hanamikoji Street');
      await expect(results).toContainText('Shown to guests as Gion, Kyoto, Japan');
      await results.getByRole('button').first().click();
      await expect(picker).toHaveAttribute('data-location-status', 'confirmed');
      await expect(wizard.getByTestId('location-status')).toContainText('Location set: Gion, Kyoto, Japan');
      const pin = wizard.getByTestId('host-location-pin');
      await expect(pin).toBeVisible();

      // Typing again invalidates it until a result (or the pin) confirms a location.
      await wizard.getByLabel('Listing address search').fill('Gion Kyoto east');
      await expect(picker).toHaveAttribute('data-location-status', 'editing');
      await wizard.getByTestId('wizard-continue-btn').click();
      await expect(wizard.getByTestId('location-step-error')).toContainText('Choose one of the search results');

      // Dragging the pin looks up the new point's name.
      const before = reverseCalls.length;
      // Wait for the map to finish flying to the result: drag only a pin that has stopped moving.
      let box = (await pin.boundingBox())!;
      await expect
        .poll(async () => {
          await page.waitForTimeout(400);
          const next = (await pin.boundingBox())!;
          const still = Math.abs(next.x - box.x) < 0.5 && Math.abs(next.y - box.y) < 0.5;
          box = next;
          return still;
        }, { timeout: 15_000 })
        .toBe(true);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 40, { steps: 8 });
      await page.mouse.up();
      await expect(picker).toHaveAttribute('data-location-status', 'confirmed');
      await expect(wizard.getByTestId('location-status')).toContainText('Location set: Higashiyama, Kyoto, Japan');
      expect(reverseCalls.length).toBeGreaterThan(before);
      const moved = reverseCalls[reverseCalls.length - 1];
      expect(Math.abs(moved.lon - 135.77523) + Math.abs(moved.lat - 35.00374)).toBeGreaterThan(0.0001);

      // Details, then the location confirmation before publishing.
      await wizard.getByTestId('wizard-continue-btn').click();
      const title = `Kyoto Machiya ${Date.now().toString(36)}`;
      await wizard.getByPlaceholder('e.g. Sunlit Santos Loft with River Terrace').fill(title);
      await wizard.locator('#wizard-desc').fill('A quiet townhouse near Gion.');
      await wizard.getByTestId('wizard-continue-btn').click();
      const confirm = wizard.getByTestId('location-confirmation');
      await expect(confirm).toBeVisible();
      await expect(confirm.getByTestId('confirm-location-label')).toHaveText('Higashiyama, Kyoto, Japan');
      await expect(confirm.getByTestId('confirm-location-country')).toHaveText('Japan');
      const publish = wizard.getByTestId('wizard-save-btn');
      await expect(publish).toBeDisabled();
      await confirm.getByTestId('location-ack').check();
      await expect(publish).toBeEnabled();
      await publish.click();
      await expect(wizard).toBeHidden({ timeout: 15_000 });

      // The listing carries the resolved label, and its page shows only the approximate area.
      const card = page.locator('article', { hasText: title }).first();
      await expect(card).toContainText('Higashiyama, Kyoto, Japan');
      await card.getByRole('button', { name: /^Preview as guest$/ }).click();
      const where = page.getByTestId('where-youll-be');
      await expect(where).toBeVisible();
      await expect(where.getByTestId('where-neighbourhood')).toHaveText('Higashiyama');
      await expect(where.getByTestId('where-city')).toHaveText('Kyoto');
      await expect(where.getByTestId('where-country')).toHaveText('Japan');
      await expect(where.getByTestId('where-youll-be-map')).toHaveAttribute('data-map-mode', 'approximate');
      await expect(where.getByTestId('approximate-location-note')).toContainText('not its address');
      // No coordinates anywhere on the page.
      const text = await page.locator('body').innerText();
      expect(text).not.toMatch(/\b35\.0\d{2,}/);
      expect(text).not.toMatch(/\b135\.7\d{2,}/);
      // The approximate-area map has zoom and fullscreen controls.
      await expect(where.locator('.maplibregl-ctrl-zoom-in')).toBeVisible();
      await expect(where.locator('.maplibregl-ctrl-fullscreen')).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('unresolved location data blocks the wizard: geocoder failure, open sea, nothing guessed', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    const mode = { reverse: 'fail' as ReverseMode };
    await stubGeocoder(context, mode);
    const page = await openApp(context);
    try {
      const wizard = await openNewListingWizard(page);
      const picker = wizard.getByTestId('host-location-picker');
      const map = wizard.getByTestId('host-location-map');
      await expect(map).toBeVisible();
      await page.waitForTimeout(1500);
      await map.click({ position: { x: 300, y: 130 } });
      await expect(picker).toHaveAttribute('data-location-status', 'failed');
      await expect(wizard.getByTestId('location-status')).toContainText('could not be looked up');
      await wizard.getByTestId('wizard-continue-btn').click();
      await expect(wizard.getByTestId('location-step-error')).toBeVisible();
      await expect(wizard.getByText('Step 1 of 3')).toBeVisible();

      // Open sea: no named place, still not publishable; the label is never coordinates.
      mode.reverse = 'sea';
      await wizard.getByRole('button', { name: 'Try again' }).click();
      await expect(wizard.getByTestId('location-status')).toContainText('no named town');
      await expect(wizard.getByLabel('Listing address search')).not.toHaveValue(/\d+\.\d+/);
      await wizard.getByRole('button', { name: '3. Photos' }).click();
      await expect(wizard.getByText('Step 1 of 3')).toBeVisible();

      // Search unavailable: an error, never a list of popular places.
      await wizard.getByLabel('Listing address search').fill('Nowhere special');
      await wizard.getByRole('button', { name: 'Search', exact: true }).click();
      await expect(wizard.getByRole('alert').first()).toContainText('No places found');
      await expect(wizard.getByTestId('location-search-results')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('the optional current-location button places the pin and names it', async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 1360, height: 900 },
      geolocation: { latitude: 48.85837, longitude: 2.35491 },
      permissions: ['geolocation'],
    });
    await stubGeocoder(context, { reverse: 'ok' });
    const page = await openApp(context);
    try {
      const wizard = await openNewListingWizard(page);
      await wizard.getByRole('button', { name: 'Use my current location' }).click();
      await expect(wizard.getByTestId('host-location-picker')).toHaveAttribute('data-location-status', 'confirmed');
      await expect(wizard.getByTestId('location-status')).toContainText('Location set: Le Marais, Paris, France');
    } finally {
      await context.close();
    }
  });

  test("a published listing's location is fixed: the edit wizard shows it and offers a replacement listing", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    await stubGeocoder(context, { reverse: 'ok' });
    const page = await openApp(context);
    try {
      await navigateView(page, 'Hosting');
      const card = page.locator('article', { hasText: 'Sunlit Alfama Limestone Loft' }).first();
      await card.getByRole('button', { name: /Edit property/ }).click();
      const wizard = page.getByTestId('host-listing-wizard');
      await expect(wizard.getByTestId('location-fixed-notice')).toContainText('cannot change after it is published');
      await expect(wizard.getByLabel('Listing address search')).toHaveCount(0);
      await wizard.getByRole('button', { name: /Move to a new location/ }).click();
      await expect(wizard.getByRole('heading', { name: 'Move your listing' })).toBeVisible();
      await expect(wizard.getByTestId('replacement-notice')).toContainText('Sunlit Alfama Limestone Loft');
      await expect(wizard.getByTestId('host-location-picker')).toHaveAttribute('data-location-status', 'empty');
    } finally {
      await context.close();
    }
  });
});

test.describe('Host offers', () => {
  test('edit, pause and remove offers and set a date price; the preview prices it; it survives a restart', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    await stubGeocoder(context, { reverse: 'ok' });
    const page = await openApp(context);
    try {
      await navigateView(page, 'Hosting');
      const card = page.locator('article', { hasText: 'Sunlit Alfama Limestone Loft' }).first();
      await card.getByRole('button', { name: /Manage pricing & offers/ }).click();
      const mgr = page.getByTestId('pricing-offers-manager');
      await expect(mgr).toBeVisible();
      await expect(mgr.getByTestId('save-pricing-offers')).toBeDisabled();

      // Edit the weekly discount.
      await mgr.getByRole('button', { name: 'Edit Weekly discount' }).click();
      await mgr.getByLabel('Weekly discount (%)').fill('12');
      await mgr.getByRole('button', { name: 'Apply' }).click();
      await expect(mgr.getByTestId('offer-weekly')).toContainText('12% off');

      // Pause the special offer, remove the monthly discount.
      await mgr.getByRole('button', { name: 'Pause Special offer' }).click();
      await expect(mgr.getByTestId('offer-special')).toHaveAttribute('data-offer-status', 'paused');
      await mgr.getByRole('button', { name: 'Remove Monthly discount' }).click();
      await expect(mgr.getByTestId('offer-monthly')).toHaveAttribute('data-offer-status', 'none');

      // A custom date price.
      const date = new Date(Date.now() + 45 * 86_400_000).toISOString().slice(0, 10);
      await mgr.getByLabel('Custom price date').fill(date);
      await mgr.getByLabel('Custom date price').fill('199');
      await mgr.getByRole('button', { name: 'Set price' }).click();
      await expect(mgr.getByTestId('custom-date-list')).toContainText(date);

      // Preview that date for one night: the date price, the stay price and the host's payout agree.
      await mgr.getByLabel('Preview check-in').fill(date);
      await mgr.getByLabel('Preview nights').fill('1');
      const preview = mgr.getByTestId('pricing-preview');
      await expect(preview).toContainText('1 night at date prices');
      await expect(preview).toContainText('199.00 GBP');
      const stayPrice = (await preview.getByTestId('preview-stay-price').innerText()).split('\n').pop()!.trim();
      await expect(mgr.getByTestId('preview-host-entitlement')).toContainText(stayPrice);
      await expect(mgr.getByTestId('booking-terms-note')).toContainText('Existing bookings keep their price');

      await mgr.getByTestId('save-pricing-offers').click();
      await expect(mgr).toBeHidden({ timeout: 15_000 });

      // Restart the app: everything saved is still there.
      await page.reload();
      await expect(page.getByRole('banner')).toBeVisible({ timeout: 20_000 });
      await navigateView(page, 'Hosting');
      const card2 = page.locator('article', { hasText: 'Sunlit Alfama Limestone Loft' }).first();
      await expect(card2).toContainText('1 paused');
      await card2.getByRole('button', { name: /Manage pricing & offers/ }).click();
      const mgr2 = page.getByTestId('pricing-offers-manager');
      await expect(mgr2.getByTestId('offer-weekly')).toContainText('12% off');
      await expect(mgr2.getByTestId('offer-weekly')).toHaveAttribute('data-offer-status', 'active');
      await expect(mgr2.getByTestId('offer-special')).toHaveAttribute('data-offer-status', 'paused');
      await expect(mgr2.getByTestId('offer-monthly')).toHaveAttribute('data-offer-status', 'none');
      await expect(mgr2.getByTestId('custom-date-list')).toContainText(date);

      // Resume the paused offer and save: guests see it again.
      await mgr2.getByRole('button', { name: 'Resume Special offer' }).click();
      await mgr2.getByTestId('save-pricing-offers').click();
      await expect(mgr2).toBeHidden({ timeout: 15_000 });
      await page.locator('article', { hasText: 'Sunlit Alfama Limestone Loft' }).first().getByRole('button', { name: /^Preview as guest$/ }).click();
      await expect(page.getByText('12% off 7+ nights')).toBeVisible();
      await expect(page.getByText('off 28+ nights')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});

test.describe('Payment clarity and layouts', () => {
  for (const viewport of [
    { name: 'desktop', width: 1360, height: 900 },
    { name: 'mobile', width: 390, height: 844 },
  ]) {
    test(`${viewport.name}: the listing page states the settlement unit, adds no illustrative fee, and fits the screen`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
      await stubGeocoder(context, { reverse: 'ok' });
      const page = await openApp(context);
      try {
        const card = page.locator('[data-listing-card="uhCkkLisbonAlfamaLoft000000000000000000000001"]').first();
        await expect(card).toBeVisible({ timeout: 15_000 });
        await card.getByRole('button', { name: /View Sunlit Alfama Limestone Loft/ }).click();
        await expect(page.getByRole('heading', { name: 'Sunlit Alfama Limestone Loft' })).toBeVisible();

        const calendar = page.getByTestId('property-availability-calendar');
        await page.getByRole('button', { name: 'Next availability month' }).click();
        const days = calendar.locator('button:not([disabled])');
        await days.nth(6).click();
        await days.nth(9).click();

        const breakdown = page.getByTestId('full-price-breakdown');
        await expect(breakdown).toBeVisible();
        // The estimate is nights − discount + cleaning, exactly; no fee is added to it.
        const num = (t: string | null) => Number((t ?? '').replace(/[^0-9.\-−]/g, '').replace('−', '-'));
        const parts = await breakdown.evaluate((el) =>
          Array.from(el.querySelectorAll(':scope > div.flex:not([data-testid])')).map((row) => row.lastElementChild?.textContent ?? ''),
        );
        const stayPrice = num(await breakdown.getByTestId('estimate-stay-price').locator('span').last().textContent());
        const sum = parts.map(num).reduce((a, b) => a + b, 0);
        expect(parts.length).toBeGreaterThanOrEqual(2);
        expect(Math.abs(sum - stayPrice)).toBeLessThan(0.005);
        // The cleaning fee is the only fee line in the estimate (escrow's own fee is explained, not added).
        const labels = await breakdown.evaluate((el) =>
          Array.from(el.querySelectorAll(':scope > div.flex')).map((row) => row.firstElementChild?.textContent ?? ''),
        );
        expect(labels.filter((l) => /fee/i.test(l))).toEqual(['Cleaning fee']);

        const notice = page.getByTestId('settlement-notice');
        await expect(notice).toContainText('HHT-GBP test credits');
        await expect(notice).toContainText('no monetary value');
        await expect(notice).toContainText('No card, bank or HoloFuel payment is taken');
        const body = await page.locator('body').innerText();
        expect(body).not.toMatch(/(?<!\d)2% |P2P fee|network fee|You save|platform fee|HoloFuel accepted|Request Booking with HoloFuel/);
        await expect(page.getByRole('button', { name: /^Request Booking$/ })).toBeVisible();

        // The approximate area map, its parts, and no overflow.
        const where = page.getByTestId('where-youll-be');
        await where.scrollIntoViewIfNeeded();
        await expect(where.getByTestId('where-youll-be-map')).toBeVisible();
        await expect(where.getByTestId('where-city')).toHaveText('Lisbon');
        await expect(where.getByTestId('where-neighbourhood')).toHaveText('Alfama');
        expect(await noHorizontalOverflow(page)).toBe(true);

        // The offers manager fits too.
        await openHosting(page);
        await page.locator('article', { hasText: 'Sunlit Alfama Limestone Loft' }).first().getByRole('button', { name: /Manage pricing & offers/ }).click();
        await expect(page.getByTestId('pricing-offers-manager')).toBeVisible();
        expect(await noHorizontalOverflow(page)).toBe(true);
      } finally {
        await context.close();
      }
    });
  }

  test('in HoloFuel view, HoloFuel amounts are labelled demo estimates and payment stays in HHT', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    await stubGeocoder(context, { reverse: 'ok' });
    const page = await openApp(context);
    try {
      await page.getByRole('banner').getByRole('button', { name: 'Display currency' }).click();
      await page.getByRole('option', { name: /HoloFuel · demo estimate/ }).click();
      await navigateView(page, 'Hosting');
      await page.locator('article', { hasText: 'Sunlit Alfama Limestone Loft' }).first().getByRole('button', { name: /^Preview as guest$/ }).click();
      const note = page.getByTestId('hf-estimate-note');
      await expect(note).toBeVisible();
      await expect(note).toContainText(/demo estimates|no HoloFuel estimate/);
      await expect(page.getByTestId('settlement-notice')).toContainText('HHT-GBP test credits');
    } finally {
      await context.close();
    }
  });
});
