# HoloHomes — Property Media Storage Architecture & Decentralised Investigation

Branch: `feat/property-media`

---

## 1. Audit of Existing Photo Storage (`integration/alpha-1.1`)

An end-to-end audit of `dnas/rentals/zomes/integrity/rentals/src/photo.rs`, `dnas/rentals/zomes/coordinator/rentals/src/photo.rs`, `ui/src/lib/photo-storage.ts`, `ui/src/components/PhotoImg.tsx`, `ui/src/adapters/HolochainAdapter.ts`, and `ui/src/adapters/MockHolochainAdapter.ts` established the following facts:

1. **Where image bytes are stored**:
   - In the real `HolochainAdapter` (`ui/src/adapters/HolochainAdapter.ts`), image bytes are stored **exclusively inside the uploader's local browser IndexedDB** (`holohomes-photo-storage`, object store `photos`, keyed by SHA-256 hex digest).
   - Seeded mock listings (`ui/src/adapters/seedData.ts`) reference Vite static asset URLs (`/src/assets/images/*.jpg`) bundled inside the UI build.
2. **Can another browser profile on the same machine retrieve uploaded bytes?**
   - **No.** IndexedDB is partitioned per browser profile / origin container. Another browser profile receives the `ListingPhoto` entry from Holochain with `storage_url: "local://<sha256>"`, finds nothing in its own IndexedDB, and receives `null` from `resolvePhotoUrl`.
3. **Can another physical device retrieve uploaded bytes?**
   - **No.** No remote blob fetch, peer-to-peer stream, or Holochain chunk retrieval exists in the current coordinator zomes or `HolochainAdapter`.
4. **What the Holochain DHT actually contains**:
   - `ListingPhoto` (`dnas/rentals/zomes/integrity/rentals/src/photo.rs`) stores only metadata linked from `listing_hash` via `ListingToPhotos`:
     - `listing_hash: ActionHash`
     - `storage_url: String` (max 2048 chars; `"local://<sha256>"`)
     - `content_hash: String` (max 128 chars; SHA-256 hex)
     - `caption: String` (max 500 chars)
     - `sort_order: u32`
     - `is_cover: bool`
   - **Zero image bytes exist on the Holochain DHT.** `photo.rs` explicitly comments: *"The image bytes are stored outside the DHT. This entry records the storage location and content hash so clients can retrieve and verify it."*
5. **Was raw image metadata retained previously?**
   - **Yes.** Previously `storePhoto(file)` hashed and stored the untouched raw `File` `Blob` directly into IndexedDB, preserving all EXIF GPS coordinates, camera serials, timestamps, IPTC, and XMP headers locally. (Resolved in this milestone: files now pass through `imageProcessor` before storage.)
6. **Did filenames previously become public captions?**
   - **Yes.** Previously `HostDashboard.tsx` derived `caption` from `file.name.replace(/\.[^.]+$/, '').replace(/[-_]/g, ' ')`. (Resolved in this milestone: `sanitizeDefaultCaption()` always initializes blank captions.)
7. **What happens if a host clears browser storage?**
   - All uploaded `local://<sha256>` bytes are permanently lost from that browser. The `ListingPhoto` metadata records remain immutable on the DHT pointing to an unresolvable `local://` hash.
8. **Do published photos survive application upgrades?**
   - Same-origin IndexedDB data survives normal app bundle refreshes/upgrades, **unless** the user clears site data, switches browser profile/app container (e.g., new Holochain Launcher origin port/bucket), or moves devices.
9. **Does deleting or hiding/archiving a listing remove local media?**
   - **No.** Neither `update_listing(Archived)` nor `delete_entry` cleans up IndexedDB blobs. Furthermore, `ListingPhoto` entries on the integrity zome cannot be edited (`validate_update` returns `Invalid`), `coordinator/rentals/src/photo.rs` has no `delete_listing_photo` or `replace_listing_photos` extern, and `add_listing_photo` rejects `Archived` listings.

