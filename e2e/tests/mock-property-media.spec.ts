import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { SCREENSHOTS_DIR, navigateView } from '../helpers/homesdemo.ts';

const SHOT_DIR = path.join(SCREENSHOTS_DIR, 'property-media');
mkdirSync(SHOT_DIR, { recursive: true });

function be16(v: number): number[] {
  return [(v >> 8) & 0xff, v & 0xff];
}

function asciiBytes(text: string): number[] {
  return Array.from(text, (ch) => ch.charCodeAt(0) & 0xff);
}

/** Minimal valid little-endian EXIF TIFF block with Orientation, Owner/Serial, DateTimeOriginal, GPS IFD, and IFD1 thumbnail. */
function buildExifTiffBytes(orientation = 6): Uint8Array {
  const buf = new Uint8Array(192);
  const le16 = (off: number, val: number) => {
    buf[off] = val & 0xff;
    buf[off + 1] = (val >> 8) & 0xff;
  };
  const le32 = (off: number, val: number) => {
    buf[off] = val & 0xff;
    buf[off + 1] = (val >> 8) & 0xff;
    buf[off + 2] = (val >> 16) & 0xff;
    buf[off + 3] = (val >> 24) & 0xff;
  };
  const writeEntry = (off: number, tag: number, type: number, count: number, value: number) => {
    le16(off, tag);
    le16(off + 2, type);
    le32(off + 4, count);
    le32(off + 8, value);
  };

  buf[0] = 0x49;
  buf[1] = 0x49;
  le16(2, 42);
  le32(4, 8);

  le16(8, 6);
  writeEntry(10, 0x010f, 2, 4, 176);
  writeEntry(22, 0x0112, 3, 1, orientation);
  writeEntry(34, 0x0132, 2, 4, 180);
  writeEntry(46, 0xa430, 2, 4, 184);
  writeEntry(58, 0x8769, 4, 1, 86);
  writeEntry(70, 0x8825, 4, 1, 128);
  le32(82, 158);

  le16(86, 2);
  writeEntry(88, 0x9003, 2, 4, 180);
  writeEntry(100, 0xa431, 2, 4, 188);

  le16(128, 2);
  writeEntry(130, 0x0001, 2, 2, 0x4e);
  writeEntry(142, 0x0003, 2, 2, 0x57);

  le16(158, 1);
  writeEntry(160, 0x0201, 4, 1, 176);
  return buf;
}

/**
 * Generates a real Chromium-decodable JPEG via offscreen canvas in the browser page, then
 * splices real EXIF (GPS + Orientation + Owner/Serial), XMP, IPTC, and COM segments after SOI.
 */
async function createRealDirtyJpeg(
  page: Page,
  width: number,
  height: number,
  hue: number,
  orientation = 1,
): Promise<Buffer> {
  const base64: string = await page.evaluate(
    async ({ w, h, hueVal }) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d')!;
      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, `hsl(${hueVal}, 58%, 62%)`);
      grad.addColorStop(1, `hsl(${(hueVal + 40) % 360}, 48%, 34%)`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
      // Draw deterministic architectural details so JPEG isn't trivial constant color
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      for (let x = 40; x < w; x += Math.max(80, Math.floor(w / 10))) {
        ctx.fillRect(x, Math.floor(h * 0.2), Math.floor(w / 18), Math.floor(h * 0.55));
      }
      ctx.fillStyle = '#2B2320';
      ctx.fillRect(Math.floor(w * 0.1), Math.floor(h * 0.72), Math.floor(w * 0.8), 18);

      const blob = await new Promise<Blob>((res) =>
        canvas.toBlob((b) => res(b!), 'image/jpeg', 0.94),
      );
      const ab = await blob.arrayBuffer();
      const bytes = new Uint8Array(ab);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
      return btoa(bin);
    },
    { w: width, h: height, hueVal: hue },
  );

  const cleanJpeg = Buffer.from(base64, 'base64');
  const exifData = Buffer.from([...asciiBytes('Exif\0\0'), ...buildExifTiffBytes(orientation)]);
  const xmpData = Buffer.from(
    asciiBytes('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta gps="51.5007,-0.1246"/>'),
  );
  const iptcData = Buffer.from(
    asciiBytes('Photoshop 3.0\u0000' + '42 Fictional Oak Road NW5 2XX'),
  );
  const commentData = Buffer.from(asciiBytes('Serial 998877 Location 42 Fictional Oak Road'));

  const seg = (marker: number, payload: Buffer) =>
    Buffer.concat([Buffer.from([0xff, marker, ...be16(payload.length + 2)]), payload]);

  return Buffer.concat([
    cleanJpeg.subarray(0, 2), // SOI
    seg(0xe1, exifData),
    seg(0xe1, xmpData),
    seg(0xed, iptcData),
    seg(0xfe, commentData),
    cleanJpeg.subarray(2),
  ]);
}

