import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { connectAdmin, connectApp } from '../../unyt/lib/conductor.ts';
import { HoloHomesClient, runExecutorPass } from '../../unyt/lib/escrow.ts';
import { reconcilePayouts, verifiedHistory } from '../../unyt/lib/recovery.ts';
import { UnytClient, addAmounts, b64, raw, unitAmount } from '../../unyt/lib/transactor.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const DEVNET_JSON_PATH = path.join(
  process.env.HOLOHOMES_DEVNET_DIR ? path.resolve(process.env.HOLOHOMES_DEVNET_DIR) : path.join(REPO_ROOT, 'unyt', '.devnet'),
  'devnet.json',
);
// The documentation's screenshots by default; scripts/e2e.sh writes a run's own elsewhere.
export const SCREENSHOTS_DIR = process.env.HOLOHOMES_SCREENSHOTS_DIR
  ? path.resolve(process.env.HOLOHOMES_SCREENSHOTS_DIR)
  : path.join(REPO_ROOT, 'docs', 'screenshots');

export interface AgentSession {
  context: BrowserContext;
  page: Page;
}

export interface WalletCardReading {
  symbol: string;
  ledgerBalance: string;
  spendingPower: string | null;
  heldInEscrow: string;
  pendingRefunds: string;
  pendingHostPayouts: string;
  readyToCollect: string | null;
}

export function loadDevnetJson(): {
  adminPort: number;
  appPort: number;
  network: {
    name: string;
    currencies: Array<{ symbol: string; fiat: string; index: string; name: string; testOnly: boolean }>;
    codeTemplate: string;
    executor: string;
    exampleListing: string;
    exampleListingEur: string;
  };
  agents: Record<string, { pubKey: string }>;
} {
  return JSON.parse(readFileSync(DEVNET_JSON_PATH, 'utf8'));
}

async function waitVisible(locator: ReturnType<Page['locator']>, timeout = 5000): Promise<boolean> {
  return locator
    .waitFor({ state: 'visible', timeout })
    .then(() => true)
    .catch(() => false);
}

async function dismissOnboardingIfOpen(page: Page): Promise<void> {
  const skipBtn = page.getByRole('button', { name: 'Skip welcome guide' });
  if (await waitVisible(skipBtn, 6000)) {
    await skipBtn.click();
    await expect(skipBtn).toBeHidden();
  }
}

export async function openDevnetSession(
  browser: Browser,
  agentName: 'guest' | 'host' | 'holohomes-ops',
  opts: {
    /** Context options, e.g. a phone viewport. */
    context?: Parameters<Browser['newContext']>[0];
    /** Runs before the page loads (e.g. to route its WebSockets). */
    beforeLoad?: (page: Page) => Promise<void>;
  } = {},
): Promise<AgentSession> {
  const context = await browser.newContext(opts.context ?? { viewport: { width: 1360, height: 900 } });
  const page = await context.newPage();
  await opts.beforeLoad?.(page);
  await page.goto(`/?devnet=${agentName}`);
  await expect(page.getByRole('banner')).toBeVisible({ timeout: 30_000 });
  await dismissOnboardingIfOpen(page);
  return { context, page };
}

export const openGuestSession = (browser: Browser) => openDevnetSession(browser, 'guest');
export const openHostSession = (browser: Browser) => openDevnetSession(browser, 'host');
export const openExecutorSession = (browser: Browser) => openDevnetSession(browser, 'holohomes-ops');

export async function openMockSession(
  browser: Browser,
  query = '',
): Promise<AgentSession> {
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const page = await context.newPage();
  await page.goto(`/${query}`);
  await expect(page.getByRole('banner')).toBeVisible({ timeout: 20_000 });
  return { context, page };
}

