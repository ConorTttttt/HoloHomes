/**
 * Helpers for live standalone-launcher suites: real `standalone/server.ts` participant processes
 * serving the production `ui/dist/` (no Vite, no `?devnet=`, no predefined identities), the media
 * provider process, and in-page verification of displayed photographs.
 *
 * The participant helpers mirror the ones in standalone-live-booking.spec.ts (kept there unchanged).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { navigateView } from './holohomes.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..');

export async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => (typeof addr === 'object' && addr ? resolve(addr.port) : reject(new Error('no port'))));
    });
  });
}

export interface ManagedProc {
  url: string;
  pid: number | undefined;
  logs: () => string;
  stop: () => Promise<void>;
}

/** Starts a process in its own process group and waits for `ready` in its output. */
function startManaged(cmd: string, args: string[], ready: RegExp, url: string, env: NodeJS.ProcessEnv = process.env, timeoutMs = 180_000): Promise<ManagedProc> {
  const child: ChildProcess = spawn(cmd, args, { cwd: REPO_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let logs = '';
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    // The launcher only: it stops its conductor cleanly (SIGINT), so the cells leave the network and
    // peers drop the old address at once (docs/RESTART_RECOVERY.md). Signalling the whole group
    // would kill the conductor directly, without that. The group is killed only if this hangs.
    child.kill('SIGTERM');
    await new Promise<void>(resolve => {
      const t = setTimeout(() => {
        try {
          process.kill(-child.pid!, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
        resolve();
      }, 20_000);
      child.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
    // Give the conductor a moment to release its ports and databases.
    await new Promise(r => setTimeout(r, 1500));
  };
  return new Promise<ManagedProc>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${path.basename(args[0] ?? cmd)} timed out starting:\n${logs.slice(-3000)}`)), timeoutMs);
    const onData = (chunk: Buffer) => {
      logs += chunk.toString();
      if (logs.length > 400_000) logs = logs.slice(-200_000);
      if (ready.test(logs)) {
        clearTimeout(timer);
        resolve({ url, pid: child.pid, logs: () => logs, stop });
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`${path.basename(args[0] ?? cmd)} exited with code ${code}:\n${logs.slice(-3000)}`));
    });
  });
}

/** A participant's standalone launcher on its own data directory; installs the combined hApp when the network offers media. */
export function startStandaloneServer(dataDir: string, port: number, extraArgs: string[] = []): Promise<ManagedProc> {
  return startManaged(
    'node',
    [
      path.join(REPO_ROOT, 'standalone', 'server.ts'),
      '--data', dataDir,
      '--port', String(port),
      '--happ', path.join(REPO_ROOT, 'dist', 'holo_airbnb.happ'),
      '--manifest', path.join(REPO_ROOT, 'dist', 'holohomes-manifest.json'),
      '--ui-dist', path.join(REPO_ROOT, 'ui', 'dist'),
      ...extraArgs,
    ],
    /HoloHomes Standalone ready at/,
    `http://127.0.0.1:${port}`,
  );
}

/** An independent media provider: its own conductor, key and storage; the media DNA only. */
export function startMediaProvider(networkJson: string, dataDir: string, name = 'independent'): Promise<ManagedProc> {
  return startManaged(
    'node',
    [path.join(REPO_ROOT, 'unyt', 'devnet', 'network-node.ts'), 'media-provider', '--network', networkJson, '--media-dist', path.join(REPO_ROOT, 'dist'), '--data', dataDir, '--name', name],
    /media provider media-provider-/,
    dataDir,
    { ...process.env, HH_MEDIA_PROVIDER_STATUS_MS: '5000' },
  );
}

export interface ProviderStatus {
  ready: boolean;
  cellReady: boolean;
  knownPeers: number | null;
  storage: { dhtBytes: number; dhtBytesOnDisk: number; authoredBytes: number; cacheBytes: number } | null;
  checkedAt: string;
}

export function readProviderStatus(dataDir: string): ProviderStatus | null {
  const f = path.join(dataDir, 'media-provider-status.json');
  if (!existsSync(f)) return null;
  try {
    return JSON.parse(readFileSync(f, 'utf8')) as ProviderStatus;
  } catch {
    return null;
  }
}

export async function stubPhotonForLondon(context: BrowserContext): Promise<void> {
  await context.route(/photon\.komoot\.io/, async route => {
    const url = new URL(route.request().url());
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    const props = { district: 'Camden', city: 'London', country: 'United Kingdom', countrycode: 'GB' };
    if (url.pathname.startsWith('/reverse')) {
      return json({ features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [-0.1419, 51.5392] }, properties: { name: 'Camden Town', type: 'house', ...props } }] });
    }
    return json({
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-0.1419, 51.5392] },
          properties: { name: 'Fictional Regent Canal Row', street: 'Fictional Regent Canal Row', housenumber: '18', postcode: 'NW1 8XX', osm_key: 'highway', ...props },
        },
      ],
    });
  });
}

