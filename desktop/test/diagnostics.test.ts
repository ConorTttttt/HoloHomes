import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildPrivacyDiagnosticReport, redactText } from '../src/main/diagnostics.ts';
import { resolveDesktopPaths } from '../src/main/paths.ts';

test('redactText removes secrets, keys, coordinates, and personal filesystem paths', () => {
  const input = [
    'user path /home/alice/secret/file',
    'passphrase=super-secret-value',
    'token: abcdef123456',
    'coords 38.7075, -9.1364',
    '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQE\n-----END PRIVATE KEY-----',
  ].join('\n');
  const out = redactText(input, '/home/alice');
  assert.equal(out.includes('alice'), false);
  assert.equal(out.includes('super-secret-value'), false);
  assert.equal(out.includes('abcdef123456'), false);
  assert.equal(out.includes('38.7075'), false);
  assert.equal(out.includes('MIIEvQIBADANBgkqhkiG9w0BAQE'), false);
  assert.ok(out.includes('[REDACTED]'));
  assert.ok(out.includes('[REDACTED_COORDS]'));
  assert.ok(out.includes('[REDACTED_PRIVATE_KEY]'));
});

test('buildPrivacyDiagnosticReport strips sensitive keys, message bodies, door codes, and wallet balances', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hh-diag-'));
  try {
    const paths = resolveDesktopPaths({ explicitDataDir: tmp });
    mkdirSync(paths.logsDir, { recursive: true });
    writeFileSync(paths.desktopLogFile, '2026-12-20 starting /home/alice/holohomes passphrase=hunter2\n');

    const report = buildPrivacyDiagnosticReport({
      appVersion: '0.1.0-alpha.3',
      electronVersion: '45.2.3',
      chromeVersion: '136',
      nodeVersion: '22',
      paths,
      storage: [{ id: 'media_cache', label: 'Cached photos', bytes: 1024, clearable: true, description: '' }],
      credentials: {
        state: 'ready',
        backend: 'gnome_libsecret',
        backendLabel: 'GNOME Keyring',
        osKeyringAvailable: true,
        hasStoredPassphrase: true,
        hasExistingKeystore: true,
        reason: null,
        backupSupported: false,
        recoveryNotice: 'notice',
      },
      runtime: { path: '/opt/holohomes-desktop/resources/holohomes/bin/holochain', version: 'holochain 0.7.1', source: 'bundled' },
      bundles: null,
      unytDependency: null,
      launcherStatus: {
        state: 'Connected',
        runtime: 'standalone_launcher',
        hasPersistedIdentity: true,
        hasProvisionedWallet: true,
        appliedCreditLimits: { '0': '1000.00' },
        doorCode: '9981#',
        messageBody: 'Meet behind the blue gate',
        exactLocation: { lat: 38.7075, lng: -9.1364 },
        network: { name: 'Test', canonicalVerified: true, currencies: [] },
      },
      lifecyclePhase: 'ready',
      lifecycleMessage: 'Running from /home/alice/.local/share/holohomes',
      homeDir: '/home/alice',
    });

    const json = JSON.stringify(report);
    assert.equal(json.includes('hunter2'), false);
    assert.equal(json.includes('9981#'), false);
    assert.equal(json.includes('blue gate'), false);
    assert.equal(json.includes('38.7075'), false);
    assert.equal(json.includes('appliedCreditLimits'), false);
    assert.equal(json.includes('/home/alice'), false);
    assert.ok(report.redactedFields.length >= 5);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
