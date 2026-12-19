import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  confirmEscrowAction,
  SCREENSHOTS_DIR,
  acceptBookingWithEscrow,
  collectPendingPaymentsInWallet,
  discoverListing,
  loadDevnetJson,
  navigateView,
  openExecutorSession,
  openGuestSession,
  openHostSession,
  queryConductorBalances,
  waitForSettlementReconciled,
  readWalletBalances,
  reviewBreakdownAndAuthorisePayment,
  selectAvailableDatesAndRequestBooking,
  selectTripsTab,
  submitBookingRequest,
  waitForBookingInTripsTab,
  waitForEscrowPanelText,
} from '../helpers/holohomes.ts';

mkdirSync(SCREENSHOTS_DIR, { recursive: true });

test.describe('Live Unyt Wallet & Full 19-Step Booking Journey', () => {
  test.skip(process.env.HOLOHOMES_E2E_EXECUTOR === 'manual', 'needs the automatic devnet executor (scripts/e2e.sh live)');

  test('executes full guest/host/executor booking lifecycle with live Unyt settlement and conservation', async ({
    browser,
  }) => {
    const devnet = loadDevnetJson();
    const guestSession = await openGuestSession(browser);
    const hostSession = await openHostSession(browser);
    const opsSession = await openExecutorSession(browser);

    const gPage = guestSession.page;
    const hPage = hostSession.page;
    const oPage = opsSession.page;

    try {
      // 1-2. Verify live initial Guest & Host Travel Wallets in separate browser contexts
      const guestInitial = await readWalletBalances(gPage);
      expect(guestInitial['HHT-GBP'].ledgerBalance).toBe('0 HHT-GBP');
      expect(guestInitial['HHT-GBP'].spendingPower).toBe('1,000 HHT-GBP');
      expect(guestInitial['HHT-EUR'].ledgerBalance).toBe('0 HHT-EUR');
      expect(guestInitial['HHT-USD'].ledgerBalance).toBe('0 HHT-USD');
      await gPage.screenshot({ path: path.join(SCREENSHOTS_DIR, '01-guest-wallet-initial.png') });

      const hostInitial = await readWalletBalances(hPage);
      expect(hostInitial['HHT-GBP'].ledgerBalance).toBe('0 HHT-GBP');
      expect(hostInitial['HHT-GBP'].spendingPower).toBe('1,000 HHT-GBP');
      await hPage.screenshot({ path: path.join(SCREENSHOTS_DIR, '02-host-wallet-initial.png') });

      // Verify executor session also connects independently
      await navigateView(oPage, 'Account');
      await expect(oPage.getByText('Technical identifiers')).toBeVisible();

      // Verify host has Example HoloHomes Cottage in Hosting -> My Listings
      await navigateView(hPage, 'Hosting');
      await expect(hPage.getByText('Example HoloHomes Cottage').first()).toBeVisible({ timeout: 20_000 });

      // 3-4. Guest discovers listing, selects 3 nights, inspects authoritative quote, requests booking
      await discoverListing(gPage, 'Example HoloHomes Cottage', 'London');
      await selectAvailableDatesAndRequestBooking(gPage, 3, 2, 'Live E2E 3-night stay');
      const quoteCard = gPage.getByTestId('listing-escrow-quote');
      await expect(quoteCard).toContainText('50 HHT-GBP × 3 nights');
      await expect(quoteCard).toContainText('150 HHT-GBP');
      await expect(quoteCard).toContainText('50 HHT-GBP');
      await expect(quoteCard).toContainText('5 HHT-GBP');
      await expect(quoteCard).toContainText('205 HHT-GBP');
      await expect(quoteCard).toContainText('Available spending capacity');
      await gPage.screenshot({ path: path.join(SCREENSHOTS_DIR, '03-listing-quote-breakdown.png') });

      await submitBookingRequest(gPage);

      // 5-6. Host receives request and accepts using HHT escrow
      await navigateView(hPage, 'Hosting');
      await hPage.getByRole('tab', { name: /Requests/i }).click();
      await expect(hPage.locator('article', { hasText: 'Example HoloHomes Cottage' }).first()).toBeVisible({
        timeout: 30_000,
      });
      await hPage.screenshot({ path: path.join(SCREENSHOTS_DIR, '04-host-accept-escrow.png') });

      await acceptBookingWithEscrow(hPage, 'Example HoloHomes Cottage');

      // 7-8. Guest reviews authoritative PaymentBreakdownCard and authorises payment
      await navigateView(gPage, 'Trips');
      await selectTripsTab(gPage, 'Upcoming');
      const guestPanel = gPage.getByTestId('escrow-panel-guest').first();
      await expect(guestPanel.getByTestId('escrow-payment-breakdown')).toBeVisible({ timeout: 30_000 });
      const reqHash = (await guestPanel.getAttribute('data-request-hash'))!;
      await expect(guestPanel.getByTestId('escrow-payment-breakdown')).toContainText('205 HHT-GBP');
      await expect(guestPanel.getByTestId('escrow-payment-breakdown')).toContainText('1,000 HHT-GBP');
      await gPage.screenshot({ path: path.join(SCREENSHOTS_DIR, '05-guest-payment-breakdown.png') });

      await reviewBreakdownAndAuthorisePayment(gPage, '205 HHT-GBP', reqHash);

      // 9. Executor locks the funds automatically
      await waitForEscrowPanelText(gPage, 'guest', /Confirmed: your payment is locked/i, 45_000, reqHash);
      await waitForEscrowPanelText(hPage, 'host', /Confirmed: 205 HHT-GBP is locked for this stay/i, 45_000, reqHash);

      // 10-12. Verify locked guest wallet & host confirmed reservation & escrow details
      const guestLocked = await readWalletBalances(gPage);
      expect(guestLocked['HHT-GBP'].ledgerBalance).toBe('-205 HHT-GBP');
      expect(guestLocked['HHT-GBP'].spendingPower).toBe('795 HHT-GBP');
      expect(guestLocked['HHT-GBP'].heldInEscrow).toBe('205 HHT-GBP');
      expect(guestLocked['HHT-EUR'].ledgerBalance).toBe('0 HHT-EUR');
      expect(guestLocked['HHT-USD'].ledgerBalance).toBe('0 HHT-USD');
      await gPage.screenshot({ path: path.join(SCREENSHOTS_DIR, '06-escrow-locked-guest-wallet.png') });

      const hostLocked = await readWalletBalances(hPage);
      expect(hostLocked['HHT-GBP'].pendingHostPayouts).toBe('150 HHT-GBP');
      await navigateView(hPage, 'Hosting');
      await hPage.getByRole('tab', { name: /Requests/i }).click();
      const hostEscrowPanel = hPage.locator(
        `[data-testid="escrow-panel-host"][data-request-hash="${reqHash}"]`,
      );
      await hostEscrowPanel.getByRole('button', { name: /More options and details/i }).click();
      await expect(hostEscrowPanel).toContainText(/Unyt settlement record/i);
      await hPage.screenshot({ path: path.join(SCREENSHOTS_DIR, '07-host-confirmed-reservation.png') });

      // Check conservation while locked
      const lockedConductor = await queryConductorBalances('0');
      expect(lockedConductor).toEqual({
        guest: '-205',
        host: '0',
        ops: '0',
        openLocksTotal: '205',
      });

      // Keep Host on Wallet during checkout so EscrowPanel does NOT auto-collect Host's RAVE,
      // allowing us to verify "Collect pending payments" in Wallet UI directly!
      await navigateView(hPage, 'Wallet');

      // 13-15. Guest completes Check-in and Check-out; Executor settles agreement
      await navigateView(gPage, 'Trips');
      await selectTripsTab(gPage, 'Upcoming');
      const gEscrow = gPage.locator(
        `[data-testid="escrow-panel-guest"][data-request-hash="${reqHash}"]`,
      );
      await gEscrow.getByRole('button', { name: "I've arrived" }).click();
      // Recorded: the transient "Check-in noted" notice may already have been replaced by the refreshed
      // panel, which then offers only Check out. Settlement amounts are verified below.
      await expect
        .poll(async () => (await gEscrow.innerText()).includes('Check-in noted') || ((await gEscrow.getByRole('button', { name: "I've arrived" }).count()) === 0 && (await gEscrow.getByRole('button', { name: 'Check out' }).count()) > 0), { timeout: 30_000 })
        .toBe(true);

      await gEscrow.getByRole('button', { name: 'Check out' }).click();
      await confirmEscrowAction(gEscrow, 'checkout');
      await waitForBookingInTripsTab(gPage, 'Past', reqHash, /Stay complete/i, 45_000);

      // 16-17. Host collects pending payout via Wallet "Collect pending payments" button!
      await navigateView(hPage, 'Wallet');
      await expect(hPage.getByTestId('pending-payouts-card')).toBeVisible({ timeout: 35_000 });
      await expect(hPage.getByTestId('pending-payouts-card')).toContainText('150 HHT-GBP');
      await hPage.screenshot({
        path: path.join(SCREENSHOTS_DIR, '08-settled-pending-payout-collection.png'),
      });

      await collectPendingPaymentsInWallet(hPage);
      await expect(hPage.getByTestId('payout-collection-result')).toContainText('150 HHT-GBP');

      const hostFinal = await readWalletBalances(hPage);
      expect(hostFinal['HHT-GBP'].ledgerBalance).toBe('150 HHT-GBP');
      expect(hostFinal['HHT-GBP'].spendingPower).toBe('1,150 HHT-GBP');
      expect(hostFinal['HHT-GBP'].pendingHostPayouts).toBe('0 HHT-GBP');

      // The guest's deposit return is collected by the guest's own client, independently of the
      // host's payout: wait for that authoritative outcome before reading the guest's wallet.
      await waitForSettlementReconciled([reqHash], 120_000);

      // Guest wallet reflects final outcome (-155 HHT-GBP after +50 deposit return) & activity
      const guestFinal = await readWalletBalances(gPage);
      expect(guestFinal['HHT-GBP'].ledgerBalance).toBe('-155 HHT-GBP');
      expect(guestFinal['HHT-GBP'].spendingPower).toBe('845 HHT-GBP');
      expect(guestFinal['HHT-GBP'].heldInEscrow).toBe('0 HHT-GBP');
      await gPage.screenshot({ path: path.join(SCREENSHOTS_DIR, '09-final-settled-wallets.png') });

      // 18. Inspect TransactionDetails drawer on Guest Wallet
      await gPage.getByRole('button', { name: /Stay settled · deposit returned/i }).first().click();
      await expect(gPage.getByRole('dialog', { name: 'Transaction details' })).toBeVisible();
      await expect(gPage.getByRole('dialog', { name: 'Transaction details' })).toContainText(
        'Verified against booking terms',
      );
      await gPage.getByRole('button', { name: 'Close transaction details' }).click();

      // Verify exact conductor conservation: -155 + 150 + 5 + 0 === 0
      const finalConductor = await queryConductorBalances('0');
      expect(finalConductor).toEqual({
        guest: '-155',
        host: '150',
        ops: '5',
        openLocksTotal: '0',
      });

      expect(devnet.network.executor).toBeTruthy();

      // 19. Check review eligibility state in Past tab (future-dated stay enforces check-out date rule)
      await navigateView(gPage, 'Trips');
      await gPage.getByRole('tab', { name: /Past/i }).click();
      await expect(gPage.getByText('Example HoloHomes Cottage').first()).toBeVisible({ timeout: 20_000 });
      await expect(
        gPage.getByText(/You can only leave a review after your stay has checked out/i).first(),
      ).toBeVisible();
    } finally {
      await guestSession.context.close();
      await hostSession.context.close();
      await opsSession.context.close();
    }
  });
});
