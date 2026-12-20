import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const ACCEPTED_LINUX_BACKENDS = new Set([
  'gnome_libsecret',
  'kwallet',
  'kwallet5',
  'kwallet6',
]);

export const MIN_MANUAL_PASSPHRASE_LENGTH = 8;

export interface CredentialBackend {
  isEncryptionAvailable(): boolean;
  getBackendName(): string;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface CredentialStoreMetadata {
  schema: 1;
  backend: string;
  createdAt: string;
  updatedAt: string;
}

export interface CredentialStoreStatus {
  state: 'ready' | 'unlocked_session' | 'locked' | 'unavailable';
  backend: string;
  backendLabel: string;
  osKeyringAvailable: boolean;
  hasStoredPassphrase: boolean;
  hasExistingKeystore: boolean;
  reason: string | null;
  backupSupported: false;
  recoveryNotice: string;
}

export function formatBackendLabel(backend: string, platform: NodeJS.Platform = process.platform): string {
  switch (backend) {
    case 'gnome_libsecret':
      return 'GNOME Keyring (Secret Service / libsecret)';
    case 'kwallet':
    case 'kwallet5':
    case 'kwallet6':
      return `KDE Wallet (${backend})`;
    case 'keychain':
      return 'macOS Keychain';
    case 'dpapi':
      return 'Windows Credential Storage (DPAPI)';
    case 'session_passphrase':
      return 'Session passphrase (in-memory only)';
    case 'basic_text':
      return 'Unencrypted fallback (rejected)';
    default:
      if (platform === 'darwin') return 'macOS Keychain';
      if (platform === 'win32') return 'Windows Credential Storage';
      return backend ? `OS keyring (${backend})` : 'Unavailable';
  }
}

export function isSecureBackend(backend: string, platform: NodeJS.Platform = process.platform): boolean {
  if (!backend || backend === 'basic_text' || backend === 'unknown') return false;
  if (platform === 'linux') {
    return ACCEPTED_LINUX_BACKENDS.has(backend);
  }
  return platform === 'darwin' || platform === 'win32';
}

export function hasNonEmptyKeystore(keystoreDir: string): boolean {
  if (!existsSync(keystoreDir)) return false;
  try {
    return readdirSync(keystoreDir).length > 0;
  } catch {
    return false;
  }
}

const RECOVERY_NOTICE =
  'OS credential storage protects your local keystore passphrase on this device. ' +
  'Identity backup and cross-device recovery are not implemented in Alpha 1.3; losing this device or clearing the keystore can permanently lock access to this account.';

/**
 * Manages the participant's Holochain Lair keystore passphrase using operating-system
 * credential storage (Linux Secret Service / KWallet, macOS Keychain, Windows DPAPI).
 *
 * Security invariants:
 * - Never falls back to hardcoded or development passphrases.
 * - Strictly rejects Electron's `basic_text` plaintext backend.
 * - Never stores manual passphrases on disk or in logs.
 */
export class DesktopCredentialStore {
  private readonly credentialsDir: string;
  private readonly keystoreDir: string;
  private readonly backend: CredentialBackend;
  private readonly platform: NodeJS.Platform;
  private readonly encryptedFile: string;
  private readonly metaFile: string;
  private sessionPassphrase: string | null = null;
  private passphraseSource: 'os_keyring' | 'manual_session' | null = null;
  private lastError: string | null = null;

  constructor(opts: {
    credentialsDir: string;
    keystoreDir: string;
    backend: CredentialBackend;
    platform?: NodeJS.Platform;
  }) {
    this.credentialsDir = path.resolve(opts.credentialsDir);
    this.keystoreDir = path.resolve(opts.keystoreDir);
    this.backend = opts.backend;
    this.platform = opts.platform ?? process.platform;
    this.encryptedFile = path.join(this.credentialsDir, 'keystore-passphrase.enc');
    this.metaFile = path.join(this.credentialsDir, 'keystore-credential-meta.json');
  }

  inspect(): CredentialStoreStatus {
    const backendName = this.backend.getBackendName();
    const encryptionAvailable = this.backend.isEncryptionAvailable();
    const secure = encryptionAvailable && isSecureBackend(backendName, this.platform);
    const hasStored = existsSync(this.encryptedFile);
    const hasKeystore = hasNonEmptyKeystore(this.keystoreDir);

    if (this.sessionPassphrase !== null && this.passphraseSource === 'manual_session') {
      return {
        state: 'unlocked_session',
        backend: 'session_passphrase',
        backendLabel: formatBackendLabel('session_passphrase', this.platform),
        osKeyringAvailable: secure,
        hasStoredPassphrase: hasStored,
        hasExistingKeystore: hasKeystore,
        reason: null,
        backupSupported: false,
        recoveryNotice: RECOVERY_NOTICE,
      };
    }

    if (this.sessionPassphrase !== null && this.passphraseSource === 'os_keyring' && secure) {
      return {
        state: 'ready',
        backend: backendName,
        backendLabel: formatBackendLabel(backendName, this.platform),
        osKeyringAvailable: true,
        hasStoredPassphrase: hasStored,
        hasExistingKeystore: hasKeystore,
        reason: null,
        backupSupported: false,
        recoveryNotice: RECOVERY_NOTICE,
      };
    }

    if (!secure) {
      const reason =
        backendName === 'basic_text'
          ? 'Your desktop environment returned an unencrypted credential backend ("basic_text"), which HoloHomes refuses to use for keystore secrets. Start GNOME Keyring or KWallet, or unlock this session with a manual passphrase.'
          : 'No unlocked OS credential store (Secret Service / KWallet) is currently available. Start or unlock your desktop keyring, or enter a session passphrase to continue.';
      return {
        state: 'unavailable',
        backend: backendName || 'unavailable',
        backendLabel: formatBackendLabel(backendName, this.platform),
        osKeyringAvailable: false,
        hasStoredPassphrase: hasStored,
        hasExistingKeystore: hasKeystore,
        reason: this.lastError ?? reason,
        backupSupported: false,
        recoveryNotice: RECOVERY_NOTICE,
      };
    }

    if (this.lastError) {
      return {
        state: 'locked',
        backend: backendName,
        backendLabel: formatBackendLabel(backendName, this.platform),
        osKeyringAvailable: true,
        hasStoredPassphrase: hasStored,
        hasExistingKeystore: hasKeystore,
        reason: this.lastError,
        backupSupported: false,
        recoveryNotice: RECOVERY_NOTICE,
      };
    }

    return {
      state: 'ready',
      backend: backendName,
      backendLabel: formatBackendLabel(backendName, this.platform),
      osKeyringAvailable: true,
      hasStoredPassphrase: hasStored,
      hasExistingKeystore: hasKeystore,
      reason: null,
      backupSupported: false,
      recoveryNotice: RECOVERY_NOTICE,
    };
  }

