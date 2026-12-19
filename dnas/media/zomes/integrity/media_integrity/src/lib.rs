//! Public property-media DNA: content-addressed, verified, immutable image chunks and manifests.
//!
//! Scope: PUBLIC, already-sanitised listing photographs only (see docs/SHARED_MEDIA_ARCHITECTURE.md).
//! Nothing private (addresses, arrival details, messages, evidence) belongs here: every entry is
//! readable by every participant in this DNA's network.
//!
//! Identity model (versioned, `public-image/v1`):
//! - a *chunk* is up to `CHUNK_SIZE` bytes, named by its SHA-256, which validation recomputes;
//! - a *manifest* lists the encoded variants of one photograph (each with its own SHA-256, length,
//!   dimensions and ordered chunk hashes) and is named by `asset_id`, a SHA-256 over the canonical
//!   variant list, which validation also recomputes. Storage-provider availability is never part of
//!   the manifest, so identities do not change when a new provider holds the bytes.
//! - lookup links start from an `ExternalHash` that *is* the SHA-256, so a wrong base is rejected.
use hdi::prelude::*;
use sha2::{Digest, Sha256};

pub const MEDIA_KIND_PUBLIC_IMAGE: &str = "public-image";
pub const MANIFEST_VERSION: u32 = 1;
/// Fixed chunk size: every chunk but a variant's last is exactly this long.
pub const CHUNK_SIZE: usize = 192 * 1024;
pub const MAX_VARIANT_BYTES: u32 = 2 * 1024 * 1024;
pub const MAX_VARIANTS: usize = 4;
pub const MAX_DIMENSION: u32 = 4096;
pub const VARIANT_NAMES: [&str; 4] = ["thumbnail", "card", "gallery", "fullscreen"];
pub const ALLOWED_MIME: [&str; 3] = ["image/webp", "image/jpeg", "image/png"];

#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct MediaChunk {
    /// Lower-case hex SHA-256 of `bytes`.
    pub sha256: String,
    #[serde(with = "serde_bytes")]
    pub bytes: Vec<u8>,
}

#[derive(Serialize, Deserialize, SerializedBytes, Debug, Clone, PartialEq)]
pub struct MediaVariant {
    pub name: String,
    pub mime_type: String,
    pub width: u32,
    pub height: u32,
    pub byte_length: u32,
    /// SHA-256 of the whole encoded variant.
    pub sha256: String,
    /// SHA-256 of each chunk, in order.
    pub chunks: Vec<String>,
}

#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct MediaManifest {
    pub version: u32,
    pub kind: String,
    pub asset_id: String,
    pub variants: Vec<MediaVariant>,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "type")]
#[hdk_entry_types]
#[unit_enum(UnitEntryTypes)]
pub enum EntryTypes {
    MediaChunk(MediaChunk),
    MediaManifest(MediaManifest),
}

#[derive(Serialize, Deserialize)]
#[hdk_link_types]
pub enum LinkTypes {
    /// `ExternalHash(chunk sha256)` -> the `MediaChunk` create action. Tag: the sha256 hex.
    ChunkIndex,
    /// `ExternalHash(asset_id)` -> the `MediaManifest` create action. Tag: the asset_id hex.
    AssetIndex,
}

macro_rules! reject_if {
    ($condition:expr, $($reason:tt)+) => {
        if $condition {
            return Ok(ValidateCallbackResult::Invalid(format!($($reason)+)));
        }
    };
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest.iter() {
        out.push(char::from_digit((b >> 4) as u32, 16).unwrap());
        out.push(char::from_digit((b & 0xf) as u32, 16).unwrap());
    }
    out
}

pub fn is_hex_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn hex_to_bytes(s: &str) -> Option<Vec<u8>> {
    if !is_hex_sha256(s) {
        return None;
    }
    (0..32)
        .map(|i| u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).ok())
        .collect()
}

/// The linkable base for a SHA-256 hex digest: the digest itself, as an `ExternalHash`.
pub fn hash_base(hex: &str) -> Option<AnyLinkableHash> {
    hex_to_bytes(hex).map(|raw| AnyLinkableHash::from(ExternalHash::from_raw_32(raw)))
}

