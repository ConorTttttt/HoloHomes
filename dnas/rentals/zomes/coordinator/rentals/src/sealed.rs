//! Encrypting data so only one other agent can read it.

use hdk::prelude::*;
use rentals_integrity::SealedBox;

/// Encrypts `value` from this agent to `recipient`. Both can open it with `open_between`.
pub(crate) fn seal_to<T>(me: &AgentPubKey, recipient: &AgentPubKey, value: T) -> ExternResult<SealedBox>
where
    SerializedBytes: TryFrom<T, Error = SerializedBytesError>,
{
    let bytes = SerializedBytes::try_from(value).map_err(|e| wasm_error!(e))?;
    ed_25519_x_salsa20_poly1305_encrypt(
        me.clone(),
        recipient.clone(),
        bytes.bytes().clone().into(),
    )
}

/// Opens a box that `me` and `other` share, whichever of them sealed it: the two directions
/// derive the same key. `None` if they did not make it or it holds something else, which is
/// what a hostile peer can always arrange, so callers must treat it as ordinary.
pub(crate) fn open_between<T>(me: &AgentPubKey, other: &AgentPubKey, sealed: &SealedBox) -> Option<T>
where
    T: TryFrom<SerializedBytes, Error = SerializedBytesError>,
{
    let opened =
        ed_25519_x_salsa20_poly1305_decrypt(me.clone(), other.clone(), sealed.clone()).ok()?;
    let bytes = SerializedBytes::from(UnsafeBytes::from(opened.as_ref().to_vec()));
    T::try_from(bytes).ok()
}
