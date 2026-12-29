import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DesktopCredentialStore, type CredentialBackend } from '../src/main/credential-store.ts';

function fakeBackend(backendName: string, available = true, failDecrypt = false): CredentialBackend {
  return {
    isEncryptionAvailable: () => available,
    getBackendName: () => backendName,
    encryptString: plain => Buffer.from(`enc:${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: buf => {
      if (failDecrypt) throw new Error('keyring locked');
      const s = buf.toString('utf8');
      if (!s.startsWith('enc:')) throw new Error('corrupt ciphertext');
      return Buffer.from(s.slice(4), 'base64').toString('utf8');
    },
  };
}

test('DesktopCredentialStore generates, encrypts, and reuses passphrase with gnome_libsecret', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hh-cred-ok-'));
  try {
    const credsDir = path.join(tmp, 'creds');
    const ksDir = path.join(tmp, 'ks');
    const store1 = new DesktopCredentialStore({
      credentialsDir: credsDir,
      keystoreDir: ksDir,
      backend: fakeBackend('gnome_libsecret'),
      platform: 'linux',
    });
    const pass1 = store1.resolvePassphrase();
    assert.ok(pass1.length >= 32);
    assert.notEqual(pass1, 'devnet-passphrase');
    const rawFile = readFileSync(path.join(credsDir, 'keystore-passphrase.enc'), 'utf8');
    assert.equal(rawFile.includes(pass1), false);

    // Returning launch decrypts exact same passphrase.
    const store2 = new DesktopCredentialStore({
      credentialsDir: credsDir,
      keystoreDir: ksDir,
      backend: fakeBackend('gnome_libsecret'),
      platform: 'linux',
    });
    assert.equal(store2.resolvePassphrase(), pass1);
    assert.equal(store2.inspect().backupSupported, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('DesktopCredentialStore strictly rejects basic_text and never falls back to devnet-passphrase', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hh-cred-basic-'));
  try {
    const store = new DesktopCredentialStore({
      credentialsDir: path.join(tmp, 'creds'),
      keystoreDir: path.join(tmp, 'ks'),
      backend: fakeBackend('basic_text', true),
      platform: 'linux',
    });
    const status = store.inspect();
    assert.equal(status.state, 'unavailable');
    assert.equal(status.osKeyringAvailable, false);
    assert.throws(() => store.resolvePassphrase(), /basic_text/i);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('DesktopCredentialStore supports manual in-memory session passphrase without writing to disk', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hh-cred-manual-'));
  try {
    const credsDir = path.join(tmp, 'creds');
    const store = new DesktopCredentialStore({
      credentialsDir: credsDir,
      keystoreDir: path.join(tmp, 'ks'),
      backend: fakeBackend('unknown', false),
      platform: 'linux',
    });
    assert.throws(() => store.unlockWithManualPassphrase('short'), /at least 8/i);
    const unlocked = store.unlockWithManualPassphrase('my-strong-session-pass');
    assert.equal(unlocked.state, 'unlocked_session');
    assert.equal(store.resolvePassphrase(), 'my-strong-session-pass');
    assert.equal(existsSync(credsDir), false);
    store.clearSessionPassphrase();
    assert.equal(store.inspect().state, 'unavailable');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('DesktopCredentialStore protects existing keystore when encrypted passphrase is missing or locked', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hh-cred-existing-'));
  try {
    const credsDir = path.join(tmp, 'creds');
    const ksDir = path.join(tmp, 'ks');
    const storeMissing = new DesktopCredentialStore({
      credentialsDir: credsDir,
      keystoreDir: ksDir,
      backend: fakeBackend('gnome_libsecret'),
      platform: 'linux',
    });
    // Simulate an existing keystore created earlier without a keyring record.
    mkdirSync(ksDir, { recursive: true });
    writeFileSync(path.join(ksDir, 'lair-keystore-config.yaml'), 'test');
    assert.throws(() => storeMissing.resolvePassphrase(), /existing local keystore/i);
    assert.equal(readdirSync(ksDir).length, 1);

    // Locked keyring reports locked state.
    mkdirSync(credsDir, { recursive: true });
    writeFileSync(path.join(credsDir, 'keystore-passphrase.enc'), Buffer.from('enc:YWJj', 'utf8'));
    const storeLocked = new DesktopCredentialStore({
      credentialsDir: credsDir,
      keystoreDir: ksDir,
      backend: fakeBackend('gnome_libsecret', true, true),
      platform: 'linux',
    });
    assert.throws(() => storeLocked.resolvePassphrase(), /unlock your keyring/i);
    assert.equal(storeLocked.inspect().state, 'locked');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