---

## 2. Clean `MediaStorage` Frontend Abstraction (`ui/src/features/media/`)

To decouple React components from storage mechanics and allow seamless drop-in of decentralised Holochain blob retrieval without UI rewrites:

- Defined typed `MediaStorage` interface (`ui/src/features/media/types.ts`) and implemented:
  - **`IndexedDbMediaStorage`** (`ui/src/features/media/mediaStorage.ts`, DB v2): preserves the legacy v1 `photos` store, adds `variants` (`${contentHash}:${variant}` for `thumbnail` / `card` / `gallery` / `fullscreen`) and `metadata` stores (tracking dimensions, byte sizes, and `temporary` flag for abandoned draft cleanup).
  - **`MemoryMediaStorage`**: in-memory `MediaStorage` for deterministic unit tests.
- Extended `HoloHomesAdapter` cleanly with backward-compatible optional methods (`storeProcessedPhoto`, `markPhotosPublished`, `cleanupTemporaryPhotos`, `replaceListingPhotos`, `getMediaStorageCapabilities`) and `variant` parameter on `resolvePhotoUrl(storageUrl, variant)`.
- Updated `PhotoImg.tsx` to load responsive variants cleanly, display an honest `"Photo unavailable"` state (`data-testid="photo-unavailable"`) when another profile/device lacks bytes, and **never substitute stock photography**.

---

## 3. Decentralised Media Storage Investigation (5 Approaches × 12 Criteria)

Evaluating how HoloHomes on **Holochain 0.7.1** should distribute public property photographs between independent agents:

- **Approach A — Holochain-Native Single-Entry CAS / DHT Entries**: Store processed image blobs (`150 KB–350 KB`) as single Holochain app entries (`EntryVisibility::Public`) content-addressed on the rentals or companion DHT.
- **Approach B — Chunked Image Storage with SHA-256 Verification (Companion `media_blobs` DNA)**: Split optimised image variants into fixed `128 KB–256 KB` chunks (`MediaChunk`) linked from a `MediaManifest` (`root_hash`, `chunk_hashes[]`, `mime_type`, `width`, `height`), fetched lazily by variant (`thumbnail` first) and verified byte-for-byte via SHA-256.
- **Approach C — Existing Holochain Libraries (`holochain-open-dev/file-storage`)**: Reuse community `hc_zome_file_storage_integrity` / `hc_zome_file_storage_coordinator` crate for chunked file entries on the DHT.
- **Approach D — Optional Independently Operated Media Providers (Blossom / IPFS / Host S3/CDN Mirror)**: Allow hosts to mirror stripped public images to an optional external content-addressed HTTP/IPFS/Blossom endpoint while keeping SHA-256 `content_hash` verification in `ListingPhoto`.
- **Approach E — Hybrid Local Cache + Decentralised Retrieval (Recommended)**: Serve local IndexedDB v2 variants immediately on hit, fetch missing variants from Holochain chunked CAS (Approach B) when peers are online, optionally fall back to an integrity-verified external provider mirror (Approach D) when peers are offline, and persist fetched variants into the viewer's IndexedDB cache.

### Comparison Matrix

