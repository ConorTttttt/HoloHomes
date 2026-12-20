/**
 * Production-UI steps shared by the packaged desktop acceptance scripts
 * (e2e-packaged-desktop.mjs, e2e-demo-acceptance.mjs). Selectors are the ones verified by
 * e2e/tests/standalone-live-media.spec.ts and e2e/helpers/holohomes.ts.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const require = createRequire(import.meta.url);
/** Playwright from this checkout's e2e workspace (npm ci in e2e/). */
export const playwright = require(path.join(REPO, 'e2e', 'node_modules', '@playwright', 'test'));
export const { expect } = playwright;

/** Geocoding answers for the fictional test address (no request leaves the machine for it). */
export async function stubPhotonForLondon(page) {
  await page.route('https://photon.komoot.io/**', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [-0.1276, 51.5072] },
            properties: {
              name: 'Regent Canal Row',
              street: 'Fictional Regent Canal Row',
              city: 'London',
              country: 'United Kingdom',
              countrycode: 'GB',
              postcode: 'NW1 8XX',
              osm_type: 'W',
            },
          },
        ],
      }),
    }),
  );
}

export async function lifecycleOf(page) {
  return page.evaluate(async () => (window.__HH_DESKTOP__ ? await window.__HH_DESKTOP__.getLifecycle() : null));
}

/** Polls the window's lifecycle until it settles; returns every distinct stage picture seen on the way. */
export async function waitForLifecycle(page, { timeoutMs = 180_000, onSnapshot } = {}) {
  const t0 = Date.now();
  const seen = [];
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    const lc = await lifecycleOf(page).catch(() => null);
    if (lc) {
      const sig = lc.stages.map(s => `${s.id}:${s.status}`).join(' ');
      if (sig !== seen[seen.length - 1]?.sig) {
        seen.push({ atMs: Date.now() - t0, sig, phase: lc.phase });
        await onSnapshot?.(lc, Date.now() - t0);
      }
      last = lc;
      if (['ready', 'error', 'degraded', 'keyring_action_required'].includes(lc.phase)) break;
    }
    await page.waitForTimeout(250);
  }
  return { lifecycle: last, seen, ms: Date.now() - t0 };
}

export async function navigateView(page, label) {
  await page.locator('header').getByRole('button', { name: new RegExp(label, 'i') }).first().click();
}

export async function readAgentKeyFromAccount(page) {
  await navigateView(page, 'Account');
  const techBtn = page.getByRole('button', { name: /Technical identifiers/i }).first();
  await expect(techBtn).toBeVisible({ timeout: 20_000 });
  if ((await techBtn.getAttribute('aria-expanded')) !== 'true') await techBtn.click();
  const keyLoc = page.locator('text=/uhCAk[A-Za-z0-9_-]{20,}/').first();
  await expect(keyLoc).toBeVisible({ timeout: 15_000 });
  return (await keyLoc.innerText()).trim();
}

export async function readLedgerNumber(page, symbol) {
  await navigateView(page, 'Wallet');
  await expect(page.getByText('Wallet connected')).toBeVisible({ timeout: 150_000 });
  const refresh = page.getByRole('button', { name: 'Refresh wallet balances and activity' });
  await expect(refresh).toBeEnabled({ timeout: 30_000 });
  await refresh.click();
  await expect(refresh).toHaveText('Refresh', { timeout: 30_000 });
  const card = page.getByTestId(`currency-card-${symbol}`);
  await expect(card).toBeVisible({ timeout: 15_000 });
  return (await card.getByTestId('ledger-balance').innerText()).trim();
}

export async function collectUntilBalance(page, symbol, expectedText, timeout = 180_000) {
  await navigateView(page, 'Wallet');
  await expect(async () => {
    const refresh = page.getByRole('button', { name: 'Refresh wallet balances and activity' });
    if (await refresh.isEnabled().catch(() => false)) {
      await refresh.click();
      await expect(refresh).toHaveText('Refresh', { timeout: 25_000 });
    }
    const collectBtn = page.getByTestId('collect-pending-payments-btn');
    if ((await collectBtn.isVisible().catch(() => false)) && (await collectBtn.isEnabled().catch(() => false))) {
      await collectBtn.click();
      await expect(page.getByTestId('payout-collection-result')).toBeVisible({ timeout: 25_000 });
      await expect(refresh).toBeEnabled({ timeout: 20_000 });
      await refresh.click();
      await expect(refresh).toHaveText('Refresh', { timeout: 25_000 });
    }
    const bal = (await page.getByTestId(`currency-card-${symbol}`).getByTestId('ledger-balance').innerText()).trim();
    expect(bal).toBe(expectedText);
  }).toPass({ timeout, intervals: [2500] });
}

