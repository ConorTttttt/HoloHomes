//! Gallery mutation without an integrity change (docs/GALLERY_MUTATION_ARCHITECTURE.md, Option C):
//! cover, order, captions, removal and replacement persist for other participants; only the host can
//! change the gallery, and validation refuses another agent's attempt.
use std::time::Duration;

use holochain::prelude::*;
use holochain::sweettest::*;
use rentals::photo::{
    AddListingPhotoInput, GalleryPhotoInput, ListingPhotoView, RemoveListingPhotoInput,
    ReplaceListingGalleryInput, ReplaceListingGalleryOutput,
};
use rentals_integrity::ListingPhoto;

mod common;
use common::*;

fn photo(n: u32, caption: &str, cover: bool) -> GalleryPhotoInput {
    GalleryPhotoInput {
        storage_url: format!("hhmedia://asset-{n}"),
        content_hash: format!("sha256-{n}"),
        caption: caption.into(),
        is_cover: cover,
    }
}

fn urls(gallery: &[ListingPhoto]) -> Vec<String> {
    gallery.iter().map(|p| p.storage_url.clone()).collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn host_reorders_recaptions_replaces_and_removes_photos_and_the_guest_sees_it() {
    let (conductors, cells) = setup(2).await;
    let (host, guest) = (&cells[0], &cells[1]);
    let listing = create_listing(&conductors[0], host, "Gallery House", 51.5, -0.12).await;

    // Initial gallery through the original API.
    for n in 0..3u32 {
        let _: Record = conductors[0]
            .call(
                &host.zome("rentals"),
                "add_listing_photo",
                AddListingPhotoInput {
                    listing_hash: listing.clone(),
                    storage_url: format!("hhmedia://asset-{n}"),
                    content_hash: format!("sha256-{n}"),
                    caption: format!("photo {n}"),
                    sort_order: n,
                    is_cover: n == 0,
                },
            )
            .await;
    }

    // One revision: asset-2 becomes the cover and comes first, asset-0 is recaptioned and moved,
    // asset-1 is removed, asset-3 replaces it.
    let out: ReplaceListingGalleryOutput = conductors[0]
        .call(
            &host.zome("rentals"),
            "replace_listing_gallery",
            ReplaceListingGalleryInput {
                listing_hash: listing.clone(),
                photos: vec![
                    photo(2, "photo 2", true),
                    photo(0, "Front bedroom", false),
                    photo(3, "New kitchen", false),
                ],
            },
        )
        .await;
    assert_eq!(
        urls(
            &out.gallery
                .iter()
                .map(|v| v.photo.clone())
                .collect::<Vec<_>>()
        ),
        vec![
            "hhmedia://asset-2",
            "hhmedia://asset-0",
            "hhmedia://asset-3"
        ]
    );
    assert_eq!(
        out.kept, 0,
        "every reference changed position, caption or cover"
    );
    assert_eq!(out.created, 3);
    assert_eq!(out.references_removed, 3);
    assert!(out.gallery[0].photo.is_cover);
    assert_eq!(out.gallery.iter().filter(|v| v.photo.is_cover).count(), 1);

    // The same revision again keeps everything.
    let again: ReplaceListingGalleryOutput = conductors[0]
        .call(
            &host.zome("rentals"),
            "replace_listing_gallery",
            ReplaceListingGalleryInput {
                listing_hash: listing.clone(),
                photos: vec![
                    photo(2, "photo 2", true),
                    photo(0, "Front bedroom", false),
                    photo(3, "New kitchen", false),
                ],
            },
        )
        .await;
    assert_eq!(
        (again.kept, again.created, again.references_removed),
        (3, 0, 0)
    );

    // The guest's conductor sees the new gallery (old API and new API agree).
    let mut seen = Vec::new();
    for _ in 0..60 {
        seen = conductors[1]
            .call(
                &guest.zome("rentals"),
                "get_listing_photos",
                listing.clone(),
            )
            .await;
        if urls(&seen)
            == vec![
                "hhmedia://asset-2",
                "hhmedia://asset-0",
                "hhmedia://asset-3",
            ]
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    assert_eq!(
        urls(&seen),
        vec![
            "hhmedia://asset-2",
            "hhmedia://asset-0",
            "hhmedia://asset-3"
        ]
    );
    assert_eq!(seen[1].caption, "Front bedroom");
    let views: Vec<ListingPhotoView> = conductors[1]
        .call(
            &guest.zome("rentals"),
            "get_listing_gallery",
            listing.clone(),
        )
        .await;
    assert_eq!(views.len(), 3);

    // Removing one reference.
    let removed: u32 = conductors[0]
        .call(
            &host.zome("rentals"),
            "remove_listing_photo",
            RemoveListingPhotoInput {
                listing_hash: listing.clone(),
                photo_hash: views[2].photo_hash.clone(),
            },
        )
        .await;
    assert_eq!(removed, 1);
    let left: Vec<ListingPhotoView> = conductors[0]
        .call(
            &host.zome("rentals"),
            "get_listing_gallery",
            listing.clone(),
        )
        .await;
    assert_eq!(left.len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn only_the_host_can_change_a_gallery() {
    let (conductors, cells) = setup(2).await;
    let (host, guest) = (&cells[0], &cells[1]);
    let listing = create_listing(&conductors[0], host, "Guarded Gallery", 51.5, -0.12).await;
    let _: ReplaceListingGalleryOutput = conductors[0]
        .call(
            &host.zome("rentals"),
            "replace_listing_gallery",
            ReplaceListingGalleryInput {
                listing_hash: listing.clone(),
                photos: vec![photo(1, "a", true), photo(2, "b", false)],
            },
        )
        .await;
    await_consistency([host, guest])
        .await
        .unwrap();

    // The coordinator refuses another agent.
    let res: Result<ReplaceListingGalleryOutput, _> = conductors[1]
        .call_fallible(
            &guest.zome("rentals"),
            "replace_listing_gallery",
            ReplaceListingGalleryInput {
                listing_hash: listing.clone(),
                photos: vec![photo(9, "spam", true)],
            },
        )
        .await;
    assert_error_contains(res, "Only the listing host");

    // Validation refuses it too: a guest-written photo linked to the host's listing.
    let res: Result<Record, _> = conductors[1]
        .call_fallible(
            &guest.zome("rentals"),
            "add_listing_photo",
            AddListingPhotoInput {
                listing_hash: listing.clone(),
                storage_url: "hhmedia://spam".into(),
                content_hash: "sha256-spam".into(),
                caption: String::new(),
                sort_order: 0,
                is_cover: true,
            },
        )
        .await;
    assert!(
        res.is_err(),
        "a guest cannot add photos to the host's listing"
    );

    // Limits: one cover.
    let res: Result<ReplaceListingGalleryOutput, _> = conductors[0]
        .call_fallible(
            &host.zome("rentals"),
            "replace_listing_gallery",
            ReplaceListingGalleryInput {
                listing_hash: listing.clone(),
                photos: vec![photo(1, "a", true), photo(2, "b", true)],
            },
        )
        .await;
    assert_error_contains(res, "one cover");

    let gallery: Vec<ListingPhoto> = conductors[1]
        .call(&guest.zome("rentals"), "get_listing_photos", listing)
        .await;
    assert_eq!(
        urls(&gallery),
        vec!["hhmedia://asset-1", "hhmedia://asset-2"]
    );
}