export async function navigateView(
  page: Page,
  view: 'Explore' | 'Trips' | 'Messages' | 'Hosting' | 'Wallet' | 'Account',
): Promise<void> {
  const banner = page.getByRole('banner');
  if (view === 'Account') {
    // A phone has no Account button in its header: it is a tab in the bottom bar.
    const tab = page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('button', { name: 'Account' });
    if (await tab.isVisible()) {
      await tab.click();
      return;
    }
    await banner.getByRole('button', { name: /Account/i }).click();
    return;
  }
  if (view === 'Hosting') {
    await banner.getByRole('button', { name: /Hosting/i }).click();
    return;
  }
  await banner.getByRole('button', { name: new RegExp(`^${view}`, 'i') }).first().click();
}

export async function discoverListing(
  page: Page,
  title: string,
  hubLabel = 'London',
): Promise<void> {
  const listingHeading = page.getByRole('heading', { name: title }).first();
  // A search is one query. On a multi-conductor network a listing published moments ago may reach this
  // participant after that query, so the search is repeated (bounded) rather than waited on once.
  await expect(async () => {
    await navigateView(page, 'Explore');
    const clearBtn = page.getByRole('button', { name: 'Clear destination' });
    if (await waitVisible(clearBtn, 2000)) {
      await clearBtn.click();
    } else {
      await page.locator('#search-destination').click();
    }
    await page.getByRole('button', { name: hubLabel, exact: true }).first().click();

    const expandBtn = page.getByRole('button', { name: /Expand to regional \(500 km\)/i });
    if (await waitVisible(expandBtn, 4000)) {
      await expandBtn.click();
    }
    await expect(listingHeading).toBeVisible({ timeout: 25_000 });
  }).toPass({ timeout: Number(process.env.HH_DISCOVERY_TIMEOUT_MS ?? 90_000), intervals: [2000] });
  await listingHeading.click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
}

/**
 * Picks consecutive open dates in the property availability calendar starting at `offsetIndex`
 * available days from the first selectable day, then submits the booking request.
 */
export async function selectAvailableDatesAndRequestBooking(
  page: Page,
  nights = 3,
  offsetDays = 10,
  message = 'E2E automated stay request',
): Promise<{ checkInIso: string; checkOutIso: string }> {
  const calendar = page.getByTestId('property-availability-calendar');
  await expect(calendar).toBeVisible();

  // Advance one month forward so check-in is safely in the future beyond payment/cancel deadlines
  const nextMonthBtn = page.getByRole('button', { name: 'Next availability month' });
  await nextMonthBtn.click();

  const enabledDays = calendar.locator('button:not([disabled])');
  const count = await enabledDays.count();
  const startIdx = Math.min(offsetDays, Math.max(0, count - nights - 2));
  const checkInBtn = enabledDays.nth(startIdx);
  const checkOutBtn = enabledDays.nth(startIdx + nights);

  const checkInLabel = (await checkInBtn.getAttribute('aria-label')) ?? '';
  const checkOutLabel = (await checkOutBtn.getAttribute('aria-label')) ?? '';
  const checkInIso = checkInLabel.slice(0, 10);
  const checkOutIso = checkOutLabel.slice(0, 10);

  await checkInBtn.click();
  await checkOutBtn.click();

  // Ensure authoritative listing escrow quote (v1 or v2 GuestTerms) is rendered when live Unyt is active
  await expect(
    page.getByTestId('listing-escrow-quote').or(page.getByText(/Escrow required ·/i)).first(),
  ).toBeVisible({ timeout: 20_000 });

  const noteBox = page.getByPlaceholder('Introduce yourself and share your arrival plans...');
  await noteBox.fill(message);

  return { checkInIso, checkOutIso };
}

export async function submitBookingRequest(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Request Booking/i }).click();
  await expect(page.getByRole('button', { name: 'View in My Trips' })).toBeVisible({ timeout: 25_000 });
}

export async function selectTripsTab(
  page: Page,
  tab: 'Upcoming' | 'Requests' | 'Past' | 'Cancelled',
): Promise<void> {
  const labelMap = {
    Upcoming: /^Upcoming\b/i,
    Requests: /^Requests/i,
    Past: /^Past/i,
    Cancelled: /Cancelled & expired/i,
  };
  await page.getByRole('tab', { name: labelMap[tab] }).click();
}