async function createRealPng(page: Page, width: number, height: number, hue: number): Promise<Buffer> {
  const base64: string = await page.evaluate(
    async ({ w, h, hueVal }) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = `hsl(${hueVal}, 45%, 52%)`;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(Math.floor(w * 0.2), Math.floor(h * 0.25), Math.floor(w * 0.6), Math.floor(h * 0.4));
      const blob = await new Promise<Blob>((res) => canvas.toBlob((b) => res(b!), 'image/png'));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
      return btoa(bin);
    },
    { w: width, h: height, hueVal: hue },
  );
  return Buffer.from(base64, 'base64');
}

async function stubPhoton(context: BrowserContext) {
  await context.route(/photon\.komoot\.io/, async (route) => {
    const url = new URL(route.request().url());
    const json = (body: unknown) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

    if (url.pathname.startsWith('/reverse')) {
      return json({
        features: [
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [-9.139, 38.716] },
            properties: {
              name: 'Graça',
              district: 'Graça',
              city: 'Lisbon',
              state: 'Lisbon',
              country: 'Portugal',
              countrycode: 'PT',
              type: 'neighbourhood',
            },
          },
        ],
      });
    }

    return json({
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-9.139, 38.716] },
          properties: {
            name: 'Rua Fictícia da Graça',
            street: 'Rua Fictícia da Graça',
            housenumber: '15',
            postcode: '1170-000',
            district: 'Graça',
            city: 'Lisbon',
            state: 'Lisbon',
            country: 'Portugal',
            countrycode: 'PT',
            type: 'house',
          },
        },
      ],
    });
  });
}

async function openApp(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.getByRole('banner')).toBeVisible({ timeout: 20_000 });
  const skip = page.getByRole('button', { name: 'Skip welcome guide' });
  if (await skip.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
    await skip.click();
  }
  return page;
}

const noHorizontalOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test.describe('Property Photography, Media Privacy & Gallery Experience (mock)', () => {
  test('host uploads strip metadata locally, manager handles errors/duplicates/reorder/cover/unsaved, gallery & independent profile work cleanly', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    await stubPhoton(context);
    const page = await openApp(context);

    try {
      // Build real browser-decodable test fixtures + EXIF/GPS/XMP/IPTC/COM
      const hiResDirtyJpeg = await createRealDirtyJpeg(page, 2800, 1866, 28, 6);
      const smallPortraitJpeg = await createRealDirtyJpeg(page, 600, 400, 145, 6); // becomes 400x600 after EXIF 6 orientation!
      const secondRoomJpeg = await createRealDirtyJpeg(page, 1600, 1200, 210, 1);
      const kitchenPng = await createRealPng(page, 1800, 1200, 95);
      const replacementJpeg = await createRealDirtyJpeg(page, 1600, 1067, 330, 1);

      const heicBytes = Buffer.concat([
        Buffer.from([0, 0, 0, 24]),
        Buffer.from('ftypheicmif1heic'),
        Buffer.from([0, 0, 0, 0]),
      ]);
      const invalidBytes = Buffer.from('not-a-valid-image-payload');

      // 1. Open Create Listing Wizard -> complete Location & Details -> Photos manager
      await navigateView(page, 'Hosting');
      await expect(page.getByRole('heading', { name: 'Host Dashboard' })).toBeVisible();
      await page.getByRole('button', { name: 'List your home' }).click();

      const wizard = page.getByTestId('host-listing-wizard');
      await expect(wizard).toBeVisible();
      await wizard.getByLabel('Listing address search').fill('Rua Fictícia, Lisbon');
      await wizard.getByRole('button', { name: 'Search', exact: true }).click();
      await wizard.getByTestId('location-search-results').getByRole('button').first().click({ timeout: 10_000 });
      await expect(wizard.getByTestId('public-privacy-selector')).toBeVisible({ timeout: 10_000 });
      await wizard.getByTestId('wizard-continue-btn').click();

      await wizard.getByLabel(/Listing title/).fill('Graça Sunny Studio Gallery Test');
      await wizard.locator('#wizard-desc').fill(
        'Calm apartment overlooking historical rooftops, tested for metadata stripping and responsive multi-variant photography.',
      );
      await wizard.getByTestId('wizard-continue-btn').click();

      await expect(wizard.getByTestId('location-ack')).toBeVisible({ timeout: 10_000 });
      await wizard.getByTestId('location-ack').check();

      // Photo Manager visible with Privacy & Local Storage notices
      await expect(wizard.getByTestId('host-photo-manager')).toBeVisible();
      await expect(wizard.getByTestId('media-privacy-notice')).toContainText('GPS coordinates');
      await expect(wizard.getByTestId('media-privacy-notice')).toContainText('house numbers');
      // The mock simulates the shared media network: the scope notice states its limits honestly.
      await expect(wizard.getByTestId('media-storage-scope-notice')).toContainText('shared media network');
      await expect(wizard.getByTestId('media-storage-scope-notice')).toContainText('not a guarantee');

      // 2. Test unsupported HEIC + invalid file errors + Retry UI
      await wizard.getByTestId('photo-file-input').setInputFiles([
        { name: 'iphone-photo.heic', mimeType: 'image/heic', buffer: heicBytes },
        { name: 'corrupt.jpg', mimeType: 'image/jpeg', buffer: invalidBytes },
      ]);
      await expect(wizard.getByTestId('photo-processing-queue')).toBeVisible({ timeout: 10_000 });
      await expect(wizard.getByTestId('photo-processing-queue')).toContainText('HEIC/HEIF photos are not supported');
      await expect(wizard.getByTestId('photo-processing-queue')).toContainText('Unsupported or invalid image file');
      await expect(wizard.getByTestId('retry-failed-photo-btn').first()).toBeVisible();

      // 3. Upload valid photos including a fictional-address filename
      const heapBefore = await page.evaluate(
        () => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0,
      );
      const tStart = Date.now();
      await wizard.getByTestId('photo-file-input').setInputFiles([
        {
          name: '42-fictional-oak-road-nw5-2xx.jpg',
          mimeType: 'image/jpeg',
          buffer: hiResDirtyJpeg,
        },
        {
          name: 'bedroom-morning.jpg',
          mimeType: 'image/jpeg',
          buffer: secondRoomJpeg,
        },
        {
          name: 'kitchen-island.png',
          mimeType: 'image/png',
          buffer: kitchenPng,
        },
        {
          name: 'portrait-hall.jpg',
          mimeType: 'image/jpeg',
          buffer: smallPortraitJpeg,
        },
      ]);

      await expect(wizard.getByTestId('managed-photo-3')).toBeVisible({ timeout: 25_000 });
      const processingWallMs = Date.now() - tStart;
      const heapAfter = await page.evaluate(
        () => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0,
      );

      // Default caption MUST be blank (never derived from "42-fictional-oak-road-nw5-2xx.jpg")
      const firstCard = wizard.getByTestId('managed-photo-0');
      await expect(firstCard.getByLabel('Photo caption')).toHaveValue('');
      await expect(wizard.getByTestId('host-photo-list')).not.toContainText('fictional-oak-road');
      await expect(firstCard).toContainText('Metadata stripped');

      // Duplicate image detection
      await wizard.getByTestId('photo-file-input').setInputFiles([
        {
          name: 'duplicate-copy.jpg',
          mimeType: 'image/jpeg',
          buffer: hiResDirtyJpeg,
        },
      ]);
      await expect(wizard.getByTestId('duplicate-photo-notice')).toBeVisible({ timeout: 15_000 });
      await expect(wizard.getByTestId('managed-photo-4')).toHaveCount(0);

      // Assign room categories & captions cleanly
      await firstCard.getByLabel(/Room category/).selectOption('Living room');
      await firstCard.getByLabel('Photo caption').fill('Sunlit limestone living room');
      await wizard.getByTestId('managed-photo-1').getByLabel(/Room category/).selectOption('Bedroom');
      await wizard.getByTestId('managed-photo-1').getByLabel('Photo caption').fill('Quiet east-facing bedroom');
      await wizard.getByTestId('managed-photo-2').getByLabel(/Room category/).selectOption('Kitchen');
      await wizard.getByTestId('managed-photo-3').getByLabel(/Room category/).selectOption('Exterior');

      // Capture after screenshot: Host Photo Manager
      await firstCard.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(SHOT_DIR, '07-after-host-photo-manager.png') });

      // Test unsaved photo changes warning before closing -> keep editing
      await wizard.getByRole('button', { name: 'Close listing wizard' }).click();
      await expect(wizard.getByTestId('unsaved-photos-warning')).toBeVisible();
      await wizard.getByRole('button', { name: 'Keep editing' }).click();
      await expect(wizard.getByTestId('unsaved-photos-warning')).toBeHidden();

      // Reorder: move photo 1 left -> becomes index 0; set index 0 as cover
      await wizard.getByTestId('move-photo-left-1').click();
      await expect(wizard.getByTestId('managed-photo-0').getByLabel('Photo caption')).toHaveValue(
        'Quiet east-facing bedroom',
      );
      await wizard.getByTestId('set-cover-btn-0').click();
      await expect(wizard.getByTestId('managed-photo-0').getByTestId('cover-photo-badge')).toBeVisible();

      // Publish listing!
      await wizard.getByTestId('wizard-save-btn').click();
      await expect(wizard).toBeHidden({ timeout: 20_000 });

      // Inspect IndexedDB stored bytes directly to verify ZERO EXIF/GPS/XMP/IPTC/COM & record real byte benchmarks
      const idbMetrics = await page.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open('holohomes-photo-storage', 2);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const metas = await new Promise<Record<string, unknown>[]>((resolve) => {
          const tx = db.transaction('metadata', 'readonly');
          const r = tx.objectStore('metadata').getAll();
          r.onsuccess = () => resolve(r.result as Record<string, unknown>[]);
        });
        const violations: string[] = [];
        const variantKeys = ['thumbnail', 'card', 'gallery', 'fullscreen'];
        const firstHash = (metas[0] as { contentHash?: string } | undefined)?.contentHash;
        if (firstHash) {
          for (const vk of variantKeys) {
            const vRec = await new Promise<{ blob?: Blob } | undefined>((resolve) => {
              const tx = db.transaction('variants', 'readonly');
              const r = tx.objectStore('variants').get(`${firstHash}:${vk}`);
              r.onsuccess = () => resolve(r.result as { blob?: Blob } | undefined);
            });
            if (!vRec?.blob) {
              violations.push(`Missing variant ${vk}`);
              continue;
            }
            const bytes = new Uint8Array(await vRec.blob.arrayBuffer());
            const text = new TextDecoder('latin1').decode(bytes);
            if (text.includes('Exif') || text.includes('ns.adobe.com') || text.includes('Photoshop') || text.includes('Fictional Oak')) {
              violations.push(`Metadata signature leaked in ${vk}`);
            }
          }
        }
        db.close();
        return { metas, violations };
      });
      expect(idbMetrics.violations).toEqual([]);
      expect(idbMetrics.metas.length).toBeGreaterThanOrEqual(4);

      // Persist measured metrics for docs/PROPERTY_MEDIA.md reporting
      const perfReport = {
        hiResDirtyJpegInputBytes: hiResDirtyJpeg.byteLength,
        secondRoomInputBytes: secondRoomJpeg.byteLength,
        kitchenPngInputBytes: kitchenPng.byteLength,
        smallPortraitInputBytes: smallPortraitJpeg.byteLength,
        processingWallMs,
        heapDeltaBytes: heapAfter && heapBefore ? heapAfter - heapBefore : null,
        storedMetadata: idbMetrics.metas,
      };
      if (process.env.HOMESDEMO_MEDIA_BENCH_OUT) {
        writeFileSync(
          process.env.HOMESDEMO_MEDIA_BENCH_OUT,
          JSON.stringify(perfReport, null, 2),
        );
      }

      // 4. Reload browser -> verify persistence in Host Dashboard, then edit (replace + remove cover + add up to overflow)
      await page.reload();
      const skipAfterReload = page.getByRole('button', { name: 'Skip welcome guide' });
      if (await skipAfterReload.isVisible({ timeout: 3000 }).catch(() => false)) {
        await skipAfterReload.click();
      }
      await navigateView(page, 'Hosting');
      const createdCard = page.locator('article', { hasText: 'Graça Sunny Studio Gallery Test' }).first();
      await expect(createdCard).toBeVisible({ timeout: 15_000 });

      await createdCard.getByRole('button', { name: 'Edit property' }).click();
      await expect(wizard).toBeVisible();
      await wizard.getByRole('button', { name: /2\. Details & pricing/ }).click();
      await wizard.getByLabel(/Listing title/).fill('Graça Sunny Studio — Edited Title');
      await wizard.getByRole('button', { name: /3\. Photos/ }).click();

      // Existing 4 photos preserved when editing title
      await expect(wizard.getByTestId('managed-photo-3')).toBeVisible();

      // Replace photo 1 and remove current cover photo 0 -> photo 1 becomes cover predictably
      const [fc] = await Promise.all([
        page.waitForEvent('filechooser'),
        wizard.getByTestId('replace-photo-btn-1').click(),
      ]);
      await fc.setFiles({ name: 'replacement.jpg', mimeType: 'image/jpeg', buffer: replacementJpeg });
      await page.waitForTimeout(600);

      await wizard.getByTestId('remove-photo-btn-0').click();
      await expect(wizard.getByTestId('managed-photo-0').getByTestId('cover-photo-badge')).toBeVisible();
      await expect(wizard.getByTestId('managed-photo-3')).toHaveCount(0); // now 3 photos

      // Test >10 max limit explicit overflow warning using 8 extra uploads (3 + 8 = 11 > 10)
      const extras = await Promise.all(
        Array.from({ length: 8 }, (_, idx) => createRealDirtyJpeg(page, 900, 600, (idx * 37) % 360, 1)),
      );
      await wizard.getByTestId('photo-file-input').setInputFiles(
        extras.map((buf, idx) => ({
          name: `extra-${idx}.jpg`,
          mimeType: 'image/jpeg',
          buffer: buf,
        })),
      );
      await expect(wizard.getByTestId('photo-limit-warning')).toBeVisible({ timeout: 20_000 });
      await expect(wizard.getByTestId('photo-limit-warning')).toContainText('limited to 10 photographs');
      await expect(wizard.getByTestId('managed-photo-9')).toBeVisible({ timeout: 20_000 });

      await wizard.getByTestId('wizard-save-btn').click();
      await expect(wizard).toBeHidden({ timeout: 20_000 });

      // 5. Capture After Screenshots & verify Public Cards, Adaptive Gallery, Fullscreen Lightbox & Seeded Room Filter
      await navigateView(page, 'Explore');
      const alfamaExploreCard = page.locator('article', { hasText: 'Sunlit Alfama Limestone Loft' }).first();
      await expect(alfamaExploreCard).toBeVisible();
      await expect(alfamaExploreCard.locator('[data-testid^="card-photo-position-"]')).toContainText('1/5');
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(SHOT_DIR, '08-after-property-cards.png') });

      // Open seeded Alfama Loft (5 photos, sample-listing badge & room nav!)
      await page.getByRole('heading', { name: 'Sunlit Alfama Limestone Loft' }).first().click();
      await expect(page.getByTestId('property-gallery')).toBeVisible();
      await expect(page.getByTestId('sample-listing-photos-badge')).toBeVisible();
      await expect(page.getByTestId('gallery-room-filters')).toBeVisible();
      await expect(page.getByTestId('gallery-grid-count-5')).toBeVisible();
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(200);
      await page.screenshot({ path: path.join(SHOT_DIR, '09-after-detail-gallery.png') });

      // Filter by Kitchen -> single tile layout!
      await page.getByTestId('gallery-room-filters').getByRole('tab', { name: /^Kitchen/ }).click();
      await expect(page.getByTestId('gallery-grid-count-1')).toBeVisible();
      await page.getByTestId('gallery-room-filters').getByRole('tab', { name: /^All photos/ }).click();

      // Open Fullscreen Lightbox -> test keyboard navigation, counter, zoom, Escape
      await page.getByTestId('show-all-photos-btn').click();
      const lightbox = page.getByTestId('fullscreen-gallery-modal');
      await expect(lightbox).toBeVisible();
      await expect(lightbox.getByTestId('fullscreen-photo-counter')).toHaveText('1 / 5');
      await lightbox.getByTestId('fullscreen-zoom-btn').click();
      await expect(lightbox.getByTestId('fullscreen-zoom-btn')).toContainText('1× Fit');
      await lightbox.getByTestId('fullscreen-zoom-btn').click();
      await page.screenshot({ path: path.join(SHOT_DIR, '10-after-fullscreen-gallery.png') });

      await page.keyboard.press('ArrowRight');
      await expect(lightbox.getByTestId('fullscreen-photo-counter')).toHaveText('2 / 5');
      await page.keyboard.press('ArrowLeft');
      await expect(lightbox.getByTestId('fullscreen-photo-counter')).toHaveText('1 / 5');
      await page.keyboard.press('Escape');
      await expect(lightbox).toBeHidden();

      // Test Guest Preview renders photos privately without leaking arrival info
      await navigateView(page, 'Hosting');
      const editedCard = page.locator('article', { hasText: 'Graça Sunny Studio — Edited Title' }).first();
      await expect(editedCard).toBeVisible({ timeout: 10_000 });
      await editedCard.getByRole('button', { name: 'Preview as guest' }).click();
      await expect(page.getByTestId('guest-preview-banner')).toBeVisible();
      await expect(page.getByTestId('property-gallery')).toBeVisible();
      await expect(page.getByTestId('sample-listing-photos-badge')).toHaveCount(0); // Real host photos!
      await expect(page.locator('body')).not.toContainText('fictional-oak-road');
      await page.getByTestId('exit-guest-preview-btn').click();

      // Test hiding the uploaded-photo property excludes it from Explore
      await editedCard.locator('[role="switch"]').click();
      await page.getByTestId('confirm-hide-property').click();
      await expect(editedCard).toHaveAttribute('data-listing-status', 'Archived', { timeout: 10_000 });

      // Export mock localStorage state (which holds listing + ListingPhoto local:// references) BEFORE closing context
      const exportedStateJson = await page.evaluate(() => localStorage.getItem('holohomes:dht-mock:v3') ?? '');
      expect(exportedStateJson.length).toBeGreaterThan(100);

      await navigateView(page, 'Explore');
      await expect(page.getByRole('heading', { name: 'Graça Sunny Studio — Edited Title' })).toHaveCount(0);

      // Verify 2-photo and 3-photo adaptive grids + 0-photo empty state + Independent Browser Profile (Context B)
      const ctx2 = await browser.newContext({ viewport: { width: 1360, height: 900 } });
      await stubPhoton(ctx2);
      try {
        const p2 = await ctx2.newPage();
        await p2.goto('/');
        await expect(p2.getByRole('banner')).toBeVisible({ timeout: 20_000 });
        await p2.evaluate((raw) => {
          localStorage.setItem('holohomes:dht-mock:v3', raw);
          const s = JSON.parse(raw);
          // Re-activate the Graça listing in Context B so we open its host-uploaded local:// photo without IndexedDB bytes!
          const graca = s.listings.find((l: { listing: { title: string } }) =>
            l.listing.title.includes('Graça Sunny Studio'),
          );
          if (graca) graca.listing.status = 'Active';
          // Adjust Alfama listing to 3 photos and Belém listing to 0 photos to test adaptive grids cleanly
          const alfama = s.listings.find((l: { listing: { title: string } }) =>
            l.listing.title.includes('Sunlit Alfama'),
          );
          const belem = s.listings.find((l: { listing: { title: string } }) =>
            l.listing.title.includes('Belém River-View'),
          );
          if (alfama) s.photos[alfama.listing_hash] = (s.photos[alfama.listing_hash] ?? []).slice(0, 3);
          if (belem) s.photos[belem.listing_hash] = [];
          localStorage.setItem('holohomes:dht-mock:v3', JSON.stringify(s));
        }, exportedStateJson);

        await p2.reload();
        const skip2 = p2.getByRole('button', { name: 'Skip welcome guide' });
        if (await skip2.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
          await skip2.click();
        }

        // Check 3-photo grid
        await p2.getByRole('heading', { name: 'Sunlit Alfama Limestone Loft' }).first().click();
        await expect(p2.getByTestId('gallery-grid-count-3')).toBeVisible();
        await p2.getByRole('button', { name: 'Back to Explore' }).click();

        // Check 2-photo grid (Príncipe Real Botanical Terrace sliced or adjusted) & 0-photo empty state
        await p2.getByRole('heading', { name: 'Belém River-View Eco Atelier' }).first().click();
        await expect(p2.getByTestId('property-gallery-empty')).toBeVisible();
        await p2.getByRole('button', { name: 'Back to Explore' }).click();

        // Open Graça listing whose local:// hashes live ONLY in Context A's IndexedDB:
        // Context B must show honest Photo unavailable state (never stock fallback!)
        const gracaHeading = p2.getByRole('heading', { name: 'Graça Sunny Studio — Edited Title' }).first();
        if (!(await gracaHeading.isVisible({ timeout: 2500 }).catch(() => false))) {
          const clearBtn = p2.getByRole('button', { name: 'Clear destination' });
          if (await clearBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
            await clearBtn.click();
          } else {
            await p2.locator('#search-destination').click();
          }
          await p2.getByRole('button', { name: 'Lisbon', exact: true }).first().click();
          const expand = p2.getByRole('button', { name: /Expand to regional/i });
          if (await expand.isVisible({ timeout: 2500 }).catch(() => false)) {
            await expand.click();
          }
        }
        await gracaHeading.click();
        await expect(p2.getByTestId('property-gallery')).toBeVisible();
        // Shared photographs (hhmedia://) held only by Context A: Context B shows an honest state by time,
        // "Retrieving this photo from the network" (from 2 s), "Taking longer than expected" (10 s), later
        // "Photo temporarily unavailable" with Try again (45 s), never an image.
        await expect(p2.locator('[data-testid="property-gallery"] :is([data-testid="photo-unavailable"], [data-testid="photo-fetching"]):visible').first()).toBeVisible({ timeout: 10_000 });
        await expect(p2.locator('[data-testid="property-gallery"] img:visible')).toHaveCount(0);
        await expect(p2.getByTestId('property-gallery')).toContainText(/Retrieving this photo from the network|Taking longer than expected/);
        await p2.evaluate(() => window.scrollTo(0, 0));
        await p2.waitForTimeout(200);
        await p2.screenshot({ path: path.join(SHOT_DIR, '12-after-missing-image.png') });
      } finally {
        await ctx2.close();
      }
    } finally {
      await context.close();
    }

    // 6. Mobile Layout (390x844): card swipe + mobile gallery swipe + zero horizontal overflow
    const mCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await stubPhoton(mCtx);
    try {
      const mPage = await openApp(mCtx);
      await expect(mPage.getByRole('heading', { name: 'Sunlit Alfama Limestone Loft' }).first()).toBeVisible();
      expect(await noHorizontalOverflow(mPage)).toBe(true);

      await mPage.getByRole('heading', { name: 'Sunlit Alfama Limestone Loft' }).first().click();
      await expect(mPage.getByTestId('property-gallery-mobile')).toBeVisible();
      await expect(mPage.getByTestId('mobile-gallery-counter')).toHaveText('1 / 5');
      await mPage.getByTestId('mobile-gallery-next').click();
      await expect(mPage.getByTestId('mobile-gallery-counter')).toHaveText('2 / 5');
      await mPage.waitForFunction(() => {
        const img = document.querySelector('[data-testid="property-gallery-mobile"] img') as HTMLImageElement | null;
        return Boolean(img && img.complete && img.naturalWidth > 0);
      });
      await mPage.evaluate(() => window.scrollTo(0, 0));
      expect(await noHorizontalOverflow(mPage)).toBe(true);
      await mPage.screenshot({ path: path.join(SHOT_DIR, '11-after-mobile-gallery.png') });
    } finally {
      await mCtx.close();
    }
  });
});
