import { expect, test } from '@playwright/test';
import { dismissWelcomeGuide, navigateView } from '../helpers/holohomes.ts';

for (const width of [1360, 390]) {
  for (const host of [true, false]) {
    test(`reservations ${host ? 'host' : 'guest'} at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/?arrivalScenario=' + (host ? 'host-sharing-states' : 'guest-all-states'));
      await dismissWelcomeGuide(page);
      if (width > 600) await navigateView(page, host ? 'Hosting' : 'Trips');
      else
        await page
          .getByRole('button', { name: host ? /^Host/i : /^Trips/i })
          .first()
          .click();
      if (host) await page.getByRole('tab', { name: /Requests/ }).click();
      await expect(page.locator(host ? '[data-testid^="host-sharing-status"]' : 'article').first()).toBeVisible();
      await page.screenshot({
        path: `../docs/marketplace/${process.env.SHOT || 'after'}-${host ? 'host' : 'guest'}-${width}.png`,
      });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (!host) {
        const requests = page.getByRole('tab', { name: /^Requests/ });
        await requests.focus();
        await requests.press('ArrowRight');
        const active = page.getByRole('tab', { name: /^Active/ });
        await expect(active).toBeFocused();
        await expect(active).toHaveAttribute('aria-selected', 'true');
      }
    });
  }
}

test('saved notes, comparison galleries and review controls', async ({ page }) => {
  const secret = 'Synthetic private note 102';
  const leaks: string[] = [];
  page.on('request', (request) => {
    if ((request.postData() ?? '').includes(secret) || decodeURIComponent(request.url()).includes(secret))
      leaks.push(request.method());
  });
  async function openSaved() {
    await page.goto('/');
    await dismissWelcomeGuide(page);
    await page
      .getByRole('banner')
      .getByRole('button', { name: /^Saved/ })
      .click();
    await page.getByRole('heading', { name: 'Lisbon Getaway' }).click();
  }
  await openSaved();
  await page.getByText('Add note', { exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Private note' }).fill(secret);
  await page.getByText('Save note', { exact: true }).click();
  await openSaved();
  await expect(page.getByText(secret)).toBeVisible();
  for (const name of ['Sunlit Alfama', 'Príncipe Real']) {
    await page.getByRole('button', { name: new RegExp('^Compare ' + name) }).click();
  }
  await page.getByRole('button', { name: /Compare stays \(/ }).click();
  const dialog = page.getByRole('dialog', { name: /Compare Stays/ });
  await expect(dialog.getByText(secret)).toBeVisible();
  const galleries = dialog.getByRole('group');
  await galleries.first().getByRole('button', { name: 'Next photo' }).click();
  await expect(galleries.first()).toContainText('2 / 5');
  await expect(galleries.last()).toContainText('1 / 5');
  await page.keyboard.press('ArrowRight');
  await expect(galleries.first()).toContainText('3 / 5');
  await galleries
    .first()
    .getByRole('button', { name: /View fullscreen/ })
    .click();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Escape');
  await expect(galleries.first()).toContainText('2 / 5');
  await page.setViewportSize({ width: 390, height: 844 });
  await galleries.last().scrollIntoViewIfNeeded();
  await galleries.last().dispatchEvent('touchstart', { touches: [{ identifier: 0, clientX: 200, clientY: 10 }] });
  await galleries
    .last()
    .dispatchEvent('touchend', { changedTouches: [{ identifier: 0, clientX: 100, clientY: 10 }] });
  await expect(galleries.last()).toContainText('2 / 5');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.getByRole('button', { name: /Compare stays \(/ }).click();
  await expect(galleries.last()).toContainText('2 / 5');
  await page.keyboard.press('Escape');
  await page.getByText('Edit note', { exact: true }).click();
  await page.getByText('Delete note', { exact: true }).click();
  await expect(page.getByText(secret)).toHaveCount(0);
  await page.getByRole('heading', { name: /Sunlit Alfama/ }).click();
  const reviews = page.getByRole('region', { name: 'Guest reviews' });
  await reviews.getByRole('searchbox').fill('TERRACOTTA');
  await expect(reviews.locator('article')).toHaveCount(1);
  await reviews.getByRole('button', { name: /^1 stars/ }).click();
  await expect(reviews).toContainText('No matching reviews');
  await reviews.getByText('Clear review filters').click();
  await reviews.getByRole('combobox').selectOption('Oldest');
  await expect(reviews.locator('article').first()).toContainText('direct P2P');
  expect(leaks).toEqual([]);
});

test('unseen cancellation counts once, above requests, and dismisses persistently', async ({ page }) => {
  await page.addInitScript(() => {
    const key = 'holohomes.notifications.v1.uhCAk7mR9xQ2vP4nL8wT1cY6bK3fD5sJ0hN2gE4uZ8aV1xM';
    if (!localStorage.getItem(key))
      localStorage.setItem(
        key,
        JSON.stringify({
          hostBookingStatuses: { uhCkkHostSharingCancelled00000000000000004: 'Confirmed' },
        }),
      );
  });
  for (const first of [true, false]) {
    await page.goto('/?arrivalScenario=host-sharing-states');
    await dismissWelcomeGuide(page);
    await navigateView(page, 'Hosting');
    const tab = page.getByRole('tab', { name: /Requests/ });
    await tab.click();
    const banner = page.getByRole('banner').getByRole('button', { name: /Hosting/ });
    if (first) {
      await expect(tab).toContainText('3');
      await expect(banner).toContainText('3');
      const cancellation = page.getByRole('status').filter({ hasText: 'New cancellation' });
      await expect(cancellation).toBeVisible();
      expect((await cancellation.boundingBox())!.y).toBeLessThan(
        (await page.getByRole('heading', { name: 'Needs attention' }).boundingBox())!.y,
      );
      await expect(page.locator('article [data-testid^="host-sharing-status"]')).toHaveCount(0);
      await cancellation.getByText('Dismiss').click();
    }
    await expect(tab).toContainText('2');
    await expect(banner).toContainText('2');
    await expect(page.getByText('New cancellation', { exact: true })).toHaveCount(0);
  }
});

test('a different identity cannot see saved notes or open drafts', async ({ page }) => {
  await page.goto('/');
  await dismissWelcomeGuide(page);
  const open = async () => page.getByRole('heading', { name: 'Lisbon Getaway' }).click();
  await page
    .getByRole('banner')
    .getByRole('button', { name: /^Saved/ })
    .click();
  await open();
  await page.getByText('Add note').first().click();
  await page.getByLabel('Private note').fill('Only agent A');
  await page.getByText('Save note').click();
  await page.getByText('Edit note').click();
  await page.getByLabel('Private note').fill('Private draft A');
  await page.evaluate(() => (window as any).__HOLOHOMES_MOCK_TEST__.switchAgent('unrelated-synthetic-agent'));
  await dismissWelcomeGuide(page);
  await expect(page.getByLabel('Private note')).toHaveCount(0);
  await open();
  await expect(page.getByText('Only agent A')).toHaveCount(0);
  const publicState = await page.evaluate(() => localStorage.getItem('holohomes:dht-mock:v3'));
  expect(publicState).not.toContain('Only agent A');
});

test('request receipt opens the matching card and eligible reviews are reachable', async ({ page }) => {
  await page.goto('/');
  await dismissWelcomeGuide(page);
  await page
    .getByRole('button', { name: /View Príncipe Real Botanical Terrace/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'Next availability month' }).click();
  await page.getByRole('button', { name: 'Next availability month' }).click();
  const days = page.getByTestId('property-availability-calendar').locator('button:not([disabled])');
  await days.nth(4).click();
  await days.nth(7).click();
  await page.getByTestId('request-booking-submit-btn').click();
  await expect(page.getByText('Book again', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'View in My Trips' }).click();
  await expect(page.getByRole('tab', { name: /^Requests/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('article:focus')).toContainText('Príncipe Real Botanical Terrace');
  await page.getByRole('tab', { name: /^Past/ }).click();
  await page.getByRole('button', { name: 'Leave a review' }).first().click();
  await expect(page.getByRole('dialog', { name: /Review your stay/ })).toBeVisible();
});
