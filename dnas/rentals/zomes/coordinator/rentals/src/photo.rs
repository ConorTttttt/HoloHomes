use hdk::prelude::*;
use rentals_integrity::*;

use crate::{decode_entry, must_get_record};

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct AddListingPhotoInput {
    pub listing_hash: ActionHash,
    pub storage_url: String,
    pub content_hash: String,
    pub caption: String,
    pub sort_order: u32,
    pub is_cover: bool,
}

/// Adds photo metadata to a listing.
///
/// The image bytes are stored outside the DHT. This entry records the
/// storage location and content hash so clients can retrieve and verify it.
#[hdk_extern]
pub fn add_listing_photo(input: AddListingPhotoInput) -> ExternResult<Record> {
    let listing_record = must_get_record(input.listing_hash.clone(), true)?;
    let listing: Listing = decode_entry(&listing_record)?;

    if listing.status == ListingStatus::Archived {
        return Err(wasm_error!(WasmErrorInner::Guest(
            "Cannot add photos to an archived listing".into()
        )));
    }

    if listing_record.action().author() != &agent_info()?.agent_initial_pubkey {
        return Err(wasm_error!(WasmErrorInner::Guest(
            "Only the listing host can add photos".into()
        )));
    }

    let photo = ListingPhoto {
        listing_hash: input.listing_hash.clone(),
        storage_url: input.storage_url,
        content_hash: input.content_hash,
        caption: input.caption,
        sort_order: input.sort_order,
        is_cover: input.is_cover,
    };

    let photo_hash = create_entry(&EntryTypes::ListingPhoto(photo))?;

    create_link(
        input.listing_hash,
        photo_hash.clone(),
        LinkTypes::ListingToPhotos,
        (),
    )?;

    must_get_record(photo_hash, true)
}

#[hdk_extern]
pub fn get_listing_photos(listing_hash: ActionHash) -> ExternResult<Vec<ListingPhoto>> {
    let links = get_links(
        LinkQuery::try_new(listing_hash, LinkTypes::ListingToPhotos)?,
        GetStrategy::Network,
    )?;

    let mut photos = Vec::new();

    for link in links {
        let Some(photo_hash) = link.target.into_action_hash() else {
            continue;
        };

        let Some(record) = get(photo_hash, GetOptions::default())? else {
            continue;
        };

        if let Ok(photo) = decode_entry::<ListingPhoto>(&record) {
            photos.push(photo);
        }
    }

    photos.sort_by_key(|photo| (photo.sort_order, !photo.is_cover));

    Ok(photos)
}

// ── Gallery mutation without an integrity change (docs/GALLERY_MUTATION_ARCHITECTURE.md) ──────────
//
// The rentals integrity zome already validates every part of this model: a `ListingToPhotos` link may
// only be created by the listing's author, to a `ListingPhoto` that author wrote naming that listing;
// links and photo entries may only be deleted by their author; photos are never edited in place. A
// gallery revision is therefore "delete the references that changed, create the new ones", all on the
// host's own source chain. Removing a reference does NOT delete the image: public media chunks stay
// on the media DNA and on any peer that holds them.

