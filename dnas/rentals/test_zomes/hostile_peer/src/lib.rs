//! What someone who edits their own copy of the app can do: write any entry and any link, with
//! none of the coordinator's checks. Only integrity validation stands in the way.
//!
//! Coordinators are not part of the DNA hash, so a peer running this is on the same network as
//! everyone else. The `hostile_peers` Sweettest installs it on one node; it is never packaged.

use hdk::prelude::*;

#[derive(Serialize, Deserialize, Debug)]
pub struct RawEntry {
    pub entry_index: u8,
    #[serde(with = "serde_bytes")]
    pub bytes: Vec<u8>,
}

/// Commits any bytes as one of the rentals zome's public entry types.
#[hdk_extern]
pub fn raw_create(input: RawEntry) -> ExternResult<ActionHash> {
    let bytes = SerializedBytes::from(UnsafeBytes::from(input.bytes));
    let entry = Entry::App(AppEntryBytes::try_from(bytes).map_err(|e| wasm_error!(format!("{e:?}")))?);
    create(CreateInput::new(
        EntryDefLocation::app(0, input.entry_index),
        EntryVisibility::Public,
        entry,
        ChainTopOrdering::Relaxed,
    ))
}

#[hdk_extern]
pub fn raw_delete(hash: ActionHash) -> ExternResult<ActionHash> {
    delete(DeleteInput::new(hash, ChainTopOrdering::Relaxed))
}

#[derive(Serialize, Deserialize, Debug)]
pub struct RawLink {
    pub base: AnyLinkableHash,
    pub target: AnyLinkableHash,
    pub link_type: u8,
    #[serde(with = "serde_bytes")]
    pub tag: Vec<u8>,
    pub times: u32,
}

#[hdk_extern]
pub fn raw_link(input: RawLink) -> ExternResult<()> {
    for _ in 0..input.times {
        HDK.with(|hdk| {
            hdk.borrow().create_link(CreateLinkInput::new(
                input.base.clone(),
                input.target.clone(),
                ZomeIndex(0),
                LinkType(input.link_type),
                LinkTag::new(input.tag.clone()),
                ChainTopOrdering::Relaxed,
            ))
        })?;
    }
    Ok(())
}

#[derive(Serialize, Deserialize, Debug)]
pub struct RawSeal {
    pub recipient: AgentPubKey,
    #[serde(with = "serde_bytes")]
    pub bytes: Vec<u8>,
}

/// Properly encrypts anything at all.
#[hdk_extern]
pub fn raw_seal(input: RawSeal) -> ExternResult<XSalsa20Poly1305EncryptedData> {
    ed_25519_x_salsa20_poly1305_encrypt(
        agent_info()?.agent_initial_pubkey,
        input.recipient,
        input.bytes.into(),
    )
}
