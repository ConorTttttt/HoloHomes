import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { navigateView, selectTripsTab, dismissWelcomeGuide } from '../helpers/holohomes.ts';

/**
 * Private messaging in the integrated UI (mock adapter): enquiries, booking conversations reached
 * from Trips and from the guest arrival guide, the inbox with its sync status, and identity
 * switching dropping every decrypted message. docs/PRIVATE_MESSAGING.md.
 */
// The seeded accepted trip, whose stay is over (it is listed under Past).
const ACCEPTED_TRIP = 'uhCkkMyTripAccepted000000000000000000000001';
const SEEDED_BODY = 'Hi Inês, we land at Humberto Delgado around 2pm. Is self check-in easy from the metro?';
const UNRELATED_AGENT = 'uhCAkUnrelatedGuest00000000000000000000000099';

async function openApp(context: BrowserContext, urlPath = '/'): Promise<Page> {
  const page = await context.newPage();
  await page.goto(urlPath);
  await expect(page.getByRole('banner')).toBeVisible({ timeout: 20_000 });
  await dismissWelcomeGuide(page, 5000);
  return page;
}

const drawer = (page: Page) => page.getByTestId('private-conversation');
/** The accepted trip's action row: the Arrival Guide button's parent, which also holds Messages. */
const tripActions = (page: Page) => page.getByTestId(`open-arrival-guide-${ACCEPTED_TRIP}`).locator('xpath=..');

async function switchAgent(page: Page, agent: string) {
  await page.evaluate((a) => {
    const helper = (window as unknown as { __HOLOHOMES_MOCK_TEST__?: { switchAgent: (x: string) => void } }).__HOLOHOMES_MOCK_TEST__;
    if (!helper) throw new Error('mock test hook missing');
    helper.switchAgent(a);
  }, agent);
}

test.describe('Private messaging (mock)', () => {
  test('a booking conversation opens from Trips and from the arrival guide, privately, with its history', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    try {
      const page = await openApp(context);
      await navigateView(page, 'Trips');
      await selectTripsTab(page, 'Past');
      await tripActions(page).getByRole('button', { name: /^Messages/ }).click();
      await expect(drawer(page)).toBeVisible();
      await expect(drawer(page).getByTestId('private-indicator')).toBeVisible();
      await expect(drawer(page)).toContainText(SEEDED_BODY);

      // Send a private message; it shows a delivery state, never a plaintext fallback.
      await drawer(page).getByLabel('Message text').fill('Arriving at 3pm, thanks!');
      await drawer(page).getByRole('button', { name: 'Send message' }).click();
      await expect(drawer(page).getByTestId('private-message').filter({ hasText: 'Arriving at 3pm, thanks!' })).toBeVisible();
      await drawer(page).getByRole('button', { name: 'Close messages drawer' }).click();
      await expect(drawer(page)).toBeHidden();

      // The arrival guide's "Contact host" opens the same private booking conversation.
      await page.getByTestId(`open-arrival-guide-${ACCEPTED_TRIP}`).click();
      await expect(page.getByTestId('guest-arrival-guide')).toBeVisible();
      await page.getByTestId('arrival-contact-host-btn').click();
      await expect(page.getByTestId('guest-arrival-guide')).toBeHidden();
      await expect(drawer(page)).toBeVisible();
      await expect(drawer(page)).toContainText('Arriving at 3pm, thanks!');
    } finally {
      await context.close();
    }
  });

  test('the inbox lists conversations with when they were last checked and a Check now action', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    try {
      const page = await openApp(context);
      await navigateView(page, 'Messages');
      await expect(page.getByTestId('conversation-row').first()).toBeVisible();
      const status = page.getByTestId('messages-sync-status');
      await expect(status).toContainText(/Checked for new messages at/);
      await status.getByRole('button', { name: 'Check now' }).click();
      await expect(status.getByRole('button', { name: /Check now|Checking/ })).toBeVisible();
      await expect(page.getByTestId('messages-catching-up')).toBeHidden();
      // Listing context only: no message text is shown in the list.
      await expect(page.getByTestId('messages-inbox')).not.toContainText(SEEDED_BODY);
    } finally {
      await context.close();
    }
  });

  test('switching identity closes the conversation and drops every decrypted message', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    try {
      const page = await openApp(context);
      await navigateView(page, 'Trips');
      await selectTripsTab(page, 'Past');
      await tripActions(page).getByRole('button', { name: /^Messages/ }).click();
      await expect(drawer(page)).toContainText(SEEDED_BODY);

      await switchAgent(page, UNRELATED_AGENT);
      await expect(drawer(page)).toBeHidden();
      // A new identity gets its own welcome guide.
      await dismissWelcomeGuide(page, 5000);
      await expect(page.locator('body')).not.toContainText(SEEDED_BODY);
      await navigateView(page, 'Messages');
      await expect(page.getByTestId('messages-inbox')).toBeVisible();
      await expect(page.getByTestId('conversation-row')).toHaveCount(0);
      // Nothing decrypted is kept in browser storage either.
      const stored = await page.evaluate(() => JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage }));
      expect(stored).not.toContain('Humberto Delgado');
      expect(stored).not.toContain('Arriving at 3pm');
    } finally {
      await context.close();
    }
  });
});