export function escrowPanelLocator(page: Page, viewer: 'guest' | 'host', requestHash?: string) {
  return requestHash
    ? page.locator(`[data-testid="escrow-panel-${viewer}"][data-request-hash="${requestHash}"]`)
    : page.getByTestId(`escrow-panel-${viewer}`).first();
}

export async function acceptBookingWithEscrow(
  hostPage: Page,
  listingTitle: string,
): Promise<void> {
  await navigateView(hostPage, 'Hosting');
  await hostPage.getByRole('tab', { name: /Requests/i }).click();

  const requestCard = hostPage.locator('article', { hasText: listingTitle }).first();
  await expect(requestCard).toBeVisible({ timeout: 30_000 });
  const acceptBtn = requestCard.getByRole('button', { name: /Accept agreed terms|Accept with HHT escrow/i }).first();
  await expect(acceptBtn).toBeEnabled({ timeout: 15_000 });
  await acceptBtn.click();

  // Wait for it to appear under Bookings with escrow panel
  await expect(
    hostPage.getByTestId('escrow-panel-host').first(),
  ).toBeVisible({ timeout: 30_000 });
}

export async function reviewBreakdownAndAuthorisePayment(
  guestPage: Page,
  expectedTotalText?: string,
  requestHash?: string,
): Promise<void> {
  await navigateView(guestPage, 'Trips');
  await selectTripsTab(guestPage, 'Upcoming');
  const escrowPanel = requestHash
    ? escrowPanelLocator(guestPage, 'guest', requestHash)
    : guestPage
        .locator('[data-testid="escrow-panel-guest"]')
        .filter({ has: guestPage.getByTestId('escrow-payment-breakdown') })
        .first();
  await expect(escrowPanel).toBeVisible({ timeout: 30_000 });

  const breakdown = escrowPanel.getByTestId('escrow-payment-breakdown');
  await expect(breakdown).toBeVisible({ timeout: 20_000 });
  if (expectedTotalText) {
    await expect(breakdown).toContainText(expectedTotalText);
  }

  const payBtn = escrowPanel.getByRole('button', { name: /^Pay / });
  await expect(payBtn).toBeEnabled();
  await payBtn.click();
  await confirmEscrowAction(escrowPanel, 'Pay');
}

/**
 * Financial actions in the escrow panel (pay, check out, open a dispute, resume a payment) ask
 * for an explicit confirmation first; this gives it.
 */
export async function confirmEscrowAction(panel: Locator, label: string): Promise<void> {
  const dialog = panel.getByRole('alertdialog', { name: 'Confirm' });
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await dialog.getByRole('button', { name: `Confirm: ${label}` }).click();
}

export async function waitForEscrowPanelText(
  page: Page,
  viewer: 'guest' | 'host',
  pattern: RegExp,
  timeout = 45_000,
  requestHash?: string,
): Promise<void> {
  const panel = escrowPanelLocator(page, viewer, requestHash);
  await expect(panel).toContainText(pattern, { timeout });
}

export async function waitForBookingInTripsTab(
  page: Page,
  tab: 'Upcoming' | 'Requests' | 'Past' | 'Cancelled',
  requestHash: string,
  pattern: RegExp,
  timeout = 45_000,
): Promise<void> {
  await expect(async () => {
    await selectTripsTab(page, tab);
    const panel = escrowPanelLocator(page, 'guest', requestHash);
    await expect(panel).toBeVisible({ timeout: 2000 });
    await expect(panel).toContainText(pattern, { timeout: 2000 });
  }).toPass({ timeout });
}

