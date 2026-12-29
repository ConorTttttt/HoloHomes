// Alpha 1.2: the optional media role through the standalone launcher (docs/STANDALONE_MEDIA_VERIFICATION.md).
import assert from 'node:assert/strict';
import os from 'node:os';
import test from 'node:test';
import { encodeHashToBase64, type AppInfo } from '@holochain/client';
import { buildLauncherArchitectureSnapshot } from '../lib/component-readiness.ts';
import { planMediaInstall, type NetworkDescriptorV2, type NetworkMediaDescriptorV2 } from '../lib/invite.ts';
import { ConductorOptionalCellAdapter, OptionalServiceRegistry } from '../lib/service-registry.ts';

const MEDIA_DNA_IDENTITY = 'uhC0kzpL3xNvACIRnO4Yj--jzOikhlKTdS2gnUTD9mR79XeDKoNjm';
const COMBINED_SHA = 'd4f645e968455678661015c6f47ddbed0649ce5f928e46203602c967c34d3cb3';
const MEDIA_CELL_DNA = new Uint8Array([9, 8, 7]);
const SEEDED_MEDIA = encodeHashToBase64(MEDIA_CELL_DNA);
const AGENT = new Uint8Array([1, 2, 3]);

function media(over: Partial<NetworkMediaDescriptorV2> = {}): NetworkMediaDescriptorV2 {
  return { schema: 1, roleName: 'media', required: false, experimental: true, dnaIdentity: MEDIA_DNA_IDENTITY, dnaHash: SEEDED_MEDIA, happSha256: COMBINED_SHA, ...over };
}

function descriptor(m?: NetworkMediaDescriptorV2): NetworkDescriptorV2 {
  return {
    schema: 2,
    name: 'HoloHomes Test',
    warning: 'test',
    bootstrapUrl: 'http://127.0.0.1:47300',
    networkSeed: 'seed',
    holohomesDnaHash: 'uhC0kRentals',
    holohomes: { happSha256: 'rentals-sha', dnaIdentity: 'uhC0kc', version: null, buildConfig: null, verified: true },
    unyt: { dnaHash: 'uhC0kUnyt', progenitor: 'p', globalDefinition: 'g', codeTemplate: 'c' },
    escrowServices: {},
    executor: 'e',
    creditLimit: '1000',
    currencies: [{ symbol: 'HHT-GBP', fiat: 'GBP', index: '0', testOnly: true }],
    ...(m ? { media: m } : {}),
  };
}

function app(appId: string, roles: string[], mediaDna = MEDIA_CELL_DNA, agent = AGENT): AppInfo {
  const cell_info: Record<string, unknown[]> = {};
  for (const role of roles) {
    cell_info[role] = [{ type: 'provisioned', value: { cell_id: [role === 'media' ? mediaDna : new Uint8Array([4, 4, 4]), agent], name: role, enabled: true } }];
  }
  return { installed_app_id: appId, agent_pub_key: agent, cell_info, status: { type: 'running' }, manifest: { manifest_version: '1', name: appId, roles: [] } } as unknown as AppInfo;
}

const opts = { localMediaHappSha256: COMBINED_SHA, expectedMediaDnaIdentity: MEDIA_DNA_IDENTITY };

test('planMediaInstall installs the combined hApp only for a verified, matching media offer', () => {
  assert.equal(planMediaInstall(descriptor(media()), opts).kind, 'combined');
  const cases: Array<[NetworkDescriptorV2, typeof opts, string]> = [
    [descriptor(), opts, 'not_advertised'],
    [descriptor(media({ dnaHash: '' })), opts, 'malformed'],
    [descriptor(media()), { ...opts, localMediaHappSha256: null as never }, 'no_local_bundle'],
    [descriptor(media({ dnaIdentity: 'uhC0kOtherMediaVersion' })), opts, 'identity_mismatch'],
    [descriptor(media({ happSha256: 'f'.repeat(64) })), opts, 'bundle_mismatch'],
  ];
  for (const [d, o, reason] of cases) {
    const plan = planMediaInstall(d, o);
    assert.equal(plan.kind, 'rentals_only', reason);
    assert.equal(plan.kind === 'rentals_only' && plan.reason, reason);
    assert.ok(plan.message.length > 20);
  }
});

