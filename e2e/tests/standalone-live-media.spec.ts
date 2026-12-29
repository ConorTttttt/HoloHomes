/**
 * Alpha 1.2 primary acceptance: a complete standalone booking with REAL distributed photographs.
 *
 * Independent participants, each with its own `standalone/server.ts` launcher, conductor, keystore,
 * data directory and browser context, on a fresh network whose operator advertises shared media
 * (scripts/e2e-standalone-media.sh starts it with --media-dist). An independent media provider runs
 * as its own process (network-node.ts media-provider). Production `ui/dist/` only: no Vite, no
 * `?devnet=`, no predefined identities.
 *
 * Phase A (docs/STANDALONE_MEDIA_VERIFICATION.md, steps 1-26): host publishes five real photographs
 * chosen through the browser file picker; the guest sees the same verified bytes; then the full
 * booking, escrow, arrival, settlement and restart journey.
 * Phase B (offline host): with host and guest stopped, brand-new guests (empty browser storage, new
 * conductor) retrieve every photograph from the independent provider alone; again after a provider
 * restart; and with every provider offline the UI says so honestly and booking stays usable.
 *
 * Env: HOLOHOMES_OPERATOR_NETWORK_JSON, HOLOHOMES_STANDALONE_E2E_RUN_DIR, HH_MEDIA_PHOTOS_DIR
 * (e2e/media-live/make-real-photos.py output). Writes <run dir>/media-acceptance.json.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import {
  acceptBookingWithEscrow,
  confirmEscrowAction,
  discoverListing,
  escrowPanelLocator,
  navigateView,
  reviewBreakdownAndAuthorisePayment,
  selectAvailableDatesAndRequestBooking,
  selectTripsTab,
  submitBookingRequest,
  waitForBookingInTripsTab,
  waitForEscrowPanelText,
} from '../helpers/holohomes.ts';
import {
  blockHttpImages,
  collectUntilBalance,
  createPropertyViaWizard,
  getFreePort,
  inspectDisplayedImages,
  inspectFullscreenGallery,
  onboardStandaloneParticipant,
  readAgentKeyFromAccount,
  readLedgerNumber,
  readProviderStatus,
  startMediaProvider,
  startStandaloneServer,
  stubPhotonForLondon,
  waitForGalleryImages,
  type DisplayedImage,
  type ManagedProc,
} from '../helpers/standalone.ts';

const RUN_DIR = process.env.HOLOHOMES_STANDALONE_E2E_RUN_DIR || '';
const NETWORK_JSON = process.env.HOLOHOMES_OPERATOR_NETWORK_JSON || '';
const PHOTOS_DIR = process.env.HH_MEDIA_PHOTOS_DIR || '';
const RESULTS = path.join(RUN_DIR, 'media-acceptance.json');

type PhotosJson = { markers: Record<string, string>; photos: { file: string; sha256: string }[] };

const results: Record<string, unknown> = { startedAt: new Date().toISOString(), steps: [] as unknown[], metrics: {} as Record<string, unknown> };
const steps = results.steps as { step: string; at: string; detail?: unknown }[];
const metrics = results.metrics as Record<string, unknown>;
const record = (step: string, detail?: unknown) => {
  steps.push({ step, at: new Date().toISOString(), detail });
  writeFileSync(RESULTS, JSON.stringify(results, null, 2));
};

// The desktop grid only: the section also holds the (CSS-hidden) mobile carousel's active slide.
const GALLERY_TILES = '[data-testid^="gallery-grid-count-"] img[data-storage-ref]';
const byRef = (imgs: DisplayedImage[]) => Object.fromEntries(imgs.map(i => [i.ref, i.sha256]));

function assertGenuinePhotos(imgs: DisplayedImage[], expected: number, label: string) {
  expect(imgs, label).toHaveLength(expected);
  for (const img of imgs) {
    expect(img.srcScheme, `${label}: displayed from verified bytes in memory, not a URL`).toBe('blob');
    expect(img.ref, label).toMatch(/^hhmedia:\/\//);
    expect(img.naturalWidth, `${label}: decoded`).toBeGreaterThan(100);
    expect(img.decodedWidth, `${label}: createImageBitmap decode`).toBe(img.naturalWidth);
    expect(img.distinctColours, `${label}: real image content, not a flat placeholder`).toBeGreaterThan(20);
    expect(img.sensitiveMarkers, `${label}: no metadata reached the network`).toEqual([]);
  }
  expect(new Set(imgs.map(i => i.ref)).size, `${label}: distinct photographs`).toBe(expected);
}

async function freshContext(browser: Browser): Promise<{ ctx: BrowserContext; page: Page; refusedImages: string[] }> {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const refusedImages = await blockHttpImages(ctx);
  return { ctx, page: await ctx.newPage(), refusedImages };
}

test.describe('Alpha 1.2 standalone booking with distributed photographs', () => {
  test.setTimeout(150 * 60_000);

  test('five real photographs reach an independent provider, the guest, and later guests while the host is offline', async ({ browser }) => {
    expect(NETWORK_JSON, 'HOLOHOMES_OPERATOR_NETWORK_JSON').toBeTruthy();
    expect(PHOTOS_DIR, 'HH_MEDIA_PHOTOS_DIR').toBeTruthy();
    const network = JSON.parse(readFileSync(NETWORK_JSON, 'utf8')) as { media?: { dnaHash: string; dnaIdentity: string; happSha256: string } };
    const photos = JSON.parse(readFileSync(path.join(PHOTOS_DIR, 'photos.json'), 'utf8')) as PhotosJson;
    const markers = Object.values(photos.markers);
    const photoFiles = photos.photos.slice(0, 5).map(p => path.join(PHOTOS_DIR, p.file));
    expect(photoFiles).toHaveLength(5);

    // Step 1: a fresh community offering shared media.
    expect(network.media?.dnaHash, 'network.json advertises the media DNA').toMatch(/^uhC0k/);
    expect(network.media?.dnaIdentity).toBe('uhC0kzpL3xNvACIRnO4Yj--jzOikhlKTdS2gnUTD9mR79XeDKoNjm');
    record('1 fresh community with shared media', network.media);

    const procs: ManagedProc[] = [];
    const contexts: BrowserContext[] = [];
    const track = <T extends ManagedProc>(p: T) => (procs.push(p), p);
    const stopProc = async (p: ManagedProc | null) => {
      if (!p) return;
      await p.stop();
      procs.splice(procs.indexOf(p), 1);
    };

    const hostDir = path.join(RUN_DIR, 'participant-host-maya');
    const guestDir = path.join(RUN_DIR, 'participant-guest-noah');
    const providerDir = path.join(RUN_DIR, 'media-provider-independent');
    const hostPort = await getFreePort();
    const guestPort = await getFreePort();

    try {
      let hostProc: ManagedProc | null = track(await startStandaloneServer(hostDir, hostPort));
      let guestProc: ManagedProc | null = track(await startStandaloneServer(guestDir, guestPort));
      const hostCtx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
      contexts.push(hostCtx);
      await stubPhotonForLondon(hostCtx);
      const guest = await freshContext(browser);
      contexts.push(guest.ctx);
      const hPage = await hostCtx.newPage();
      const gPage = guest.page;

      // Steps 2-3: independent onboarding (own handle, keystore, agent).
      const hostKey = await onboardStandaloneParticipant(hPage, hostProc.url, NETWORK_JSON, 'host-maya', 'Maya', 'Start hosting');
      const guestKey = await onboardStandaloneParticipant(gPage, guestProc.url, NETWORK_JSON, 'guest-noah', 'Noah', 'Explore both');
      expect(hostKey).toMatch(/^uhCAk/);
      expect(guestKey).not.toBe(hostKey);
      record('2-3 host and guest onboarded', { hostKey, guestKey });

      // Both launchers installed the combined hApp with the media cell on the community seed.
      for (const [who, url] of [['host', hostProc.url], ['guest', guestProc.url]] as const) {
        const page = who === 'host' ? hPage : gPage;
        // The launcher's own status, read the way the page reads it (same origin, session nonce meta tag).
        const status = await page.evaluate(async u => {
          const nonce = document.querySelector('meta[name="hh-launcher-nonce"]')?.getAttribute('content') ?? '';
          const r = await fetch(`${u}/__hh_launcher/status`, { headers: { 'X-HH-Launcher-Nonce': nonce } });
          return r.ok ? r.json() : { error: r.status };
        }, url);
        record(`launcher media status (${who})`, { media: status.media, services: status.services?.filter((s: { capability: string }) => s.capability === 'media') });
        expect(status.media?.lastPlan?.kind, `${who} installed the combined bundle`).toBe('combined');
        const mediaSvc = status.services?.find((s: { capability: string }) => s.capability === 'media');
        expect(['available', 'connecting']).toContain(mediaSvc?.state);
        expect(mediaSvc?.transport?.dnaHash).toBe(network.media!.dnaHash);
      }

      // Step 4: the independent media provider (own conductor, key, storage; media DNA only).
      const providerT0 = Date.now();
      let provider: ManagedProc | null = track(await startMediaProvider(NETWORK_JSON, providerDir));
      await expect.poll(() => readProviderStatus(providerDir)?.ready ?? false, { timeout: 180_000, intervals: [2000] }).toBe(true);
      metrics.providerReadyMs = Date.now() - providerT0;
      const providerBaseline = readProviderStatus(providerDir)!;
      record('4 independent provider ready', providerBaseline);

      // Steps 5-8: host creates the property and publishes five photographs chosen in the file picker.
      const title = 'Canal Row Photo Townhouse';
      const created = await createPropertyViaWizard(hPage, {
        title,
        description: 'Standalone media acceptance property in London.',
        nightlyPrice: '50',
        currency: 'GBP',
        photos: photoFiles,
      });
      metrics.photoProcessingMs = created.processingMs;
      metrics.publishAndCreateListingMs = created.saveMs;
      record('5-8 property and five photographs published', created);

      // Private arrival information for later (eligible at once on confirmation).
      const hostCard = hPage.locator('article', { hasText: title }).first();
      await hostCard.getByRole('button', { name: /Check-in & arrival/ }).click();
      const hostModal = hPage.getByTestId('private-property-details-modal');
      await expect(hostModal).toBeVisible();
      await hostModal.getByLabel('Street address').fill('Fictional Regent Canal Row');
      await hostModal.getByLabel('Property number').fill('18');
      await hostModal.getByLabel('Town').fill('London');
      await hostModal.getByLabel('Postcode').fill('NW1 8XX');
      await hostModal.getByLabel('Country').fill('United Kingdom');
      await hostModal.getByLabel('Check-in instructions').fill('Ring bell 18 after 15:00');
      await hostModal.getByTestId('save-private-details-btn').click();
      await expect(hostModal.getByTestId('private-details-save-notice')).toBeVisible({ timeout: 25_000 });
      await hostModal.locator('#host-door-code').fill('MEDIA-7731');
      await hostModal.getByLabel(/Hours before check-in/).fill('720');
      await hostModal.getByTestId('save-access-details-btn').click();
      await expect(hostModal.getByTestId('private-details-save-notice')).toBeVisible({ timeout: 25_000 });
      await hostModal.getByRole('button', { name: 'Close private property details' }).click();

      // Step 13 reference: the host's own view shows its processed originals (from its own verified copies).
      await expect(async () => discoverListing(hPage, title, 'London')).toPass({ timeout: 120_000 });
      await waitForGalleryImages(hPage, 5, 120_000);
      const hostTiles = await inspectDisplayedImages(hPage, GALLERY_TILES, markers);
      assertGenuinePhotos(hostTiles, 5, 'host gallery');
      const hostFull = await inspectFullscreenGallery(hPage, 5, markers);
      assertGenuinePhotos(hostFull, 5, 'host fullscreen');
      const assetRefs = hostTiles.map(i => i.ref!);
      record('host originals (processed, metadata-free)', { tiles: byRef(hostTiles), fullscreen: byRef(hostFull) });
      // No source file (with its metadata) is what got published.
      for (const img of [...hostTiles, ...hostFull]) expect(photos.photos.map(p => p.sha256)).not.toContain(img.sha256);

      // Steps 9-10: the media reached the media DNA and the independent provider holds it.
      const minBytes = hostFull.reduce((n, i) => n + i.bytes, 0);
      await expect
        .poll(() => readProviderStatus(providerDir)?.storage?.dhtBytes ?? 0, { timeout: 300_000, intervals: [5000] })
        .toBeGreaterThan((providerBaseline.storage?.dhtBytes ?? 0) + minBytes);
      metrics.providerDhtBytesAfterPublish = readProviderStatus(providerDir)?.storage;
      record('9-10 provider storage grew by at least the fullscreen variants', { minBytes, storage: metrics.providerDhtBytesAfterPublish });

      // Steps 11-13: guest discovers the listing and sees the same verified photographs.
      const discoverT0 = Date.now();
      await expect(async () => discoverListing(gPage, title, 'London')).toPass({ timeout: 180_000 });
      metrics.guestListingDiscoveryMs = Date.now() - discoverT0;
      metrics.guestGalleryDisplayMs = await waitForGalleryImages(gPage, 5);
      const guestTiles = await inspectDisplayedImages(gPage, GALLERY_TILES, markers);
      assertGenuinePhotos(guestTiles, 5, 'guest gallery');
      expect(byRef(guestTiles)).toEqual(byRef(hostTiles));
      const guestFull = await inspectFullscreenGallery(gPage, 5, markers);
      assertGenuinePhotos(guestFull, 5, 'guest fullscreen');
      expect(byRef(guestFull)).toEqual(byRef(hostFull));
      expect(guest.refusedImages, 'no HTTP image was even requested').toEqual([]);
      record('11-13 guest gallery identical to host originals', { tiles: byRef(guestTiles), fullscreen: byRef(guestFull) });
      const publicText = await gPage.locator('body').innerText();
      expect(publicText).not.toContain('NW1 8XX');
      expect(publicText).not.toContain('MEDIA-7731');

      // Steps 14-15: private enquiry and reply.
      const enquiry = 'Hi Maya, are the canal-view photos from the front bedroom?';
      await gPage.getByTestId('contact-host').click();
      const gDrawer = gPage.getByTestId('private-conversation');
      await expect(gDrawer).toBeVisible({ timeout: 15_000 });
      await gDrawer.getByLabel('Message text').fill(enquiry);
      await gDrawer.getByRole('button', { name: 'Send message' }).click();
      await expect(gDrawer.getByTestId('private-message').filter({ hasText: enquiry })).toBeVisible({ timeout: 25_000 });
      await gDrawer.getByRole('button', { name: 'Close messages drawer' }).click();
      const reply = 'Hi Noah, yes - the first two are the front bedroom.';
      const msgT0 = Date.now();
      await navigateView(hPage, 'Messages');
      await expect(hPage.getByTestId('conversation-row').first()).toBeVisible({ timeout: 90_000 });
      await hPage.getByTestId('conversation-row').first().click();
      const hDrawer = hPage.getByTestId('private-conversation');
      await expect(hDrawer).toContainText(enquiry, { timeout: 60_000 });
      metrics.enquiryDeliveryMs = Date.now() - msgT0;
      await hDrawer.getByLabel('Message text').fill(reply);
      await hDrawer.getByRole('button', { name: 'Send message' }).click();
      await expect(hDrawer.getByTestId('private-message').filter({ hasText: reply })).toBeVisible({ timeout: 25_000 });
      await hDrawer.getByRole('button', { name: 'Close messages drawer' }).click();
      record('14-15 private enquiry and reply');

      // Steps 16-19: request, escrow acceptance, payment authorisation, executor lock.
      await discoverListing(gPage, title, 'London');
      await selectAvailableDatesAndRequestBooking(gPage, 3, 2, 'Media acceptance stay');
      await expect(gPage.getByTestId('listing-escrow-quote')).toContainText('205 HHT-GBP');
      await submitBookingRequest(gPage);
      await acceptBookingWithEscrow(hPage, title);
      await navigateView(gPage, 'Trips');
      await selectTripsTab(gPage, 'Upcoming');
      const gPanel = gPage.locator('[data-testid="escrow-panel-guest"]').filter({ has: gPage.getByTestId('escrow-payment-breakdown') }).first();
      await expect(gPanel).toBeVisible({ timeout: 60_000 });
      const reqHash = (await gPanel.getAttribute('data-request-hash'))!;
      const payT0 = Date.now();
      await reviewBreakdownAndAuthorisePayment(gPage, '205 HHT-GBP', reqHash);
      await waitForEscrowPanelText(gPage, 'guest', /Confirmed: your payment is locked/i, 120_000, reqHash);
      metrics.authoriseToLockMs = Date.now() - payT0;
      record('16-19 booking requested, accepted with escrow, paid and locked', { reqHash });

      // Step 20: eligible private arrival information.
      await gPage.getByTestId(`open-arrival-guide-${reqHash}`).click();
      const guide = gPage.getByTestId('guest-arrival-guide');
      await expect(guide).toBeVisible({ timeout: 30_000 });
      await expect
        .poll(
          async () => {
            if (await guide.getByTestId('concealed-access-code').isVisible().catch(() => false)) return true;
            const ask = guide.getByTestId('ask-host-arrival-btn');
            if (await ask.isVisible({ timeout: 500 }).catch(() => false)) await ask.click();
            else await guide.getByTestId('refresh-arrival-btn').click();
            return guide.getByTestId('concealed-access-code').isVisible().catch(() => false);
          },
          { timeout: 120_000, intervals: [2000, 3000, 4000] },
        )
        .toBe(true);
      await expect(guide.getByTestId('arrival-exact-address')).toContainText('NW1 8XX');
      await guide.getByTestId('reveal-access-code-btn').click();
      await expect(guide.getByTestId('revealed-access-code')).toContainText('MEDIA-7731');
      await guide.getByRole('button', { name: 'Close arrival guide' }).click();
      record('20 guest received eligible private arrival information');

      // Steps 21-25: stay lifecycle, settlement, deposit return, payout, reconciliation.
      await navigateView(hPage, 'Wallet');
      await navigateView(gPage, 'Trips');
      await selectTripsTab(gPage, 'Upcoming');
      const gEscrow = escrowPanelLocator(gPage, 'guest', reqHash);
      await gEscrow.getByRole('button', { name: "I've arrived" }).click();
      // Recorded: the transient "Check-in noted" notice may already have been replaced by the refreshed
      // panel, which then offers only Check out. Settlement amounts are verified exactly below.
      await expect
        .poll(async () => (await gEscrow.innerText()).includes('Check-in noted') || ((await gEscrow.getByRole('button', { name: "I've arrived" }).count()) === 0 && (await gEscrow.getByRole('button', { name: 'Check out' }).count()) > 0), { timeout: 30_000 })
        .toBe(true);
      await gEscrow.getByRole('button', { name: 'Check out' }).click();
      await confirmEscrowAction(gEscrow, 'checkout');
      await waitForBookingInTripsTab(gPage, 'Past', reqHash, /Stay complete/i, 90_000);
      await collectUntilBalance(hPage, 'HHT-GBP', '150 HHT-GBP', 180_000);
      await collectUntilBalance(gPage, 'HHT-GBP', '-155 HHT-GBP', 180_000);
      expect(await readLedgerNumber(hPage, 'HHT-GBP')).toBe('150 HHT-GBP');
      expect(await readLedgerNumber(gPage, 'HHT-GBP')).toBe('-155 HHT-GBP');
      expect(await readLedgerNumber(gPage, 'HHT-EUR')).toBe('0 HHT-EUR');
      record('21-25 settled: host +150, guest -155 (205 paid, 50 deposit returned), other currencies untouched');

      // Step 26: restart both participants; identities, booking and photographs persist.
      const restartT0 = Date.now();
      await stopProc(guestProc);
      await stopProc(hostProc);
      hostProc = track(await startStandaloneServer(hostDir, hostPort));
      guestProc = track(await startStandaloneServer(guestDir, guestPort));
      await hPage.goto(hostProc.url);
      await gPage.goto(guestProc.url);
      await navigateView(gPage, 'Wallet');
      await expect(gPage.getByText('Wallet connected')).toBeVisible({ timeout: 150_000 });
      metrics.restartToWalletMs = Date.now() - restartT0;
      expect(await readAgentKeyFromAccount(hPage)).toBe(hostKey);
      expect(await readAgentKeyFromAccount(gPage)).toBe(guestKey);
      expect(await readLedgerNumber(gPage, 'HHT-GBP')).toBe('-155 HHT-GBP');
      expect(await readLedgerNumber(hPage, 'HHT-GBP')).toBe('150 HHT-GBP');
      await navigateView(gPage, 'Trips');
      await waitForBookingInTripsTab(gPage, 'Past', reqHash, /Stay complete/i, 90_000);
      await discoverListing(gPage, title, 'London');
      await waitForGalleryImages(gPage, 5);
      expect(byRef(await inspectDisplayedImages(gPage, GALLERY_TILES, markers))).toEqual(byRef(hostTiles));
      record('26 restart: identities, balances, booking and photographs persisted', { restartToWalletMs: metrics.restartToWalletMs });

      // ===== Phase B: the host is offline =====
      await stopProc(guestProc);
      guestProc = null;
      await stopProc(hostProc);
      hostProc = null;
      record('B0 original host and guest stopped; independent provider still running', readProviderStatus(providerDir));

      /** A brand-new guest: new launcher, conductor, keystore, data dir and empty browser storage. */
      const coldGuest = async (handle: string) => {
        const dir = path.join(RUN_DIR, `participant-${handle}`);
        const proc = track(await startStandaloneServer(dir, await getFreePort()));
        const c = await freshContext(browser);
        contexts.push(c.ctx);
        await onboardStandaloneParticipant(c.page, proc.url, NETWORK_JSON, handle, handle, 'Explore places to stay');
        return { proc, ...c };
      };
      const measureCold = async (g: Awaited<ReturnType<typeof coldGuest>>, label: string) => {
        const t0 = Date.now();
        await expect(async () => discoverListing(g.page, title, 'London')).toPass({ timeout: 240_000 });
        const discoverMs = Date.now() - t0;
        const galleryMs = await waitForGalleryImages(g.page, 5, 420_000);
        const tiles = await inspectDisplayedImages(g.page, GALLERY_TILES, markers);
        assertGenuinePhotos(tiles, 5, `${label} gallery`);
        expect(byRef(tiles)).toEqual(byRef(hostTiles));
        const full = await inspectFullscreenGallery(g.page, 5, markers, 420_000);
        assertGenuinePhotos(full, 5, `${label} fullscreen`);
        expect(byRef(full)).toEqual(byRef(hostFull));
        expect(g.refusedImages).toEqual([]);
        return { discoverMs, galleryMs, totalMs: Date.now() - t0 };
      };

      // B1: cold-start availability from the independent provider alone.
      const ivy = await coldGuest('guest-ivy');
      metrics.offlineHostColdStart = await measureCold(ivy, 'offline-host guest');
      record('B1 new guest retrieved all five photographs with the host offline', metrics.offlineHostColdStart);
      await stopProc(ivy.proc);

      // B2: provider restart, then another brand-new guest.
      await stopProc(provider);
      const restartP0 = Date.now();
      provider = track(await startMediaProvider(NETWORK_JSON, providerDir));
      await expect.poll(() => readProviderStatus(providerDir)?.cellReady ?? false, { timeout: 180_000, intervals: [2000] }).toBe(true);
      metrics.providerRestartToCellReadyMs = Date.now() - restartP0;
      const zoe = await coldGuest('guest-zoe');
      metrics.afterProviderRestart = await measureCold(zoe, 'after-provider-restart guest');
      metrics.providerRestartToGalleryMs = Date.now() - restartP0;
      record('B2 after a provider restart a new guest retrieved all five photographs', metrics.afterProviderRestart);
      await stopProc(zoe.proc);

      // B3: every holder offline. Honest unavailable state; booking navigation still works.
      await stopProc(provider);
      provider = null;
      const max = await coldGuest('guest-max');
      await expect(async () => discoverListing(max.page, title, 'London')).toPass({ timeout: 240_000 });
      const unavailableT0 = Date.now();
      await expect(max.page.locator('[data-testid^="gallery-grid-count-"] [data-testid="photo-fetching"]').first()).toBeVisible({ timeout: 60_000 });
      await expect(max.page.locator('[data-testid^="gallery-grid-count-"] [data-testid="photo-unavailable"]')).toHaveCount(5, { timeout: 400_000 });
      metrics.allOfflineUnavailableAfterMs = Date.now() - unavailableT0;
      expect(await max.page.locator('[data-testid="property-gallery"] img').count(), 'no substitute image').toBe(0);
      await expect(max.page.locator('[data-testid^="gallery-grid-count-"] [data-testid="photo-retry-btn"]').first()).toBeVisible();
      expect(max.refusedImages, 'no stock photograph was requested').toEqual([]);
      // Core booking navigation is not blocked by missing photographs.
      await selectAvailableDatesAndRequestBooking(max.page, 2, 20, 'Booking while photos are offline');
      await expect(max.page.getByTestId('listing-escrow-quote')).toContainText('HHT-GBP');
      record('B3 all providers offline: honest unavailable state, retry offered, booking flow usable', {
        allOfflineUnavailableAfterMs: metrics.allOfflineUnavailableAfterMs,
      });
      await stopProc(max.proc);

      results.passed = true;
      results.finishedAt = new Date().toISOString();
      writeFileSync(RESULTS, JSON.stringify(results, null, 2));
    } finally {
      for (const c of contexts) await c.close().catch(() => {});
      for (const p of [...procs].reverse()) await p.stop().catch(() => {});
      writeFileSync(RESULTS, JSON.stringify(results, null, 2));
    }
  });
});
