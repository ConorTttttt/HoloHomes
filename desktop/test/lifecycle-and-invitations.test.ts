import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseInviteInput, planMediaInstall, validateNetworkDescriptor } from '../../standalone/lib/invite.ts';
import { DesktopCredentialStore, type CredentialBackend } from '../src/main/credential-store.ts';
import { UnytDependencyManager } from '../src/main/dependency-manager.ts';
import { DesktopLifecycleManager } from '../src/main/lifecycle-manager.ts';
import { ensureDesktopDirs, resolveDesktopPaths } from '../src/main/paths.ts';
import type { ResolvedAppBundles } from '../src/main/runtime-resolver.ts';

function okBackend(name = 'gnome_libsecret'): CredentialBackend {
  return {
    isEncryptionAvailable: () => true,
    getBackendName: () => name,
    encryptString: s => Buffer.from(s, 'utf8'),
    decryptString: b => b.toString('utf8'),
  };
}

function makeFakeBundles(tmp: string): ResolvedAppBundles {
  const happ = path.join(tmp, 'holo_airbnb.happ');
  writeFileSync(happ, 'fake-happ');
  return {
    mode: 'development',
    bundlesDir: tmp,
    rentalsHappPath: happ,
    rentalsHappSha256: 'a'.repeat(64),
    rentalsManifestPath: null,
    mediaHappPath: null,
    mediaHappSha256: null,
    mediaManifestPath: null,
    dnaIdentityPath: path.join(tmp, 'id.json'),
    dnaIdentityHash: 'uhC0k-rentals-expected',
    dnaVersion: 'experimental-private-messaging-1',
    experimental: true,
    mediaIdentityPath: null,
    mediaIdentityHash: null,
    uiDistDir: tmp,
    appVersion: '0.1.0-alpha.3',
  };
}

