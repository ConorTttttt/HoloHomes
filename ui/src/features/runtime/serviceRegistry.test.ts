import assert from 'node:assert/strict';
import test from 'node:test';
import { deriveComponentDiagnosticsSnapshot } from './readinessAndDiagnostics';
import { ApplicationServiceRegistry } from './serviceRegistry';
import type {
  OptionalServiceConnector,
  ServiceAppCredentialPayload,
  ServiceConnectionDescriptor,
  ServiceStatusRecord,
} from './serviceTypes';
import type { WalletConnectionStatusSnapshot } from '../wallet/walletConnectionTypes';

function makeConnection(overrides: Partial<WalletConnectionStatusSnapshot> = {}): WalletConnectionStatusSnapshot {
  return {
    state: 'Connected',
    runtime: 'standalone_launcher',
    bridgeAvailable: true,
    participantHandle: 'maya',
    displayName: 'Maya',
    agentPubKey: 'uhCAkMayaAgentKey1234567890',
    networkName: 'HoloHomes Test',
    canonicalVerified: true,
    expectedDna: {
      dnaHash: 'uhC0kTestExpectedDna',
      dnaVersion: 'experimental-private-messaging-1',
      experimental: true,
      sourceLabel: 'release/experimental/private-messaging-dna-identity.json',
    },
    networkTuning: null,
    isTestNetwork: true,
    currencies: [{ symbol: 'HHT-GBP', fiat: 'GBP', index: '0', name: 'GBP', testOnly: true }],
    creditStatus: 'active',
    appliedCreditLimits: { '0': '1000' },
    provisioningProgress: null,
    preloadedInvite: null,
    services: [],
    errorMessage: null,
    incompatibilityReason: null,
    ...overrides,
  };
}

test('ApplicationServiceRegistry connects optional services across transports and isolates connector failures', async () => {
  const authorisedApps: ServiceAppCredentialPayload[] = [];
  const registry = new ApplicationServiceRegistry({
    authoriseHolochainApp: app => {
      authorisedApps.push(app);
    },
    getAppPort: () => 48202,
    getAgentPubKey: () => 'uhCAkMayaAgentKey',
  });

  let disconnected = false;
  const mediaConnector: OptionalServiceConnector<{ kind: string }> = {
    capability: 'media',
    supports: transport => transport.kind === 'holochain_cell' || transport.kind === 'external_provider',
    async connect(descriptor) {
      if (descriptor.serviceId === 'failing-media') {
        throw new Error('media sidecar offline');
      }
      return {
        serviceId: descriptor.serviceId,
        capability: descriptor.capability,
        client: { kind: descriptor.transport.kind },
        transport: descriptor.transport,
        disconnect: () => {
          disconnected = true;
        },
      };
    },
  };

  registry.registerConnector(mediaConnector);

  const cellDesc: ServiceConnectionDescriptor = {
    serviceId: 'cell-media',
    capability: 'media',
    displayName: 'Cell Media',
    required: false,
    source: 'conductor_discovery',
    transport: { kind: 'holochain_cell', appId: 'holomedia-maya', roleName: 'media', sameAgentKey: true },
    state: 'available',
    healthy: true,
    message: 'ready',
    checkedAt: Date.now(),
    holochainApp: { appId: 'holomedia-maya', token: [1, 2, 3], cells: [] },
  };
  const failingDesc: ServiceConnectionDescriptor = {
    serviceId: 'failing-media',
    capability: 'media',
    displayName: 'Failing Media',
    required: false,
    source: 'local_config',
    transport: { kind: 'external_provider', endpoints: ['https://down.example'], protocol: 'https' },
    state: 'available',
    healthy: true,
    message: 'configured',
    checkedAt: Date.now(),
  };

  registry.syncConnectionDescriptors([cellDesc, failingDesc]);

  const handle = await registry.connectService<{ kind: string }>('cell-media');
  assert.ok(handle);
  assert.equal(handle.client.kind, 'holochain_cell');
  assert.equal(authorisedApps.length, 1);
  assert.equal(authorisedApps[0].appId, 'holomedia-maya');
  assert.equal(registry.getService('cell-media')?.state, 'connected');

  const failedHandle = await registry.connectService('failing-media');
  assert.equal(failedHandle, null);
  assert.equal(registry.getService('failing-media')?.state, 'unavailable');
  assert.match(registry.getService('failing-media')?.message ?? '', /media sidecar offline/);

  await registry.disconnectService('cell-media');
  assert.equal(disconnected, true);
  assert.equal(registry.getService('cell-media')?.state, 'disconnected');
});

