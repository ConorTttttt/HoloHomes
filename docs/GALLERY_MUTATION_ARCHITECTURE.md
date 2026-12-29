# Gallery mutation architecture (Alpha 1.2)

Hosts need to change a published gallery: change the cover, reorder, remove a photograph, replace one,
edit captions and categorise photographs by room. This document compares three designs, records what
the current experimental DNAs already guarantee, and recommends a path.

**Summary.** Five of the six operations (everything except room categories) are implemented now,
without changing either DNA, as **Option C**: the rentals DNA's existing, already-validated
create and delete operations on `ListingPhoto` entries and `ListingToPhotos` links, driven by new
coordinator functions. Persistent, network-visible **room categories** need an integrity change. The
recommended future change is **Option A** (in the rentals DNA, where listing ownership can be
validated). It is documented below for a separate approval decision. Nothing in this milestone changes
`uhC0kc-yCQS…` or `uhC0kzpL3x…`.

## 1. What the current rentals DNA already validates

From `dnas/rentals/zomes/integrity/rentals/src/lib.rs` (experimental private-messaging DNA
`uhC0kc-yCQSH7wgR2RtWsxGERabwV7JdaLkahBGWzEVQkKY1Qh4cy`):

| Operation | Integrity rule |
|---|---|
| Create `ListingPhoto` | Valid shape: storage URL ≤ 2048 characters, content hash ≤ 128, caption ≤ 500. |
| Create `ListingToPhotos` link | The base must be a `Listing`. The target must be a `ListingPhoto` whose `listing_hash` is that base. **The link author, listing author and photo author must be the same agent.** |
| Update `ListingPhoto` | **Rejected:** "Listing photos cannot be edited; delete and add a new photo". |
| Delete `ListingPhoto` | Only by its author. |
| Delete `ListingToPhotos` link | Only by the link's author (`validate_delete_link`). |

So the DNA already defines an authenticated, append-and-retract gallery: only the listing's host can
add a reference to its listing. A reference is changed by deleting it and writing a new one.
`ListingPhoto` has no category field, so categories were kept only in the host's browser
(`saveLocalPhotoCategories`), and guests never saw them.

## 2. The three options

### Option A: extend the rentals DNA (integrity change)

Add a room category to `ListingPhoto`, or a new `ListingGallery` entry: an ordered list of photo
references with captions, categories and the cover. Allow `ListingGallery` updates by the listing author,
validated in the same DNA as the listing.

| Concern | Assessment |
|---|---|
| Listing ownership | **Validated by the DHT**: `must_get_valid_record(listing)` in the same DNA, author equality. |
| Cross-DNA limits | None: the listing and the gallery are in one DNA. |
| Concurrent revisions | One writer (the host). An update chain (`original_action_address`) orders revisions; concurrent updates from two devices of one agent form a fork. Readers take the latest by action timestamp along the host's chain and flag forks. |
| Offline host | Same as listings: the published revision stays available from DHT authorities. |
| Stale updates | Validation can require `previous_gallery` to be the revision being updated, which rejects edits made against an outdated view. |
| Integrity | Strongest: invalid galleries never become valid DHT data. |
| Existing listings | Old `ListingPhoto` links remain readable; a listing without a `ListingGallery` falls back to them. |
| Migration | **DNA-breaking**: a new rentals DNA hash, so a new network (docs/DNA_VERSIONING.md). Existing test networks are not migrated. |
| Public media persistence | Unchanged: references point at content-addressed media; images are never deleted by a gallery change. |
| Complexity | Moderate: one entry type and its validation, coordinator, UI. |
| Maintainability | Good: one source of truth beside the listing. |

### Option B: versioned gallery manifest in the media DNA (integrity change to media)

A signed `GalleryRevision { listing_hash, revision, previous, photos[] }` entry in the media DNA.

| Concern | Assessment |
|---|---|
| Listing ownership | **Not validatable by the media DNA**: it cannot read rentals records. Validation can only check that the revision is well-formed and that its author also wrote the previous revision. |
| Cross-DNA limits | Ownership is a reader-side check: fetch the listing from rentals and accept only revisions whose author equals the listing's author (the same agent key in both cells). Anyone can still write revisions naming any listing; readers must discard them. |
| Concurrent revisions | Revision number plus previous hash; forks are resolved by the reader. |
| Offline host | Served by media peers and providers, so it can stay available even where rentals data is thin. |
| Stale updates | Previous-hash check, validated within the media DNA. |
| Integrity | Weaker: spam revisions are valid DHT data that every reader has to filter. |
| Existing listings | Requires a fallback to rentals `ListingPhoto` links. |
| Migration | **Media-DNA-breaking**: a new media DNA hash (the media network has no production data yet). |
| Complexity / maintenance | Two sources of truth for one listing; ownership logic duplicated in every client. |

