/**
 * Live browser journeys added at the wallet integration (docs/LIVE_WALLET_VERIFICATION.md):
 * a price change between the guest's request and the host's acceptance, payout collection and a
 * repeated (stale) collection attempt, the wallet losing and regaining its conductor connection,
 * identity isolation, and the wallet on a phone. Runs with the devnet's automatic executor.
 */
import { expect, test } from '@playwright/test';
import { priceStay } from '../../unyt/lib/pricing.ts';
import { addAmounts, subAmounts } from '../../unyt/lib/amounts.ts';
import {
  acceptBookingWithEscrow,
  amountOf,
  confirmEscrowAction,
  controllableConductorLink,
  createLiveListingDirect,
  discoverListing,
  escrowServiceParams,
  loadDevnetJson,
  navigateView,
  openDevnetSession,
  openGuestSession,
  openHostSession,
  queryConductorBalances,
  waitForSettlementReconciled,
  readWalletBalances,
  selectAvailableDatesAndRequestBooking,
  selectTripsTab,
  submitBookingRequest,
  updateListingPricingDirect,
  waitForBookingInTripsTab,
  waitForEscrowPanelText,
} from '../helpers/holohomes.ts';

const manualExecutor = process.env.HOLOHOMES_E2E_EXECUTOR === 'manual';

