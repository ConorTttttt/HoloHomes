/**
 * Live browser E2E verification of Private Property Locations & Encrypted Guest Arrival UI
 * against real Holochain conductors (experimental DNA) + Unyt escrow.
 */
import { expect, test } from '@playwright/test';
import { connectAdmin, connectApp } from '../../unyt/lib/conductor.ts';
import { HoloHomesClient } from '../../unyt/lib/escrow.ts';
import { raw } from '../../unyt/lib/transactor.ts';
import {
  acceptBookingWithEscrow,
  discoverListing,
  escrowPanelLocator,
  loadDevnetJson,
  navigateView,
  openExecutorSession,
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

  test('host configures private address & codes, escrow locks, schedule & unrelated-party guards hold, guest decrypts Arrival Guide & acknowledges correction', async ({
    browser,
  }) => {
    const guestSession = await openGuestSession(browser);
    const hostSession = await openHostSession(browser);
    const gPage = guestSession.page;
    const hPage = hostSession.page;

    try {
      // 1. Host configures private address & access codes (default 48h before check-in schedule)
      await navigateView(hPage, 'Hosting');
      await expect(hPage.getByText('Example HoloHomes Cottage').first()).toBeVisible({ timeout: 25_000 });
      await hPage
        .locator('article', { hasText: 'Example HoloHomes Cottage' })
        .first()
        .getByRole('button', { name: /Check-in & arrival/ })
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
      // Keep default 48h release window first so stay ~16 days ahead keeps access code Scheduled
      await hostModal.getByLabel(/Hours before check-in/).fill('48');
      await hostModal.getByTestId('save-access-details-btn').click();
      await expect(hostModal.getByTestId('private-details-save-notice')).toBeVisible({ timeout: 20_000 });
      await hostModal.getByRole('button', { name: 'Close private property details' }).click();

      // 2. Guest inspects public listing — private street, postcode & access codes must NOT appear
      await discoverListing(gPage, 'Example HoloHomes Cottage', 'London');
      const publicBody = await gPage.locator('body').innerText();
      expect(publicBody).not.toContain('Fictional Example Lane');
      expect(publicBody).not.toContain('NW5 2XX');
      expect(publicBody).not.toContain('LIVE-4711');

      // One night (105 HHT): this spec runs after 01-05 on the same devnet, which leave the guest about
      // 175 HHT of its 1000 HHT test credit; the stay length does not matter to arrival information.
      await selectAvailableDatesAndRequestBooking(gPage, 1, 2, 'Live private arrival verification');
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
      // Earlier specs on the same devnet leave other Cottage trips (paid, with arrival information):
      // this booking is the Cottage trip waiting for payment. Everything below uses its hash.
      const newPanel = gPage
        .locator('article', { hasText: 'Example HoloHomes Cottage' })
        .locator('[data-testid="escrow-panel-guest"]')
        .filter({ hasText: /to confirm your stay/ });
      await expect(newPanel).toHaveCount(1, { timeout: 30_000 });
      const requestHash = (await newPanel.getAttribute('data-request-hash'))!;
      expect(requestHash).toBeTruthy();
      await gPage.getByTestId(`open-arrival-guide-${requestHash}`).click();
      const gGuide = gPage.getByTestId('guest-arrival-guide');
      await expect(gGuide).toBeVisible();
      await expect(gGuide.getByTestId('mock-arrival-badge')).toHaveCount(0);
      await expect(gGuide.getByTestId('guest-address-status-badge')).toHaveText('Waiting for payment');
      await expect(gGuide).not.toContainText('Fictional Example Lane');
      await expect(gGuide).not.toContainText('LIVE-4711');
      await gGuide.getByRole('button', { name: 'Done' }).click();

      // 4. Guest pays into escrow and waits for lock
      await reviewBreakdownAndAuthorisePayment(gPage, undefined, requestHash);
      await waitForEscrowPanelText(gPage, 'guest', /Confirmed: your payment is locked/i, 90_000, requestHash);

      // 5. Guest opens Arrival Guide: address delivers, while 48h access code remains Scheduled
      await gPage.getByTestId(`open-arrival-guide-${requestHash}`).click();
      await expect(gGuide).toBeVisible();

      await expect
        .poll(
          async () => {
            if (await gGuide.getByTestId('arrival-exact-address').isVisible().catch(() => false)) {
              return true;
            }
            const askBtn = gGuide.getByTestId('ask-host-arrival-btn');
            if (await askBtn.isVisible({ timeout: 500 }).catch(() => false)) {
              await askBtn.click();
            } else {
              await gGuide.getByTestId('refresh-arrival-btn').click();
            }
            return await gGuide.getByTestId('arrival-exact-address').isVisible().catch(() => false);
          },
          { timeout: 90_000, intervals: [2000, 3000, 4000] },
        )
        .toBe(true);

      await expect(gGuide.getByTestId('arrival-exact-address')).toContainText('12 Fictional Example Lane');
      await expect(gGuide.getByTestId('guest-access-status-badge')).toHaveText('Scheduled');
      await expect(gGuide).not.toContainText('LIVE-4711');

      // 6. Unrelated 3rd devnet participant (holohomes-ops) cannot read private details or arrival info
      const dn = loadDevnetJson();
      const admin = await connectAdmin(dn.adminPort);
      try {
        const opsApp = await connectApp(admin, dn.appPort, 'holohomes-holohomes-ops');
        try {
          const opsHH = new HoloHomesClient(opsApp);
          await expect(
            opsHH.call('get_my_private_property_details', raw(dn.network.exampleListing)),
          ).rejects.toThrow(/Only the listing's host/i);
          await expect(
            opsHH.call('get_my_access_details', raw(dn.network.exampleListing)),
          ).rejects.toThrow(/Only the listing's host/i);
          await expect(
            opsHH.call('get_arrival_info', raw(requestHash!)),
          ).rejects.toThrow(/Only the booking's guest/i);
        } finally {
          await opsApp.client.close();
        }
      } finally {
        await admin.client.close().catch(() => {});
      }

      const opsSession = await openExecutorSession(browser);
      try {
        await discoverListing(opsSession.page, 'Example HoloHomes Cottage', 'London');
        const opsBody = await opsSession.page.locator('body').innerText();
        expect(opsBody).not.toContain('Fictional Example Lane');
        expect(opsBody).not.toContain('NW5 2XX');
        expect(opsBody).not.toContain('LIVE-4711');
      } finally {
        await opsSession.context.close();
      }

      // 7. Host widens access schedule to 720h before check-in -> guest now receives & reveals LIVE-4711
      await navigateView(hPage, 'Hosting');
      await hPage.getByRole('tab', { name: /^Listings/ }).click();
      await hPage
        .locator('article', { hasText: 'Example HoloHomes Cottage' })
        .first()
        .getByRole('button', { name: /Check-in & arrival/ })
        .click();
      await expect(hostModal).toBeVisible();
      await expect(hostModal.getByLabel('Key collection')).toHaveValue('Brass key safe by gate', {
        timeout: 15_000,
      });
      await hostModal.getByLabel(/Hours before check-in/).fill('720');
      await hostModal.getByTestId('save-access-details-btn').click();
      await expect(hostModal.getByTestId('private-details-save-notice')).toBeVisible({ timeout: 20_000 });
      await hostModal.getByRole('button', { name: 'Close private property details' }).click();

      await expect
        .poll(
          async () => {
            if (await gGuide.getByTestId('concealed-access-code').isVisible().catch(() => false)) {
              return true;
            }
            const askBtn2 = gGuide.getByTestId('ask-host-arrival-btn');
            if (await askBtn2.isVisible({ timeout: 500 }).catch(() => false)) {
              await askBtn2.click();
            } else {
              await gGuide.getByTestId('refresh-arrival-btn').click();
            }
            return await gGuide.getByTestId('concealed-access-code').isVisible().catch(() => false);
          },
          { timeout: 60_000, intervals: [2000, 3000, 4000] },
        )
        .toBe(true);
      await expect(gGuide.getByTestId('concealed-access-code')).toBeVisible();
      await gGuide.getByTestId('reveal-access-code-btn').click();
      await expect(gGuide.getByTestId('revealed-access-code')).toContainText('LIVE-4711');

      // 8. Host makes a material correction -> Guest acknowledges
      await hPage
        .locator('article', { hasText: 'Example HoloHomes Cottage' })
        .first()
        .getByRole('button', { name: /Check-in & arrival/ })
        .click();
      await expect(hostModal).toBeVisible();
      await hostModal.getByLabel('Property number').fill('14B');
      await hostModal.getByTestId('save-private-details-btn').click();
      await expect(hostModal.getByTestId('private-details-save-notice')).toBeVisible({ timeout: 20_000 });
      await hostModal.getByRole('button', { name: 'Close private property details' }).click();

      await expect
        .poll(
          async () => {
            if (await gGuide.getByTestId('arrival-correction-banner').isVisible().catch(() => false)) {
              return true;
            }
            await gGuide.getByTestId('refresh-arrival-btn').click();
            return await gGuide.getByTestId('arrival-correction-banner').isVisible().catch(() => false);
          },
          { timeout: 60_000, intervals: [2000, 3000, 4000] },
        )
        .toBe(true);
      await expect(gGuide.getByTestId('arrival-correction-banner')).toBeVisible();
      await gGuide.getByTestId('acknowledge-correction-btn').click();
      await expect(gGuide.getByTestId('arrival-correction-acknowledged')).toBeVisible({ timeout: 20_000 });
    } finally {
      await guestSession.context.close();
      await hostSession.context.close();
    }
  });
});
