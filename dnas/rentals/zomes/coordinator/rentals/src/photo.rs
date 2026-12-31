use std::collections::BTreeMap;

use hdk::prelude::*;
use rentals_integrity::*;

use crate::{decode_entry, guest_error, must_get_record};

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct AddListingPhotoInput {
    pub listing_hash: ActionHash,
    #[serde(with = "serde_bytes")]
    pub jpeg: Vec<u8>,
    #[serde(default)]
    pub caption: String,
    pub sort_order: u8,
}

/// Adds a photo to a listing, replacing any already at the same `sort_order`.
#[hdk_extern]
pub fn add_listing_photo(input: AddListingPhotoInput) -> ExternResult<ActionHash> {
    let listing_record = must_get_record(input.listing_hash.clone(), true)?;
    if listing_record.action().author() != &agent_info()?.agent_initial_pubkey {
        return Err(guest_error("Only the listing host can add photos"));
    }
    let photo_hash = create_entry(&EntryTypes::ListingPhoto(ListingPhoto {
        listing_hash: input.listing_hash.clone(),
        jpeg: input.jpeg,
        caption: input.caption,
        sort_order: input.sort_order,
    }))?;
    create_link(
        input.listing_hash,
        photo_hash.clone(),
        LinkTypes::ListingToPhotos,
        LinkTag::new(vec![input.sort_order]),
    )?;
    Ok(photo_hash)
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct GetListingPhotosInput {
    pub listing_hash: ActionHash,
    /// Fetch at most this many. Search results only need the cover.
    #[serde(default)]
    pub limit: Option<u32>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ListingPhotos {
    /// In display order, cover first.
    pub photos: Vec<ListingPhoto>,
    /// How many the listing has, whatever `limit` was.
    pub total: u32,
}

/// A listing's photos. Each slot holds one photo, so there are never more than `MAX_PHOTOS`.
#[hdk_extern]
pub fn get_listing_photos(input: GetListingPhotosInput) -> ExternResult<ListingPhotos> {
    let mut links = get_links(
        LinkQuery::try_new(input.listing_hash, LinkTypes::ListingToPhotos)?,
        GetStrategy::Network,
    )?;
    links.sort_by(|a, b| a.timestamp.cmp(&b.timestamp));
    let slots: BTreeMap<Vec<u8>, ActionHash> = links
        .into_iter()
        .filter_map(|link| Some((link.tag.0, link.target.into_action_hash()?)))
        .collect();

    let total = slots.len() as u32;
    let limit = input.limit.unwrap_or(u32::from(MAX_PHOTOS)) as usize;
    let mut photos = Vec::new();
    for hash in slots.into_values().take(limit) {
        if let Some(record) = get(hash, GetOptions::default())? {
            photos.push(decode_entry(&record)?);
        }
    }
    Ok(ListingPhotos { photos, total })
}
