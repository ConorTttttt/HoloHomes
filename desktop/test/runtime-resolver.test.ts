import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  isCompatibleHolochainVersion,
  resolveAppBundles,
  resolveHolochainRuntime,
} from '../src/main/runtime-resolver.ts';

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

test('isCompatibleHolochainVersion accepts 0.7.1+ and rejects older versions', () => {
  assert.equal(isCompatibleHolochainVersion('holochain 0.7.1'), true);
  assert.equal(isCompatibleHolochainVersion('holochain 0.7.2'), true);
  assert.equal(isCompatibleHolochainVersion('holochain 0.7.0'), false);
  assert.equal(isCompatibleHolochainVersion('holochain 0.6.4'), false);
});

test('resolveHolochainRuntime prefers bundled executable and rejects incompatible binaries', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hh-rt-'));
  try {
    const resDir = path.join(tmp, 'resources');
    const binPath = path.join(resDir, 'bin', 'holochain');
    mkdirSync(path.dirname(binPath), { recursive: true });
    writeFileSync(binPath, '#!/bin/sh\necho holochain 0.7.1\n');
    chmodSync(binPath, 0o755);

    const found = resolveHolochainRuntime({
      packagedResourcesDir: resDir,
      env: {},
      probeVersion: p => (p === binPath ? 'holochain 0.7.1' : 'holochain 0.7.0'),
    });
    assert.equal(found.source, 'bundled');
    assert.equal(found.path, binPath);

    assert.throws(
      () =>
        resolveHolochainRuntime({
          packagedResourcesDir: resDir,
          env: {},
          probeVersion: () => 'holochain 0.7.0',
        }),
      /No compatible Holochain 0\.7\.1\+/i,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('resolveAppBundles verifies packaged hApp checksums and handles absent optional media', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hh-bundles-'));
  try {
    const res = path.join(tmp, 'holohomes');
    mkdirSync(path.join(res, 'ui', 'dist'), { recursive: true });
    mkdirSync(path.join(res, 'bundles'), { recursive: true });
    writeFileSync(path.join(res, 'ui', 'dist', 'index.html'), '<html></html>');
    const happBytes = 'rentals-happ-payload';
    writeFileSync(path.join(res, 'bundles', 'holo_airbnb.happ'), happBytes);
    writeFileSync(
      path.join(res, 'bundles', 'rentals-dna-identity.json'),
      JSON.stringify({ dnaHash: 'uhC0k-rentals', dnaVersion: 'exp-1', experimental: true }),
    );
    writeFileSync(
      path.join(res, 'bundles', 'holohomes-manifest.json'),
      JSON.stringify({ happ: { sha256: sha(happBytes) }, dna: { hash: 'uhC0k-rentals' } }),
    );
    writeFileSync(path.join(res, 'app-meta.json'), JSON.stringify({ version: '0.1.0-alpha.3' }));

    const resolved = resolveAppBundles({ packagedResourcesDir: res });
    assert.equal(resolved.mode, 'packaged');
    assert.equal(resolved.rentalsHappSha256, sha(happBytes));
    assert.equal(resolved.mediaHappPath, null);
    assert.equal(resolved.experimental, true);

    // Tampering with hApp causes verification failure.
    writeFileSync(path.join(res, 'bundles', 'holo_airbnb.happ'), 'tampered');
    assert.throws(() => resolveAppBundles({ packagedResourcesDir: res }), /SHA-256 verification/i);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