export async function readWalletBalances(
  page: Page,
): Promise<Record<string, WalletCardReading>> {
  await navigateView(page, 'Wallet');
  await expect(page.getByText('Wallet connected')).toBeVisible({ timeout: 25_000 });
  // Read what the wallet shows after a refresh that started now, not a snapshot from its last
  // poll (up to 5 s old, and older while a refresh is running): wait for any refresh in flight,
  // start one, and read once it has finished.
  const refresh = page.getByRole('button', { name: 'Refresh wallet balances and activity' });
  await expect(refresh).toBeEnabled({ timeout: 30_000 });
  await refresh.click();
  await expect(refresh).toHaveText('Refresh', { timeout: 30_000 });

  const cards = page.locator('[data-testid^="currency-card-"]');
  const count = await cards.count();
  const readings: Record<string, WalletCardReading> = {};

  for (let i = 0; i < count; i++) {
    const card = cards.nth(i);
    const symbol = (await card.getAttribute('data-currency')) ?? '';
    const ledgerBalance = (await card.getByTestId('ledger-balance').innerText()).trim();
    const spendingLoc = card.getByTestId('spending-power');
    const spendingPower = (await spendingLoc.count()) > 0 ? (await spendingLoc.innerText()).trim() : null;
    const heldInEscrow = (await card.getByTestId('held-in-escrow').innerText()).trim();
    const pendingRefunds = (await card.getByTestId('pending-refunds').innerText()).trim();
    const pendingHostPayouts = (await card.getByTestId('pending-host-payouts').innerText()).trim();
    const readyLoc = card.getByTestId('ready-to-collect');
    const readyToCollect = (await readyLoc.count()) > 0 ? (await readyLoc.innerText()).trim() : null;

    readings[symbol] = {
      symbol,
      ledgerBalance,
      spendingPower,
      heldInEscrow,
      pendingRefunds,
      pendingHostPayouts,
      readyToCollect,
    };
  }

  return readings;
}

export async function collectPendingPaymentsInWallet(page: Page): Promise<void> {
  await navigateView(page, 'Wallet');
  const card = page.getByTestId('pending-payouts-card');
  await expect(card).toBeVisible({ timeout: 30_000 });
  const btn = page.getByTestId('collect-pending-payments-btn');
  await expect(btn).toBeEnabled();
  await btn.click();
  await expect(page.getByTestId('payout-collection-result')).toBeVisible({ timeout: 30_000 });
}

/**
 * Queries the live Unyt conductor directly via AdminWebsocket to read authoritative
 * per-unit ledger balances and verify zero-sum mutual-credit conservation:
 *   guest + host + ops + openLocked === 0
 */