test('deriveComponentDiagnosticsSnapshot separates all 7 responsibilities across states', () => {
  // 1. Browser preview
  const preview = deriveComponentDiagnosticsSnapshot({
    connection: makeConnection({
      state: 'NoWallet',
      runtime: 'browser_preview',
      bridgeAvailable: false,
      participantHandle: null,
      agentPubKey: null,
      networkName: null,
      canonicalVerified: false,
      creditStatus: 'not_requested',
    }),
    walletSnapshot: null,
    adapterError: null,
    isStale: false,
    onboardingInterrupted: false,
  });
  assert.equal(preview.holohomesStatus, 'preview');
  assert.equal(preview.identityStatus, 'preview');
  assert.equal(preview.mediaServiceStatus, 'not_configured');
  assert.equal(preview.mediaServiceLabel, 'Not configured (optional)');
  assert.equal(preview.readiness.overall, 'setup_required');

  // 2. Connected wallet + healthy media service
  const healthyMedia: ServiceStatusRecord = {
    serviceId: 'shared-media',
    capability: 'media',
    displayName: 'Community Media',
    required: false,
    source: 'network_descriptor',
    transport: { kind: 'native_service', endpoint: 'http://127.0.0.1:48900', protocol: 'http' },
    state: 'connected',
    healthy: true,
    message: 'Connected',
    checkedAt: Date.now(),
  };
  const ready = deriveComponentDiagnosticsSnapshot({
    connection: makeConnection({ services: [healthyMedia] }),
    walletSnapshot: null,
    adapterError: null,
    isStale: false,
    onboardingInterrupted: false,
    flowstaVerified: true,
  });
  assert.equal(ready.readiness.overall, 'ready');
  assert.equal(ready.readiness.settlementReady, true);
  assert.equal(ready.identityStatus, 'persisted');
  assert.match(ready.identityLabel, /Flowsta/);
  assert.equal(ready.mediaServiceStatus, 'connected');
  assert.equal(ready.mediaTransportLabel, 'Native service (http)');

  // 3. Connected wallet + unavailable optional media -> settlement stays ready
  const downMedia: ServiceStatusRecord = {
    ...healthyMedia,
    state: 'unavailable',
    healthy: false,
    message: 'Unreachable',
  };
  const degraded = deriveComponentDiagnosticsSnapshot({
    connection: makeConnection({ services: [downMedia] }),
    walletSnapshot: null,
    adapterError: null,
    isStale: false,
    onboardingInterrupted: false,
  });
  assert.equal(degraded.readiness.overall, 'ready_with_degraded_optional_services');
  assert.equal(degraded.readiness.coreAppReady, true);
  assert.equal(degraded.readiness.walletReady, true);
  assert.equal(degraded.readiness.settlementReady, true);
  assert.equal(degraded.readiness.optionalServicesReady, false);
  assert.deepEqual(degraded.readiness.degradedOptionalServices, ['shared-media']);

  // 4. Disconnected node -> blocked
  const offline = deriveComponentDiagnosticsSnapshot({
    connection: makeConnection({ state: 'Disconnected', errorMessage: 'Conductor offline' }),
    walletSnapshot: null,
    adapterError: null,
    isStale: false,
    onboardingInterrupted: false,
  });
  assert.equal(offline.readiness.overall, 'blocked');
  assert.equal(offline.canReconnect, true);
  assert.equal(offline.walletLabel, 'Node offline (saved identity retained)');
});
