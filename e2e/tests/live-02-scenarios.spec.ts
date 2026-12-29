import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  SCREENSHOTS_DIR,
  confirmEscrowAction,
  acceptBookingWithEscrow,
  createLiveListingDirect,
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
  triggerTestEscrowSetup,
  waitForBookingInTripsTab,
  waitForEscrowPanelText,
  waitForSettlementReconciled,
} from '../helpers/holohomes.ts';

test.describe('Live Scenarios: Currency Isolation, Simultaneous Bookings, Cancellations, Disputes, Insufficient Capacity, Identity Switch', () => {
  test.skip(process.env.HOLOHOMES_E2E_EXECUTOR === 'manual', 'needs the automatic devnet executor (scripts/e2e.sh live)');

  test('Scenario J & K: Simultaneous GBP + EUR active escrows stay isolated per currency and settle cleanly', async ({
    browser,
  }) => {
    const devnet = loadDevnetJson();
    const guestSession = await openGuestSession(browser);
    const hostSession = await openHostSession(browser);
    const gPage = guestSession.page;
    const hPage = hostSession.page;

    try {
      const beforeGbp = await queryConductorBalances('0');
      const beforeEur = await queryConductorBalances('1');

      // Start an active GBP escrow alongside a new EUR escrow (Scenario K: multiple simultaneous bookings)
      const gbpReqHash = await triggerTestEscrowSetup({
        listingHash: devnet.network.exampleListing,
        nights: 2,
        startInDays: 28,
        currency: 'GBP',
      });
      await reviewBreakdownAndAuthorisePayment(gPage, '155 HHT-GBP', gbpReqHash);
      await waitForEscrowPanelText(gPage, 'guest', /Confirmed: your payment is locked/i, 45_000, gbpReqHash);

      // Now discover EUR listing, request, accept, pay & lock EUR concurrently
      await discoverListing(gPage, 'Example HoloHomes Apartment (EUR)', 'London');
      await selectAvailableDatesAndRequestBooking(gPage, 2, 10, 'EUR simultaneous booking');
      await expect(gPage.getByTestId('listing-escrow-quote')).toContainText('185 HHT-EUR');
      await submitBookingRequest(gPage);

      await acceptBookingWithEscrow(hPage, 'Example HoloHomes Apartment (EUR)');
      await navigateView(gPage, 'Trips');
      await selectTripsTab(gPage, 'Upcoming');
      const eurPanel = gPage
        .locator('[data-testid="escrow-panel-guest"]')
        .filter({ hasText: '185 HHT-EUR' })
        .first();
      await expect(eurPanel).toBeVisible({ timeout: 30_000 });
      const eurReqHash = (await eurPanel.getAttribute('data-request-hash'))!;
      await reviewBreakdownAndAuthorisePayment(gPage, '185 HHT-EUR', eurReqHash);
      await waitForEscrowPanelText(gPage, 'guest', /Confirmed: your payment is locked/i, 45_000, eurReqHash);

      // Verify both currencies show separate heldInEscrow and pendingHostPayouts simultaneously
      const guestBothLocked = await readWalletBalances(gPage);
      expect(guestBothLocked['HHT-GBP'].heldInEscrow).toBe('155 HHT-GBP');
      expect(guestBothLocked['HHT-EUR'].heldInEscrow).toBe('185 HHT-EUR');
      const hostBothLocked = await readWalletBalances(hPage);
      expect(hostBothLocked['HHT-GBP'].pendingHostPayouts).toBe('100 HHT-GBP');
      expect(hostBothLocked['HHT-EUR'].pendingHostPayouts).toBe('120 HHT-EUR');

      await gPage.screenshot({ path: path.join(SCREENSHOTS_DIR, '10-eur-currency-isolation.png') });

      // Keep Host on Wallet while guest checks out so Host collects via Wallet UI cleanly
      await navigateView(hPage, 'Wallet');

      // Settle both bookings cleanly
      await navigateView(gPage, 'Trips');
      await selectTripsTab(gPage, 'Upcoming');
      for (const reqHash of [gbpReqHash, eurReqHash]) {
        await selectTripsTab(gPage, 'Upcoming');
        const panel = escrowPanelLocator(gPage, 'guest', reqHash);
        await panel.getByRole('button', { name: 'Check out' }).click();
        await confirmEscrowAction(panel, 'checkout');
        await waitForBookingInTripsTab(gPage, 'Past', reqHash, /Stay complete/i, 45_000);
      }

      // Collect pending payouts for both GBP (100) and EUR (120) in Host Wallet
      await navigateView(hPage, 'Wallet');
      await expect(async () => {
        const curGbp = await queryConductorBalances('0');
        const curEur = await queryConductorBalances('1');
        if (
          Number(curGbp.host) - Number(beforeGbp.host) === 100 &&
          Number(curEur.host) - Number(beforeEur.host) === 120
        ) {
          return;
        }
        const collectBtn = hPage.getByTestId('collect-pending-payments-btn');
        if ((await collectBtn.isVisible()) && (await collectBtn.isEnabled())) {
          await collectBtn.click();
          await expect(hPage.getByTestId('payout-collection-result')).toBeVisible({ timeout: 25_000 });
        } else {
          const refreshBtn = hPage.getByRole('button', { name: 'Refresh wallet balances and activity' });
          if (await refreshBtn.isEnabled()) {
            await refreshBtn.click();
            await expect(refreshBtn).toBeEnabled({ timeout: 10_000 });
          }
          if ((await collectBtn.isVisible()) && (await collectBtn.isEnabled())) {
            await collectBtn.click();
            await expect(hPage.getByTestId('payout-collection-result')).toBeVisible({ timeout: 25_000 });
          }
        }
        const afterClickGbp = await queryConductorBalances('0');
        const afterClickEur = await queryConductorBalances('1');
        expect(Number(afterClickGbp.host) - Number(beforeGbp.host)).toBe(100);
        expect(Number(afterClickEur.host) - Number(beforeEur.host)).toBe(120);
      }).toPass({ timeout: 75_000, intervals: [2000] });

      // The host's payouts above prove nothing about the guest's deposit returns: each receiver
      // collects on its own conductor (the guest's Trips panel does it). Wait for the
      // authoritative outcome for every receiver of both bookings before reading the guest's
      // balances (docs/FINANCIAL_RECONCILIATION.md: this check used to read them too early).
      const reconciliation = await waitForSettlementReconciled([gbpReqHash, eurReqHash], 120_000);
      await test.info().attach('settlement-reconciliation.json', { body: JSON.stringify(reconciliation, null, 2), contentType: 'application/json' });

      const afterGbp = await queryConductorBalances('0');
      const afterEur = await queryConductorBalances('1');
      expect(Number(afterGbp.guest) - Number(beforeGbp.guest)).toBe(-105); // 100 accom + 5 fee
      expect(Number(afterGbp.host) - Number(beforeGbp.host)).toBe(100);
      expect(Number(afterGbp.ops) - Number(beforeGbp.ops)).toBe(5);

      expect(Number(afterEur.guest) - Number(beforeEur.guest)).toBe(-125); // 120 accom + 5 fee
      expect(Number(afterEur.host) - Number(beforeEur.host)).toBe(120);
      expect(Number(afterEur.ops) - Number(beforeEur.ops)).toBe(5);
    } finally {
      await guestSession.context.close();
      await hostSession.context.close();
    }
  });

  test('Scenario B, C & D: Pre-payment cancel, guest early cancel refund, and host cancel full refund', async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    const devnet = loadDevnetJson();
    const guestSession = await openGuestSession(browser);
    const hostSession = await openHostSession(browser);
    const gPage = guestSession.page;
    const hPage = hostSession.page;

    try {
      const beforeGbp = await queryConductorBalances('0');

      // Scenario B: accept with escrow, then guest cancels BEFORE paying -> no money moves
      const prePayReq = await triggerTestEscrowSetup({
        listingHash: devnet.network.exampleListing,
        nights: 2,
        startInDays: 35,
        currency: 'GBP',
      });
      await navigateView(gPage, 'Trips');
      await selectTripsTab(gPage, 'Upcoming');
      const prePayCard = gPage
        .locator('article')
        .filter({ has: gPage.locator(`[data-request-hash="${prePayReq}"]`) });
      await expect(prePayCard).toBeVisible({ timeout: 30_000 });
      await prePayCard.getByRole('button', { name: 'Cancel booking' }).click();
      await gPage.getByTestId('confirm-cancel-booking-btn').click();
      await waitForBookingInTripsTab(gPage, 'Cancelled', prePayReq, /Cancelled before payment/i, 30_000);
      expect(await queryConductorBalances('0')).toEqual(beforeGbp);

      // Scenario C: guest pays & locks, then guest cancels early -> full refund
      const guestCancelReq = await triggerTestEscrowSetup({
        listingHash: devnet.network.exampleListing,
        nights: 2,
        startInDays: 42,
        currency: 'GBP',
      });
      await reviewBreakdownAndAuthorisePayment(gPage, '155 HHT-GBP', guestCancelReq);
      await waitForEscrowPanelText(gPage, 'guest', /Confirmed: your payment is locked/i, 45_000, guestCancelReq);

      const gPanel = escrowPanelLocator(gPage, 'guest', guestCancelReq);
      await gPanel.getByRole('button', { name: /More options and details/i }).click();
      await gPanel.getByRole('button', { name: /Cancel stay \(full refund/i }).click();
      await gPage.getByTestId('confirm-cancel-booking-btn').click();
      await waitForBookingInTripsTab(gPage, 'Cancelled', guestCancelReq, /Cancelled: full refund/i, 45_000);

      await navigateView(gPage, 'Wallet');
      await expect(async () => {
        const bal = await queryConductorBalances('0');
        if (bal.guest === beforeGbp.guest && bal.openLocksTotal === beforeGbp.openLocksTotal) {
          return;
        }
        const gCollect1 = gPage.getByTestId('collect-pending-payments-btn');
        if ((await gCollect1.isVisible()) && (await gCollect1.isEnabled())) {
          await gCollect1.click();
          await expect(gPage.getByTestId('payout-collection-result')).toBeVisible({ timeout: 25_000 });
        } else {
          const refreshBtn = gPage.getByRole('button', { name: 'Refresh wallet balances and activity' });
          if (await refreshBtn.isEnabled()) {
            await refreshBtn.click();
            await expect(refreshBtn).toBeEnabled({ timeout: 10_000 });
          }
          if ((await gCollect1.isVisible()) && (await gCollect1.isEnabled())) {
            await gCollect1.click();
            await expect(gPage.getByTestId('payout-collection-result')).toBeVisible({ timeout: 25_000 });
          }
        }
        expect(await queryConductorBalances('0')).toEqual(beforeGbp);
      }).toPass({ timeout: 75_000, intervals: [2000] });

      // Scenario D: guest pays & locks, then host cancels -> full refund to guest
      const hostCancelReq = await triggerTestEscrowSetup({
        listingHash: devnet.network.exampleListing,
        nights: 2,
        startInDays: 48,
        currency: 'GBP',
      });
      await reviewBreakdownAndAuthorisePayment(gPage, '155 HHT-GBP', hostCancelReq);
      await waitForEscrowPanelText(gPage, 'guest', /Confirmed: your payment is locked/i, 45_000, hostCancelReq);

      await navigateView(hPage, 'Hosting');
      await hPage.getByRole('tab', { name: /Requests/i }).click();
      const hPanel = escrowPanelLocator(hPage, 'host', hostCancelReq);
      await expect(hPanel).toContainText(/Confirmed:/i, { timeout: 25_000 });
      await hPanel.getByRole('button', { name: /More options and details/i }).click();
      await hPanel.getByRole('button', { name: /Cancel stay \(guest gets a full refund\)/i }).click();
      await hPage.getByTestId('confirm-cancel-booking-btn').click();
      await waitForEscrowPanelText(hPage, 'host', /Cancelled: guest refunded in full/i, 45_000, hostCancelReq);

      await navigateView(gPage, 'Wallet');
      await expect(async () => {
        const bal = await queryConductorBalances('0');
        if (bal.guest === beforeGbp.guest && bal.openLocksTotal === beforeGbp.openLocksTotal) {
          return;
        }
        const gCollect2 = gPage.getByTestId('collect-pending-payments-btn');
        if ((await gCollect2.isVisible()) && (await gCollect2.isEnabled())) {
          await gCollect2.click();
          await expect(gPage.getByTestId('payout-collection-result')).toBeVisible({ timeout: 25_000 });
        } else {
          const refreshBtn = gPage.getByRole('button', { name: 'Refresh wallet balances and activity' });
          if (await refreshBtn.isEnabled()) {
            await refreshBtn.click();
            await expect(refreshBtn).toBeEnabled({ timeout: 10_000 });
          }
          if ((await gCollect2.isVisible()) && (await gCollect2.isEnabled())) {
            await gCollect2.click();
            await expect(gPage.getByTestId('payout-collection-result')).toBeVisible({ timeout: 25_000 });
          }
        }
        expect(await queryConductorBalances('0')).toEqual(beforeGbp);
      }).toPass({ timeout: 75_000, intervals: [2000] });
    } finally {
      await guestSession.context.close();
      await hostSession.context.close();
    }
  });

  test('Scenario L: Disputed booking holds locked funds and executor resolves with conserved split', async ({
    browser,
  }) => {
    const devnet = loadDevnetJson();
    const guestSession = await openGuestSession(browser);
    const opsSession = await openExecutorSession(browser);
    const gPage = guestSession.page;
    const oPage = opsSession.page;

    try {
      const beforeGbp = await queryConductorBalances('0');
      const reqHash = await triggerTestEscrowSetup({
        listingHash: devnet.network.exampleListing,
        nights: 2,
        startInDays: 62,
        currency: 'GBP',
      });

      await reviewBreakdownAndAuthorisePayment(gPage, '155 HHT-GBP', reqHash);
      await waitForEscrowPanelText(gPage, 'guest', /Confirmed: your payment is locked/i, 45_000, reqHash);

      // Guest opens dispute in EscrowPanel
      const gPanel = escrowPanelLocator(gPage, 'guest', reqHash);
      await gPanel.getByRole('button', { name: /More options and details/i }).click();
      await gPanel.getByRole('button', { name: /Report a problem \(dispute\)/i }).click();
      await gPanel.getByPlaceholder(/What went wrong/i).fill('Heating issue during stay');
      await gPanel.getByRole('button', { name: 'Open dispute' }).click();
      await confirmEscrowAction(gPanel, 'Open dispute');
      await waitForEscrowPanelText(gPage, 'guest', /Dispute open: funds held/i, 45_000, reqHash);

      // Executor resolves dispute via DevEscrowPanel (awarding 60 HHT-GBP to host; 90 back to guest; 5 fee)
      const devBtn = oPage.getByTestId('dev-escrow-panel').getByRole('button').first();
      await devBtn.click();
      const row = oPage.getByTestId('dev-escrow-panel').getByTestId('dev-booking-row').filter({
        hasText: reqHash.slice(0, 12),
      });
      await expect(row).toContainText('Disputed', { timeout: 25_000 });
      await row.getByPlaceholder(/host award/i).fill('60');
      const resolveBtn = row.getByRole('button', { name: 'Resolve dispute' });
      await resolveBtn.click();

      // Retry once if background executorLoop happened to hold the source chain head
      const resolvedInPanel = await row
        .getByText('Completed')
        .waitFor({ state: 'visible', timeout: 8000 })
        .then(() => true)
        .catch(() => false);
      if (!resolvedInPanel && (await resolveBtn.isVisible().catch(() => false))) {
        await resolveBtn.click();
      }

      await waitForBookingInTripsTab(gPage, 'Past', reqHash, /Dispute resolved/i, 45_000);

      // Collect payouts via Wallet for both guest (90) and host (60)
      await navigateView(gPage, 'Wallet');
      await expect(async () => {
        const cur = await queryConductorBalances('0');
        if (Number(cur.guest) - Number(beforeGbp.guest) === -65) return;
        const gCollect = gPage.getByTestId('collect-pending-payments-btn');
        if ((await gCollect.isVisible()) && (await gCollect.isEnabled())) {
          await gCollect.click();
          await expect(gPage.getByTestId('payout-collection-result')).toBeVisible({ timeout: 25_000 });
        } else {
          const refreshBtn = gPage.getByRole('button', { name: 'Refresh wallet balances and activity' });
          if (await refreshBtn.isEnabled()) {
            await refreshBtn.click();
            await expect(refreshBtn).toBeEnabled({ timeout: 10_000 });
          }
          if ((await gCollect.isVisible()) && (await gCollect.isEnabled())) {
            await gCollect.click();
            await expect(gPage.getByTestId('payout-collection-result')).toBeVisible({ timeout: 25_000 });
          }
        }
        const afterClick = await queryConductorBalances('0');
        expect(Number(afterClick.guest) - Number(beforeGbp.guest)).toBe(-65);
      }).toPass({ timeout: 75_000, intervals: [2000] });

      const hostSession = await openHostSession(browser);
      try {
        await navigateView(hostSession.page, 'Wallet');
        await expect(async () => {
          const cur = await queryConductorBalances('0');
          if (Number(cur.host) - Number(beforeGbp.host) === 60) return;
          const hCollect = hostSession.page.getByTestId('collect-pending-payments-btn');
          if ((await hCollect.isVisible()) && (await hCollect.isEnabled())) {
            await hCollect.click();
            await expect(hostSession.page.getByTestId('payout-collection-result')).toBeVisible({
              timeout: 25_000,
            });
          } else {
            const refreshBtn = hostSession.page.getByRole('button', { name: 'Refresh wallet balances and activity' });
            if (await refreshBtn.isEnabled()) {
              await refreshBtn.click();
              await expect(refreshBtn).toBeEnabled({ timeout: 10_000 });
            }
            if ((await hCollect.isVisible()) && (await hCollect.isEnabled())) {
              await hCollect.click();
              await expect(hostSession.page.getByTestId('payout-collection-result')).toBeVisible({
                timeout: 25_000,
              });
            }
          }
          const afterClick = await queryConductorBalances('0');
          expect(Number(afterClick.host) - Number(beforeGbp.host)).toBe(60);
        }).toPass({ timeout: 75_000, intervals: [2000] });
      } finally {
        await hostSession.context.close();
      }

      const afterGbp = await queryConductorBalances('0');
      // Guest paid 155, got 90 back -> -65; Host +60; Ops +5; -65 + 60 + 5 === 0
      expect(Number(afterGbp.guest) - Number(beforeGbp.guest)).toBe(-65);
      expect(Number(afterGbp.host) - Number(beforeGbp.host)).toBe(60);
      expect(Number(afterGbp.ops) - Number(beforeGbp.ops)).toBe(5);
      expect(afterGbp.openLocksTotal).toBe('0');
    } finally {
      await guestSession.context.close();
      await opsSession.context.close();
    }
  });

  test('Scenario I & M: Identity switching isolates wallet state & insufficient spending capacity alerts cleanly', async ({
    browser,
  }) => {
    const highPriceListing = await createLiveListingDirect({
      title: 'Luxury Sovereign Penthouse (Insufficient Test)',
      nightly: 600,
      currency: 'GBP',
    });
    const reqHash = await triggerTestEscrowSetup({
      listingHash: highPriceListing,
      nights: 2,
      startInDays: 72,
      currency: 'GBP',
    });

    const guestSession = await openGuestSession(browser);
    const gPage = guestSession.page;

    try {
      // Scenario M: 2 nights * 600 + 600 deposit + 5 fee = 1805 HHT-GBP (> remaining spending capacity)
      await navigateView(gPage, 'Trips');
      const panel = escrowPanelLocator(gPage, 'guest', reqHash);
      const breakdown = panel.getByTestId('escrow-payment-breakdown');
      await expect(breakdown).toBeVisible({ timeout: 30_000 });
      await expect(breakdown).toContainText('1,805 HHT-GBP');
      await expect(breakdown.getByRole('alert')).toContainText(/spending capacity is below/i);

      // Scenario I: Identity switching never leaks previous agent's wallet balances
      const guestBalances = await readWalletBalances(gPage);
      await gPage.goto('/?devnet=host');
      await expect(gPage.getByRole('banner')).toBeVisible({ timeout: 25_000 });
      const skipBtn = gPage.getByRole('button', { name: 'Skip welcome guide' });
      if (await skipBtn.waitFor({ state: 'visible', timeout: 5500 }).then(() => true).catch(() => false)) {
        await skipBtn.click();
      }
      const hostBalances = await readWalletBalances(gPage);
      expect(hostBalances['HHT-GBP'].ledgerBalance).not.toBe(guestBalances['HHT-GBP'].ledgerBalance);
    } finally {
      await guestSession.context.close();
    }
  });
});
