# HoloHomes — Media Privacy & Local Metadata Protection

Branch: `feat/property-media`

## 1. Scope & Privacy Separation

This milestone applies strictly to **public property photography** displayed on property cards, listing galleries, saved trip lists, and host guest previews.

- Public listing photos are kept completely separate from:
  - Private arrival information (`PropertyPrivateDetails`, `PropertyAccessDetails`, `ArrivalInfoDelivery`)
  - Host–guest private messages and encrypted arrival attachments
  - Guest identity documents and future dispute evidence
- Never store door codes, key-safe photographs, street signs, house numbers, or booking/dispute artefacts in `ListingPhoto` records or the public media IndexedDB cache (`holohomes-photo-storage`).
- All uploaded photos are processed **100% locally in the browser** (Web Worker + `OffscreenCanvas` with main-thread `<canvas>` fallback). No external compression, moderation, or AI tagging service is ever called.

---

## 2. Automatic Metadata Stripping Pipeline

Every photograph selected or dropped in `HostPhotoManager` passes through `ui/src/features/media/imageProcessor.ts` (and `imageProcessor.worker.ts`) before entering persistent IndexedDB storage or being linked on a listing.

### Supported Input Formats
- **JPEG** (detected via `FF D8 FF` magic bytes)
- **PNG** (detected via `89 50 4E 47 0D 0A 1A 0A` signature)
- **WebP** (detected via `RIFF....WEBP` signature)
- **HEIC / HEIF** (detected via ISO-BMFF `ftyp` brands `heic`, `heix`, `hevc`, `hevx`, `mif1`, `msf1`, MIME type, or `.heic`/`.heif` extension): explicitly rejected with a clear user-facing explanation directing hosts to export as JPEG/PNG/WebP (or enable *Settings → Camera → Formats → Most Compatible* on iOS), rather than failing silently or uploading raw metadata-heavy files.
- **SVG / scripts / non-images**: explicitly rejected (`Unsupported or invalid image file`).

### Stripped Embedded Metadata
The processing pipeline removes all unnecessary embedded metadata:
- **GPS coordinates & location tags** (`GPSInfoIFDPointer` `0x8825` / GPS IFD)
- **EXIF identity & device fields** (`Make`, `Model`, `Software`, `Artist`, `CameraOwnerName` `0xA430`, `BodySerialNumber` `0xA431`, `LensSpecification`)
- **Original capture timestamps** (`DateTime`, `DateTimeOriginal`, `DateTimeDigitized`, PNG `tIME`)
- **Embedded EXIF thumbnails** (`IFD1` thumbnail offsets/lengths)
- **XMP packets** (JPEG `APP1` `http://ns.adobe.com/xap/1.0/`, PNG `iTXt` XMP, WebP `XMP `)
- **IPTC / Photoshop blocks** (JPEG `APP13` `Photoshop 3.0`)
- **Unnecessary text/comment segments** (JPEG `COM` `0xFFFE`, non-ICC `APP3`–`APP15`, PNG `eXIf`, `tEXt`, `zTXt`, `iTXt`)

### Visual Orientation Preservation
Smartphone portraits frequently store rotated sensor pixels with EXIF `Orientation` tags (`1`–`8`). Before stripping EXIF:
1. `inspectImageMetadata` parses TIFF/EXIF IFD0 orientation (`1`–`8`).
2. `createImageBitmap(blob, { imageOrientation: 'from-image' })` bakes the upright pixel orientation directly into raw RGBA canvas pixels.
3. Re-encoding into clean WebP/JPEG produces upright visual output with `Orientation = 1` (normal) and zero EXIF segments.

