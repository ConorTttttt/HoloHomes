//! Data on the public DHT that only two agents can read.

use hdi::prelude::*;

/// A NaCl box between two agent keys. Either of the two can open it, and opening it proves the
/// other one made it.
///
/// Agent keys are long-lived, so there is no forward secrecy: anyone who later obtains either
/// agent's private key can read what the two sent each other.
pub type SealedBox = XSalsa20Poly1305EncryptedData;

/// Enough for the longest allowed message and address, at four bytes a character.
pub const MAX_SEALED_BYTES: usize = 12 * 1024;

pub(crate) fn check_sealed_size(sealed: &SealedBox) -> Result<(), String> {
    if sealed.as_encrypted_data_ref().len() > MAX_SEALED_BYTES {
        return Err(format!("Encrypted data is limited to {MAX_SEALED_BYTES} bytes"));
    }
    Ok(())
}
