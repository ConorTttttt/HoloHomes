//! Multi-conductor tests of the public-media DNA: independent conductors, independent storage.
use std::path::Path;
use std::time::Duration;

use holochain::prelude::*;
use holochain::sweettest::*;
use media::{AssetAudit, GetChunkOutput, PublishManifestOutput, PutChunkInput, PutChunkOutput};
use media_integrity::*;

async fn setup(agents: usize) -> (SweetConductorBatch, Vec<SweetCell>) {
    let mut conductors = SweetConductorBatch::standard(agents).await;
    let dna_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../workdir/media.dna");
    let dna_file = SweetDnaFile::from_bundle(&dna_path).await.unwrap();
    let apps = conductors.setup_app("media", &[dna_file]).await.unwrap();
    (conductors, apps.cells_flattened().into_iter().cloned().collect())
}

fn photo(seed: u8, len: usize) -> Vec<u8> {
    (0..len).map(|i| (i as u8).wrapping_mul(31).wrapping_add(seed)).collect()
}

struct Published {
    manifest: MediaManifest,
    variants: Vec<(String, Vec<u8>)>,
}

async fn publish(c: &SweetConductor, cell: &SweetCell, photos: &[(&str, Vec<u8>)]) -> Published {
    let zome = cell.zome("media");
    let mut variants = Vec::new();
    let mut stored = Vec::new();
    for (name, bytes) in photos {
        let mut chunk_hashes = Vec::new();
        for chunk in bytes.chunks(CHUNK_SIZE) {
            let out: PutChunkOutput = c
                .call(&zome, "put_chunk", PutChunkInput { bytes: chunk.to_vec() })
                .await;
            chunk_hashes.push(out.sha256);
        }
        stored.push((name.to_string(), bytes.clone()));
        variants.push(MediaVariant {
            name: name.to_string(),
            mime_type: "image/webp".into(),
            width: 800,
            height: 600,
            byte_length: bytes.len() as u32,
            sha256: sha256_hex(bytes),
            chunks: chunk_hashes,
        });
    }
    let manifest = MediaManifest {
        version: 1,
        kind: MEDIA_KIND_PUBLIC_IMAGE.into(),
        asset_id: compute_asset_id(&variants),
        variants,
    };
    let out: PublishManifestOutput = c.call(&zome, "publish_manifest", manifest.clone()).await;
    assert!(out.created);
    Published { manifest, variants: stored }
}

/// Reads a whole variant through `cell`, verifying every chunk and the whole-variant digest.
async fn retrieve(c: &SweetConductor, cell: &SweetCell, asset_id: &str, name: &str) -> Option<Vec<u8>> {
    let zome = cell.zome("media");
    let manifest: Option<MediaManifest> = c.call(&zome, "get_manifest", asset_id.to_string()).await;
    let variant = manifest?.variants.into_iter().find(|v| v.name == name)?;
    let mut bytes = Vec::new();
    for h in &variant.chunks {
        let chunk: Option<GetChunkOutput> = c.call(&zome, "get_chunk", h.clone()).await;
        let chunk = chunk?;
        assert_eq!(&sha256_hex(&chunk.bytes), h, "a returned chunk must match its digest");
        bytes.extend(chunk.bytes);
    }
    assert_eq!(bytes.len() as u32, variant.byte_length);
    assert_eq!(sha256_hex(&bytes), variant.sha256);
    Some(bytes)
}