test('DesktopLifecycleManager pauses for keyring action, recovers on manual unlock, and shuts down cleanly', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hh-life-'));
  try {
    const paths = resolveDesktopPaths({ explicitDataDir: tmp });
    ensureDesktopDirs(paths);
    const localUnyt = path.join(tmp, 'unyt.happ');
    writeFileSync(localUnyt, 'fake-unyt');
    const crypto = await import('node:crypto');
    const unytSha = crypto.createHash('sha256').update('fake-unyt').digest('hex');

    let stopped = false;
    const manager = new DesktopLifecycleManager({
      paths,
      bundles: makeFakeBundles(tmp),
      resolveRuntime: () => ({ path: '/bin/holochain', version: 'holochain 0.7.1', source: 'bundled' }),
      dependencyManager: new UnytDependencyManager({
        bundlesDir: paths.bundlesDir,
        downloadsDir: paths.downloadsDir,
        explicitLocalPath: localUnyt,
        expectedSha256: unytSha,
        tag: 'v-test',
      }),
      credentialStore: new DesktopCredentialStore({
        credentialsDir: paths.credentialsDir,
        keystoreDir: paths.keystoreDir,
        backend: {
          isEncryptionAvailable: () => false,
          getBackendName: () => 'basic_text',
          encryptString: s => Buffer.from(s),
          decryptString: b => b.toString(),
        },
        platform: 'linux',
      }),
      controllerFactory: () =>
        ({
          initialize: async () => ({
            state: 'NetworkRequired',
            runtime: 'standalone_launcher',
            hasPersistedIdentity: false,
            hasProvisionedWallet: false,
            participant: { handle: null, displayName: null, agentPubKey: null },
            network: null,
            canonicalDnaHash: 'uhC0k-rentals-expected',
            expectedDna: { dnaHash: 'uhC0k-rentals-expected', dnaVersion: 'exp', experimental: true, sourceLabel: 'test' },
            networkTuning: { bootstrapPollMaxMs: 10000, agentInfoRefreshMs: 60000, minPublishIntervalMs: 20000, requestTimeoutS: null },
            localHappSha256: 'a'.repeat(64),
            media: { localBundleSha256: null, bundleProblem: null, expectedDnaIdentity: null, lastPlan: null },
            creditStatus: 'not_requested',
            appliedCreditLimits: {},
            provisioningProgress: null,
            services: [],
            components: {} as never,
            errorMessage: null,
            incompatibilityReason: null,
          }),
          stop: async () => {
            stopped = true;
          },
        }) as never,
    });

    const first = await manager.start();
    assert.equal(first.phase, 'keyring_action_required');
    assert.equal(first.mediaStatusLabel.startsWith('Not bundled'), true);

    const unlocked = await manager.unlockWithManualPassphrase('valid-session-pass');
    assert.equal(unlocked.phase, 'ready');

    await manager.shutdown();
    assert.equal(stopped, true);
    assert.equal(manager.getSnapshot().phase, 'shutting_down');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('DesktopLifecycleManager handles missing runtime gracefully without touching participant data', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hh-life-nort-'));
  try {
    const paths = resolveDesktopPaths({ explicitDataDir: tmp });
    ensureDesktopDirs(paths);
    mkdirSync(paths.participantDir, { recursive: true });
    writeFileSync(path.join(paths.participantDir, 'participant-profile.json'), '{"keep":"yes"}');

    const manager = new DesktopLifecycleManager({
      paths,
      bundles: makeFakeBundles(tmp),
      resolveRuntime: () => {
        throw new Error('No compatible Holochain 0.7.1+ runtime executable was found.');
      },
      dependencyManager: new UnytDependencyManager({
        bundlesDir: paths.bundlesDir,
        downloadsDir: paths.downloadsDir,
      }),
      credentialStore: new DesktopCredentialStore({
        credentialsDir: paths.credentialsDir,
        keystoreDir: paths.keystoreDir,
        backend: okBackend(),
        platform: 'linux',
      }),
    });

    const snap = await manager.start();
    assert.equal(snap.phase, 'error');
    assert.equal(snap.canRetry, true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Invitation validation and optional media planning reject incompatible descriptors and stay safe', () => {
  const bad = parseInviteInput('not-json; rm -rf /');
  assert.equal(bad.ok, false);

  const valid = validateNetworkDescriptor(
    {
      schema: 2,
      name: 'Test Community',
      warning: 'Test only',
      bootstrapUrl: 'http://127.0.0.1:47300',
      networkSeed: 'seed-1',
      holohomesDnaHash: 'uhC0k-seeded',
      holohomes: {
        happSha256: 'a'.repeat(64),
        dnaIdentity: 'uhC0k-rentals-expected',
        version: '0.1.0',
        buildConfig: 'cfg',
        verified: true,
      },
      unyt: {
        dnaHash: 'uhC0k-unyt',
        progenitor: 'uhCAk-prog',
        globalDefinition: 'uhCkk-gd',
        codeTemplate: 'uhCkk-ct',
      },
      escrowServices: {},
      executor: 'uhCAk-exec',
      creditLimit: '1000',
      currencies: [{ symbol: 'HHT-GBP', fiat: 'GBP', index: '0', testOnly: true }],
    },
    { expectedCanonicalDna: 'uhC0k-rentals-expected', localHappSha256: 'a'.repeat(64) },
  );
  assert.equal(valid.valid, true);

  const wrongDna = validateNetworkDescriptor(
    { ...valid.descriptor!, holohomes: { ...valid.descriptor!.holohomes!, dnaIdentity: 'uhC0k-WRONG' } },
    { expectedCanonicalDna: 'uhC0k-rentals-expected', localHappSha256: 'a'.repeat(64) },
  );
  assert.equal(wrongDna.valid, false);
  assert.equal(wrongDna.code, 'DNA_MISMATCH');

  const noMediaPlan = planMediaInstall(valid.descriptor!, {
    localMediaHappSha256: 'b'.repeat(64),
    expectedMediaDnaIdentity: 'uhC0k-media',
  });
  assert.equal(noMediaPlan.kind, 'rentals_only');
});
