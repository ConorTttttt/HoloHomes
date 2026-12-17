import { expect, test } from '@playwright/test';
import { navigateView, openMockSession } from '../helpers/holohomes.ts';

test.describe('Mock / Browser Preview Wallet & Onboarding (no devnet)', () => {
  test('default browser session shows onboarding and honest no_wallet state without mock balances', async ({
    browser,
  }) => {
    const { context, page } = await openMockSession(browser);
    try {
      await expect(page.getByRole('heading', { name: /Welcome to peer-to-peer stays/i })).toBeVisible();
      await page.getByRole('button', { name: 'Skip welcome guide' }).click();

      await navigateView(page, 'Wallet');
      await expect(page.getByText('No Unyt wallet connected in this session')).toBeVisible();
      await expect(page.getByTestId('currency-card-HHT-GBP')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('explicit walletScenario query parameter renders labeled mock scenario only in preview mode', async ({
    browser,
  }) => {
    const { context, page } = await openMockSession(browser, '?walletScenario=multi-currency');
    try {
      await expect(page.getByText(/Preview mode: viewing simulated wallet scenario/i)).toBeVisible();
      await expect(page.getByTestId('currency-card-HHT-GBP')).toContainText('520.5 HHT-GBP');
      await expect(page.getByTestId('currency-card-HHT-EUR')).toContainText('340 HHT-EUR');
      await expect(page.getByTestId('currency-card-HHT-USD')).toContainText('185.25 HHT-USD');

      // Exiting preview returns to honest disconnected state
      await page.getByRole('button', { name: /Exit preview/i }).click();
      await expect(page.getByText('No Unyt wallet connected in this session')).toBeVisible();
    } finally {
      await context.close();
    }
  });
});