| Criterion | A. Single-Entry DHT | B. Chunked CAS (`media_blobs` DNA) | C. `file-storage` Library | D. External Providers (IPFS/Blossom/HTTPS) | E. Hybrid Local + Chunked CAS + Optional Mirror |
| --- | --- | --- | --- | --- | --- |
| **Offline host availability** | High (DHT gossip replicates across peers) | High (DHT shards chunks across peers) | High (DHT shards chunks across peers) | High (provider HTTP server stays online) | **Highest** (DHT peers + local viewer caches + optional mirror) |
| **Storage requirements** | High per-peer gossip overhead; risks Holochain validation/WASM limits above ~1–2 MB | Bounded chunk size (128–256 KB) kept in separate `media_blobs` DNA so core bookings DHT stays small | Same as B (depends on file chunk size & separate DNA vs shared DNA) | Minimal on Holochain DHT (hashes only); external hosting cost on provider | Minimal on `rentals` DHT; bounded variant cache in IndexedDB + dedicated `media_blobs` DNA |
| **Network traffic** | Poor (eager full-image gossip during joins) | Good (fetch only needed variant chunks lazily: ~10 KB card vs full) | Fair–Good (chunked fetch, no built-in responsive variant selection unless wrapped) | Best HTTP range/CDN caching, single GET per variant | **Optimal** (IndexedDB cache hit = 0 bytes; viewport variant fetched lazily on miss) |
| **Retrieval speed** | Slow on large entries / cold gossip | Fast once chunks in neighbourhood (~100–400 ms per variant) | Similar to B | Very fast (<100 ms CDN), extra TLS dependency | **Fastest** (0–5 ms local IndexedDB hit, peer/mirror fallback on miss) |
| **Content integrity** | Verified by Holochain `ActionHash` / `EntryHash` | Verified by `EntryHash` + client SHA-256 check over reassembled bytes | Verified by `EntryHash` + `file-storage` chunk links | Verified client-side by matching fetched bytes against `ListingPhoto.content_hash` (SHA-256) | Verified end-to-end against `content_hash` regardless of transport |
| **Privacy** | Public DHT (must strip EXIF beforehand — handled in `feat/property-media`) | Public DHT (`media_blobs` scoped to public property photos only) | Public DHT if using standard `file_storage` crate | Leaks viewer IP to provider server unless proxied; must use stripped files | Local-first stripping before upload; viewer IP preserved for cached/P2P reads; external mirror opt-in only |
| **Durability** | Survives host browser wipe while peers hold arcs | High if peers pin/cache; survives host browser wipe | High while peers hold arcs | Depends on provider pinning/retention | **High** (host device + viewer caches + DHT arcs ± external pinning) |
| **Removal limitations** | DHT gossip history is append-only (`delete_entry` marks tombstone, old copies may exist in peers) | Same DHT append-only nature (must warn hosts like `HOST_PROPERTY_MANAGEMENT`) | Same DHT append-only nature | Provider `DELETE` actually removes uncached server copies | Transparently distinguishes DHT archival/unlink from remote deletion |
| **Caching** | Holochain `GetStrategy::Local` only | Holochain local store + IndexedDB cache | Built-in Holochain store + optional UI cache | Browser HTTP cache + IndexedDB | **Multi-tier**: IndexedDB variant cache (`thumbnail`/`card`/`gallery`/`fullscreen`) |
| **Central infrastructure dependency** | None (pure P2P) | **None** (pure P2P) | None (pure P2P) | High if sole transport; optional if fallback | **Zero mandatory central server**; 100% P2P capable |
| **Holochain `0.7.1` compatibility** | Native `hdi = 0.8.1` / `hdk = 0.7.1` | Native `hdi = 0.8.1` / `hdk = 0.7.1` | **Verify crate version**: many community releases target Holochain 0.3–0.5; porting chunking rules in-house (~150 LOC) avoids `hdi` mismatch | Standard browser `fetch()` + `AbortSignal` | **100% compatible** with HoloHomes workspace `hdi 0.8.1` / `hdk 0.7.1` |
| **Desktop & mobile suitability** | Poor on mobile (heavy WASM memory spikes for MB entries) | Good (small chunks + lazy `thumbnail`/`card` variants fit mobile RAM) | Fair–Good (needs variant wrapper for mobile) | Excellent bandwidth efficiency on mobile | **Best** (mobile downloads ~1–10 KB WebP cards, lazy 2400 px fullscreen only on tap) |

---

## 4. Recommended Architecture & Backend Specification for Claude

