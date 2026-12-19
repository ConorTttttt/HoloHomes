# HoloHomes — Property Photography, Media Privacy & Gallery Experience

Branch: `feat/property-media` (based on `integration/alpha-1.1` at `5f6dab4`).

See companion documents:
- [`docs/MEDIA_PRIVACY.md`](MEDIA_PRIVACY.md) — local metadata stripping pipeline, EXIF orientation preservation, post-encode clean-byte verification, filename isolation, and temporary upload hygiene.
- [`docs/MEDIA_STORAGE_ARCHITECTURE.md`](MEDIA_STORAGE_ARCHITECTURE.md) — existing IndexedDB/DHT audit, `MediaStorage` abstraction, 5-approach × 12-criterion decentralised storage investigation, and concrete Rust + TypeScript backend specification for Claude.

---

## 1. Implementation Summary

### Isolated Feature Architecture (`ui/src/features/media/`)
- **`types.ts`**: Shared constants (`MAX_LISTING_PHOTOS = 10`, `MAX_INPUT_FILE_BYTES = 25 MiB`, `VARIANT_MAX_DIMENSIONS = { thumbnail: 480, card: 960, gallery: 1600, fullscreen: 2400 }`), 12 room categories, inspection/processing result types, `MediaStorage` interface, and backend `ListingPhoto` / chunked `media_blobs` proposal types.
- **`metadataInspector.ts`**: Pure-binary TypeScript parser/stripper supporting JPEG, PNG, WebP, plus explicit detection of HEIC/HEIF and SVG. Extracts TIFF/EXIF orientation (`1`–`8`), strips EXIF/GPS/XMP/IPTC/comments/timestamps/embedded thumbnails, verifies clean encoded outputs (`verifyCleanImageBytes`), computes aspect-ratio-preserving dimensions without upscaling (`computeTargetDimensions`), and enforces blank default captions (`sanitizeDefaultCaption`).
- **`imageProcessor.worker.ts` & `imageProcessor.ts`**: Dynamic-imported Web Worker + `OffscreenCanvas` (with main-thread `<canvas>` fallback) encoding up to 4 WebP/JPEG variants, baking EXIF orientation before stripping, running bounded concurrency queues (`MAX_CONCURRENT_PROCESSING = 2`), and computing SHA-256 content hashes over processed bytes.
- **`mediaStorage.ts` & `ui/src/lib/photo-storage.ts`**: `IndexedDbMediaStorage` (DB v2 keeping v1 `photos` backward compatibility while adding `variants` and `metadata` stores with temporary-draft lifecycle tracking) plus `MemoryMediaStorage` for Node unit tests and local category fallback helpers.
- **`HostPhotoManager.tsx`**: Dedicated upload, metadata privacy & storage notices, bounded queue progress/error/Retry states, duplicate content-hash detection, explicit overflow warning (`> 10` limit), drag-and-drop & accessible left/right reordering, cover badge & predictable cover promotion on delete, optional captions, 12 room categories, image replacement, fullscreen preview, mock-only sample selector, and non-blocking `photoGuidance.ts` tips.
- **`PropertyGallery.tsx` & `FullscreenGalleryModal.tsx`**: Adaptive responsive desktop layouts (`0`, `1`, `2`, `3`, `4`, `5+` photos), room filter tabs, sample-listing disclosure badge (`sampleDetection.ts`), mobile swipe gallery with `N / Total` counter, and portal fullscreen lightbox (`1×` / `2×` zoom, thumbnail strip, keyboard navigation `ArrowLeft` / `ArrowRight` / `Escape` / `+` / `-`, touch swipe).
- **Minimal shared updates**:
  - [`PhotoImg.tsx`](../../ui/src/components/PhotoImg.tsx): Variant-aware loading placeholder, strict `URL.revokeObjectURL` cleanup, and explicit `"Photo unavailable"` state (`data-testid="photo-unavailable"`) without stock substitution.
  - [`ListingCard.tsx`](../../ui/src/components/ListingCard.tsx) & [`SavedView.tsx`](../../ui/src/components/SavedView.tsx): `variant="card"` / `"thumbnail"`, lazy loading, and accessible card position counter (`1/N`).
  - [`ListingDetail.tsx`](../../ui/src/components/ListingDetail.tsx): Hosts `PropertyGallery` cleanly while preserving guest preview and hidden-listing booking guards.
  - [`HostDashboard.tsx`](../../ui/src/components/HostDashboard.tsx): Hosts `HostPhotoManager`, inline unsaved-photo-changes confirmation banner (`discard-photo-changes-btn`, never `window.confirm()`), removes silent stock injection on 0-photo creation, promotes/cleans up temporary uploads, and preserves existing photos on metadata edits.
  - Adapters ([`HoloHomesAdapter.ts`](../../ui/src/adapters/HoloHomesAdapter.ts), [`HolochainAdapter.ts`](../../ui/src/adapters/HolochainAdapter.ts), [`MockHolochainAdapter.ts`](../../ui/src/adapters/MockHolochainAdapter.ts), [`seedData.ts`](../../ui/src/adapters/seedData.ts)): Added optional `replaceListingPhotos`, `storeProcessedPhoto`, `markPhotosPublished`, `cleanupTemporaryPhotos`, and variant-aware `resolvePhotoUrl` while keeping `HolochainAdapter.addListingPhoto` strictly 6-field MessagePack-compatible.