### Option C: existing immutable listing references plus a verifiable revision model, using existing APIs (no DNA change) — implemented

A gallery revision is a set of `ListingToPhotos` links and `ListingPhoto` entries on the host's chain.
Changing it removes the references that differ (author-only deletes) and writes new ones (author-only
creates), all validated by the current integrity rules.

| Concern | Assessment |
|---|---|
| Listing ownership | **Validated by the DHT** (existing `ListingToPhotos` rule: link, listing and photo share one author). `get_listing_gallery` re-checks the author when reading. |
| Cross-DNA limits | None: references live in rentals; images in media are content-addressed and verified by hash. |
| Concurrent revisions | One writer. Calls go through the rentals write lane (`sharedWriteLanes`), so one tab's replacements are serialised. Two devices of one agent editing at once can leave both sets of creates; ties are ordered deterministically (sort order, then link hash), and the next save normalises the gallery. |
| Offline host | Links and entries are DHT data held by rentals authorities; images are held by media peers and providers. |
| Stale updates | Not enforced by validation. Each replacement is computed from the host's current view, so an outdated tab can undo a newer edit. Mitigated by the write lane; truly fixed only by Option A's `previous_gallery`. |
| Propagation | Readers may briefly see a mix of old and new references while deletes and creates propagate. Display order is stable regardless. |
| Integrity | Strong for ownership and shape; no single "revision" object. |
| Existing listings | Fully compatible: the same entries and links as before. |
| Migration | **None.** Coordinator change only: the DNA hash is unchanged; the hApp checksum changes. |
| Public media persistence | Removing a reference does **not** delete the image. Chunks stay on the media DNA and on every peer or provider holding them, and anyone who has the `hhmedia://` reference can still fetch them. The UI says "removed from this listing", never "deleted". |
| Room categories | **Not supported** persistently: there is no field. Categories stay host-local, as before. |
| Complexity / maintenance | Low: about 200 lines of coordinator code, no schema. |

## 3. Recommendation

1. **Now: Option C** (implemented in `dnas/rentals/zomes/coordinator/rentals/src/photo.rs`):
   * `get_listing_gallery(listing_hash) -> [ListingPhotoView { photo_hash, link_hash, author, photo }]`
   * `replace_listing_gallery({ listing_hash, photos: [{ storage_url, content_hash, caption, is_cover }] })`
     keeps unchanged references and removes and creates the rest. It enforces: host only, listing not
     archived, at most 30 photographs, at most one cover (the first becomes the cover if none is set),
     and the integrity shape rules. It returns `{ gallery, kept, created, references_removed }`.
   * `remove_listing_photo({ listing_hash, photo_hash })` removes one reference.
   * The UI (`HolochainAdapter.replaceListingPhotos`) uses it when a host edits a listing's photographs.
     Cover, order, removal, replacement and caption changes persist for every participant.
2. **With the next approved rentals integrity change: Option A**, which also brings persistent room
   categories and stale-update protection. Proposed schema:

   ```rust
   pub struct ListingGallery {
       pub listing_hash: ActionHash,          // original listing action
       pub previous_gallery: Option<ActionHash>,
       pub photos: Vec<GalleryPhoto>,         // display order; at most 30
   }
   pub struct GalleryPhoto {
       pub storage_url: String,               // hhmedia://… or local://…
       pub content_hash: String,
       pub caption: String,                   // ≤ 500 characters
       pub category: Option<String>,          // room: one of a fixed list, e.g. bedroom, kitchen
       pub is_cover: bool,                    // exactly one when photos is non-empty
   }
   // Validation: author == listing author; photos ≤ 30; exactly one cover; category in the fixed list;
   // an update keeps listing_hash and has previous_gallery == the action it updates.
   // Link ListingToGallery (author == listing author). Readers prefer the newest valid ListingGallery,
   // and otherwise fall back to the Option C ListingToPhotos references.
   ```

   Migration: a new rentals DNA hash means a new network. Existing experimental networks keep working
   on the current DNA, and nothing is migrated in place. Per docs/DNA_VERSIONING.md this needs explicit
   approval and a hand-edited identity file.
3. **Option B is not recommended**: the media DNA cannot validate listing ownership, and moving
   authority there would make every client a validator.

## 4. Honest limits shown to hosts

* "Removed from this listing" means the reference is gone; it does **not** delete the photograph from
  the network. Anyone who already holds the image or its reference can still retrieve it while a peer
  holds it.
* Room categories are kept on this device only until the rentals DNA gains a category field (Option A).
