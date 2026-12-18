/**
 * Live browser E2E verification of Private Property Locations & Encrypted Guest Arrival UI
 * against real Holochain conductors (experimental DNA) + Unyt escrow.
 */
import { expect, test } from '@playwright/test';
import {
  acceptBookingWithEscrow,
  discoverListing,
  navigateView,
  openGuestSession,
  openHostSession,
  reviewBreakdownAndAuthorisePayment,
  selectAvailableDatesAndRequestBooking,
  selectTripsTab,
  submitBookingRequest,
  waitForEscrowPanelText,
} from '../helpers/holohomes.ts';

test.describe('Live Private Arrival UI on Experimental DNA', () => {
  test.skip(process.env.HOLOHOMES_E2E_EXECUTOR === 'manual', 'needs automatic devnet executor (scripts/e2e.sh live)');

  test('host configures private address & codes, escrow locks, guest decrypts Arrival Guide & acknowledges correction', async ({
    browser,
  }) => {
    const guestSession = await openGuestSession(browser);
    const hostSession = await openHostSession(browser);
    const gPage = guestSession.page;
    const hPage = hostSession.page;

    try {
      // 1. Host configures private address & access codes on Example HoloHomes Cottage
      await navigateView(hPage, 'Hosting');
      await expect(hPage.getByText('Example HoloHomes Cottage').first()).toBeVisible({ timeout: 25_000 });
      await hPage
        .locator('article', { hasText: 'Example HoloHomes Cottage' })
        .first()
        .getByRole('button', { name: /Private address & check-in/ })
        .click();

      const hostModal = hPage.getByTestId('private-property-details-modal');
      await expect(hostModal).toBeVisible();
      // Live mode must never show the mock preview badge
      await expect(hostModal).not.toContainText('Mock preview data');

      await hostModal.getByLabel('Street address').fill('Fictional Example Lane');
      await hostModal.getByLabel('Property number').fill('12');
      await hostModal.getByLabel('Town').fill('London');
      await hostModal.getByLabel('Postcode').fill('NW5 2XX');
      await hostModal.getByLabel('Country').fill('United Kingdom');
      await hostModal.getByLabel('Parking instructions').fill('Fictional visitor bay 2');
      await hostModal.getByLabel('Check-in instructions').fill('Check-in 15:00, ring bell 12');
      await hostModal.getByTestId('save-private-details-btn').click();
      await expect(hostModal.getByTestId('private-details-save-notice')).toBeVisible({ timeout: 20_000 });

      await hostModal.getByLabel('Key collection').fill('Brass key safe by gate');
      await hostModal.locator('#host-door-code').fill('LIVE-4711');
      // Release 720h before check-in so test booking ~10 days ahead receives code on confirmation
      await hostModal.getByLabel(/Hours before check-in/).fill('720');
      await hostModal.getByTestId('save-access-details-btn').click();
      await expect(hostModal.getByTestId('private-details-save-notice')).toContainText('Access codes', {
        timeout: 20_000,
      }).catch(async () => {
        await expect(hostModal.getByTestId('private-details-save-notice')).toBeVisible();
      });
      await hostModal.getByRole('button', { name: 'Close private property details' }).click();

      // 2. Guest inspects public listing — private street & postcode must NOT appear
      await discoverListing(gPage, 'Example HoloHomes Cottage', 'London');
      const publicBody = await gPage.locator('body').innerText();
      expect(publicBody).not.toContain('Fictional Example Lane');
      expect(publicBody).not.toContain('NW5 2XX');
      expect(publicBody).not.toContain('LIVE-4711');

      await selectAvailableDatesAndRequestBooking(gPage, 3, 2, 'Live private arrival verification');
      await submitBookingRequest(gPage);

      // 3. Host accepts with escrow -> status shows Waiting for payment
      await navigateView(hPage, 'Hosting');
      await hPage.getByRole('tab', { name: /Requests/i }).click();
      await expect(hPage.locator('article', { hasText: 'Example HoloHomes Cottage' }).first()).toBeVisible({
        timeout: 30_000,
      });
      await acceptBookingWithEscrow(hPage, 'Example HoloHomes Cottage');

      // Guest checks Arrival Guide BEFORE paying: must say Waiting for payment & conceal details
      await navigateView(gPage, 'Trips');
      await selectTripsTab(gPage, 'Upcoming');
      const guestCard = gPage.locator('article', { hasText: 'Example HoloHomes Cottage' }).first();
      await expect(guestCard).toBeVisible({ timeout: 30_000 });
      await guestCard.getByRole('button', { name: 'Arrival Guide' }).click();
      const gGuide = gPage.getByTestId('guest-arrival-guide');
      await expect(gGuide).toBeVisible();
      await expect(gGuide.getByTestId('mock-arrival-badge')).toHaveCount(0);
      await expect(gGuide.getByTestId('guest-address-status-badge')).toHaveText('Waiting for payment');
      await expect(gGuide).not.toContainText('Fictional Example Lane');
      await expect(gGuide).not.toContainText('LIVE-4711');
      await gGuide.getByRole('button', { name: 'Done' }).click();

      // 4. Guest pays into escrow and waits for lock
      await reviewBreakdownAndAuthorisePayment(gPage);
      await waitForEscrowPanelText(gPage, 'guest', /locked|Confirmed/i, 90_000);

      // Guest opens Arrival Guide and asks host conductor to deliver sealed info
      await gPage
        .locator('article', { hasText: 'Example HoloHomes Cottage' })
        .first()
        .getByRole('button', { name: 'Arrival Guide' })
        .click();
      await expect(gGuide).toBeVisible();

      // If still Pending until delivery pass, click Ask host / Refresh
      const askBtn = gGuide.getByTestId('ask-host-arrival-btn');
      if (await askBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
        await askBtn.click();
      } else {
        await gGuide.getByTestId('refresh-arrival-btn').click();
      }

      await expect(gGuide.getByTestId('arrival-exact-address')).toContainText('12 Fictional Example Lane', {
        timeout: 45_000,
      });
      await expect(gGuide.getByTestId('concealed-access-code')).toBeVisible();
      await gGuide.getByTestId('reveal-access-code-btn').click();
      await expect(gGuide.getByTestId('revealed-access-code')).toContainText('LIVE-4711');

      // 5. Host makes a material correction -> Guest acknowledges
      await navigateView(hPage, 'Hosting');
      await hPage
        .locator('article', { hasText: 'Example HoloHomes Cottage' })
        .first()
        .getByRole('button', { name: /Private address & check-in/ })
        .click();
      await expect(hostModal).toBeVisible();
      await hostModal.getByLabel('Property number').fill('14B');
      await hostModal.getByTestId('save-private-details-btn').click();
      await expect(hostModal.getByTestId('private-details-save-notice')).toBeVisible({ timeout: 20_000 });
      await hostModal.getByRole('button', { name: 'Close private property details' }).click();

      await gGuide.getByTestId('refresh-arrival-btn').click();
      await expect(gGuide.getByTestId('arrival-correction-banner')).toBeVisible({ timeout: 45_000 });
      await gGuide.getByTestId('acknowledge-correction-btn').click();
      await expect(gGuide.getByTestId('arrival-correction-acknowledged')).toBeVisible({ timeout: 20_000 });
    } finally {
      await guestSession.context.close();
      await hostSession.context.close();
    }
  });
});