export async function queryConductorBalances(unitIndex = '0'): Promise<{
  guest: string;
  host: string;
  ops: string;
  openLocksTotal: string;
}> {
  const dn = loadDevnetJson();
  const admin = await connectAdmin(dn.adminPort);
  const clients: Array<{ client: { close: () => Promise<void> } }> = [];
  try {
    const gApp = await connectApp(admin, dn.appPort, 'unyt-guest');
    const hApp = await connectApp(admin, dn.appPort, 'unyt-host');
    const oApp = await connectApp(admin, dn.appPort, 'unyt-holohomes-ops');
    const opsHhApp = await connectApp(admin, dn.appPort, 'holohomes-holohomes-ops');
    clients.push(gApp as never, hApp as never, oApp as never, opsHhApp as never);

    const guestUnyt = new UnytClient(gApp);
    const hostUnyt = new UnytClient(hApp);
    const opsUnyt = new UnytClient(oApp);
    const opsHH = new HoloHomesClient(opsHhApp);

    const [gLed, hLed, oLed, work] = await Promise.all([
      guestUnyt.getLedger(),
      hostUnyt.getLedger(),
      opsUnyt.getLedger(),
      opsHH.getEscrowWork(),
    ]);

    let lockedMicros = 0n;
    for (const v of work) {
      if (String(v.terms.unit_index) !== unitIndex) continue;
      if (
        v.state.payment_status === 'FundsLocked' ||
        v.state.payment_status === 'SettlementPending' ||
        v.state.payment_status === 'Disputed'
      ) {
        const wholeFrac = v.terms.total.split('.');
        const frac = (wholeFrac[1] ?? '').padEnd(6, '0').slice(0, 6);
        lockedMicros += BigInt(wholeFrac[0]) * 1_000_000n + BigInt(frac);
      }
    }

    const whole = lockedMicros / 1_000_000n;
    const frac = (lockedMicros % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
    const openLocksTotal = `${whole}${frac ? `.${frac}` : ''}`;

    return {
      guest: unitAmount(gLed.balance, unitIndex),
      host: unitAmount(hLed.balance, unitIndex),
      ops: unitAmount(oLed.balance, unitIndex),
      openLocksTotal,
    };
  } finally {
    await Promise.allSettled(clients.map(c => c.client.close()));
    await admin.client.close().catch(() => {});
  }
}

/** One receiver's payouts from one booking, as its own conductor reports them (no private data). */
export interface PayoutDiagnostic {
  booking: string;
  unit: string;
  receiver: 'guest' | 'host' | 'fee';
  authorised_total: string;
  outcome: string | null;
  locked: string;
  expected: string;
  outstanding: string;
  states: string[];
  receipts_complete: boolean;
}

/**
 * Reads, from each receiver's own conductor, whether every verified payout of each booking has
 * been collected (a Receipt on the receiver's own Unyt chain). Moves no money.
 * docs/FINANCIAL_RECONCILIATION.md.
 */
export async function readSettlementReconciliation(requestHashes: string[]): Promise<{ reconciled: boolean; at_ms: number; payouts: PayoutDiagnostic[] }> {
  const dn = loadDevnetJson();
  const admin = await connectAdmin(dn.adminPort);
  const clients: Array<{ client: { close: () => Promise<void> } }> = [];
  try {
    const gApp = await connectApp(admin, dn.appPort, 'unyt-guest');
    const hApp = await connectApp(admin, dn.appPort, 'unyt-host');
    const oApp = await connectApp(admin, dn.appPort, 'unyt-holohomes-ops');
    const opsHhApp = await connectApp(admin, dn.appPort, 'holohomes-holohomes-ops');
    clients.push(gApp as never, hApp as never, oApp as never, opsHhApp as never);
    const unyt = { guest: new UnytClient(gApp), host: new UnytClient(hApp), fee: new UnytClient(oApp) };
    const opsHH = new HoloHomesClient(opsHhApp);
    const payouts: PayoutDiagnostic[] = [];
    let reconciled = true;
    for (const req of requestHashes) {
      const view = await opsHH.getBookingPayment(raw(req));
      if (!view) {
        reconciled = false;
        continue;
      }
      const runs = await verifiedHistory({ unyt: unyt.fee }, view);
      const settledRun = [...runs].reverse().find(r => r.outcome !== 'locked') ?? null;
      if (!settledRun) reconciled = false;
      const keys = { guest: view.guest, host: view.host, fee: view.terms.fee_receiver };
      for (const receiver of ['guest', 'host', 'fee'] as const) {
        const r = await reconcilePayouts({ unyt: unyt[receiver] }, view, keys[receiver], runs);
        if (!r.reconciled || !r.receipts_complete) reconciled = false;
        payouts.push({
          booking: req.slice(0, 12),
          unit: String(view.terms.unit_index),
          receiver,
          authorised_total: view.terms.total,
          outcome: settledRun?.outcome ?? null,
          locked: runs.length ? runs[runs.length - 1].locked : '0',
          expected: r.claims.reduce((sum, c) => addAmounts(sum, c.amount), '0'),
          outstanding: r.outstanding,
          states: r.claims.map(c => c.state),
          receipts_complete: r.receipts_complete,
        });
      }
    }
    return { reconciled, at_ms: Date.now(), payouts };
  } finally {
    await Promise.allSettled(clients.map(c => c.client.close()));
    await admin.client.close().catch(() => {});
  }
}

/**
 * Waits until every receiver of every booking has collected its settlement payout: the host's
 * entitlement, the guest's deposit return and the fee. The condition is the authoritative
 * financial outcome, not a wallet refresh or a timer; on timeout it fails with the diagnostics.
 */
export async function waitForSettlementReconciled(requestHashes: string[], timeoutMs = 120_000) {
  const t0 = Date.now();
  let last: Awaited<ReturnType<typeof readSettlementReconciliation>> | null = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await readSettlementReconciliation(requestHashes).catch(() => last);
    if (last?.reconciled) return { ...last, waited_ms: Date.now() - t0 };
    await new Promise(r => setTimeout(r, 1000));
  }
  throw new Error(`settlement not reconciled within ${timeoutMs} ms: ${JSON.stringify(last?.payouts ?? null)}`);
}