---

## 2. Before & After Screenshots

All screenshots below were captured in mock mode using synthetic/fictional test assets (`docs/screenshots/property-media/`):

| Surface | Before (`integration/alpha-1.1`) | After (`feat/property-media`) |
| --- | --- | --- |
| **Host uploader / Photo manager** | ![Before host uploader](screenshots/property-media/01-before-host-uploader.png) | ![After host photo manager](screenshots/property-media/07-after-host-photo-manager.png) |
| **Explore property cards** | ![Before property cards](screenshots/property-media/02-before-property-cards.png) | ![After property cards](screenshots/property-media/08-after-property-cards.png) |
| **Property detail gallery** | ![Before detail gallery](screenshots/property-media/03-before-detail-gallery.png) | ![After detail gallery](screenshots/property-media/09-after-detail-gallery.png) |
| **Fullscreen lightbox gallery** | ![Before fullscreen gallery](screenshots/property-media/04-before-fullscreen-gallery.png) | ![After fullscreen gallery](screenshots/property-media/10-after-fullscreen-gallery.png) |
| **Mobile gallery (`390×844`)** | ![Before mobile gallery](screenshots/property-media/05-before-mobile-gallery.png) | ![After mobile gallery](screenshots/property-media/11-after-mobile-gallery.png) |
| **Unavailable cross-profile image** | *Not previously tested* | ![After missing image state](screenshots/property-media/12-after-missing-image.png) |

---

## 3. Image Optimisation & Bundle Measurements

Measured in headless Chromium (`1360×900`) during [`e2e/tests/mock-property-media.spec.ts`](../../e2e/tests/mock-property-media.spec.ts) on 4 representative fixtures uploaded in one batch (`2800×1866` EXIF-6 JPEG, `1600×1200` JPEG, `1800×1200` PNG, and `600×400` EXIF-6 portrait JPEG):

| Fixture (Input) | Orientation Applied | Fullscreen (`<=2400`) | Gallery (`<=1600`) | Card (`<=960`) | Thumbnail (`<=480`) |
| --- | --- | --- | --- | --- | --- |
| `2800×1866` JPEG (`124,468` B) | Orientation `6` → `1599×2400` | `18,714` B (`15.0%`) | `9,930` B (`1066×1600`) | `5,264` B (`640×960`) | `2,296` B (`320×480`) |
| `1600×1200` JPEG (`45,379` B) | Orientation `1` → `1600×1200` | `12,246` B (`27.0%`) | `10,870` B (`1600×1200`) | `6,232` B (`960×720`) | `2,852` B (`480×360`) |
| `1800×1200` PNG (`46,342` B) | Normal → `1800×1200` | `4,912` B (`10.6%`) | `4,036` B (`1600×1067`) | `1,938` B (`960×640`) | `948` B (`480×320`) |
| `600×400` JPEG (`12,900` B) | Orientation `6` → `400×600` | `3,808` B (`400×600`, no upscale) | `3,042` B (`400×600`) | `2,808` B (`400×600`) | `2,072` B (`320×480`) |