**Recommendation**: Adopt **Approach E (Hybrid Local Cache + Dedicated Chunked `media_blobs` DNA + Optional Provider Fallback)** implemented cleanly behind `MediaStorage`.

Key architectural rules:
1. Keep raw/optimised image blobs **out of the `rentals` DNA** (`Listing` and `ListingPhoto` remain compact so booking, messaging, and escrow state stay lightweight and fast).
2. Add a separate role `media_blobs` in `workdir/happ.yaml` (so nodes with tighter storage or mobile launchers can sync `media_blobs` lazily or configure retention without slowing financial settlement).
3. Store optimised **WebP** (already reduced 60–90% by this milestone: `thumbnail <= 480px`, `card <= 960px`, `gallery <= 1600px`, `fullscreen <= 2400px`) in `128 KB` chunks, so a typical property card (`2–20 KB`) fits in **1 single chunk**.

### Exact Rust + TypeScript Backend Specification

1. **Extend `rentals_integrity` & `rentals` coordinator (`dnas/rentals/`)**:
   - Extend `ListingPhoto` (`#[serde(default)]` for backward compatibility):
     ```rust
     pub struct ListingPhoto {
         pub listing_hash: ActionHash,
         pub storage_url: String,      // "hcblob://<manifest_hash>" or "local://<sha256>"
         pub content_hash: String,     // SHA-256 hex of primary (fullscreen) variant
         pub caption: String,
         pub sort_order: u32,
         pub is_cover: bool,
         #[serde(default)]
         pub category: Option<String>, // One of PHOTO_CATEGORIES
         #[serde(default)]
         pub width: Option<u32>,
         #[serde(default)]
         pub height: Option<u32>,
         #[serde(default)]
         pub variant_manifests: Option<BTreeMap<String, String>>, // thumbnail/card/gallery/fullscreen
     }
     ```
   - Coordinator functions on `rentals`:
     - `delete_listing_photo(photo_action_hash: ActionHash) -> ExternResult<()>`: host-only (`record.action().author() == me`), unlinks `ListingToPhotos` and deletes entry.
     - `replace_listing_photos(input: ReplaceListingPhotosInput) -> ExternResult<Vec<Record>>`: host-only atomic diff/replace preserving `sort_order`, `is_cover`, `caption`, and `category`, **permitted on both `Active` and `Archived` listings** (so hosts can edit photos while hidden without republishing!).
     - Relax `add_listing_photo` guard so hosts can also add photos to their own `Archived` listings.

2. **New `media_blobs` DNA (`dnas/media_blobs/`)**:
   - Integrity entries:
     - `MediaChunk { bytes: Vec<u8> }` (max `262_144` bytes = 256 KiB; integrity validates non-empty & bounded size).
     - `MediaManifest { root_sha256: String, mime_type: String, width: u32, height: u32, total_bytes: u32, chunk_hashes: Vec<EntryHash> }`.
   - Coordinator externs (`get_media_manifest(EntryHash)`, `store_media_variant(...)`, `get_media_chunk(EntryHash)`):
     - On `get_variant_bytes(manifest_hash)`: checks local IndexedDB (`IndexedDbMediaStorage`) first -> if miss, fetches `MediaManifest` + chunks from `media_blobs` zome -> verifies concatenated SHA-256 equals expected `content_hash` -> caches locally in IndexedDB -> returns `blob:` URL.
     - Optional provider fallback (`https://...` mirror in `variant_manifests`): only used if P2P `media_blobs` fails and verified against `content_hash` before rendering.

3. **Frontend Integration Path**:
   - Drop a `HolochainMediaStorage` class implementing `MediaStorage` (`ui/src/features/media/types.ts`) wrapping `IndexedDbMediaStorage` as L1 cache + `media_blobs` role calls as L2 network transport.
   - Pass it to `HolochainAdapter`; no changes to `HostPhotoManager`, `PropertyGallery`, `FullscreenGalleryModal`, `ListingCard`, or `PhotoImg` are required.