test.describe('Live: revised price, payout collection, reconnection, identity and mobile wallet', () => {
  test.skip(manualExecutor, 'needs the automatic devnet executor (scripts/e2e.sh live)');

  test('the guest is shown, acknowledges and pays the revised price; balances reconcile; the payout is collected once', async ({
    browser,
  }) => {
    const title = `E2E Revised Price Loft ${Date.now().toString(36)}`;
    const OLD = { nightly_price: 60, cleaning_fee: 10 };
    const NEW = { nightly_price: 70, cleaning_fee: 30 };
    const listing = await createLiveListingDirect({ title, nightly: OLD.nightly_price, currency: 'GBP', rules: { cleaning_fee: OLD.cleaning_fee } });
    const svc = await escrowServiceParams('HHT-GBP');

    const guest = await openGuestSession(browser);
    const host = await openHostSession(browser);
    const gPage = guest.page;
    const hPage = host.page;
    try {
      const guestBefore = (await readWalletBalances(gPage))['HHT-GBP'];
      const hostBefore = (await readWalletBalances(hPage))['HHT-GBP'];
      const chainBefore = await queryConductorBalances('0');

      // 1. The guest requests 3 nights at the listed price (60/night + 10 cleaning).
      await discoverListing(gPage, title, 'London');
      const { checkInIso, checkOutIso } = await selectAvailableDatesAndRequestBooking(gPage, 3, 4, 'Revised price journey');
      const stay = {
        checkInUs: Date.parse(`${checkInIso}T00:00:00Z`) * 1000,
        checkOutUs: Date.parse(`${checkOutIso}T00:00:00Z`) * 1000,
        depositNights: svc.depositNights,
        serviceFee: svc.serviceFee,
        lateCancelHostBps: 5000,
      };
      // Independent of the UI and the coordinator: the canonical hh-pricing-v2 calculation.
      const oldPrice = priceStay(OLD, stay);
      const newPrice = priceStay(NEW, stay);
      expect(newPrice.total).not.toBe(oldPrice.total);

      const quote = gPage.getByTestId('listing-escrow-quote');
      await expect(quote.getByTestId('breakdown-total')).toHaveText(`${oldPrice.total} HHT-GBP`);
      await expect(quote).toContainText(`60 HHT-GBP × ${oldPrice.nights} nights`);
      await expect(quote).toContainText('Cleaning fee (once per stay)');
      await submitBookingRequest(gPage);

      // 2. The host raises the nightly price and the cleaning fee before accepting.
      await updateListingPricingDirect(listing, NEW, title);
      await acceptBookingWithEscrow(hPage, title);

      // 3-4. The guest receives the host's terms at the revised price, with the price-changed notice.
      await navigateView(gPage, 'Trips');
      await selectTripsTab(gPage, 'Upcoming');
      const panel = gPage.locator('article', { hasText: title }).getByTestId('escrow-panel-guest');
      await expect(panel.getByTestId('escrow-payment-breakdown')).toBeVisible({ timeout: 45_000 });
      const reqHash = (await panel.getAttribute('data-request-hash'))!;
      const breakdown = panel.getByTestId('escrow-payment-breakdown');
      await expect(breakdown.getByTestId('breakdown-total')).toHaveText(`${newPrice.total} HHT-GBP`);
      await expect(breakdown).toContainText(`70 HHT-GBP × ${newPrice.nights} nights`);
      await expect(breakdown).toContainText(`${newPrice.cleaning_fee} HHT-GBP`);
      const notice = panel.getByTestId('price-changed');
      await expect(notice).toBeVisible();
      await expect(notice).toContainText(`${oldPrice.total} HHT-GBP → ${newPrice.total} HHT-GBP`);

      // 5. No payment until the guest explicitly accepts the revised terms.
      await expect(panel.getByTestId('pay-needs-acknowledgement')).toBeVisible();
      await expect(panel.getByRole('button', { name: /^Pay / })).toHaveCount(0);
      await notice.getByTestId('acknowledge-price-change').check();
      const payBtn = panel.getByRole('button', { name: `Pay ${newPrice.total} HHT-GBP` });
      await expect(payBtn).toBeEnabled();
      await payBtn.click();
      await expect(panel.getByRole('alertdialog', { name: 'Confirm' })).toContainText(
        `The price changed since you requested: ${oldPrice.total} HHT-GBP then, ${newPrice.total} HHT-GBP in the host's terms.`,
      );
      await confirmEscrowAction(panel, 'Pay');

      // 6. Exactly the revised amount is authorised and locked.
      await waitForEscrowPanelText(gPage, 'guest', /Confirmed: your payment is locked/i, 60_000, reqHash);
      const chainLocked = await queryConductorBalances('0');
      expect(subAmounts(chainBefore.guest, chainLocked.guest)).toBe(newPrice.total);
      expect(subAmounts(chainLocked.openLocksTotal, chainBefore.openLocksTotal)).toBe(newPrice.total);

      // 7. Wallet and escrow reconcile: the ledger paid the new total, which is held, not counted twice.
      const guestLocked = (await readWalletBalances(gPage))['HHT-GBP'];
      expect(amountOf(guestLocked.ledgerBalance)).toBe(subAmounts(amountOf(guestBefore.ledgerBalance), newPrice.total));
      expect(amountOf(guestLocked.heldInEscrow)).toBe(addAmounts(amountOf(guestBefore.heldInEscrow), newPrice.total));
      expect(amountOf(guestLocked.ledgerBalance)).toBe(chainLocked.guest);
      expect(amountOf(guestLocked.spendingPower!)).toBe(subAmounts(amountOf(guestBefore.spendingPower!), newPrice.total));
      const hostLocked = (await readWalletBalances(hPage))['HHT-GBP'];
      expect(amountOf(hostLocked.pendingHostPayouts)).toBe(addAmounts(amountOf(hostBefore.pendingHostPayouts), newPrice.host_accommodation));
      expect(amountOf(hostLocked.ledgerBalance)).toBe(amountOf(hostBefore.ledgerBalance));

      // Settlement. The host stays on the Wallet so its escrow panel does not collect the payout.
      await navigateView(gPage, 'Trips');
      await selectTripsTab(gPage, 'Upcoming');
      await panel.getByRole('button', { name: "I've arrived" }).click();
      // Recorded: the transient "Check-in noted" notice may already have been replaced by the refreshed
      // panel, which then offers only Check out. Settlement amounts are verified below.
      await expect
        .poll(async () => (await panel.innerText()).includes('Check-in noted') || ((await panel.getByRole('button', { name: "I've arrived" }).count()) === 0 && (await panel.getByRole('button', { name: 'Check out' }).count()) > 0), { timeout: 30_000 })
        .toBe(true);
      await panel.getByRole('button', { name: 'Check out' }).click();
      await confirmEscrowAction(panel, 'checkout');
      await waitForBookingInTripsTab(gPage, 'Past', reqHash, /Stay complete/i, 60_000);

      // Incoming payout collection, and a repeated attempt from a second, stale host tab.
      await navigateView(hPage, 'Wallet');
      const stale = await host.context.newPage();
      await stale.goto('/?devnet=host');
      await expect(stale.getByRole('banner')).toBeVisible({ timeout: 30_000 });
      const skip = stale.getByRole('button', { name: 'Skip welcome guide' });
      if (await skip.isVisible().catch(() => false)) await skip.click();
      await navigateView(stale, 'Wallet');
      for (const p of [hPage, stale]) {
        await expect(p.getByTestId('pending-payouts-card')).toContainText(`${newPrice.host_accommodation} HHT-GBP`, { timeout: 45_000 });
      }
      // Both tabs press Collect at the same moment (a second tab, or a second device on the same
      // agent). Exactly one writes the receipt; the other finds the payout already collected.
      // Pressing them one after the other is not deterministic: the second tab refreshes itself
      // when the bookings change and then, correctly, no longer offers the payout.
      await Promise.all([hPage, stale].map(p => p.getByTestId('collect-pending-payments-btn').click()));
      const outcomes = await Promise.all(
        [hPage, stale].map(async p => {
          const result = p.getByTestId('payout-collection-result');
          await expect(result).toContainText(/collected/i, { timeout: 30_000 });
          return result.innerText();
        }),
      );
      const won = outcomes.filter(t => !/already collected/i.test(t) && t.includes(`${newPrice.host_accommodation} HHT-GBP`));
      const lost = outcomes.filter(t => /1 payment was already collected/i.test(t));
      expect({ won: won.length, lost: lost.length }, JSON.stringify(outcomes)).toEqual({ won: 1, lost: 1 });
      await stale.close();

      // The guest collects its deposit return on its own conductor: wait for every receiver.
      await waitForSettlementReconciled([reqHash], 120_000);
      const chainFinal = await queryConductorBalances('0');
      expect(subAmounts(chainFinal.host, chainBefore.host)).toBe(newPrice.host_accommodation);
      expect(subAmounts(chainBefore.guest, chainFinal.guest)).toBe(subAmounts(newPrice.total, newPrice.deposit));
      expect(subAmounts(chainFinal.ops, chainBefore.ops)).toBe(newPrice.service_fee);
      expect(chainFinal.openLocksTotal).toBe(chainBefore.openLocksTotal);

      const hostFinal = (await readWalletBalances(hPage))['HHT-GBP'];
      expect(amountOf(hostFinal.ledgerBalance)).toBe(chainFinal.host);
      expect(amountOf(hostFinal.pendingHostPayouts)).toBe(amountOf(hostBefore.pendingHostPayouts));
    } finally {
      await guest.context.close();
      await host.context.close();
    }
  });

  test('the wallet shows a lost conductor connection honestly and reconnects; identities stay separate; phone layout', async ({
    browser,
  }) => {
    const dn = loadDevnetJson();
    let link: Awaited<ReturnType<typeof controllableConductorLink>> | null = null;
    const guest = await openDevnetSession(browser, 'guest', {
      beforeLoad: async page => {
        link = await controllableConductorLink(page);
      },
    });
    const host = await openHostSession(browser);
    const phone = await openDevnetSession(browser, 'guest', {
      context: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
    });
    try {
      const gPage = guest.page;
      const connected = await readWalletBalances(gPage);
      const ledgerBefore = connected['HHT-GBP'].ledgerBalance;

      // Disconnected: the conductor link drops. The wallet says so and offers Retry; it never
      // presents the last balances as current.
      await link!.drop();
      // Nudge a refresh if the wallet has not already noticed: once it has, Refresh is replaced by
      // Retry (checked below), so the button may be gone.
      const nudge = gPage.getByRole('button', { name: 'Refresh wallet balances and activity' });
      if ((await nudge.count()) > 0) await nudge.click({ timeout: 5_000 }).catch(() => {});
      await expect(gPage.getByText(/offline|could not|unavailable|not reachable|failed/i).first()).toBeVisible({ timeout: 45_000 });
      await expect(gPage.getByText('Wallet connected')).toHaveCount(0);
      const retry = gPage.getByRole('button', { name: /^Retry$|Check connection/ }).first();
      await expect(retry).toBeVisible();

      // Session reconnection: the conductor is back, Retry opens fresh connections.
      link!.restore();
      await retry.click();
      await expect(gPage.getByText('Wallet connected')).toBeVisible({ timeout: 45_000 });
      const again = await readWalletBalances(gPage);
      expect(again['HHT-GBP'].ledgerBalance).toBe(ledgerBefore);

      // Identity isolation: each browser context is its own agent and sees only its own key.
      await navigateView(gPage, 'Account');
      await gPage.getByRole('button', { name: 'Technical identifiers' }).click();
      await expect(gPage.getByText(dn.agents.guest.pubKey)).toBeVisible();
      await expect(gPage.getByText(dn.agents.host.pubKey)).toHaveCount(0);
      await navigateView(host.page, 'Account');
      await host.page.getByRole('button', { name: 'Technical identifiers' }).click();
      await expect(host.page.getByText(dn.agents.host.pubKey)).toBeVisible();
      await expect(host.page.getByText(dn.agents.guest.pubKey)).toHaveCount(0);

      // Mobile: the wallet fits a 390 px phone screen without sideways scrolling.
      const pPage = phone.page;
      // On a phone the header's navigation is hidden; the wallet has its own header button.
      await pPage.getByRole('banner').getByRole('button', { name: 'Open Wallet' }).click({ timeout: 15_000 });
      await expect(pPage.getByText('Wallet connected')).toBeVisible({ timeout: 30_000 });
      for (const sym of ['HHT-GBP', 'HHT-EUR', 'HHT-USD']) await expect(pPage.getByTestId(`currency-card-${sym}`)).toBeVisible();
      const overflow = await pPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      const card = await pPage.getByTestId('currency-card-HHT-GBP').boundingBox();
      expect(card!.x).toBeGreaterThanOrEqual(0);
      expect(card!.x + card!.width).toBeLessThanOrEqual(390);
      await pPage.screenshot({ path: `${process.env.HOLOHOMES_SCREENSHOTS_DIR ?? 'docs/screenshots'}/11-mobile-wallet.png`, fullPage: true });
    } finally {
      await guest.context.close();
      await host.context.close();
      await phone.context.close();
    }
  });
});
