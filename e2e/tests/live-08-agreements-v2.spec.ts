import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  SCREENSHOTS_DIR,
  acceptBookingWithEscrow,
  amountOf,
  discoverListing,
  escrowPanelLocator,
  loadDevnetJson,
  navigateView,
  openExecutorSession,
  openGuestSession,
  openHostSession,
  queryConductorBalances,
  readWalletBalances,
  reviewBreakdownAndAuthorisePayment,
  selectAvailableDatesAndRequestBooking,
  selectTripsTab,
  submitBookingRequest,
  waitForBookingInTripsTab,
  waitForEscrowPanelText,
} from '../helpers/holohomes.ts';
import { addAmounts, subAmounts } from '../../unyt/lib/amounts.ts';

mkdirSync(SCREENSHOTS_DIR, { recursive: true });

test.describe('Live Unyt Booking Agreements v2 (host-paid fee, date gating, post-lock cancellation)', () => {
  test.skip(process.env.HOLOHOMES_E2E_EXECUTOR === 'manual', 'needs the automatic devnet executor (scripts/e2e.sh live)');

  test('executes v2 guest/host/executor flow with host-paid fee, production date gating, and full refund cancellation', async ({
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
      // 1. Initial balances (order-independent deltas) and separate agent identities
      const beforeConductor = await queryConductorBalances('0');
      const guestInitial = await readWalletBalances(gPage);
      expect(amountOf(guestInitial['HHT-GBP'].ledgerBalance)).toBe(beforeConductor.guest);
      expect(guestInitial['HHT-EUR'].ledgerBalance).toBe('0 HHT-EUR');
      expect(guestInitial['HHT-USD'].ledgerBalance).toBe('0 HHT-USD');

      const hostInitial = await readWalletBalances(hPage);
      expect(amountOf(hostInitial['HHT-GBP'].ledgerBalance)).toBe(beforeConductor.host);

      await navigateView(oPage, 'Account');
      await expect(oPage.getByText('Technical identifiers')).toBeVisible();

      // 2. Guest discovers Example HoloHomes Cottage (v2 policy: £50/night, £50 deposit, host-paid £5 fee)
      await discoverListing(gPage, 'Example HoloHomes Cottage', 'London');
      await selectAvailableDatesAndRequestBooking(gPage, 3, 10, 'Live v2 E2E 3-night stay');
      await expect(gPage.getByText(/Escrow required · HHT-GBP/i).first()).toBeVisible({ timeout: 20_000 });
      await expect(gPage.getByText(/Service fee \(5 HHT-GBP\) paid by host/i).first()).toBeVisible({ timeout: 20_000 });
      await expect(gPage.getByText(/Total 200 HHT-GBP/i).first()).toBeVisible({ timeout: 20_000 });
      await gPage.screenshot({ path: path.join(SCREENSHOTS_DIR, 'v2-01-guest-quote.png') });
      await submitBookingRequest(gPage);

      // 3. Host accepts agreed v2 terms
      await acceptBookingWithEscrow(hPage, 'Example HoloHomes Cottage');

      // 4. Guest reviews 200 HHT-GBP breakdown, confirms once, waits for lock
      await navigateView(gPage, 'Trips');
      await selectTripsTab(gPage, 'Upcoming');
      const guestPanel = gPage
        .locator('[data-testid="escrow-panel-guest"]')
        .filter({ has: gPage.getByTestId('escrow-payment-breakdown') })
        .first();
      await expect(guestPanel).toBeVisible({ timeout: 30_000 });
      const reqHash = (await guestPanel.getAttribute('data-request-hash'))!;
      await expect(guestPanel.getByTestId('escrow-payment-breakdown')).toContainText('200 HHT-GBP');
      await gPage.screenshot({ path: path.join(SCREENSHOTS_DIR, 'v2-02-guest-breakdown.png') });

      await reviewBreakdownAndAuthorisePayment(gPage, '200 HHT-GBP', reqHash);
      await waitForEscrowPanelText(gPage, 'guest', /Confirmed: your payment is locked/i, 60_000, reqHash);

      // 5. Verify locked wallet & exact conductor conservation
      const guestLocked = await readWalletBalances(gPage);
      expect(amountOf(guestLocked['HHT-GBP'].ledgerBalance)).toBe(subAmounts(beforeConductor.guest, '200'));
      expect(amountOf(guestLocked['HHT-GBP'].heldInEscrow)).toBe(addAmounts(amountOf(guestInitial['HHT-GBP'].heldInEscrow), '200'));
      expect(guestLocked['HHT-EUR'].ledgerBalance).toBe('0 HHT-EUR');
      expect(guestLocked['HHT-USD'].ledgerBalance).toBe('0 HHT-USD');

      const lockedConductor = await queryConductorBalances('0');
      expect(lockedConductor).toEqual({
        guest: subAmounts(beforeConductor.guest, '200'),
        host: beforeConductor.host,
        ops: beforeConductor.ops,
        openLocksTotal: addAmounts(beforeConductor.openLocksTotal, '200'),
      });

      // 6. Production v2 date eligibility: check-in and checkout MUST be absent on future-dated stay
      await navigateView(gPage, 'Trips');
      await selectTripsTab(gPage, 'Upcoming');
      const gEscrow = escrowPanelLocator(gPage, 'guest', reqHash);
      await expect(gEscrow.getByRole('button', { name: "I've arrived" })).toHaveCount(0);
      await expect(gEscrow.getByRole('button', { name: 'Check out' })).toHaveCount(0);

      // 7. Guest cancels post-lock for full refund and collects refund
      await gEscrow.getByRole('button', { name: /More options and details/i }).click();
      await gEscrow.getByRole('button', { name: /Cancel stay \(full refund/i }).click();
      await gPage.getByTestId('confirm-cancel-booking-btn').click();
      await waitForBookingInTripsTab(gPage, 'Cancelled', reqHash, /Cancelled: full refund/i, 60_000);

      await navigateView(gPage, 'Wallet');
      await expect(async () => {
        const cur = await queryConductorBalances('0');
        if (
          cur.guest === beforeConductor.guest &&
          cur.host === beforeConductor.host &&
          cur.ops === beforeConductor.ops &&
          cur.openLocksTotal === beforeConductor.openLocksTotal
        ) {
          return;
        }
        const refreshBtn = gPage.getByRole('button', { name: 'Refresh wallet balances and activity' });
        if (await refreshBtn.isEnabled().catch(() => false)) {
          await refreshBtn.click();
          await expect(refreshBtn).toHaveText('Refresh', { timeout: 25_000 });
        }
        const collectBtn = gPage.getByTestId('collect-pending-payments-btn');
        if ((await collectBtn.isVisible().catch(() => false)) && (await collectBtn.isEnabled().catch(() => false))) {
          await collectBtn.click();
          await expect(gPage.getByTestId('payout-collection-result')).toBeVisible({ timeout: 25_000 });
        }
        const after = await queryConductorBalances('0');
        expect(after).toEqual(beforeConductor);
      }).toPass({ timeout: 90_000, intervals: [2000] });

      expect(devnet.network.executor).toBeTruthy();
      await gPage.screenshot({ path: path.join(SCREENSHOTS_DIR, 'v2-03-refund-reconciled.png') });
    } finally {
      await guestSession.context.close();
      await hostSession.context.close();
      await opsSession.context.close();
    }
  });
});
