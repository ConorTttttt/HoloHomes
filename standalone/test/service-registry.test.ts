import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AppInfo } from '@holochain/client';
import { buildLauncherArchitectureSnapshot } from '../lib/component-readiness.ts';
import { validateNetworkDescriptor, type NetworkDescriptorV2 } from '../lib/invite.ts';
import { readLocalServicesConfig } from '../lib/participant-store.ts';
import {
  OptionalServiceRegistry,
  type ServiceDiscoveryAdapter,
} from '../lib/service-registry.ts';

const CANONICAL_DNA = 'uhC0k18eo63w7zqkRpSijxb0LnP4RpjoHkssbhYhA3pvy0cAW8Ax4';
const HAPP_SHA = '66ca3d8cf44d57f4d4ae543aa3149b9350bfa3c089db400db1c325ea5e77c184';

function makeDescriptor(overrides?: Partial<NetworkDescriptorV2>): NetworkDescriptorV2 {
  return {
    schema: 2,
    name: 'HoloHomes Test',
    warning: 'Test network. HHT credits have no monetary value.',
    bootstrapUrl: 'http://127.0.0.1:47300',
    networkSeed: 'holohomes-test-seed-1',
    holohomesDnaHash: 'uhC0kSeededHoloHomesDna001',
    holohomes: {
      happSha256: HAPP_SHA,
      dnaIdentity: CANONICAL_DNA,
      version: '0.1.0-alpha.1',
      buildConfig: 'hh-canonical-1-b0b52d7c6854',
      verified: true,
    },
    unyt: {
      dnaHash: 'uhC0kSeededUnytDna001',
      progenitor: 'uhCAkProgenitorKey',
      globalDefinition: 'uhCkkGlobalDef',
      codeTemplate: 'uhCkkCodeTemplate',
    },
    escrowServices: { GBP: 'uhCkkSvcGbp' },
    executor: 'uhCAkExecutorKey',
    creditLimit: '1000',
    currencies: [{ symbol: 'HHT-GBP', fiat: 'GBP', index: '0', testOnly: true }],
    ...overrides,
  };
}

function makeFakeApp(appId: string, roleName: string, agentBytes = new Uint8Array([1, 2, 3])): AppInfo {
  return {
    installed_app_id: appId,
    agent_pub_key: agentBytes,
    cell_info: {
      [roleName]: [
        {
          type: 'provisioned',
          value: {
            cell_id: [new Uint8Array([9, 8, 7]), agentBytes],
            name: roleName,
            enabled: true,
          },
        },
      ],
    },
    status: { type: 'running' },
    manifest: { manifest_version: '1', name: appId, roles: [] },
  } as unknown as AppInfo;
}

test('validateNetworkDescriptor accepts descriptors with or without optional services', () => {
  const opts = { expectedCanonicalDna: CANONICAL_DNA, localHappSha256: HAPP_SHA };

  const withoutServices = validateNetworkDescriptor(makeDescriptor(), opts);
  assert.equal(withoutServices.valid, true);

  const withServices = validateNetworkDescriptor(
    makeDescriptor({
      services: {
        'shared-media': {
          capability: 'media',
          displayName: 'Community Media',
          required: false,
          transport: {
            kind: 'native_service',
            endpoint: 'http://127.0.0.1:48900',
            protocol: 'http',
            healthPath: '/health',
          },
        },
      },
    }),
    opts,
  );
  assert.equal(withServices.valid, true);

  const badServices = validateNetworkDescriptor(
    makeDescriptor({ services: [] as unknown as NetworkDescriptorV2['services'] }),
    opts,
  );
  assert.equal(badServices.valid, false);
  assert.equal(badServices.code, 'INVALID_DESCRIPTOR');
});