/**
 * Refuses every image a page tries to load over HTTP(S): a shared photograph must come from the
 * participant's own conductor (blob: URLs of verified bytes), never a stock image or a fixture server.
 */
export async function blockHttpImages(context: BrowserContext): Promise<string[]> {
  const refused: string[] = [];
  await context.route(/^https?:\/\/.*\.(png|jpe?g|webp|avif|gif)(\?.*)?$/i, route => {
    // The map's own tile and icon-sprite images are not property photographs.
    if (/^https:\/\/tiles\.openfreemap\.org\//.test(route.request().url())) return route.continue();
    refused.push(route.request().url());
    return route.abort();
  });
  await context.route(/^https?:\/\/(images\.unsplash\.com|plus\.unsplash\.com|picsum\.photos)\//i, route => {
    refused.push(route.request().url());
    return route.abort();
  });
  return refused;
}

export async function readAgentKeyFromAccount(page: Page): Promise<string> {
  await navigateView(page, 'Account');
  const techBtn = page.getByRole('button', { name: 'Technical identifiers' });
  await expect(techBtn).toBeVisible({ timeout: 20_000 });
  if ((await techBtn.getAttribute('aria-expanded')) !== 'true') await techBtn.click();
  const keyLoc = page.locator('text=/uhCAk[A-Za-z0-9_-]{20,}/').first();
  await expect(keyLoc).toBeVisible({ timeout: 15_000 });
  return (await keyLoc.innerText()).trim();
}