export function escrowPanelLocator(page, viewer, requestHash) {
  return requestHash
    ? page.locator(`[data-testid="escrow-panel-${viewer}"][data-request-hash="${requestHash}"]`)
    : page.getByTestId(`escrow-panel-${viewer}`).first();
}

export async function confirmEscrowAction(panel, label) {
  const dialog = panel.getByRole('alertdialog', { name: 'Confirm' });
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await dialog.getByRole('button', { name: `Confirm: ${label}` }).click();
}

export async function selectTripsTab(page, tab) {
  const labelMap = {
    Upcoming: /Upcoming & active/i,
    Requests: /^Requests/i,
    Past: /^Past/i,
    Cancelled: /Cancelled & expired/i,
  };
  await page.getByRole('tab', { name: labelMap[tab] }).click();
}

/** Searches around `hubLabel` until the listing appears (bounded), then opens it. */
export async function discoverListing(page, title, hubLabel = 'London', timeout = 180_000) {
  const listingHeading = page.getByRole('heading', { name: title }).first();
  await expect(async () => {
    await navigateView(page, 'Explore');
    const clearBtn = page.getByRole('button', { name: 'Clear destination' });
    if (await clearBtn.isVisible().catch(() => false)) {
      await clearBtn.click();
    } else {
      await page.locator('#search-destination').click();
    }
    await page.getByRole('button', { name: hubLabel, exact: true }).first().click();
    const expandBtn = page.getByRole('button', { name: /Expand to regional \(500 km\)/i });
    if (await expandBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
      await expandBtn.click();
    }
    await expect(listingHeading).toBeVisible({ timeout: 20_000 });
  }).toPass({ timeout, intervals: [3000] });
  await listingHeading.click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
}

/** True while `title` is visible in a fresh search (used to prove hide / show again). */
export async function listingVisibleInSearch(page, title, hubLabel = 'London') {
  await navigateView(page, 'Explore');
  const clearBtn = page.getByRole('button', { name: 'Clear destination' });
  if (await clearBtn.isVisible().catch(() => false)) await clearBtn.click();
  else await page.locator('#search-destination').click();
  await page.getByRole('button', { name: hubLabel, exact: true }).first().click();
  const expandBtn = page.getByRole('button', { name: /Expand to regional \(500 km\)/i });
  if (await expandBtn.isVisible({ timeout: 3000 }).catch(() => false)) await expandBtn.click();
  await page.waitForTimeout(1500);
  return page.getByRole('heading', { name: title }).first().isVisible().catch(() => false);
}

/**
 * Onboarding through the production wizard. If the window was started with --invite, the
 * invitation is already offered; otherwise it is pasted like a participant would.
 */
export async function onboardViaDesktop(page, networkJsonText, handle, displayName, focus, { screenshot } = {}) {
  await expect(page.getByTestId('onboarding-modal')).toBeVisible({ timeout: 60_000 });
  await screenshot?.('welcome');
  await page.getByTestId('onboarding-next-btn').click();
  await page.getByTestId('onboarding-handle-input').fill(handle);
  await page.getByTestId('onboarding-displayname-input').fill(displayName);
  await screenshot?.('identity');
  await page.getByTestId('onboarding-next-btn').click();

  const textInput = page.getByTestId('invite-text-input');
  await expect(textInput).toBeVisible({ timeout: 20_000 });
  // A window started with --invite offers the invitation already; give the status a moment to arrive.
  const preloaded = await expect
    .poll(async () => (await textInput.inputValue()).trim().length > 0, { timeout: 5000 })
    .toBe(true)
    .then(() => true, () => false);
  if (!preloaded) await textInput.fill(networkJsonText);
  await page.getByRole('button', { name: /Verify invitation/i }).click();
  const trustSummary = page.getByTestId('invite-trust-summary');
  await expect(trustSummary).toBeVisible({ timeout: 20_000 });
  await expect(trustSummary).toContainText(/(Experimental|Canonical) DNA verified/i);
  await screenshot?.('community');
  await page.getByTestId('onboarding-next-btn').click();

  const tProv = Date.now();
  await page.getByTestId('provision-wallet-btn').click();
  await expect(page.getByTestId('onboarding-step-badge')).toContainText('Step 5 of 6', { timeout: 240_000 });
  const provisionMs = Date.now() - tProv;
  await expect(page.getByTestId('test-credit-onboarding-card')).toContainText('Test credits active', { timeout: 90_000 });
  await screenshot?.('wallet');
  await page.getByTestId('onboarding-next-btn').click();
  await page.getByRole('radio', { name: new RegExp(focus, 'i') }).click();
  await page.getByTestId('onboarding-complete-btn').click();
  await expect(page.getByTestId('onboarding-modal')).toBeHidden();
  const agentKey = await readAgentKeyFromAccount(page);
  return { agentKey, provisionMs, invitePreloaded: preloaded };
}