export async function runSingleExecutorPass(): Promise<void> {
  const dn = loadDevnetJson();
  const admin = await connectAdmin(dn.adminPort);
  const clients: Array<{ client: { close: () => Promise<void> } }> = [];
  try {
    const hhApp = await connectApp(admin, dn.appPort, 'holohomes-holohomes-ops');
    const unytApp = await connectApp(admin, dn.appPort, 'unyt-holohomes-ops');
    clients.push(hhApp as never, unytApp as never);
    const opsHH = new HoloHomesClient(hhApp);
    const opsUnyt = new UnytClient(unytApp);
    const services = await opsHH.getEscrowServices();
    const svc = services.find(s => s.service.code_template === dn.network.codeTemplate)?.service;
    if (svc) {
      await runExecutorPass({ hh: opsHH, unyt: opsUnyt, service: svc });
    }
  } finally {
    await Promise.allSettled(clients.map(c => c.client.close()));
    await admin.client.close().catch(() => {});
  }
}

export async function createLiveListingDirect(opts: {
  title: string;
  nightly: number;
  currency: 'GBP' | 'EUR' | 'USD';
  lat?: number;
  lng?: number;
  securityDeposit?: string;
  timeZone?: string;
  checkInMinutes?: number;
  /** hh-pricing-v2 rules: weekend_multiplier, cleaning_fee, discounts, custom_day_prices. */
  rules?: Record<string, unknown>;
}): Promise<string> {
  const dn = loadDevnetJson();
  const admin = await connectAdmin(dn.adminPort);
  const clients: Array<{ client: { close: () => Promise<void> } }> = [];
  try {
    const hostApp = await connectApp(admin, dn.appPort, 'holohomes-host');
    clients.push(hostApp as never);
    const hostHH = new HoloHomesClient(hostApp);
    const rec = (await hostHH.call('create_listing', {
      title: opts.title,
      description: `E2E test listing in ${opts.currency}.`,
      location: { lat: opts.lat ?? 51.5245, lng: opts.lng ?? -0.0754 },
      max_guests: 4,
      nightly_price: opts.nightly,
      currency: opts.currency,
      cancellation_policy: 'Flexible',
      property_type: 'House',
      bedrooms: 2,
      beds: 2,
      bathrooms: 1,
      amenities: ['Wifi', 'Kitchen'],
      host_name: 'Test host',
      ...(opts.rules ?? {}),
    })) as { signed_action: { hashed: { hash: Uint8Array } } };
    const listingHash = rec.signed_action.hashed.hash;
    const services = await hostHH.getEscrowServices();
    const svc = services.find(s => s.service.currency === `HHT-${opts.currency}` && s.service.code_template === dn.network.codeTemplate)
      ?? services.find(s => s.service.currency === `HHT-${opts.currency}`);
    if (svc) {
      await hostHH.call('set_booking_policy', {
        listing_hash: listingHash,
        time_zone: opts.timeZone ?? 'Europe/London',
        check_in_minutes: opts.checkInMinutes ?? 15 * 60,
        check_out_minutes: 11 * 60,
        payment: 'Escrow',
        security_deposit: opts.securityDeposit ?? String(opts.nightly),
        cancellation_policy: 'Flexible',
        acceptance: 'Manual',
        conditions: { min_notice_minutes: 0, min_nights: 1, max_nights: 30, max_guests: 4 },
        escrow_service: svc.service_hash,
        inspection_hours: 24,
      });
    }
    return b64(listingHash);
  } finally {
    await Promise.allSettled(clients.map(c => c.client.close()));
    await admin.client.close().catch(() => {});
  }
}

