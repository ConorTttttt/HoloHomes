/**
 * A host changes prices through "Manage pricing & offers" after accepting a booking with escrow.
 * The new prices reach the network, while the accepted booking keeps its signed terms: the guest
 * is shown, and pays, exactly the amount accepted (docs/PROPERTY_LOCATION_AND_OFFERS.md).
 */
import { expect, test } from '@playwright/test';
import { priceStay } from '../../unyt/lib/pricing.ts';
import { subAmounts } from '../../unyt/lib/amounts.ts';
import {
  acceptBookingWithEscrow,
  confirmEscrowAction,
  createLiveListingDirect,
  discoverListing,
  escrowServiceParams,
  navigateView,
  openGuestSession,
  openHostSession,
  queryConductorBalances,
  selectAvailableDatesAndRequestBooking,
  selectTripsTab,
  submitBookingRequest,
  waitForEscrowPanelText,
} from '../helpers/holohomes.ts';

const manualExecutor = process.env.HOLOHOMES_E2E_EXECUTOR === 'manual';

test.describe('Live: host offers and accepted booking terms', () => {
  test.skip(manualExecutor, 'needs the automatic devnet executor (scripts/e2e.sh live)');

  test('prices saved in the offers manager reach the network; the accepted booking keeps, and is paid at, its signed price', async ({
    browser,
  }) => {
    const title = `E2E Offers Terms Loft ${Date.now().toString(36)}`;
    const OLD = { nightly_price: 60, cleaning_fee: 10 };
    await createLiveListingDirect({ title, nightly: OLD.nightly_price, currency: 'GBP', rules: { cleaning_fee: OLD.cleaning_fee } });
    const svc = await escrowServiceParams('HHT-GBP');

    const guest = await openGuestSession(browser);
    const host = await openHostSession(browser);
    const gPage = guest.page;
    const hPage = host.page;
    try {
      const chainBefore = await queryConductorBalances('0');

      // 1. The guest requests 3 nights; the host accepts with escrow at the listed price.
      await discoverListing(gPage, title, 'London');
      const { checkInIso, checkOutIso } = await selectAvailableDatesAndRequestBooking(gPage, 3, 6, 'Offers terms journey');
      const signed = priceStay(OLD, {
        checkInUs: Date.parse(`${checkInIso}T00:00:00Z`) * 1000,
        checkOutUs: Date.parse(`${checkOutIso}T00:00:00Z`) * 1000,
        depositNights: svc.depositNights,
        serviceFee: svc.serviceFee,
        lateCancelHostBps: 5000,
      });
      await submitBookingRequest(gPage);
      await acceptBookingWithEscrow(hPage, title);

      await navigateView(gPage, 'Trips');
      await selectTripsTab(gPage, 'Upcoming');
      const panel = gPage.locator('article', { hasText: title }).getByTestId('escrow-panel-guest');
      const breakdown = panel.getByTestId('escrow-payment-breakdown');
      await expect(breakdown).toBeVisible({ timeout: 45_000 });
      const reqHash = (await panel.getAttribute('data-request-hash'))!;
      await expect(breakdown.getByTestId('breakdown-total')).toHaveText(`${signed.total} HHT-GBP`);
      await expect(breakdown.getByTestId('breakdown-settlement-unit')).toContainText('HHT-GBP');

      // 2. The host raises the price and adds offers in the manager, previews and saves.
      await navigateView(hPage, 'Hosting');
      await hPage.getByRole('tab', { name: /Listings/ }).click();
      const card = hPage.locator('article', { hasText: title }).first();
      await card.getByRole('button', { name: /Manage pricing & offers/ }).click();
      const mgr = hPage.getByTestId('pricing-offers-manager');
      await expect(mgr).toBeVisible();
      await expect(mgr.getByTestId('booking-terms-note')).toContainText('Accepted bookings keep the amounts in their signed terms');
      await mgr.getByLabel('Nightly rate (£)').fill('95');
      await mgr.getByLabel('Cleaning fee (£)').fill('40');
      await mgr.getByRole('button', { name: 'Add Weekly discount' }).click();
      await mgr.getByLabel('Weekly discount (%)').fill('10');
      await mgr.getByRole('button', { name: 'Apply' }).click();
      await mgr.getByLabel('Preview nights').fill('3');
      const NEW = { nightly_price: 95, cleaning_fee: 40, discounts: { weekly_percent: 10 } };
      const previewCheckIn = await mgr.getByLabel('Preview check-in').inputValue();
      const preview = priceStay(NEW, {
        checkInUs: Date.parse(`${previewCheckIn}T00:00:00Z`) * 1000,
        checkOutUs: (Date.parse(`${previewCheckIn}T00:00:00Z`) + 3 * 86_400_000) * 1000,
        depositNights: svc.depositNights,
        serviceFee: svc.serviceFee,
        lateCancelHostBps: 5000,
      });
      // The preview is the canonical calculation, to the micro-unit.
      await expect(mgr.getByTestId('preview-guest-total')).toContainText(Number(preview.total).toFixed(2));
      await expect(mgr.getByTestId('preview-host-entitlement')).toContainText(Number(preview.host_accommodation).toFixed(2));
      await mgr.getByTestId('save-pricing-offers').click();
      await expect(mgr).toBeHidden({ timeout: 30_000 });
      await expect(card).toContainText('£95/nt', { timeout: 30_000 });

      // 3. The guest's accepted booking is unchanged: same total, no price-change notice; it pays that amount.
      await gPage.reload();
      await expect(gPage.getByRole('banner')).toBeVisible({ timeout: 30_000 });
      await navigateView(gPage, 'Trips');
      await selectTripsTab(gPage, 'Upcoming');
      await expect(breakdown).toBeVisible({ timeout: 45_000 });
      await expect(breakdown.getByTestId('breakdown-total')).toHaveText(`${signed.total} HHT-GBP`);
      await expect(panel.getByTestId('price-changed')).toHaveCount(0);
      await panel.getByRole('button', { name: `Pay ${signed.total} HHT-GBP` }).click();
      await confirmEscrowAction(panel, 'Pay');
      await waitForEscrowPanelText(gPage, 'guest', /Confirmed: your payment is locked/i, 60_000, reqHash);
      const chainLocked = await queryConductorBalances('0');
      expect(subAmounts(chainBefore.guest, chainLocked.guest)).toBe(signed.total);
    } finally {
      await guest.context.close().catch(() => {});
      await host.context.close().catch(() => {});
    }
  });
});
