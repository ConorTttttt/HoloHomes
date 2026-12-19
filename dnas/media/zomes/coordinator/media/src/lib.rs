//! Coordinator for the public-media DNA. Writes are idempotent (re-publishing identical content
//! writes nothing), reads verify every byte they return, and a manifest is only published once all
//! of its chunks are retrievable, so a reader never sees a manifest whose bytes are missing.
use hdk::prelude::*;
use media_integrity::*;

#[derive(Serialize, Deserialize, Debug)]
pub struct PutChunkInput {
    #[serde(with = "serde_bytes")]
    pub bytes: Vec<u8>,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct PutChunkOutput {
    pub sha256: String,
    /// False when an identical chunk was already retrievable, so nothing was written.
    pub created: bool,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct GetChunkOutput {
    #[serde(with = "serde_bytes")]
    pub bytes: Vec<u8>,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct PublishManifestOutput {
    pub asset_id: String,
    pub created: bool,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct VariantAudit {
    pub name: String,
    pub chunks_total: u32,
    pub chunks_present: u32,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct AssetAudit {
    pub asset_id: String,
    pub manifest_found: bool,
    pub variants: Vec<VariantAudit>,
}

/// Chunk and index writes are idempotent content-addressed facts whose order does not matter, so they
/// use relaxed chain-top ordering: several can be in flight at once (and run alongside the booking and
/// escrow writes on the same chain) without "source chain head has moved" failures.
fn create_media_entry(entry: EntryTypes) -> ExternResult<EntryHash> {
    let entry_hash = match &entry {
        EntryTypes::MediaChunk(c) => hash_entry(c)?,
        EntryTypes::MediaManifest(m) => hash_entry(m)?,
    };
    let ScopedEntryDefIndex { zome_index, zome_type } = (&entry).try_into()?;
    let visibility = EntryVisibility::from(&entry);
    create(CreateInput::new(
        EntryDefLocation::app(zome_index, zome_type),
        visibility,
        entry.try_into()?,
        ChainTopOrdering::Relaxed,
    ))?;
    Ok(entry_hash)
}

fn create_index_link(base: AnyLinkableHash, target: EntryHash, link_type: LinkTypes, hex: &str) -> ExternResult<ActionHash> {
    let ScopedLinkType { zome_index, zome_type } = link_type.try_into()?;
    create_link_with_ordering(base, target, zome_index, zome_type, hex)
}

fn create_link_with_ordering(base: AnyLinkableHash, target: EntryHash, zome_index: ZomeIndex, link_type: LinkType, hex: &str) -> ExternResult<ActionHash> {
    HDK.with(|h| {
        h.borrow().create_link(CreateLinkInput::new(
            base,
            target.into(),
            zome_index,
            link_type,
            LinkTag::new(hex.as_bytes().to_vec()),
            ChainTopOrdering::Relaxed,
        ))
    })
}

fn guest(msg: impl Into<String>) -> WasmError {
    wasm_error!(WasmErrorInner::Guest(msg.into()))
}

fn base_for(hex: &str) -> ExternResult<AnyLinkableHash> {
    hash_base(hex).ok_or_else(|| guest("Expected a lower-case hex SHA-256"))
}

/// Index links for a digest: this agent's own state first (a publisher sees its own writes at once, and
/// a participant that already holds the data answers without a network round trip), then the network.
fn index_links(hex: &str, link_type: LinkTypes) -> ExternResult<Vec<Link>> {
    let base = base_for(hex)?;
    let local = get_links(LinkQuery::try_new(base.clone(), link_type.clone())?, GetStrategy::Local)?;
    if !local.is_empty() {
        return Ok(local);
    }
    get_links(LinkQuery::try_new(base, link_type)?, GetStrategy::Network)
}

fn get_record_any(hash: EntryHash) -> ExternResult<Option<Record>> {
    if let Some(r) = get(hash.clone(), GetOptions::local())? {
        return Ok(Some(r));
    }
    get(hash, GetOptions::network())
}

/// The verified chunk behind an index link, or `None` if the target cannot be read or does not match.
fn read_chunk_target(hex: &str, link: &Link) -> ExternResult<Option<MediaChunk>> {
    let Some(target) = link.target.clone().into_entry_hash() else {
        return Ok(None);
    };
    let Some(record) = get_record_any(target)? else {
        return Ok(None);
    };
    let chunk = record.entry().to_app_option::<MediaChunk>().ok().flatten();
    Ok(chunk.filter(|c| c.sha256 == hex && sha256_hex(&c.bytes) == hex))
}

fn find_chunk(hex: &str) -> ExternResult<Option<MediaChunk>> {
    for link in index_links(hex, LinkTypes::ChunkIndex)? {
        if let Some(chunk) = read_chunk_target(hex, &link)? {
            return Ok(Some(chunk));
        }
    }
    Ok(None)
}

/// Digests of the chunks this agent has itself written, read from its own source chain (actions only,
/// no entry bytes). A publisher's own writes are authoritative immediately; DHT visibility lags behind.
fn own_chunk_digests() -> ExternResult<std::collections::HashSet<String>> {
    let actions = query(ChainQueryFilter::new().action_type(ActionType::CreateLink))?;
    Ok(actions
        .into_iter()
        .filter_map(|r| match &r.action().data {
            ActionData::CreateLink(cl) => String::from_utf8(cl.tag.0.clone()).ok(),
            _ => None,
        })
        .collect())
}

fn chunk_is_retrievable(hex: &str) -> ExternResult<bool> {
    Ok(find_chunk(hex)?.is_some())
}

fn find_manifest(asset_id: &str) -> ExternResult<Option<MediaManifest>> {
    for link in index_links(asset_id, LinkTypes::AssetIndex)? {
        let Some(target) = link.target.into_entry_hash() else {
            continue;
        };
        let Some(record) = get_record_any(target)? else {
            continue;
        };
        if let Some(m) = record.entry().to_app_option::<MediaManifest>().ok().flatten() {
            if m.asset_id == asset_id && compute_asset_id(&m.variants) == asset_id {
                return Ok(Some(m));
            }
        }
    }
    Ok(None)
}

#[hdk_extern]
pub fn put_chunk(input: PutChunkInput) -> ExternResult<PutChunkOutput> {
    let chunk = MediaChunk {
        sha256: sha256_hex(&input.bytes),
        bytes: input.bytes,
    };
    if let ValidateCallbackResult::Invalid(reason) = validate_chunk(&chunk)? {
        return Err(guest(reason));
    }
    if own_chunk_digests()?.contains(&chunk.sha256) || chunk_is_retrievable(&chunk.sha256)? {
        return Ok(PutChunkOutput {
            sha256: chunk.sha256,
            created: false,
        });
    }
    let sha256 = chunk.sha256.clone();
    let action = create_media_entry(EntryTypes::MediaChunk(chunk))?;
    create_index_link(base_for(&sha256)?, action, LinkTypes::ChunkIndex, &sha256)?;
    Ok(PutChunkOutput {
        sha256,
        created: true,
    })
}

/// The verified bytes of one chunk, or `None` when no authority can supply them yet.
#[hdk_extern]
pub fn get_chunk(sha256: String) -> ExternResult<Option<GetChunkOutput>> {
    Ok(find_chunk(&sha256)?.map(|c| GetChunkOutput { bytes: c.bytes }))
}

#[hdk_extern]
pub fn has_chunks(hashes: Vec<String>) -> ExternResult<Vec<bool>> {
    hashes.iter().map(|h| chunk_is_retrievable(h)).collect()
}

#[hdk_extern]
pub fn publish_manifest(manifest: MediaManifest) -> ExternResult<PublishManifestOutput> {
    if let ValidateCallbackResult::Invalid(reason) = validate_manifest(&manifest)? {
        return Err(guest(reason));
    }
    if find_manifest(&manifest.asset_id)?.is_some() {
        return Ok(PublishManifestOutput {
            asset_id: manifest.asset_id,
            created: false,
        });
    }
    let own = own_chunk_digests()?;
    for variant in &manifest.variants {
        for chunk in &variant.chunks {
            if !own.contains(chunk) && !chunk_is_retrievable(chunk)? {
                return Err(guest(format!(
                    "Cannot publish: chunk {chunk} of variant {} is not retrievable yet",
                    variant.name
                )));
            }
        }
    }
    let asset_id = manifest.asset_id.clone();
    let action = create_media_entry(EntryTypes::MediaManifest(manifest))?;
    create_index_link(base_for(&asset_id)?, action, LinkTypes::AssetIndex, &asset_id)?;
    Ok(PublishManifestOutput {
        asset_id,
        created: true,
    })
}

#[hdk_extern]
pub fn get_manifest(asset_id: String) -> ExternResult<Option<MediaManifest>> {
    find_manifest(&asset_id)
}

/// Per-variant chunk availability from this agent's point of view (what it can retrieve now).
#[hdk_extern]
pub fn audit_asset(asset_id: String) -> ExternResult<AssetAudit> {
    let Some(manifest) = find_manifest(&asset_id)? else {
        return Ok(AssetAudit {
            asset_id,
            manifest_found: false,
            variants: vec![],
        });
    };
    let mut variants = Vec::new();
    for v in &manifest.variants {
        let mut present = 0u32;
        for c in &v.chunks {
            if chunk_is_retrievable(c)? {
                present += 1;
            }
        }
        variants.push(VariantAudit {
            name: v.name.clone(),
            chunks_total: v.chunks.len() as u32,
            chunks_present: present,
        });
    }
    Ok(AssetAudit {
        asset_id,
        manifest_found: true,
        variants,
    })
}