/// Waits (bounded) until `cell` can retrieve the variant.
async fn retrieve_eventually(
    c: &SweetConductor,
    cell: &SweetCell,
    asset_id: &str,
    name: &str,
) -> Vec<u8> {
    for _ in 0..60 {
        if let Some(b) = retrieve(c, cell, asset_id, name).await {
            return b;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    panic!("variant {name} of {asset_id} was not retrievable in time");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_independent_agent_retrieves_a_published_multi_chunk_photo() {
    let (conductors, cells) = setup(2).await;
    let big = photo(3, CHUNK_SIZE * 2 + 1234); // three chunks
    let small = photo(9, 5_000);
    let p = publish(&conductors[0], &cells[0], &[("thumbnail", small.clone()), ("fullscreen", big.clone())]).await;
    assert_eq!(p.manifest.variants[1].chunks.len(), 3);

    let got_big = retrieve_eventually(&conductors[1], &cells[1], &p.manifest.asset_id, "fullscreen").await;
    let got_small = retrieve_eventually(&conductors[1], &cells[1], &p.manifest.asset_id, "thumbnail").await;
    assert_eq!(got_big, big);
    assert_eq!(got_small, small);
    // A variant can be fetched without the others: the card was never published.
    assert!(retrieve(&conductors[1], &cells[1], &p.manifest.asset_id, "card").await.is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn identical_content_is_not_written_twice() {
    let (conductors, cells) = setup(1).await;
    let zome = cells[0].zome("media");
    let bytes = photo(1, 4000);
    let first: PutChunkOutput = conductors[0].call(&zome, "put_chunk", PutChunkInput { bytes: bytes.clone() }).await;
    let second: PutChunkOutput = conductors[0].call(&zome, "put_chunk", PutChunkInput { bytes }).await;
    assert!(first.created);
    assert!(!second.created);
    assert_eq!(first.sha256, second.sha256);

    let p = publish(&conductors[0], &cells[0], &[("card", photo(1, 4000))]).await;
    let again: PublishManifestOutput = conductors[0].call(&zome, "publish_manifest", p.manifest).await;
    assert!(!again.created, "republishing an identical photograph writes nothing");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_manifest_is_refused_until_every_chunk_is_retrievable() {
    let (conductors, cells) = setup(1).await;
    let zome = cells[0].zome("media");
    let bytes = photo(5, 3000);
    let variant = MediaVariant {
        name: "card".into(),
        mime_type: "image/webp".into(),
        width: 10,
        height: 10,
        byte_length: bytes.len() as u32,
        sha256: sha256_hex(&bytes),
        chunks: vec![sha256_hex(&bytes)],
    };
    let manifest = MediaManifest {
        version: 1,
        kind: MEDIA_KIND_PUBLIC_IMAGE.into(),
        asset_id: compute_asset_id(std::slice::from_ref(&variant)),
        variants: vec![variant],
    };
    let refused: Result<PublishManifestOutput, _> =
        conductors[0].call_fallible(&zome, "publish_manifest", manifest.clone()).await;
    assert!(refused.is_err(), "the chunk was never stored");
    let audit: AssetAudit = conductors[0].call(&zome, "audit_asset", manifest.asset_id.clone()).await;
    assert!(!audit.manifest_found);

    conductors[0].call::<_, PutChunkOutput>(&zome, "put_chunk", PutChunkInput { bytes }).await;
    let ok: PublishManifestOutput = conductors[0].call(&zome, "publish_manifest", manifest.clone()).await;
    assert!(ok.created);
    let audit: AssetAudit = conductors[0].call(&zome, "audit_asset", manifest.asset_id).await;
    assert!(audit.manifest_found);
    assert_eq!(audit.variants[0].chunks_present, audit.variants[0].chunks_total);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_forged_manifest_and_an_empty_chunk_are_rejected_by_the_zome() {
    let (conductors, cells) = setup(1).await;
    let zome = cells[0].zome("media");
    let empty: Result<PutChunkOutput, _> =
        conductors[0].call_fallible(&zome, "put_chunk", PutChunkInput { bytes: vec![] }).await;
    assert!(empty.is_err());
    let p = publish(&conductors[0], &cells[0], &[("card", photo(2, 100))]).await;
    let mut forged = p.manifest.clone();
    forged.asset_id = sha256_hex(b"not the real identity");
    let r: Result<PublishManifestOutput, _> = conductors[0].call_fallible(&zome, "publish_manifest", forged).await;
    assert!(r.is_err());
}

/// The acceptance sequence at DHT level: publisher, replica, then the publisher goes away for good
/// and a participant that joined with no data still retrieves verified bytes from the replica.
#[tokio::test(flavor = "multi_thread")]
async fn the_photo_survives_the_publisher_going_offline() {
    let (mut conductors, cells) = setup(3).await;
    let big = photo(11, CHUNK_SIZE + 77);
    let p = publish(&conductors[0], &cells[0], &[("gallery", big.clone())]).await;

    // Guest 1 (a replica) retrieves it, so another independent node now holds the verified bytes.
    let got = retrieve_eventually(&conductors[1], &cells[1], &p.manifest.asset_id, "gallery").await;
    assert_eq!(got, big);
    // Wait until the replica holds the data locally as an authority, not just in a request cache.
    await_consistency(60, [&cells[0], &cells[1]]).await.unwrap();

    // The original host stops. Its conductor is not used again.
    conductors[0].shutdown().await;

    // Guest 2 had no access to the host's storage: it reads the replica only.
    let got2 = retrieve_eventually(&conductors[2], &cells[2], &p.manifest.asset_id, "gallery").await;
    assert_eq!(got2, big);
    assert_eq!(sha256_hex(&got2), p.manifest.variants[0].sha256);
}
