/**
 * Live browser E2E verification of host property visibility (Hide / Restore)
 * on independent Holochain conductors with separate host and guest sessions.
 */
import { expect, test } from '@playwright/test';
import {
  navigateView,
  openGuestSession,
  openHostSession,
} from '../helpers/holohomes.ts';

test.describe('Live Host Property Visibility on Holochain Conductors', () => {
  test('host hides property with confirmation modal, guest search excludes it, and host restores visibility', async ({
    browser,
  }) => {
    const guestSession = await openGuestSession(browser);
    const hostSession = await openHostSession(browser);
    const gPage = guestSession.page;
    const hPage = hostSession.page;

    const searchLondonAsGuest = async () => {
      await navigateView(gPage, 'Explore');
      const clearBtn = gPage.getByRole('button', { name: 'Clear destination' });
      if (await clearBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        await clearBtn.click();
      } else {
        await gPage.locator('#search-destination').click();
      }
      await gPage.getByRole('button', { name: 'London', exact: true }).first().click();
      const expandBtn = gPage.getByRole('button', { name: /Expand to regional \(500 km\)/i });
      if (await expandBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
        await expandBtn.click();
      }
    };

    try {
      // 1. Guest initially sees Example HoloHomes Cottage in Explore
      await searchLondonAsGuest();
      await expect(
        gPage.getByRole('heading', { name: 'Example HoloHomes Cottage' }).first(),
      ).toBeVisible({ timeout: 30_000 });

      // 2. Host opens Hosting -> hides Example HoloHomes Cottage via toggle + confirmation modal
      await navigateView(hPage, 'Hosting');
      const hostCard = hPage.locator('article', { hasText: 'Example HoloHomes Cottage' }).first();
      await expect(hostCard).toBeVisible({ timeout: 25_000 });
      await expect(hostCard).toHaveAttribute('data-listing-status', 'Active');

      await hostCard.locator('[role="switch"]').click();
      const modal = hPage.getByTestId('hide-property-modal');
      await expect(modal).toBeVisible();
      await expect(modal).toContainText('Hide your property?');
      await modal.getByTestId('confirm-hide-property').click();
      await expect(modal).toBeHidden({ timeout: 20_000 });
      await expect(hostCard).toHaveAttribute('data-listing-status', 'Archived', { timeout: 20_000 });

      // 3. Guest searches London again — hidden property disappears after DHT propagation
      await expect
        .poll(
          async () => {
            await searchLondonAsGuest();
            await gPage.waitForTimeout(1000);
            return await gPage
              .getByRole('heading', { name: 'Example HoloHomes Cottage' })
              .count();
          },
          { timeout: 60_000, intervals: [2000, 3000, 5000] },
        )
        .toBe(0);

      // 4. Host restores visibility with a single click ("Show property again")
      await hostCard.getByRole('button', { name: 'Show property again' }).click();
      await expect(hostCard).toHaveAttribute('data-listing-status', 'Active', { timeout: 20_000 });

      // 5. Guest discovers the property again after DHT propagation
      await expect
        .poll(
          async () => {
            await searchLondonAsGuest();
            await gPage.waitForTimeout(1000);
            return await gPage
              .getByRole('heading', { name: 'Example HoloHomes Cottage' })
              .count();
          },
          { timeout: 60_000, intervals: [2000, 3000, 5000] },
        )
        .toBeGreaterThan(0);
    } finally {
      await guestSession.context.close();
      await hostSession.context.close();
    }
  });
});
