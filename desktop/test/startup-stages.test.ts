import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { StartupStageEvent } from '../../standalone/lib/bridge-controller.ts';
import { DesktopCredentialStore } from '../src/main/credential-store.ts';
import { UnytDependencyManager } from '../src/main/dependency-manager.ts';
import { DesktopLifecycleManager, STARTUP_STAGES, type DesktopLifecycleSnapshot } from '../src/main/lifecycle-manager.ts';
import { ensureDesktopDirs, resolveDesktopPaths } from '../src/main/paths.ts';
import type { ResolvedAppBundles } from '../src/main/runtime-resolver.ts';

/**
 * The desktop startup screen shows the seven steps of STARTUP_STAGES. These tests pin that each
 * step moves only when the runtime reports it (controller milestones, credential unlock, wallet
 * read), never on a timer.
 */

function status(state: string, extra: Record<string, unknown> = {}) {
  return {
    state,
    runtime: 'standalone_launcher',
    hasPersistedIdentity: state !== 'NetworkRequired',
    hasProvisionedWallet: state === 'WalletAvailable',
    participant: { handle: null, displayName: null, agentPubKey: null },
    network: null,
    canonicalDnaHash: 'uhC0k-x',
    expectedDna: { dnaHash: 'uhC0k-x', dnaVersion: 'exp', experimental: true, sourceLabel: 'test' },
    networkTuning: { bootstrapPollMaxMs: 10000, agentInfoRefreshMs: 15000, minPublishIntervalMs: 20000, requestTimeoutS: 60 },
    localHappSha256: 'a'.repeat(64),
    media: { localBundleSha256: null, bundleProblem: null, expectedDnaIdentity: null, lastPlan: null },
    creditStatus: 'not_requested',
    appliedCreditLimits: {},
    provisioningProgress: null,
    services: [],
    components: {},
    errorMessage: null,
    incompatibilityReason: null,
    ...extra,
  };
}

function setup(controller: (emit: (e: StartupStageEvent) => void) => Record<string, unknown>) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hh-stages-'));
  const paths = resolveDesktopPaths({ explicitDataDir: tmp });
  ensureDesktopDirs(paths);
  const unyt = path.join(tmp, 'unyt.happ');
  writeFileSync(unyt, 'fake-unyt');
  const happ = path.join(tmp, 'holo_airbnb.happ');
  writeFileSync(happ, 'fake-happ');
  const bundles: ResolvedAppBundles = {
    mode: 'development',
    bundlesDir: tmp,
    rentalsHappPath: happ,
    rentalsHappSha256: 'a'.repeat(64),
    rentalsManifestPath: null,
    mediaHappPath: null,
    mediaHappSha256: null,
    mediaManifestPath: null,
    dnaIdentityPath: path.join(tmp, 'id.json'),
    dnaIdentityHash: 'uhC0k-x',
    dnaVersion: 'exp',
    experimental: true,
    mediaIdentityPath: null,
    mediaIdentityHash: null,
    uiDistDir: tmp,
    appVersion: '0.1.0-alpha.3',
  };
  const snapshots: DesktopLifecycleSnapshot[] = [];
  const manager = new DesktopLifecycleManager({
    paths,
    bundles,
    resolveRuntime: () => ({ path: '/x/holochain', version: 'holochain 0.7.1', source: 'bundled' }) as never,
    dependencyManager: new UnytDependencyManager({
      bundlesDir: paths.bundlesDir,
      downloadsDir: paths.downloadsDir,
      explicitLocalPath: unyt,
      expectedSha256: createHash('sha256').update('fake-unyt').digest('hex'),
      tag: 'v-test',
    }),
    credentialStore: new DesktopCredentialStore({
      credentialsDir: paths.credentialsDir,
      keystoreDir: paths.keystoreDir,
      backend: {
        isEncryptionAvailable: () => true,
        getBackendName: () => 'gnome_libsecret',
        encryptString: s => Buffer.from(s, 'utf8'),
        decryptString: b => b.toString('utf8'),
      },
      platform: 'linux',
    }),
    onSnapshot: s => snapshots.push(s),
    controllerFactory: opts => controller(e => opts.onStartupStage?.(e)) as never,
  });
  return { manager, snapshots, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}

const stageOf = (snap: DesktopLifecycleSnapshot, id: string) => snap.stages.find(s => s.id === id)!;