  /**
   * Returns the decrypted keystore passphrase held strictly in memory, provisioning a new
   * CSPRNG passphrase in the OS keyring on first run when no keystore exists yet.
   */
  resolvePassphrase(): string {
    if (this.sessionPassphrase !== null) {
      return this.sessionPassphrase;
    }

    const backendName = this.backend.getBackendName();
    if (!this.backend.isEncryptionAvailable() || !isSecureBackend(backendName, this.platform)) {
      this.lastError =
        backendName === 'basic_text'
          ? 'Refused unencrypted OS credential fallback ("basic_text"). Unlock your system keyring or supply a session passphrase.'
          : 'OS credential store is unavailable. Unlock your system keyring or supply a session passphrase.';
      throw new Error(this.lastError);
    }

    if (existsSync(this.encryptedFile)) {
      try {
        const cipher = readFileSync(this.encryptedFile);
        const plain = this.backend.decryptString(cipher);
        if (!plain) {
          throw new Error('Decrypted passphrase was empty.');
        }
        this.lastError = null;
        this.sessionPassphrase = plain;
        this.passphraseSource = 'os_keyring';
        return plain;
      } catch (err) {
        this.lastError = `Unable to unlock the saved keystore passphrase from ${formatBackendLabel(backendName, this.platform)}. Unlock your keyring and retry (${err instanceof Error ? err.message : String(err)}).`;
        throw new Error(this.lastError);
      }
    }

    if (hasNonEmptyKeystore(this.keystoreDir)) {
      this.lastError =
        'An existing local keystore was found, but its passphrase is missing from OS credential storage. Enter the original passphrase manually to unlock this session without overwriting your account.';
      throw new Error(this.lastError);
    }

    // First run on a secure OS keyring: generate a 32-byte CSPRNG passphrase.
    const generated = randomBytes(32).toString('base64url');
    try {
      mkdirSync(this.credentialsDir, { recursive: true, mode: 0o700 });
      const encrypted = this.backend.encryptString(generated);
      writeFileSync(this.encryptedFile, encrypted, { mode: 0o600 });
      const now = new Date().toISOString();
      const meta: CredentialStoreMetadata = {
        schema: 1,
        backend: backendName,
        createdAt: now,
        updatedAt: now,
      };
      writeFileSync(this.metaFile, JSON.stringify(meta, null, 2), { mode: 0o600 });
      this.lastError = null;
      this.sessionPassphrase = generated;
      this.passphraseSource = 'os_keyring';
      return generated;
    } catch (err) {
      this.lastError = `Failed to save the generated keystore passphrase to ${formatBackendLabel(backendName, this.platform)}: ${err instanceof Error ? err.message : String(err)}`;
      throw new Error(this.lastError);
    }
  }

  /**
   * Explicit user-provided fallback when the OS keyring is unavailable/locked or when
   * unlocking a pre-existing keystore whose keyring entry is absent.
   * Never persists the passphrase to disk.
   */
  unlockWithManualPassphrase(passphrase: string): CredentialStoreStatus {
    const hasKeystore = hasNonEmptyKeystore(this.keystoreDir);
    if (!passphrase || passphrase.trim().length === 0) {
      throw new Error('Passphrase cannot be empty.');
    }
    if (!hasKeystore && passphrase.length < MIN_MANUAL_PASSPHRASE_LENGTH) {
      throw new Error(
        `Choose a passphrase of at least ${MIN_MANUAL_PASSPHRASE_LENGTH} characters for your new local keystore.`,
      );
    }
    if (passphrase.includes('\n') || passphrase.includes('\r')) {
      throw new Error('Passphrase cannot contain line breaks.');
    }
    this.lastError = null;
    this.sessionPassphrase = passphrase;
    this.passphraseSource = 'manual_session';
    return this.inspect();
  }

  clearSessionPassphrase(): void {
    this.sessionPassphrase = null;
    this.passphraseSource = null;
  }

  readMetadata(): CredentialStoreMetadata | null {
    if (!existsSync(this.metaFile)) return null;
    try {
      return JSON.parse(readFileSync(this.metaFile, 'utf8')) as CredentialStoreMetadata;
    } catch {
      return null;
    }
  }
}
