# Cross-project media audit (Alpha 1.2)

Read-only audit of the related projects, done before any storage code was written. Reference checkouts were
made under `/mnt/holochain/hh-ref/` (fresh clones; the existing local clones, branches and worktrees were not
touched). **Evidence levels** used below: **[doc]** = claimed in documentation only; **[src]** = confirmed by
reading source; **[run]** = executed by me in this milestone. I executed none of the related projects' own test
suites (they need Python/Rust toolchains and, for MoQ, QUIC networking unrelated to this milestone); every
"tests" statement below is therefore **[src]** (tests exist in the tree) unless marked otherwise.

## Pinned references

| Project | Branch examined | Exact commit | Licence in repo |
|---|---|---|---|
| holochain-media-core | `integration/core-005-validation-20261117` (also `main` 9027a10, `feat/core-003-verified-cas` 5420d57, `ccr-53e220c1-45x2cc` 4989ee4) | `afffdfab644adf0d9fa76afa9f0a108e96f88eb4` | **None** ("not yet selected", README) |
| holochain-music | `feat/artwork-moq-distribution` (also `feat/s4-network-storage-node` e6c8764, `feat/s3-audits-and-replica-repair` 4786f56) | `f7311d6eecbceca19e6f3eefaea54cdabf70f245` | **None** found; README refers to CAL-1.0 obligations for a bundled conductor |
| Holochain_Video | `main` | `6e878c4` (newest branch `claude/holochain-video-revocation-maq48a`, not relevant to images) | **None** |
| holochain-open-dev/file-storage (Option E, third party) | `main-0.7` (default `main` targets hdk 0.5.3) | `ee0bffd6e1300010c933f46b454394a79bc234d8` | **MIT** (LICENSE file) |
| holochain-moq | `main` | `fba4ccf0e11b9840d1f0fa6636d5450fe56fb1e5` | `MIT OR Apache-2.0` in workspace `Cargo.toml` (no LICENSE file) |

**Licence consequence:** three of four projects have no licence file. HoloHomes therefore **does not copy or
vendor any code** from them. They are used as architectural and test-vector references; the same author owns
them, so a later extraction into Media Core is a licensing decision for that owner, not a technical blocker.

## Capability matrix

Categories: DR directly reusable · AD reusable through an adapter · MOD reusable with modification · REF
architectural reference · EXP experimental · UNS unsupported · NIM not implemented.

