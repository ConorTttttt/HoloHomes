import test from 'node:test';
import assert from 'node:assert/strict';
import { identityFile, isExperimental, readIdentity } from '../../../../scripts/dna-identity.mjs';
import {
  deriveConnectionDiagnostics,
  WalletConnectionService,
} from './walletConnectionService';
import type {
  LauncherStatusSnapshot,
  StandaloneLauncherBridge,
  StandaloneRuntimeSession,
} from './walletConnectionTypes';

const ACTIVE_ID_FILE = identityFile();
const ACTIVE_ID = readIdentity(ACTIVE_ID_FILE);
const EXPECTED_DNA = {
  dnaHash: String(ACTIVE_ID.dnaHash),
  dnaVersion: String(ACTIVE_ID.dnaVersion ?? 'unknown'),
  experimental: isExperimental(ACTIVE_ID_FILE),
  sourceLabel: ACTIVE_ID_FILE,
};
const CANONICAL_HOLOHOMES_DNA_HASH = EXPECTED_DNA.dnaHash;

function makeInviteJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schema: 2,
    name: 'HoloHomes Test',
    warning: 'Test network. HHT credits have no monetary value.',
    bootstrapUrl: 'http://127.0.0.1:47300',
    networkSeed: 'test-seed-1',
    holohomesDnaHash: 'uhC0kSeededHH',
    holohomes: {
      happSha256: 'abc123',
      dnaIdentity: CANONICAL_HOLOHOMES_DNA_HASH,
      version: '0.1.0-alpha.1',
      buildConfig: 'hh-canonical-1',
      verified: true,
    },
    unyt: {
      dnaHash: 'uhC0kSeededUnyt',
      progenitor: 'uhCAkProg',
      globalDefinition: 'uhCkkGD',
      codeTemplate: 'uhCkkCT',
    },
    escrowServices: { GBP: 'uhCkkSvc' },
    executor: 'uhCAkExec',
    creditLimit: '1000',
    currencies: [
      { symbol: 'HHT-GBP', fiat: 'GBP', index: '0', testOnly: true },
      { symbol: 'HHT-EUR', fiat: 'EUR', index: '1', testOnly: true },
      { symbol: 'HHT-USD', fiat: 'USD', index: '2', testOnly: true },
    ],
    ...overrides,
  });
}

function makeFakeBridge(initial: Partial<LauncherStatusSnapshot> = {}): {
  bridge: StandaloneLauncherBridge;
  calls: { provision: number; session: number; creditCheck: number; reconnect: number };
  setStatus: (next: Partial<LauncherStatusSnapshot>) => void;
} {
  const calls = { provision: 0, session: 0, creditCheck: 0, reconnect: 0 };
  let status: LauncherStatusSnapshot = {
    state: 'NetworkRequired',
    runtime: 'standalone_launcher',
    hasPersistedIdentity: false,
    hasProvisionedWallet: false,
    participant: { handle: null, displayName: null, agentPubKey: null },
    network: null,
    canonicalDnaHash: CANONICAL_HOLOHOMES_DNA_HASH,
    expectedDna: EXPECTED_DNA,
    localHappSha256: 'abc123',
    creditStatus: 'not_requested',
    appliedCreditLimits: {},
    provisioningProgress: null,
    preloadedInvite: null,
    errorMessage: null,
    incompatibilityReason: null,
    ...initial,
  };

  const bridge: StandaloneLauncherBridge = {
    async getStatus() {
      return status;
    },
    async setIdentity(input) {
      status = {
        ...status,
        hasPersistedIdentity: true,
        participant: { ...status.participant, handle: input.handle, displayName: input.displayName ?? input.handle },
      };
      return status;
    },
    async validateInvite(rawInvite) {
      const parsed = JSON.parse(rawInvite) as { holohomes?: { dnaIdentity?: string } };
      if (parsed.holohomes?.dnaIdentity !== CANONICAL_HOLOHOMES_DNA_HASH) {
        return {
          valid: false,
          code: 'DNA_MISMATCH',
          message: 'Incompatible DNA',
          canonicalVerified: false,
          happMatchesLocal: false,
          bootstrapReachable: false,
        };
      }
      return {
        valid: true,
        descriptor: JSON.parse(rawInvite),
        canonicalVerified: true,
        happMatchesLocal: true,
        bootstrapReachable: true,
        bootstrapDetail: 'Bootstrap reachable',
      };
    },
    async provision(input) {
      calls.provision += 1;
      status = {
        ...status,
        state: 'WalletAvailable',
        hasPersistedIdentity: true,
        hasProvisionedWallet: true,
        participant: {
          handle: input.handle ?? 'maya',
          displayName: input.displayName ?? 'Maya',
          agentPubKey: 'uhCAkMayaPersistedKey',
        },
        network: {
          name: 'HoloHomes Test',
          bootstrapUrl: 'http://127.0.0.1:47300',
          networkSeed: 'test-seed-1',
          holohomesDnaHash: 'uhC0kSeededHH',
          unytDnaHash: 'uhC0kSeededUnyt',
          canonicalVerified: true,
          creditLimit: '1000',
          warning: 'Test credits only',
          currencies: [
            { symbol: 'HHT-GBP', fiat: 'GBP', index: '0', name: 'GBP', testOnly: true },
            { symbol: 'HHT-EUR', fiat: 'EUR', index: '1', name: 'EUR', testOnly: true },
            { symbol: 'HHT-USD', fiat: 'USD', index: '2', name: 'USD', testOnly: true },
          ],
        },
        creditStatus: 'active',
        appliedCreditLimits: { '0': '1000', '1': '1000', '2': '1000' },
      };
      return status;
    },
    async issueRuntimeSession(): Promise<StandaloneRuntimeSession> {
      calls.session += 1;
      return {
        agentName: status.participant.handle ?? 'maya',
        displayName: status.participant.displayName ?? 'Maya',
        me: status.participant.agentPubKey ?? 'uhCAkMayaPersistedKey',
        appPort: 48202,
        network: {
          name: 'HoloHomes Test',
          currencies: [
            { symbol: 'HHT-GBP', fiat: 'GBP', index: '0', name: 'GBP', testOnly: true },
            { symbol: 'HHT-EUR', fiat: 'EUR', index: '1', name: 'EUR', testOnly: true },
            { symbol: 'HHT-USD', fiat: 'USD', index: '2', name: 'USD', testOnly: true },
          ],
          unytDnaHash: 'uhC0kSeededUnyt',
          globalDefinition: 'uhCkkGD',
          codeTemplate: 'uhCkkCT',
          escrowServices: { GBP: 'uhCkkSvc' },
          executor: 'uhCAkExec',
        },
        holohomes: { appId: 'holohomes-maya', token: [1], cells: [] },
        unyt: { appId: 'unyt-maya', token: [2], cells: [] },
      };
    },
    async runCreditCheck() {
      calls.creditCheck += 1;
      return {
        creditStatus: 'active',
        appliedCreditLimits: { '0': '1000', '1': '1000', '2': '1000' },
        ledgerBalances: { '0': '0', '1': '0', '2': '0' },
        message: 'Active',
      };
    },
    async reconnect() {
      calls.reconnect += 1;
      return status;
    },
  };

  return {
    bridge,
    calls,
    setStatus: next => {
      status = { ...status, ...next };
    },
  };
}