const ctx = (installedApps: AppInfo[], expectedMediaDnaHash: string | null) => ({
  dataDir: os.tmpdir(),
  network: null,
  agentPubKey: encodeHashToBase64(AGENT),
  installedApps,
  participantAppId: 'holohomes-maya',
  expectedMediaDnaHash,
});

test('media role on the community seed is available; another media DNA is incompatible and never ready', async () => {
  const registry = new OptionalServiceRegistry([new ConductorOptionalCellAdapter()]);
  const ok = (await registry.discoverAll(ctx([app('holohomes-maya', ['rentals', 'media'])], SEEDED_MEDIA))).find(s => s.capability === 'media')!;
  assert.equal(ok.state, 'available');
  assert.equal(ok.transport.kind === 'holochain_cell' && ok.transport.dnaHash, SEEDED_MEDIA);

  const other = (await registry.discoverAll(ctx([app('holohomes-maya', ['rentals', 'media'], new Uint8Array([6, 6, 6]))], SEEDED_MEDIA))).find(s => s.capability === 'media')!;
  assert.equal(other.state, 'incompatible');
  assert.equal(other.healthy, false);
});

test('a returning participant installed without media reports role absent (not installed) and keeps settlement ready', async () => {
  const registry = new OptionalServiceRegistry([new ConductorOptionalCellAdapter()]);
  const statuses = await registry.discoverAll(ctx([app('holohomes-maya', ['rentals'])], SEEDED_MEDIA));
  const rec = statuses.find(s => s.capability === 'media')!;
  assert.equal(rec.metadata?.mediaCondition, 'role_absent');
  assert.equal(rec.state, 'unavailable');
  const snap = buildLauncherArchitectureSnapshot({
    state: 'Connected',
    profile: {
      schema: 1,
      handle: 'maya',
      displayName: 'Maya',
      agentPubKey: encodeHashToBase64(AGENT),
      holohomesAppId: 'holohomes-maya',
      unytAppId: 'unyt-maya',
      networkName: 'HoloHomes Test',
      networkSeed: 'seed',
      createdAt: 0,
      updatedAt: 0,
    },
    pendingIdentity: null,
    network: descriptor(media()),
    canonicalDnaHash: 'uhC0kc',
    expectedDnaVersion: 'x',
    expectedDnaExperimental: true,
    holohomesAppReady: true,
    creditStatus: 'active',
    appliedCreditLimits: { '0': '1000' },
    services: statuses,
    mediaService: registry.getMediaStatus(),
    errorMessage: null,
    incompatibilityReason: null,
  });
  assert.equal(snap.media.installed, false);
  assert.equal(snap.media.ready, false);
  assert.equal(snap.readiness.settlementReady, true);
  assert.equal(snap.readiness.coreAppReady, true);
});

test('no media offer and no media role: media is simply not configured', async () => {
  const registry = new OptionalServiceRegistry([new ConductorOptionalCellAdapter()]);
  const statuses = await registry.discoverAll(ctx([app('holohomes-maya', ['rentals'])], null));
  assert.equal(statuses.filter(s => s.capability === 'media').length, 0);
  assert.equal(registry.getMediaStatus().state, 'not_configured');
});

test('annotate refines a status (synchronising) without dropping metadata', async () => {
  const registry = new OptionalServiceRegistry([new ConductorOptionalCellAdapter()]);
  await registry.discoverAll(ctx([app('holohomes-maya', ['rentals', 'media'])], SEEDED_MEDIA));
  registry.annotate('holohomes-media-role', { state: 'connecting', metadata: { mediaCondition: 'synchronising' } });
  const rec = registry.getMediaStatus();
  assert.equal(rec.state, 'connecting');
  assert.equal(rec.metadata?.mediaCondition, 'synchronising');
  assert.equal(rec.metadata?.writeLaneIsolated, true);
});