- **Batch processing wall time** (queue concurrency `2`, 4 files → 16 WebP variants + SHA-256 + IndexedDB writes): `5,836 ms` (~`1.46 s` per image in headless software WebGL/canvas Chromium).
- **JS Heap note**: `performance.memory` was unavailable without `--enable-precise-memory-info` (`heapDeltaBytes: 0` reported); object URLs are revoked immediately on component unmount/change and worker transfers ownership of variant buffers cleanly.
- **Production Vite Bundle (`npm run build --workspace ui`)**:
  - `dist/assets/index-B_xm0Z9V.js`: `1,153.69 kB` (gzip `342.41 kB`) — `HostPhotoManager` is lazy-loaded only when editing/creating, and heavy processing (`imageProcessor`) stays completely out of the initial entry chunk:
  - `dist/assets/imageProcessor-Dz4gLRES.js`: `5.07 kB` (gzip `2.24 kB`) — dynamically imported on file drop/selection.
  - `dist/assets/imageProcessor.worker-BOPjMtaT.js`: `9.36 kB` — Web Worker chunk loaded asynchronously only when uploads occur.

---

## 4. Automated Test & Cross-Profile Verification Results

- **Unit Tests (`npm run test --workspace ui`)**: **173 / 173 passed** (`0` failed, `0` skipped, run after final edit):
  - `ui/src/features/media/metadataInspector.test.ts`: verifies JPEG APP1/EXIF/GPS/Owner/Serial/DateTime/IFD1-thumbnail/XMP/IPTC/COM inspection & full removal, PNG `eXIf`/`tEXt`/`iTXt`/XMP/`tIME` stripping, HEIC/SVG/corrupt rejection, EXIF Orientation `5–8` dimension rotation, non-upscaling resize math, and fictional address filename isolation.
  - `ui/src/features/media/mediaStorage.test.ts`: verifies `MemoryMediaStorage` variant storage/cleanup preserving published assets, duplicate detection, and `MockHolochainAdapter.replaceListingPhotos` cover/order/hidden-listing persistence.
  - `ui/src/features/media/photoGuidance.test.ts`: verifies non-blocking photography & privacy tips.
- **Production Build (`npm run build --workspace ui`)**: **Passed** (`tsc && vite build`, `2494 modules transformed`, `0` errors).
- **Mock Playwright E2E (`scripts/e2e.sh mock --reporter=list`)**:
  - Full mock suite: **22 / 22 passed** (`mock-host-property-management` 5/5, `mock-private-arrival` 6/6, `mock-property-media` 1/1, `mock-property-offers` 8/8, `mock-wallet` 2/2).
  - Independent browser profile retrieval (`browser.newContext()` inside `mock-property-media.spec.ts`): verified that when Context B receives only the shared `ListingPhoto` metadata (`local://<sha256>`) without Context A's IndexedDB bytes, Context B renders the honest `"Photo unavailable"` explanation (`data-testid="photo-unavailable"`) and never substitutes stock photography.

---

## 5. Remaining Backend Dependencies

Per §14 boundaries, Rust integrity/coordinator zomes, DNA files, and messaging were not modified:
1. **Decentralised cross-agent media retrieval**: Live Holochain conductors still store `local://<sha256>` in IndexedDB until the companion `media_blobs` DNA + `HolochainMediaStorage` adapter specified in [`docs/MEDIA_STORAGE_ARCHITECTURE.md`](MEDIA_STORAGE_ARCHITECTURE.md) are implemented.
2. **Photo replacement / deletion & room categories on DHT**: Adding `delete_listing_photo`, `replace_listing_photos` (permitted on both `Active` and `Archived` listings), and optional `category` / `width` / `height` fields on `ListingPhoto` will persist photo reordering, deletions, and room categories across devices on Holochain.

## Alpha 1.2: shared photographs

Photographs published from a host are now retrievable by other participants and survive the host going offline
while at least one participant/provider holding the media shard stays online. Design: SHARED_MEDIA_ARCHITECTURE.md;
guarantees and limits: DISTRIBUTED_MEDIA.md; replication: MEDIA_REPLICATION.md; numbers: MEDIA_BENCHMARKS.md.

* Listing references: `hhmedia://v1/<asset_id>` in the existing `storage_url`; `content_hash` unchanged. The
  rentals DNA is not modified.
* Availability states shown to hosts: processing, stored locally, publishing, published, replication pending,
  available remotely, temporarily unavailable, failed (never "available" from a local write).
* New listings publish their new photographs when the host saves; existing local-only photographs are published
  only through the per-photo **Publish to network** button.
* If the installation has no `media` role the app behaves exactly as Alpha 1.1 (local only, with the existing
  notice that other participants cannot see these photos).
* Editing captions/order/cover or removing photos on the real backend still needs a rentals DNA upgrade
  (DISTRIBUTED_MEDIA.md, "Photo operations").