| Capability | Repo @ branch / commit | Source files | Lang | Runtime / Holochain | Status (evidence) | HoloHomes verdict |
|---|---|---|---|---|---|---|
| Typed IDs, rights flags | media-core @ `afffdfa` | `crates/content-core/src/lib.rs` | Rust | std only | operational [src] | **REF**: music-rights oriented; not needed for public photos |
| Signed manifest verification (Music S1/S2 v1 packages) | media-core @ `afffdfa` | `compat.rs`, `binding.rs` | Rust | std + ed25519 | operational, vector-tested against Python [src] | **REF/EXP**: verifies *Music ciphertext* manifests only; format is encrypted-package specific |
| Verified local CAS | media-core @ core-003 / `afffdfa` | `storage.rs` (`VerifiedCas`) | Rust, native fs | trusted local dir; no wasm, no browser | operational locally [src]; mid-write crash gate merged (PR 18) | **MOD/REF**: names objects by SHA-256 of **ciphertext**, `put_chunk` requires an authenticated Music manifest. Local disk only: **no network availability** |
| Resumable multi-host retrieval | media-core @ `afffdfa` | `content-retrieval/src/{fetch,transport}.rs` | Rust | `ObjectTransport` trait; mock transports only in-tree | operational against mocks [src]; real transports are in unmerged CORE-004 PR 8 draft | **REF** for the resume/abandon-bad-host design (adopted in `DistributedMediaStorage`) |
| Replication / network distribution | media-core | – | – | – | **NIM**: no network distribution, no public-media, no replica placement on any branch (PRs 6–19 are entitlement, key lifecycle, docs) | not usable as availability layer |
| Public (unencrypted) image assets | media-core | – | – | – | **NIM**; threat model requires fail-closed ciphertext | **do not weaken**: public photos live outside Core's contracts |
| Signed album artwork manifest | music @ `f7311d6` | `holochain_music/artwork_transport.py` | Python | needs Music S2 identity DNA + S1 host | EXP: branch says "pending testing", **never run on two live conductors** [doc, src] | **REF**: shows the manifest-pins-digest idea. Wrapping key is *publicly derived* (no confidentiality) |
| Image preparation | music @ `f7311d6` | `holochain_music/artwork.py` | Python | stdlib | operational locally [src]; RGB/RGBA PNG only, ≤1200×1200, ≤768 KiB, one image per album | **REF**: HoloHomes' browser pipeline already exceeds it (WebP/JPEG, 4 variants, EXIF/GPS strip) |
| Storage node, receipts | music @ `e6c8764` | `crates/storage-node`, docs `s4-storage-node.md` | Rust HTTP | loopback default; **pins one artist key**; S1 encrypted format only | prototype [doc, src] | **REF**: signed-receipt shape; single-artist pinning rules out multi-host marketplace |
| Audit / replica repair | music @ `4786f56` | `holochain_storage/{audit,repair}.py` | Python | local | operational locally [src] | **REF**: audit-then-repair semantics reused in `audit_asset` + refetch |
| Artwork over MoQ | music @ `f7311d6` | `artwork_transport.py` + `crates/moq-music` | Python+Rust | requires artist's host online | EXP; availability = artist's host | **REF**: this is exactly the "host must be online" model HoloHomes must improve on |
| Media preparation (FFmpeg), Creator Studio | video @ `6e878c4` | `scripts/prepare-creator.mjs`, `src/` | Node/TS | FFmpeg | operational for video [doc, src] | **REF**: keep out of image path (brief) |
| Resumable upload + quarantine receipts (tus) | video @ `6e878c4` | `server/` (Sprint 5) | Node | local lab, opt-in | EXP, localhost only [doc] | **REF**: resumability idea mirrored by idempotent chunk writes |
| HLS packaging / adaptive selection | video @ `6e878c4` | `src/`, `scripts/` | TS | hls.js | operational locally [doc] | **REF** for future walkthrough videos; unused now |
| MoQ transport | moq @ `fba4ccf` | `crates/{realtime,node,protocol}` | Rust, native QUIC (quinn/web-transport) | native processes; `app-web` is a loopback HTTP control surface and states "browser video is not implemented" | live streaming operational on native peers with real conductors [doc, src]; **no static-object retrieval API**, no browser transport | **UNS for browsers**; possible provider↔provider replication transport later |
| Generic chunked file zome | file-storage @ `main-0.7` `ee0bffd` | `dnas/file_storage_provider/zomes/*` (≈340 lines total) | Rust, hdk =0.7.1 / hdi =0.8.1 | any DNA; provider/consumer-gateway pair for remote retrieval | operational design [src]; **not run by me** | **MOD**: compatible and MIT, but chunks are unvalidated `SerializedBytes` addressed by Holochain entry hash (no SHA-256 content hash a ListingPhoto can pin, no size bounds), no variants, metadata stores a file name (a privacy regression for photos), no idempotent write check. Every one of those is what the `media` zome adds |
| Holochain discovery of MoQ peers | moq @ `fba4ccf` | `dna/`, `crates/hdk-bridge` | Rust | hdk (own workspace) | operational, two-conductor test [doc] | **REF**: "Holochain as discovery layer, bytes elsewhere" |

### Test coverage and vectors
Media Core ships Python-generated golden vectors (`scripts/generate_music_vectors.py`,
`generate_music_entitlement_vectors.py`) consumed by Rust tests: the right pattern. HoloHomes follows it:
`dnas/media/test-vectors/public-image-v1.json` is checked by **both** the Rust integrity zome and the TypeScript
client (run: both pass). A future Media Core "public-image" profile can adopt this vector file unchanged.

## Architecture options, compared on the verified evidence

Scale: ++ strong, + good, 0 neutral, – weak, ✗ fails. "Reuse" is code actually usable, not ideas.

