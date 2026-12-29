/**
 * Pending refunds, with the executor driven by the test (scripts/e2e.sh live-manual): with no
 * automatic executor the states between a guest's action and the escrow's execution last until
 * the test runs a pass, so the wallet can be checked in each of them.
 */
import { expect, test } from '@playwright/test';
import { subAmounts } from '../../unyt/lib/amounts.ts';
import {
  amountOf,
  createLiveListingDirect,
  escrowPanelLocator,
  navigateView,
  openGuestSession,
  queryConductorBalances,
  readWalletBalances,
  reviewBreakdownAndAuthorisePayment,
  runSingleExecutorPass,
  triggerTestEscrowSetup,
  waitForEscrowPanelText,
} from '../helpers/holohomes.ts';

test.describe('Live (manual executor): pending refunds in the wallet', () => {
  test.skip(process.env.HOLOHOMES_E2E_EXECUTOR !== 'manual', 'needs scripts/e2e.sh live-manual (no automatic executor)');

  test('a cancellation awaiting the executor is a pending refund, never also held; the refund is collected once', async ({ browser }) => {
    const listing = await createLiveListingDirect({ title: `E2E Refund Studio ${Date.now().toString(36)}`, nightly: 40, currency: 'GBP' });
    const guest = await openGuestSession(browser);
    const gPage = guest.page;
    try {
      const chainBefore = await queryConductorBalances('0');
      const walletBefore = (await readWalletBalances(gPage))['HHT-GBP'];
      const req = await triggerTestEscrowSetup({ listingHash: listing, nights: 2, startInDays: 45, currency: 'GBP' });

      // Paid, not yet locked: the parked payment counts once, as held.
      await reviewBreakdownAndAuthorisePayment(gPage, undefined, req);
      await waitForEscrowPanelText(gPage, 'guest', /Payment sent|Waiting for escrow lock|waiting for the escrow/i, 30_000, req);
      // The escrow panel can say "Payment sent" a moment before the ledger read includes the
      // transfer, so read until the payment shows (a fresh refresh each time).
      let parked = (await readWalletBalances(gPage))['HHT-GBP'];
      await expect(async () => {
        parked = (await readWalletBalances(gPage))['HHT-GBP'];
        expect(Number(subAmounts(amountOf(walletBefore.ledgerBalance), amountOf(parked.ledgerBalance)))).toBeGreaterThan(0);
      }).toPass({ timeout: 30_000, intervals: [2000] });
      const total = subAmounts(amountOf(walletBefore.ledgerBalance), amountOf(parked.ledgerBalance));
      expect(Number(total)).toBeGreaterThan(0);
      expect(amountOf(parked.heldInEscrow)).toBe(total);

      await runSingleExecutorPass(); // the lock
      await navigateView(gPage, 'Trips');
      await waitForEscrowPanelText(gPage, 'guest', /Confirmed: your payment is locked/i, 45_000, req);

      // The guest cancels in time (full refund). No executor runs: the refund is pending.
      const panel = escrowPanelLocator(gPage, 'guest', req);
      await panel.getByRole('button', { name: /More options and details/i }).click();
      await panel.getByRole('button', { name: /Cancel stay \(full refund/i }).click();
      await gPage.getByTestId('confirm-cancel-booking-btn').click();
      await expect(async () => {
        const w = (await readWalletBalances(gPage))['HHT-GBP'];
        expect(amountOf(w.pendingRefunds)).toBe(total);
        expect(amountOf(w.heldInEscrow), 'a pending refund is not also held').toBe('0');
        expect(amountOf(w.ledgerBalance), 'nothing is back in the ledger yet').toBe(amountOf(parked.ledgerBalance));
        expect(w.readyToCollect === null || amountOf(w.readyToCollect) === '0').toBe(true);
      }).toPass({ timeout: 45_000, intervals: [2000] });

      // The executor refunds. The guest stays on the Wallet, so the payout waits there to be collected.
      await runSingleExecutorPass();
      await navigateView(gPage, 'Wallet');
      await expect(async () => {
        await gPage.getByRole('button', { name: 'Refresh wallet balances and activity' }).click();
        const w = (await readWalletBalances(gPage))['HHT-GBP'];
        expect(amountOf(w.pendingRefunds), 'no longer pending once executed').toBe('0');
        expect(amountOf(w.ledgerBalance), 'not in the ledger until collected').toBe(amountOf(parked.ledgerBalance));
        await expect(gPage.getByTestId('pending-payouts-card')).toContainText(`${total} HHT-GBP`);
      }).toPass({ timeout: 60_000, intervals: [3000] });

      await gPage.getByTestId('collect-pending-payments-btn').click();
      await expect(gPage.getByTestId('payout-collection-result')).toContainText(`${total} HHT-GBP`, { timeout: 30_000 });
      const chainAfter = await queryConductorBalances('0');
      expect(chainAfter.guest, 'refunded exactly once').toBe(chainBefore.guest);
      expect(chainAfter.openLocksTotal).toBe(chainBefore.openLocksTotal);
      const final = (await readWalletBalances(gPage))['HHT-GBP'];
      expect(amountOf(final.ledgerBalance)).toBe(chainAfter.guest);
      expect(amountOf(final.heldInEscrow)).toBe(amountOf(walletBefore.heldInEscrow));
    } finally {
      await guest.context.close();
    }
  });
});