export async function triggerTestEscrowSetup(opts: {
  listingHash: string;
  nights: number;
  startInDays: number;
  currency: 'GBP' | 'EUR' | 'USD';
}): Promise<string> {
  const dn = loadDevnetJson();
  const admin = await connectAdmin(dn.adminPort);
  const clients: Array<{ client: { close: () => Promise<void> } }> = [];
  try {
    const gApp = await connectApp(admin, dn.appPort, 'holohomes-guest');
    const hApp = await connectApp(admin, dn.appPort, 'holohomes-host');
    clients.push(gApp as never, hApp as never);
    const guestHH = new HoloHomesClient(gApp);
    const hostHH = new HoloHomesClient(hApp);
    const DAY = 86_400_000_000;
    const checkIn = Math.floor((Date.now() * 1000) / DAY + opts.startInDays) * DAY;
    const checkOut = checkIn + opts.nights * DAY;
    const services = await hostHH.getEscrowServices();
    const svc = services.find(s => s.service.currency === `HHT-${opts.currency}` && s.service.code_template === dn.network.codeTemplate)
      ?? services.find(s => s.service.currency === `HHT-${opts.currency}`)!;
    const policy = (await guestHH.call<{ revision: Uint8Array } | null>('get_booking_policy', raw(opts.listingHash)).catch(() => null))
      ?? (await hostHH.call<{ revision: Uint8Array } | null>('get_booking_policy', raw(opts.listingHash)));
    if (policy) {
      const q = await guestHH.call<{ money: { guest_total: string } | null }>('quote_booking_v2', {
        listing_hash: raw(opts.listingHash),
        check_in: checkIn,
        check_out: checkOut,
        guests: 2,
        offer: null,
        escrow_service_hash: svc.service_hash,
      });
      const req = await guestHH.call<{ request_hash: Uint8Array }>('request_booking_v2', {
        listing_hash: raw(opts.listingHash),
        check_in: checkIn,
        check_out: checkOut,
        guests: 2,
        message: 'Scenario booking',
        policy_revision: policy.revision,
        max_guest_total: q.money?.guest_total ?? '999999',
        offer: null,
      });
      await hostHH.call('accept_booking_v2', {
        request_hash: req.request_hash,
        escrow_service_hash: svc.service_hash,
        note: 'Accepted for scenario',
      });
      return b64(req.request_hash);
    }
    const req = (await guestHH.call('request_booking', {
      listing_hash: raw(opts.listingHash),
      check_in: checkIn,
      check_out: checkOut,
      guests: 2,
      message: 'Scenario booking',
    })) as { signed_action: { hashed: { hash: Uint8Array } } };
    const reqHash = req.signed_action.hashed.hash;
    await hostHH.acceptWithEscrow({ request_hash: reqHash, escrow_service_hash: svc.service_hash });
    return b64(reqHash);
  } finally {
    await Promise.allSettled(clients.map(c => c.client.close()));
    await admin.client.close().catch(() => {});
  }
}