test('startup screen lists the seven steps in order', () => {
  assert.deepEqual(
    STARTUP_STAGES.map(s => s.label),
    [
      'Starting HoloHomes',
      'Opening your identity',
      'Starting your local node',
      'Connecting to your community',
      'Synchronising listings',
      'Connecting your wallet',
      'Ready',
    ],
  );
});

test('a returning participant moves through every step as the runtime reports it', async () => {
  let walletChecks = 0;
  const { manager, snapshots, cleanup } = setup(emit => ({
    initialize: async () => {
      emit({ stage: 'identity', status: 'done', detail: 'Returning participant @host.' });
      emit({ stage: 'node', status: 'active', detail: 'Opening…' });
      emit({ stage: 'node', status: 'done', detail: 'Local node running (3.0 s).', ms: 3000 });
      emit({ stage: 'community', status: 'active', detail: 'Registering…' });
      emit({ stage: 'community', status: 'done', detail: 'Connected.', ms: 2000 });
      emit({ stage: 'sync', status: 'active', detail: 'Waiting…' });
      emit({ stage: 'sync', status: 'done', detail: 'Up to date.', ms: 22000 });
      return status('WalletAvailable');
    },
    checkWalletNow: async () => {
      walletChecks++;
      return 'active';
    },
    getStatus: () => status('WalletAvailable', { creditStatus: 'active' }),
    stop: async () => {},
  }));
  try {
    const final = await manager.start();
    assert.equal(final.phase, 'ready');
    assert.equal(walletChecks, 1);
    for (const id of ['app', 'identity', 'node', 'community', 'sync', 'wallet', 'ready']) {
      assert.equal(stageOf(final, id).status, 'done', id);
    }
    // Each milestone was broadcast while it was current: node was active before it was done.
    const nodeActive = snapshots.findIndex(s => stageOf(s, 'node').status === 'active');
    const syncDone = snapshots.findIndex(s => stageOf(s, 'sync').status === 'done');
    assert.ok(nodeActive >= 0 && syncDone > nodeActive);
    // Ready is never shown before the wallet step has an answer.
    assert.ok(snapshots.every(s => stageOf(s, 'ready').status !== 'done' || stageOf(s, 'wallet').status !== 'active'));
  } finally {
    cleanup();
  }
});

test('a wallet ledger that does not answer still opens HoloHomes, marked as limited', async () => {
  const { manager, cleanup } = setup(emit => ({
    initialize: async () => {
      emit({ stage: 'sync', status: 'degraded', detail: 'Still synchronising.' });
      return status('WalletAvailable');
    },
    checkWalletNow: async () => 'unavailable',
    getStatus: () => status('WalletAvailable', { creditStatus: 'unavailable' }),
    stop: async () => {},
  }));
  try {
    const final = await manager.start();
    assert.equal(final.phase, 'ready');
    assert.equal(stageOf(final, 'sync').status, 'degraded');
    assert.equal(stageOf(final, 'wallet').status, 'degraded');
    assert.match(stageOf(final, 'wallet').detail ?? '', /has not answered yet/);
  } finally {
    cleanup();
  }
});

test('first run: network steps wait for onboarding instead of pretending to finish', async () => {
  const { manager, cleanup } = setup(emit => ({
    initialize: async () => {
      emit({ stage: 'identity', status: 'done', detail: 'No identity on this device yet.' });
      return status('NetworkRequired');
    },
    stop: async () => {},
  }));
  try {
    const final = await manager.start();
    assert.equal(final.phase, 'ready');
    for (const id of ['node', 'community', 'sync', 'wallet']) assert.equal(stageOf(final, id).status, 'skipped', id);
    assert.equal(stageOf(final, 'identity').status, 'done');
  } finally {
    cleanup();
  }
});

test('a failure marks the step that was running and offers recovery', async () => {
  const { manager, cleanup } = setup(emit => ({
    initialize: async () => {
      emit({ stage: 'identity', status: 'done', detail: 'Returning participant @host.' });
      emit({ stage: 'node', status: 'active', detail: 'Opening…' });
      return status('Disconnected', { errorMessage: 'conductor did not start' });
    },
    stop: async () => {},
  }));
  try {
    const final = await manager.start();
    assert.equal(final.phase, 'degraded');
    assert.equal(stageOf(final, 'node').status, 'error');
    assert.equal(stageOf(final, 'node').detail, 'conductor did not start');
    assert.equal(stageOf(final, 'community').status, 'pending');
    assert.equal(final.canRetry, true);
  } finally {
    cleanup();
  }
});