test('OptionalServiceRegistry discovers across native, provider, cell, and hybrid transports with precedence and fault isolation', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'hh-services-test-'));
  const healthServer = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  await new Promise<void>(resolve => healthServer.listen(0, '127.0.0.1', resolve));
  const addr = healthServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const nativeUrl = `http://127.0.0.1:${port}`;

  try {
    // Write local services.json overriding network_descriptor for "shared-media"
    const servicesJsonPath = path.join(tmpDir, 'services.json');
    writeFileSync(
      servicesJsonPath,
      JSON.stringify({
        schema: 1,
        services: [
          {
            serviceId: 'shared-media',
            capability: 'media',
            displayName: 'Local Native Media',
            required: false,
            transport: {
              kind: 'native_service',
              endpoint: nativeUrl,
              protocol: 'http',
              healthPath: '/health',
              localOnly: true,
            },
          },
          {
            serviceId: 'provider-media',
            capability: 'media',
            displayName: 'Provider Mirror',
            required: false,
            transport: {
              kind: 'external_provider',
              endpoints: ['https://provider.example/media'],
              protocol: 'https',
              providerName: 'Example CDN',
            },
          },
          {
            serviceId: 'hybrid-media',
            capability: 'media',
            displayName: 'Hybrid Media',
            required: false,
            transport: {
              kind: 'hybrid',
              transports: [
                { kind: 'holochain_cell', appId: 'holomedia-maya', roleName: 'media', sameAgentKey: true },
                { kind: 'native_service', endpoint: 'http://127.0.0.1:1', protocol: 'http', healthPath: '/health' },
              ],
            },
          },
        ],
      }),
    );

    const parsedLocal = readLocalServicesConfig(tmpDir);
    assert.equal(parsedLocal.ok, true);

    const network = makeDescriptor({
      services: {
        'shared-media': {
          capability: 'media',
          displayName: 'Network Media (should be overridden by local_config)',
          required: false,
          transport: {
            kind: 'native_service',
            endpoint: 'http://127.0.0.1:1',
            protocol: 'http',
          },
        },
      },
    });

    const mediaApp = makeFakeApp('holomedia-maya', 'media');
    const registry = new OptionalServiceRegistry();
    const statuses = await registry.discoverAll({
      dataDir: tmpDir,
      network,
      agentPubKey: null,
      installedApps: [mediaApp],
    });

    const shared = statuses.find(s => s.serviceId === 'shared-media');
    assert.ok(shared);
    assert.equal(shared.source, 'local_config');
    assert.equal(shared.displayName, 'Local Native Media');
    assert.equal(shared.state, 'available');
    assert.equal(shared.healthy, true);

    const provider = statuses.find(s => s.serviceId === 'provider-media');
    assert.ok(provider);
    assert.equal(provider.state, 'available');

    // Hybrid has 1 healthy holochain_cell and 1 unreachable native_service -> degraded (healthy: true)
    const hybrid = statuses.find(s => s.serviceId === 'hybrid-media');
    assert.ok(hybrid);
    assert.equal(hybrid.state, 'degraded');
    assert.equal(hybrid.healthy, true);

    // Runtime registration overrides local_config
    registry.registerRuntimeService({
      serviceId: 'shared-media',
      capability: 'media',
      displayName: 'Runtime Override Media',
      required: false,
      transport: {
        kind: 'external_provider',
        endpoints: ['https://runtime.example/media'],
        protocol: 'https',
      },
    });
    const afterOverride = await registry.discoverAll({
      dataDir: tmpDir,
      network,
      agentPubKey: null,
      installedApps: [mediaApp],
    });
    assert.equal(afterOverride.find(s => s.serviceId === 'shared-media')?.source, 'runtime_registration');

    // buildServiceConnection attaches ephemeral holochainApp payload for hybrid cell target
    let issuedCount = 0;
    const conn = await registry.buildServiceConnection(
      'hybrid-media',
      { dataDir: tmpDir, network, agentPubKey: null, installedApps: [mediaApp] },
      async app => {
        issuedCount += 1;
        return { appId: app.installed_app_id, token: [1, 2], cells: [] };
      },
    );
    assert.equal(issuedCount, 1);
    assert.equal(conn.holochainApp?.appId, 'holomedia-maya');
    assert.deepEqual(conn.endpoints, ['http://127.0.0.1:1']);

    // Fault isolation: a throwing adapter does not break discovery
    const brokenAdapter: ServiceDiscoveryAdapter = {
      id: 'broken',
      async discover() {
        throw new Error('simulated adapter crash');
      },
    };
    const isolated = new OptionalServiceRegistry([brokenAdapter]);
    const isolatedRes = await isolated.discoverAll({
      dataDir: tmpDir,
      network: null,
      agentPubKey: null,
      installedApps: [],
    });
    assert.deepEqual(isolatedRes, []);
    assert.equal(isolated.getDiscoveryErrors().length, 1);
    assert.equal(isolated.getMediaStatus().state, 'not_configured');
  } finally {
    await new Promise<void>(resolve => healthServer.close(() => resolve()));
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildLauncherArchitectureSnapshot separates 7 responsibilities and keeps wallet settlement ready when optional media is unavailable', () => {
  const baseParams = {
    state: 'Connected' as const,
    profile: {
      schema: 1 as const,
      handle: 'maya',
      displayName: 'Maya',
      agentPubKey: 'uhCAkMayaAgentKey123456',
      holohomesAppId: 'holohomes-maya',
      unytAppId: 'unyt-maya',
      networkName: 'HoloHomes Test',
      networkSeed: 'seed-1',
      createdAt: 1,
      updatedAt: 2,
    },
    pendingIdentity: null,
    network: makeDescriptor(),
    canonicalDnaHash: CANONICAL_DNA,
    holohomesAppReady: true,
    creditStatus: 'active' as const,
    appliedCreditLimits: { '0': '1000' },
    errorMessage: null,
    incompatibilityReason: null,
  };

  // No media service configured -> overall 'ready'
  const clean = buildLauncherArchitectureSnapshot({
    ...baseParams,
    services: [],
    mediaService: {
      serviceId: 'media',
      capability: 'media',
      displayName: 'Optional media service',
      required: false,
      source: 'none',
      transport: { kind: 'none' },
      state: 'not_configured',
      healthy: true,
      message: 'No optional media service configured.',
      checkedAt: Date.now(),
    },
  });
  assert.equal(clean.readiness.overall, 'ready');
  assert.equal(clean.readiness.coreAppReady, true);
  assert.equal(clean.readiness.identityReady, true);
  assert.equal(clean.readiness.networkJoined, true);
  assert.equal(clean.readiness.walletReady, true);
  assert.equal(clean.readiness.settlementReady, true);
  assert.equal(clean.readiness.optionalServicesReady, true);
  assert.equal(clean.media.state, 'not_configured');
  assert.equal(clean.diagnostics.length, 5);

  // Degraded / unavailable optional media service -> core/wallet/settlement remain ready!
  const degradedMedia = {
    serviceId: 'shared-media',
    capability: 'media',
    displayName: 'Community Media',
    required: false,
    source: 'local_config' as const,
    transport: { kind: 'native_service' as const, endpoint: 'http://127.0.0.1:48900', protocol: 'http' },
    state: 'unavailable' as const,
    healthy: false,
    message: 'Connection refused',
    checkedAt: Date.now(),
  };
  const withDownMedia = buildLauncherArchitectureSnapshot({
    ...baseParams,
    services: [degradedMedia],
    mediaService: degradedMedia,
  });
  assert.equal(withDownMedia.readiness.overall, 'ready_with_degraded_optional_services');
  assert.equal(withDownMedia.readiness.coreAppReady, true);
  assert.equal(withDownMedia.readiness.walletReady, true);
  assert.equal(withDownMedia.readiness.settlementReady, true);
  assert.equal(withDownMedia.readiness.optionalServicesReady, false);
  assert.deepEqual(withDownMedia.readiness.degradedOptionalServices, ['shared-media']);
});