/** The host changes a listing's price (hh-pricing-v2 fields), as the host's own client would. */
export async function updateListingPricingDirect(
  listingHash: string,
  changes: Record<string, unknown>,
  title: string,
): Promise<void> {
  const dn = loadDevnetJson();
  const admin = await connectAdmin(dn.adminPort);
  const clients: Array<{ client: { close: () => Promise<void> } }> = [];
  try {
    const hostApp = await connectApp(admin, dn.appPort, 'holohomes-host');
    clients.push(hostApp as never);
    const hostHH = new HoloHomesClient(hostApp);
    const latest = (await hostHH.call('get_listing', raw(listingHash))) as { signed_action: { hashed: { hash: Uint8Array } } };
    await hostHH.call('update_listing', {
      original_listing_hash: raw(listingHash),
      previous_listing_hash: latest.signed_action.hashed.hash,
      title,
      description: 'E2E test listing (price changed).',
      max_guests: 4,
      status: 'Active',
      ...changes,
    });
  } finally {
    await Promise.allSettled(clients.map(c => c.client.close()));
    await admin.client.close().catch(() => {});
  }
}

/** The GBP escrow service's deposit nights and fee, as the coordinator prices with them. */
export async function escrowServiceParams(currency = 'HHT-GBP'): Promise<{ depositNights: number; serviceFee: string }> {
  const dn = loadDevnetJson();
  const admin = await connectAdmin(dn.adminPort);
  const clients: Array<{ client: { close: () => Promise<void> } }> = [];
  try {
    const app = await connectApp(admin, dn.appPort, 'holohomes-guest');
    clients.push(app as never);
    const services = await new HoloHomesClient(app).getEscrowServices();
    const svc = services.find(s => s.service.currency === currency && s.service.code_template === dn.network.codeTemplate);
    if (!svc) throw new Error(`no ${currency} escrow service on the devnet`);
    return { depositNights: svc.service.deposit_nights, serviceFee: svc.service.service_fee };
  } finally {
    await Promise.allSettled(clients.map(c => c.client.close()));
    await admin.client.close().catch(() => {});
  }
}

/** "−1,234.5 HHT-GBP" → "-1234.5": the exact amount a wallet card shows, for exact comparison. */
export function amountOf(text: string): string {
  const m = /(-|−)?([\d,]+(?:\.\d+)?)/.exec(text.replace(/\s/g, ''));
  if (!m) throw new Error(`no amount in ${JSON.stringify(text)}`);
  return `${m[1] ? '-' : ''}${m[2].replace(/,/g, '')}`;
}

/**
 * Routes a page's conductor WebSockets (the devnet app port) through Playwright, so a test can
 * drop every live connection and refuse new ones, as a stopped or unreachable conductor would,
 * and then let them through again. Install before the page loads.
 */
export async function controllableConductorLink(page: Page): Promise<{ drop: () => Promise<void>; restore: () => void }> {
  const dn = loadDevnetJson();
  let blocked = false;
  const open = new Set<{ close: (o?: { code?: number; reason?: string }) => Promise<void> }>();
  await page.routeWebSocket(new RegExp(`:${dn.appPort}(/|$)`), ws => {
    if (blocked) {
      void ws.close({ code: 1011, reason: 'conductor unreachable (test)' });
      return;
    }
    ws.connectToServer();
    open.add(ws);
    ws.onClose(() => open.delete(ws));
  });
  return {
    drop: async () => {
      blocked = true;
      await Promise.allSettled([...open].map(ws => ws.close({ code: 1011, reason: 'conductor unreachable (test)' })));
    },
    restore: () => {
      blocked = false;
    },
  };
}

/**
 * Dismisses the welcome guide if it opens within `timeoutMs`. It opens on first load and after an
 * identity switch for an identity that has not completed it, one render after the switch. Note:
 * `locator.isVisible()` does not wait (its timeout option is ignored), so it can miss the guide.
 */
export async function dismissWelcomeGuide(page: Page, timeoutMs = 5000): Promise<boolean> {
  const skip = page.getByRole('button', { name: 'Skip welcome guide' });
  try {
    await skip.waitFor({ state: 'visible', timeout: timeoutMs });
  } catch {
    return false;
  }
  await skip.click();
  await skip.waitFor({ state: 'hidden', timeout: timeoutMs });
  return true;
}