### Post-Encode Clean-Byte Verification
1. Every encoded variant (`thumbnail`, `card`, `gallery`, `fullscreen`) is run through binary strippers (`stripJpegMetadataBytes` / `stripPngMetadataBytes`) as defense in depth if a browser encoder emits extra segments.
2. `verifyCleanImageBytes(bytes)` re-parses the final encoded byte stream and rejects encoding if **any** EXIF, GPS, XMP, IPTC, comment, device/owner, timestamp, embedded thumbnail, or non-1 orientation flag remains.
3. The SHA-256 `contentHash` (`crypto.subtle.digest('SHA-256', ...)`) is computed strictly over the **stripped, optimised** primary bytes (`fullscreen` variant), never over the raw metadata-laden original upload.

---

## 3. Elimination of Filename & URL Metadata Leaks

- Previously, `HostDashboard.tsx` populated new photo captions from `file.name.replace(/\.[^.]+$/, '').replace(/[-_]/g, ' ')`, risking public leakage when filenames contain street addresses, postcodes, or camera timestamps (e.g., `42-fictional-oak-road-nw5-2xx.jpg`).
- Now:
  - `sanitizeDefaultCaption()` always initializes uploaded captions to `""` (empty string).
  - Storage URLs use opaque content hashes (`local://<sha256>`) resolved into ephemeral `blob:` URLs via `PhotoImg`.
  - No coordinates, filenames, EXIF fields, or timestamps appear in public `ListingPhoto` records, `localStorage` state, URLs, or console logs.

---

## 4. Browser Memory & Temporary Upload Hygiene

- **Object URL cleanup**: `PhotoImg` revokes every generated `blob:` URL when unmounted, scrolled/swapped, or when `storageUrl` / `variant` changes. Main-thread decode fallback revokes transient input object URLs inside `finally`.
- **Safe draft cleanup**: Uploaded photos are initially tagged `{ temporary: true }` in IndexedDB `metadata`.
  - Publishing or saving promotes used hashes via `markPhotosPublished(hashes)` (`temporary: false`).
  - Cancelling/discarding an unsaved wizard (`discard-photo-changes-btn`) invokes `cleanupTemporaryPhotos(hashes)`, deleting **only** records marked `temporary: true` so existing published photos or shared content-addressed hashes are never evicted automatically.

---

## 5. Visible-Content Caveat & Host Guidance

Technical metadata stripping cannot redact what is visually photographed inside the frame. Both the `HostPhotoManager` privacy notice (`data-testid="media-privacy-notice"`) and `evaluatePhotoGuidance()` remind hosts to keep personal documents, door codes, key safes, Wi-Fi passwords, house numbers, and street signs out of public photographs.

## Shared (network) publication — Alpha 1.2

Publishing to the `media` DNA makes the bytes readable by **every participant in that network, indefinitely**.
* Only the existing browser pipeline's output is published: orientation applied, re-encoded WebP/JPEG/PNG
  variants, EXIF/GPS/XMP/IPTC/device/owner/filename data absent. `publish` refuses a photo whose stored master
  does not match its `content_hash`; originals are never uploaded.
* **Verified on the actual published bytes** (live-08): images retrieved by independent participants were decoded
  with Pillow and scanned; no EXIF/XMP/ICC chunk, no GPS/camera/owner markers (source fixtures deliberately carry
  GPS, camera make/serial and owner name). This checks the transport output of fixtures shaped like pipeline
  output; the browser pipeline's own stripping remains covered by `metadataInspector.test.ts` and Playwright.
* Manifests hold only digests, dimensions, MIME types and lengths: no addresses, access codes, arrival details,
  captions or messages. Captions stay in `ListingPhoto`, as before.
* Do not use this path for private evidence or guest documents; it has no access control by design.
* **Persistence:** removing a listing photo reference does not delete distributed copies. Hosts must be told
  before publishing (the publish control is an explicit action; the existing privacy notice remains).
* Participants who browse cache third-party photographs locally (≤ 64 MiB, LRU); they are not obliged to retain
  or serve more than their conductor's normal DHT share.
* Provider IP exposure: retrieval is peer-to-peer through Holochain's networking, as for all HoloHomes data.