test('WalletConnectionService reports NoWallet honestly in plain browser preview', async () => {
  const svc = new WalletConnectionService({
    detectBridge: () => null,
    isDevnetActive: () => false,
    isLauncherEnv: () => false,
  });
  const snap = await svc.detect();
  assert.equal(snap.state, 'NoWallet');
  assert.equal(snap.runtime, 'browser_preview');
});

test('WalletConnectionService provisions once, prevents duplicate installs, and connects persisted wallet', async () => {
  const fake = makeFakeBridge();
  let activeRuntime: StandaloneRuntimeSession | null = null;
  const svc = new WalletConnectionService({
    detectBridge: () => fake.bridge,
    isDevnetActive: () => false,
    isLauncherEnv: () => false,
    activateStandalone: rt => {
      activeRuntime = rt;
    },
    getStandaloneSession: () => activeRuntime,
    resetEscrowSession: () => {},
    getEscrowSession: async () =>
      ({
        agentName: 'maya',
        me: 'uhCAkMayaPersistedKey',
        unyt: {
          getMyCurrentAppliedCreditLimit: async () => ({ '0': '1000', '1': '1000', '2': '1000' }),
        },
      }) as never,
  });

  const detected = await svc.detect();
  assert.equal(detected.state, 'NetworkRequired');

  const first = await svc.provisionAndConnect({ rawInvite: makeInviteJson(), handle: 'maya', displayName: 'Maya' });
  assert.equal(first.state, 'Connected');
  assert.equal(first.agentPubKey, 'uhCAkMayaPersistedKey');
  assert.equal(fake.calls.provision, 1);

  // Calling provisionAndConnect again on the same network skips duplicate provisioning
  const second = await svc.provisionAndConnect({ rawInvite: makeInviteJson(), handle: 'maya', displayName: 'Maya' });
  assert.equal(second.state, 'Connected');
  assert.equal(fake.calls.provision, 1);
});

test('WalletConnectionService detects incompatible network and failed setup recovery cleanly', async () => {
  const fake = makeFakeBridge();
  const svc = new WalletConnectionService({
    detectBridge: () => fake.bridge,
    isDevnetActive: () => false,
    isLauncherEnv: () => false,
  });

  const bad = await svc.provisionAndConnect({
    rawInvite: makeInviteJson({ schema: 1, holohomes: undefined }),
    handle: 'maya',
  });
  assert.equal(bad.state, 'IncompatibleNetwork');
  assert.equal(fake.calls.provision, 0);

  fake.setStatus({ state: 'SetupFailed', errorMessage: 'Bootstrap unreachable' });
  const failed = await svc.detect();
  assert.equal(failed.state, 'SetupFailed');

  const diag = deriveConnectionDiagnostics({
    connection: failed,
    walletSnapshot: null,
    adapterError: null,
    isStale: false,
    onboardingInterrupted: true,
  });
  assert.equal(diag.canRetrySetup, true);
  assert.equal(diag.canResumeOnboarding, true);
});

test('WalletConnectionService preserves Disconnected state on reconnect failure without creating replacement key', async () => {
  const fake = makeFakeBridge({
    state: 'Disconnected',
    hasPersistedIdentity: true,
    hasProvisionedWallet: false,
    participant: { handle: 'maya', displayName: 'Maya', agentPubKey: 'uhCAkMayaPersistedKey' },
    errorMessage: 'Conductor offline',
  });
  const svc = new WalletConnectionService({
    detectBridge: () => fake.bridge,
    isDevnetActive: () => false,
    isLauncherEnv: () => false,
    resetEscrowSession: () => {},
  });

  const recon = await svc.reconnect();
  assert.equal(recon.state, 'Disconnected');
  assert.equal(recon.agentPubKey, 'uhCAkMayaPersistedKey');
  assert.equal(fake.calls.reconnect, 1);
});