/// Most photographs one gallery may hold (the host photo manager allows the same).
pub const MAX_GALLERY_PHOTOS: usize = 30;

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ListingPhotoView {
    pub photo_hash: ActionHash,
    pub link_hash: ActionHash,
    pub author: AgentPubKey,
    pub photo: ListingPhoto,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct GalleryPhotoInput {
    pub storage_url: String,
    pub content_hash: String,
    pub caption: String,
    pub is_cover: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ReplaceListingGalleryInput {
    pub listing_hash: ActionHash,
    /// The whole gallery in display order: index = sort order.
    pub photos: Vec<GalleryPhotoInput>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ReplaceListingGalleryOutput {
    pub gallery: Vec<ListingPhotoView>,
    pub kept: u32,
    pub created: u32,
    /// References removed from the listing. The image data is not deleted (see above).
    pub references_removed: u32,
}

/// The listing's current gallery: live `ListingToPhotos` links whose photo was written by the listing's
/// author (validation already guarantees it; readers check again), in display order.
#[hdk_extern]
pub fn get_listing_gallery(listing_hash: ActionHash) -> ExternResult<Vec<ListingPhotoView>> {
    let listing_record = must_get_record(listing_hash.clone(), true)?;
    let host = listing_record.action().author().clone();
    let links = get_links(
        LinkQuery::try_new(listing_hash, LinkTypes::ListingToPhotos)?,
        GetStrategy::Network,
    )?;
    let mut out = Vec::new();
    for link in links {
        if link.author != host {
            continue;
        }
        let Some(photo_hash) = link.target.into_action_hash() else {
            continue;
        };
        let Some(record) = get(photo_hash.clone(), GetOptions::default())? else {
            continue;
        };
        if record.action().author() != &host {
            continue;
        }
        if let Ok(photo) = decode_entry::<ListingPhoto>(&record) {
            out.push(ListingPhotoView {
                photo_hash,
                link_hash: link.create_link_hash,
                author: host.clone(),
                photo,
            });
        }
    }
    // Stable display order; ties (two references written for the same slot) by the older link.
    out.sort_by(|a, b| {
        (
            a.photo.sort_order,
            !a.photo.is_cover,
            a.link_hash.get_raw_39(),
        )
            .cmp(&(
                b.photo.sort_order,
                !b.photo.is_cover,
                b.link_hash.get_raw_39(),
            ))
    });
    Ok(out)
}

fn host_only(listing_hash: &ActionHash) -> ExternResult<()> {
    let listing_record = must_get_record(listing_hash.clone(), true)?;
    let listing: Listing = decode_entry(&listing_record)?;
    if listing_record.action().author() != &agent_info()?.agent_initial_pubkey {
        return Err(wasm_error!(WasmErrorInner::Guest(
            "Only the listing host can change its photographs".into()
        )));
    }
    if listing.status == ListingStatus::Archived {
        return Err(wasm_error!(WasmErrorInner::Guest(
            "An archived listing's photographs cannot be changed".into()
        )));
    }
    Ok(())
}

fn remove_reference(view: &ListingPhotoView) -> ExternResult<()> {
    delete_link(view.link_hash.clone(), GetOptions::default())?;
    delete_entry(view.photo_hash.clone())?;
    Ok(())
}

/// Replaces the gallery with `photos` (in order): the cover, order, captions, removals and
/// replacements in one call. Unchanged references (same image, caption, position and cover flag) are
/// kept; every other current reference is removed and the new ones are created.
#[hdk_extern]
pub fn replace_listing_gallery(
    input: ReplaceListingGalleryInput,
) -> ExternResult<ReplaceListingGalleryOutput> {
    host_only(&input.listing_hash)?;
    if input.photos.len() > MAX_GALLERY_PHOTOS {
        return Err(wasm_error!(WasmErrorInner::Guest(format!(
            "A gallery holds at most {MAX_GALLERY_PHOTOS} photographs"
        ))));
    }
    let covers = input.photos.iter().filter(|p| p.is_cover).count();
    if covers > 1 {
        return Err(wasm_error!(WasmErrorInner::Guest(
            "A gallery has one cover photograph".into()
        )));
    }
    let mut wanted: Vec<ListingPhoto> = input
        .photos
        .iter()
        .enumerate()
        .map(|(i, p)| ListingPhoto {
            listing_hash: input.listing_hash.clone(),
            storage_url: p.storage_url.clone(),
            content_hash: p.content_hash.clone(),
            caption: p.caption.clone(),
            sort_order: i as u32,
            is_cover: p.is_cover,
        })
        .collect();
    if covers == 0 {
        if let Some(first) = wanted.first_mut() {
            first.is_cover = true;
        }
    }
    for p in &wanted {
        if let ValidateCallbackResult::Invalid(reason) = validate_listing_photo(p)? {
            return Err(wasm_error!(WasmErrorInner::Guest(reason)));
        }
    }

    let current = get_listing_gallery(input.listing_hash.clone())?;
    let mut keep = vec![false; wanted.len()];
    let mut removed = 0u32;
    for view in &current {
        match wanted.iter().position(|w| *w == view.photo) {
            Some(i) if !keep[i] => keep[i] = true,
            _ => {
                remove_reference(view)?;
                removed += 1;
            }
        }
    }
    let mut created = 0u32;
    for (i, photo) in wanted.iter().enumerate() {
        if keep[i] {
            continue;
        }
        let photo_hash = create_entry(&EntryTypes::ListingPhoto(photo.clone()))?;
        create_link(
            input.listing_hash.clone(),
            photo_hash,
            LinkTypes::ListingToPhotos,
            (),
        )?;
        created += 1;
    }
    Ok(ReplaceListingGalleryOutput {
        gallery: get_listing_gallery(input.listing_hash)?,
        kept: keep.iter().filter(|k| **k).count() as u32,
        created,
        references_removed: removed,
    })
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct RemoveListingPhotoInput {
    pub listing_hash: ActionHash,
    pub photo_hash: ActionHash,
}

/// Removes one photograph reference from the listing (not the image data).
#[hdk_extern]
pub fn remove_listing_photo(input: RemoveListingPhotoInput) -> ExternResult<u32> {
    host_only(&input.listing_hash)?;
    let mut removed = 0;
    for view in get_listing_gallery(input.listing_hash)? {
        if view.photo_hash == input.photo_hash {
            remove_reference(&view)?;
            removed += 1;
        }
    }
    Ok(removed)
}