/// `asset_id` = SHA-256 of `"hh-media/public-image/v1\n"` + one `name:sha256:byte_length\n` line per
/// variant, in the fixed order of `VARIANT_NAMES`. Chunking and provider choices do not enter it.
pub fn compute_asset_id(variants: &[MediaVariant]) -> String {
    let mut text = String::from("hh-media/public-image/v1\n");
    for name in VARIANT_NAMES {
        if let Some(v) = variants.iter().find(|v| v.name == name) {
            text.push_str(&format!("{}:{}:{}\n", v.name, v.sha256, v.byte_length));
        }
    }
    sha256_hex(text.as_bytes())
}

pub fn expected_chunk_count(byte_length: u32) -> usize {
    (byte_length as usize).div_ceil(CHUNK_SIZE)
}

pub fn validate_chunk(chunk: &MediaChunk) -> ExternResult<ValidateCallbackResult> {
    reject_if!(chunk.bytes.is_empty(), "A media chunk cannot be empty");
    reject_if!(
        chunk.bytes.len() > CHUNK_SIZE,
        "A media chunk is limited to {CHUNK_SIZE} bytes"
    );
    reject_if!(
        !is_hex_sha256(&chunk.sha256),
        "A media chunk needs a lower-case hex SHA-256"
    );
    reject_if!(
        sha256_hex(&chunk.bytes) != chunk.sha256,
        "The chunk bytes do not match their SHA-256"
    );
    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_manifest(m: &MediaManifest) -> ExternResult<ValidateCallbackResult> {
    reject_if!(
        m.version != MANIFEST_VERSION,
        "Unsupported media manifest version {}",
        m.version
    );
    reject_if!(
        m.kind != MEDIA_KIND_PUBLIC_IMAGE,
        "Only public-image manifests are supported"
    );
    reject_if!(
        m.variants.is_empty() || m.variants.len() > MAX_VARIANTS,
        "A manifest needs 1 to {MAX_VARIANTS} variants"
    );
    for (i, v) in m.variants.iter().enumerate() {
        reject_if!(
            !VARIANT_NAMES.contains(&v.name.as_str()),
            "Unknown variant name {}",
            v.name
        );
        reject_if!(
            m.variants[..i].iter().any(|o| o.name == v.name),
            "Duplicate variant {}",
            v.name
        );
        reject_if!(
            !ALLOWED_MIME.contains(&v.mime_type.as_str()),
            "Unsupported image type {}",
            v.mime_type
        );
        reject_if!(
            v.width == 0 || v.height == 0 || v.width > MAX_DIMENSION || v.height > MAX_DIMENSION,
            "Variant {} has invalid dimensions",
            v.name
        );
        reject_if!(
            v.byte_length == 0 || v.byte_length > MAX_VARIANT_BYTES,
            "Variant {} has an invalid length",
            v.name
        );
        reject_if!(
            !is_hex_sha256(&v.sha256),
            "Variant {} needs a SHA-256",
            v.name
        );
        reject_if!(
            v.chunks.len() != expected_chunk_count(v.byte_length),
            "Variant {} lists the wrong number of chunks",
            v.name
        );
        reject_if!(
            v.chunks.iter().any(|c| !is_hex_sha256(c)),
            "Variant {} has an invalid chunk hash",
            v.name
        );
    }
    reject_if!(
        compute_asset_id(&m.variants) != m.asset_id,
        "The asset id does not match the variants"
    );
    Ok(ValidateCallbackResult::Valid)
}

fn validate_entry(entry: &EntryTypes) -> ExternResult<ValidateCallbackResult> {
    match entry {
        EntryTypes::MediaChunk(c) => validate_chunk(c),
        EntryTypes::MediaManifest(m) => validate_manifest(m),
    }
}

fn validate_create_link(
    link_type: LinkTypes,
    action: TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    let Ok(tag) = String::from_utf8(action.tag.0.clone()) else {
        return Ok(ValidateCallbackResult::Invalid(
            "The link tag must be a hex digest".into(),
        ));
    };
    let Some(expected_base) = hash_base(&tag) else {
        return Ok(ValidateCallbackResult::Invalid(
            "The link tag must be a hex SHA-256".into(),
        ));
    };
    reject_if!(
        action.base_address != expected_base,
        "The link base must be the digest named by the tag"
    );
    // Targets are entry hashes, not action hashes: chunk and index writes use relaxed chain-top
    // ordering, under which a concurrent commit can rebase an action and so change its hash. An
    // entry hash is derived from the content alone and cannot move.
    let Some(target) = action.target_address.clone().into_entry_hash() else {
        return Ok(ValidateCallbackResult::Invalid(
            "Media links must target an entry".into(),
        ));
    };
    let entry = must_get_entry(target)?.content;
    let app_bytes = match entry {
        Entry::App(bytes) => bytes.0,
        _ => {
            return Ok(ValidateCallbackResult::Invalid(
                "Media links must target an application entry".into(),
            ))
        }
    };
    match link_type {
        LinkTypes::ChunkIndex => {
            let Ok(chunk) = MediaChunk::try_from(app_bytes) else {
                return Ok(ValidateCallbackResult::Invalid(
                    "ChunkIndex must target a chunk".into(),
                ));
            };
            reject_if!(chunk.sha256 != tag, "The chunk does not have the indexed digest");
        }
        LinkTypes::AssetIndex => {
            let Ok(manifest) = MediaManifest::try_from(app_bytes) else {
                return Ok(ValidateCallbackResult::Invalid(
                    "AssetIndex must target a manifest".into(),
                ));
            };
            reject_if!(
                manifest.asset_id != tag,
                "The manifest does not have the indexed asset id"
            );
        }
    }
    Ok(ValidateCallbackResult::Valid)
}

#[hdk_extern]
pub fn genesis_self_check(_data: GenesisSelfCheckData) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

#[hdk_extern]
pub fn validate(op: Op) -> ExternResult<ValidateCallbackResult> {
    match op.flattened::<EntryTypes, LinkTypes>()? {
        FlatOp::CreateEntry(OpEntry::CreateEntry { app_entry, .. }) => validate_entry(&app_entry),
        FlatOp::CreateEntry(OpEntry::UpdateEntry { .. }) | FlatOp::Update(_) => Ok(
            ValidateCallbackResult::Invalid("Media entries are immutable".into()),
        ),
        FlatOp::Delete(_) => Ok(ValidateCallbackResult::Invalid(
            "Media entries cannot be deleted".into(),
        )),
        FlatOp::Link(OpLink::CreateLink { link_type, action }) => {
            validate_create_link(link_type, action)
        }
        FlatOp::Link(OpLink::DeleteLink { .. }) => Ok(ValidateCallbackResult::Invalid(
            "Media index links cannot be deleted".into(),
        )),
        FlatOp::CreateRecord(OpRecord::CreateEntry { app_entry, .. }) => validate_entry(&app_entry),
        FlatOp::CreateRecord(OpRecord::CreateLink { link_type, action }) => {
            validate_create_link(link_type, action)
        }
        FlatOp::CreateRecord(OpRecord::UpdateEntry { .. }) => Ok(ValidateCallbackResult::Invalid(
            "Media entries are immutable".into(),
        )),
        FlatOp::CreateRecord(OpRecord::DeleteEntry { .. })
        | FlatOp::CreateRecord(OpRecord::DeleteLink { .. }) => Ok(ValidateCallbackResult::Invalid(
            "Media records cannot be removed".into(),
        )),
        _ => Ok(ValidateCallbackResult::Valid),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn variant(name: &str, bytes: &[u8]) -> (MediaVariant, Vec<Vec<u8>>) {
        let chunks: Vec<Vec<u8>> = bytes.chunks(CHUNK_SIZE).map(|c| c.to_vec()).collect();
        (
            MediaVariant {
                name: name.into(),
                mime_type: "image/webp".into(),
                width: 640,
                height: 480,
                byte_length: bytes.len() as u32,
                sha256: sha256_hex(bytes),
                chunks: chunks.iter().map(|c| sha256_hex(c)).collect(),
            },
            chunks,
        )
    }

    fn manifest(variants: Vec<MediaVariant>) -> MediaManifest {
        MediaManifest {
            version: 1,
            kind: MEDIA_KIND_PUBLIC_IMAGE.into(),
            asset_id: compute_asset_id(&variants),
            variants,
        }
    }

    fn is_invalid(r: ExternResult<ValidateCallbackResult>) -> bool {
        matches!(r, Ok(ValidateCallbackResult::Invalid(_)))
    }

    #[test]
    fn sha256_matches_known_vector() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn chunk_must_match_its_digest() {
        let good = MediaChunk { sha256: sha256_hex(b"hello"), bytes: b"hello".to_vec() };
        assert!(matches!(validate_chunk(&good), Ok(ValidateCallbackResult::Valid)));
        let tampered = MediaChunk { sha256: sha256_hex(b"hello"), bytes: b"hellp".to_vec() };
        assert!(is_invalid(validate_chunk(&tampered)));
        let empty = MediaChunk { sha256: sha256_hex(b""), bytes: vec![] };
        assert!(is_invalid(validate_chunk(&empty)));
        let oversize = vec![1u8; CHUNK_SIZE + 1];
        assert!(is_invalid(validate_chunk(&MediaChunk { sha256: sha256_hex(&oversize), bytes: oversize })));
    }

    #[test]
    fn manifest_identity_is_derived_from_the_variants() {
        let (card, _) = variant("card", &vec![7u8; CHUNK_SIZE + 10]);
        let (thumb, _) = variant("thumbnail", &[1, 2, 3]);
        let m = manifest(vec![card.clone(), thumb.clone()]);
        assert!(matches!(validate_manifest(&m), Ok(ValidateCallbackResult::Valid)));
        assert_eq!(card.chunks.len(), 2);
        // The order variants are listed in does not change the identity.
        assert_eq!(m.asset_id, manifest(vec![thumb.clone(), card.clone()]).asset_id);
        // A forged asset id, a swapped digest, a wrong chunk count and a bad name are all refused.
        let mut forged = m.clone();
        forged.asset_id = sha256_hex(b"forged");
        assert!(is_invalid(validate_manifest(&forged)));
        let mut swapped = m.clone();
        swapped.variants[0].sha256 = sha256_hex(b"other");
        assert!(is_invalid(validate_manifest(&swapped)));
        let mut miscounted = manifest(vec![card.clone()]);
        miscounted.variants[0].chunks.pop();
        miscounted.asset_id = compute_asset_id(&miscounted.variants);
        assert!(is_invalid(validate_manifest(&miscounted)));
        let mut renamed = manifest(vec![thumb]);
        renamed.variants[0].name = "original".into();
        renamed.asset_id = compute_asset_id(&renamed.variants);
        assert!(is_invalid(validate_manifest(&renamed)));
    }

    #[test]
    fn manifest_limits_are_enforced() {
        let (mut v, _) = variant("card", &[9u8; 10]);
        v.byte_length = MAX_VARIANT_BYTES + 1;
        v.chunks = vec![sha256_hex(b"x"); expected_chunk_count(v.byte_length)];
        assert!(is_invalid(validate_manifest(&manifest(vec![v]))));
        let (mut w, _) = variant("card", &[9u8; 10]);
        w.mime_type = "image/svg+xml".into();
        assert!(is_invalid(validate_manifest(&manifest(vec![w]))));
    }

    /// The same vector is checked by the TypeScript client (ui/src/features/media/shared).
    #[test]
    fn matches_the_shared_public_image_v1_vector() {
        #[derive(serde::Deserialize)]
        struct Vector {
            chunk_size: usize,
            asset_id: String,
            variants: Vec<MediaVariant>,
        }
        let v: Vector =
            serde_json::from_str(include_str!("../../../../test-vectors/public-image-v1.json")).unwrap();
        assert_eq!(v.chunk_size, CHUNK_SIZE);
        assert_eq!(compute_asset_id(&v.variants), v.asset_id);
        let m = MediaManifest {
            version: 1,
            kind: MEDIA_KIND_PUBLIC_IMAGE.into(),
            asset_id: v.asset_id,
            variants: v.variants,
        };
        assert!(matches!(validate_manifest(&m), Ok(ValidateCallbackResult::Valid)));
    }

    #[test]
    fn digest_bases_round_trip() {
        let hex = sha256_hex(b"abc");
        assert_eq!(hex_to_bytes(&hex).unwrap().len(), 32);
        assert!(hash_base("ABC").is_none());
        assert!(hash_base(&hex.to_uppercase()).is_none());
    }
}