export async function onboardStandaloneParticipant(
  page: Page,
  url: string,
  networkJson: string,
  handle: string,
  displayName: string,
  focus: 'Explore places to stay' | 'Start hosting' | 'Explore both',
): Promise<string> {
  await page.goto(url);
  await expect(page.getByTestId('onboarding-modal')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('onboarding-next-btn').click();
  await page.getByTestId('onboarding-handle-input').fill(handle);
  await page.getByTestId('onboarding-displayname-input').fill(displayName);
  await page.getByTestId('onboarding-next-btn').click();
  await page.getByTestId('invite-file-input').setInputFiles(networkJson);
  const trustSummary = page.getByTestId('invite-trust-summary');
  await expect(trustSummary).toBeVisible({ timeout: 15_000 });
  await expect(trustSummary).toContainText(/(Experimental|Canonical) DNA verified/i);
  await page.getByTestId('onboarding-next-btn').click();
  await page.getByTestId('provision-wallet-btn').click();
  await expect(page.getByTestId('onboarding-step-badge')).toContainText('Step 5 of 6', { timeout: 240_000 });
  await expect(page.getByTestId('test-credit-onboarding-card')).toContainText('Test credits active', { timeout: 60_000 });
  await page.getByTestId('onboarding-next-btn').click();
  await page.getByRole('radio', { name: new RegExp(focus, 'i') }).click();
  await page.getByTestId('onboarding-complete-btn').click();
  await expect(page.getByTestId('onboarding-modal')).toBeHidden();
  return readAgentKeyFromAccount(page);
}

export async function readLedgerNumber(page: Page, symbol: string): Promise<string> {
  await navigateView(page, 'Wallet');
  await expect(page.getByText('Wallet connected')).toBeVisible({ timeout: 60_000 });
  const refresh = page.getByRole('button', { name: 'Refresh wallet balances and activity' });
  await expect(refresh).toBeEnabled({ timeout: 30_000 });
  await refresh.click();
  await expect(refresh).toHaveText('Refresh', { timeout: 30_000 });
  const card = page.getByTestId(`currency-card-${symbol}`);
  await expect(card).toBeVisible({ timeout: 15_000 });
  return (await card.getByTestId('ledger-balance').innerText()).trim();
}

export async function collectUntilBalance(page: Page, symbol: string, expectedText: string, timeout = 120_000) {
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

/**
 * The listing wizard, with photographs chosen through the browser file picker on its last step.
 * Returns the wall time of the save (photo publication to the media DNA + listing creation).
 */
export async function createPropertyViaWizard(
  hPage: Page,
  opts: { title: string; description: string; nightlyPrice: string; currency: 'GBP' | 'EUR'; photos?: string[] },
): Promise<{ saveMs: number; processingMs: number }> {
  await navigateView(hPage, 'Hosting');
  await hPage.getByRole('button', { name: 'List your home' }).first().click();
  const wizard = hPage.getByTestId('host-listing-wizard');
  await expect(wizard).toBeVisible({ timeout: 15_000 });

  await wizard.getByLabel('Listing address search').fill('Fictional Regent Canal Row London');
  await wizard.getByRole('button', { name: 'Search', exact: true }).click();
  await wizard.getByTestId('location-search-results').getByRole('button').first().click();
  await expect(wizard.getByTestId('host-location-picker')).toHaveAttribute('data-location-status', 'confirmed');
  await wizard.getByTestId('wizard-continue-btn').click();

  const pricingCard = wizard.getByTestId('wizard-card-base-pricing');
  await expect(pricingCard).toBeVisible({ timeout: 10_000 });
  await pricingCard.getByLabel(/Pricing currency/i).selectOption(opts.currency);
  await pricingCard.getByLabel(/Base nightly rate/i).fill(opts.nightlyPrice);
  await pricingCard.getByLabel(/Cleaning fee/i).fill('0');
  await pricingCard.getByLabel('Weekend surcharge (%)').fill('0');
  await wizard.getByPlaceholder('e.g. Sunlit Santos Loft with River Terrace').fill(opts.title);
  await wizard.locator('#wizard-desc').fill(opts.description);
  await wizard.getByTestId('wizard-continue-btn').click();

  const confirm = wizard.getByTestId('location-confirmation');
  await expect(confirm).toBeVisible();
  await confirm.getByTestId('location-ack').check();

  let processingMs = 0;
  if (opts.photos?.length) {
    await expect(wizard.getByTestId('host-photo-manager')).toBeVisible({ timeout: 15_000 });
    const t0 = Date.now();
    // The real browser file picker input: the pipeline decodes, strips metadata and makes variants.
    await wizard.getByTestId('photo-file-input').setInputFiles(opts.photos);
    await expect(wizard.getByTestId(`managed-photo-${opts.photos.length - 1}`)).toBeVisible({ timeout: 180_000 });
    // Every photograph processed by the real pipeline: its card reports the metadata it removed.
    for (let i = 0; i < opts.photos.length; i++) {
      await expect(wizard.getByTestId(`managed-photo-${i}`)).toContainText('Metadata stripped', { timeout: 180_000 });
    }
    processingMs = Date.now() - t0;
  }

  const t1 = Date.now();
  await wizard.getByTestId('wizard-save-btn').click();
  await expect(wizard).toBeHidden({ timeout: 300_000 });
  const saveMs = Date.now() - t1;
  await expect(hPage.locator('article', { hasText: opts.title }).first()).toBeVisible({ timeout: 30_000 });
  return { saveMs, processingMs };
}

export interface DisplayedImage {
  ref: string | null;
  srcScheme: string;
  sha256: string;
  bytes: number;
  naturalWidth: number;
  naturalHeight: number;
  decodedWidth: number;
  decodedHeight: number;
  distinctColours: number;
  sensitiveMarkers: string[];
}

/**
 * For every displayed `<img>` matching `selector`: the bytes it shows (fetched from its own src),
 * their sha256, a real decode (createImageBitmap) and pixel sample, and any metadata markers left in
 * the bytes. Runs inside the page, so it sees exactly what the participant's browser displays.
 */
export async function inspectDisplayedImages(page: Page, selector: string, markers: string[]): Promise<DisplayedImage[]> {
  return page.evaluate(
    async ({ selector, markers }) => {
      const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
      const out = [];
      for (const img of [...document.querySelectorAll(selector)] as HTMLImageElement[]) {
        if (!img.complete) await img.decode().catch(() => undefined);
        const src = img.currentSrc || img.src;
        const buf = await (await fetch(src)).arrayBuffer();
        const bmp = await createImageBitmap(new Blob([buf]));
        const canvas = new OffscreenCanvas(24, 24);
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(bmp, 0, 0, 24, 24);
        const px = ctx.getImageData(0, 0, 24, 24).data;
        const colours = new Set<number>();
        for (let i = 0; i < px.length; i += 4) colours.add((px[i] >> 3) * 1024 + (px[i + 1] >> 3) * 32 + (px[i + 2] >> 3));
        const text = new TextDecoder('latin1').decode(buf);
        out.push({
          ref: img.dataset.storageRef ?? null,
          srcScheme: src.split(':')[0],
          sha256: hex(await crypto.subtle.digest('SHA-256', buf)),
          bytes: buf.byteLength,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          decodedWidth: bmp.width,
          decodedHeight: bmp.height,
          distinctColours: colours.size,
          sensitiveMarkers: [...markers, 'Exif\u0000\u0000', 'GPSInfo'].filter(m => text.includes(m)),
        });
        bmp.close();
      }
      return out;
    },
    { selector, markers },
  );
}

/** Waits until `count` shared photographs are displayed in the gallery grid; returns how long it took. */
export async function waitForGalleryImages(page: Page, count: number, timeout = 300_000): Promise<number> {
  const t0 = Date.now();
  await expect
    .poll(async () => page.locator('[data-testid^="gallery-grid-count-"] img[data-storage-ref]').count(), { timeout, intervals: [1000, 2000, 3000] })
    .toBe(count);
  return Date.now() - t0;
}

/** Opens the full gallery and inspects every photograph at its fullscreen variant, one after another. */
export async function inspectFullscreenGallery(page: Page, count: number, markers: string[], perPhotoTimeout = 300_000): Promise<DisplayedImage[]> {
  await page.getByTestId('show-all-photos-btn').click();
  const modal = page.getByTestId('fullscreen-gallery-modal');
  await expect(modal).toBeVisible({ timeout: 15_000 });
  const seen: DisplayedImage[] = [];
  for (let i = 0; i < count; i++) {
    await expect(modal.getByTestId('fullscreen-photo-counter')).toContainText(`${i + 1}`, { timeout: 15_000 });
    // The main photograph only: the thumbnail strip below it shows every photo's thumbnail variant.
    await expect(modal.locator('[data-testid="fullscreen-photo-main"] img[data-storage-ref]')).toHaveCount(1, { timeout: perPhotoTimeout });
    // Read the bytes the participant now sees; a swap between photos can revoke a URL mid-read, so retry.
    let img: DisplayedImage | undefined;
    await expect(async () => {
      [img] = await inspectDisplayedImages(page, '[data-testid="fullscreen-photo-main"] img[data-storage-ref]', markers);
      expect(img).toBeTruthy();
    }).toPass({ timeout: 30_000, intervals: [500, 1000, 2000] });
    seen.push(img!);
    if (i < count - 1) await modal.getByTestId('fullscreen-next-btn').click();
  }
  await modal.getByTestId('close-fullscreen-gallery').click();
  return seen;
}
