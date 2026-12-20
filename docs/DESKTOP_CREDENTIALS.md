# HoloHomes Desktop Credential Storage (`desktop/src/main/credential-store.ts`)

This document describes how HoloHomes Desktop protects the participant's local Holochain Lair keystore passphrase on desktop operating systems, and clearly separates **credential storage** from **identity backup/recovery**.

---

## 1. Threat Model & Design Rules

The existing developer standalone launcher (`standalone/server.ts`) passes a hardcoded test passphrase (`devnet-passphrase`) to `holochain --piped`. That is acceptable for automated local test harnesses, **not** for an installable desktop application.

HoloHomes Desktop enforces the following invariants:
1. **Never fall back to a hardcoded or development passphrase** in the desktop participant flow.
2. **Never store signing keys, passphrases, or admin credentials** in `localStorage`, plaintext config files, CLI arguments, logs, or diagnostic exports.
3. **Pass the unlocked passphrase only over `stdin`** to the managed `holochain --piped` child process, then close `stdin`.
4. **Clear the in-memory session passphrase** during graceful shutdown.

---

## 2. Operating System Backends

`DesktopCredentialStore` delegates encryption/decryption to an injectable `CredentialBackend` implemented in Electron via `electron.safeStorage`:

| Platform | Accepted Backends | Backend Label | Status in Alpha 1.3 |
| --- | --- | --- | --- |
| **Linux** | `gnome_libsecret`, `kwallet`, `kwallet5`, `kwallet6` | GNOME Keyring / KDE Wallet | **Implemented & verified live** (GNOME Keyring) |
| **macOS** | Keychain (`keychain`) | macOS Keychain | Architecture ready; untested (no macOS build host) |
| **Windows** | DPAPI (`dpapi`) | Windows Credential Storage | Architecture ready; untested (no Windows build host) |
| **Any (`basic_text` / `unknown`)** | **Rejected** | Unencrypted fallback (rejected) | Refused — prompts explicit user action |

On Linux, `DesktopCredentialStore` checks **both**:
- `safeStorage.isEncryptionAvailable() === true`
- `ACCEPTED_LINUX_BACKENDS.has(safeStorage.getSelectedStorageBackend())`

If Electron reports `basic_text` (plaintext fallback) or no keyring daemon is reachable, HoloHomes **refuses to proceed automatically** and displays the `Unlock your local account` recovery screen.

---

## 3. First-Run & Returning-Launch Flow

1. **First run (secure OS keyring available, empty `keystore/`):**
   - Generates a 32-byte cryptographically secure random passphrase (`crypto.randomBytes(32).toString('base64url')`).
   - Encrypts it via `safeStorage.encryptString(...)`.
   - Writes ciphertext to `<XDG_CONFIG_HOME>/holohomes/credentials/keystore-passphrase.enc` (`chmod 0600`) and non-secret metadata to `keystore-credential-meta.json` (`{ schema: 1, backend, createdAt, updatedAt }`).
   - Holds the plaintext passphrase in main-process memory only and pipes it to `holochain --piped`.
2. **Returning run (secure OS keyring available, `keystore-passphrase.enc` exists):**
   - Reads ciphertext and decrypts via `safeStorage.decryptString(...)`.
   - If the keyring is locked or decryption fails, reports `state: 'locked'` and offers **Retry OS keyring** or explicit manual unlock without touching the existing keystore.
3. **Pre-existing keystore without stored keyring entry:**
   - Detects non-empty `keystore/` directory and refuses to overwrite or invent a new passphrase. Prompts the user for the original passphrase to unlock without data loss.
4. **OS keyring unavailable (`basic_text` or missing daemon):**
   - Displays a clear recovery screen (`DesktopStartupScreen`) explaining why automatic storage was refused.
   - Offers either **Retry OS keyring** (after starting/unlocking GNOME Keyring or KWallet) or an **explicit user-supplied session passphrase** (minimum 8 characters for new keystores, held strictly in main-process memory, **never written to disk**).

---

## 4. Credential Storage vs Identity Backup & Recovery

> **Important limitation (Alpha 1.3):** Operating-system credential storage only protects the passphrase **on this device**. It does **not** provide identity backup, mnemonic seed export, Shamir recovery, or cross-device migration.

- Losing this device, deleting `<XDG_DATA_HOME>/holohomes/keystore`, or losing the OS keyring encryption key can permanently prevent unlocking this Holochain `AgentPubKey` and any associated Unyt wallet state.
- Both the onboarding Identity step and the Desktop Settings panel explicitly display this limitation (`backupSupported: false`).
- Future milestones should design a separate, explicit user-controlled backup/recovery flow before supporting real monetary value.