| Criterion | A. `media_blobs` DNA | B. Music artwork adapted | C. Media Core + storage nodes | D. Hybrid (Core contracts + CAS + MoQ + cache) | E. Existing Holochain file library | F. Holochain refs + independent providers |
|---|---|---|---|---|---|---|
| Existing code reuse | 0 (patterns) | ✗ Python, Music-DNA-bound | – Core is ciphertext-only; no network layer | – depends on C | + MIT, hdk 0.7.1 on `main-0.7`; ~340 lines, would need validation, bounds, variants, filename removal | 0 |
| Works from the browser today | ++ app websocket only | ✗ | ✗ | ✗ (needs new transport) | ++ | – needs HTTP provider + CORS |
| Availability with host offline | + while any peer holds it | – artist's host only | – needs operated nodes | – | + | + if providers run |
| Mandatory central service | none | none | none but operators required | operators | none | operators |
| Offline reads | + IndexedDB cache | + | + | + | + | + |
| Integrity | ++ SHA-256 recomputed in validation and client | + | ++ | ++ | + | + client-verified |
| Privacy | public DNA, sanitised only | public key derivation | encrypted | mixed | public | provider sees IPs |
| Storage amplification | DHT arc (≈ #full-arc peers) | 1× | n× operated | n× | DHT | n× |
| Engineering effort | M (done here) | L–XL | XL | XL | M + port risk | L |
| Holochain 0.7.1 | ++ hdk 0.7.1 | n/a | n/a | n/a | + on branch `main-0.7` (verified in `Cargo.toml`) | n/a |
| Rentals DNA identity | untouched | untouched | untouched | untouched | untouched | untouched |
| Future video | – (not for streams) | – | + | ++ | – | + |
| Cross-app reuse | + (public-image profile) | – | ++ | ++ | + | + |

**Decision.** *A hybrid whose first transport is a separate `media` DNA (Option A) behind a transport-agnostic
`MediaTransport` interface, a verified bounded IndexedDB cache, and a manifest contract designed to be adopted
by Media Core (Options D/F as extension points).*

Why, from the evidence:
1. The browser can speak only to its Holochain conductor. Of everything audited, only a Holochain DNA is
   reachable from HoloHomes' UI without new infrastructure.
2. Nothing audited provides network availability for *public* images: Media Core's CAS is local and
   ciphertext-bound; Music artwork needs the artist's host online (the very failure to fix); MoQ has no
   browser or static-object path.
3. A **separate** DNA means the approved rentals DNA is byte-identical (verified, see
   SHARED_MEDIA_ARCHITECTURE.md). The brief asked not to create a DNA merely because it was proposed; this one
   is justified by items 1–2, and every other option can later be added as another `MediaTransport` without
   changing references.
4. Not chosen: B (Python + Music identity DNA), C/D (would need an operated-node fleet and a new browser
   transport before any photo works), E (the closest candidate: MIT and hdk 0.7.1 on `main-0.7`. I did not adopt it because the pieces HoloHomes needs are exactly what it lacks: a recomputed SHA-256 that a `ListingPhoto.content_hash` can pin, size bounds, variants, and no stored file names. Wrapping it would mean forking its integrity zome, i.e. the same new DNA plus an extra dependency. The `media` zome is a small, auditable equivalent; if the owner prefers upstream reuse, `MediaTransport` makes swapping possible without changing references).

## What is reused vs adapted vs new

* **Reused from the projects (concepts, not code):** SHA-256 content addressing with bounded, length-checked
  reads (Core `storage.rs`); abandon-a-bad-host and resume-from-verified-objects retrieval (Core
  `fetch.rs`); audit/repair vocabulary (Music S3); "Holochain for discovery/references, bytes elsewhere"
  (MoQ); golden vectors shared across languages (Core scripts); manifest pins digest of variants (Music artwork).
* **Requires adaptation later:** Core's `ObjectTransport` ↔ `MediaTransport` (a thin adapter can make one
  satisfy the other); Music artwork could adopt `public-image/v1` to gain multi-variant and host-offline
  availability.
* **New:** `media` DNA, `public-image/v1`, `DistributedMediaStorage`, verified LRU cache, availability model,
  live suite.
