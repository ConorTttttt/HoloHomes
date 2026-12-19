import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { identityFile, isExperimental, readIdentity } from '../../scripts/dna-identity.mjs';
import {
  encodeInviteUri,
  parseInviteInput,
  validateNetworkDescriptor,
  validateParticipantHandle,
  type NetworkDescriptorV2,
} from '../lib/invite.ts';
import {
  checkDirectoryBinding,
  inspectDataDir,
  persistJoinedParticipant,
  savePendingIdentity,
} from '../lib/participant-store.ts';

const ACTIVE_ID_FILE = identityFile();
const ACTIVE_ID = readIdentity(ACTIVE_ID_FILE);
const EXPECTED_DNA = String(ACTIVE_ID.dnaHash);
const EXPECTED_VERSION = String(ACTIVE_ID.dnaVersion ?? 'unknown');
const EXPECTED_EXPERIMENTAL = isExperimental(ACTIVE_ID_FILE);
const HAPP_SHA = '66ca3d8cf44d57f4d4ae543aa3149b9350bfa3c089db400db1c325ea5e77c184';

function makeValidDescriptor(overrides?: Partial<NetworkDescriptorV2>): NetworkDescriptorV2 {
  return {
    schema: 2,
    name: 'HoloHomes Test',
    warning: 'Test network. HHT credits have no monetary value.',
    bootstrapUrl: 'http://127.0.0.1:47300',
    networkSeed: 'holohomes-test-seed-1',
    holohomesDnaHash: 'uhC0kSeededHoloHomesDna001',
    holohomes: {
      happSha256: HAPP_SHA,
      dnaIdentity: EXPECTED_DNA,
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
    escrowServices: {
      GBP: 'uhCkkSvcGbp',
      EUR: 'uhCkkSvcEur',
      USD: 'uhCkkSvcUsd',
    },
    executor: 'uhCAkExecutorKey',
    creditLimit: '1000',
    currencies: [
      { symbol: 'HHT-GBP', fiat: 'GBP', index: '0', testOnly: true },
      { symbol: 'HHT-EUR', fiat: 'EUR', index: '1', testOnly: true },
      { symbol: 'HHT-USD', fiat: 'USD', index: '2', testOnly: true },
    ],
    ...overrides,
  };
}

test('parses schema-2 network.json and holohomes-invite:v1 QR URI round-trip', () => {
  const desc = makeValidDescriptor();
  const fromJson = parseInviteInput(JSON.stringify(desc));
  assert.equal(fromJson.ok, true);
  if (fromJson.ok) {
    assert.equal(fromJson.source, 'json');
    assert.equal(fromJson.descriptor.networkSeed, desc.networkSeed);
  }

  const uri = encodeInviteUri(desc);
  assert.ok(uri.startsWith('holohomes-invite:v1:'));
  const fromUri = parseInviteInput(uri);
  assert.equal(fromUri.ok, true);
  if (fromUri.ok) {
    assert.equal(fromUri.source, 'uri');
    assert.deepEqual(fromUri.descriptor, desc);
  }
});

test('validateNetworkDescriptor accepts canonical schema-2 invite and rejects incompatible variants', () => {
  const opts = {
    expectedCanonicalDna: EXPECTED_DNA,
    localHappSha256: HAPP_SHA,
    expectedDnaVersion: EXPECTED_VERSION,
    expectedExperimental: EXPECTED_EXPERIMENTAL,
  };

  const valid = validateNetworkDescriptor(makeValidDescriptor(), opts);
  assert.equal(valid.valid, true);
  assert.equal(valid.canonicalVerified, true);
  assert.equal(valid.happMatchesLocal, true);

  const preCanonical = validateNetworkDescriptor(makeValidDescriptor({ schema: 1, holohomes: undefined }), opts);
  assert.equal(preCanonical.valid, false);
  assert.equal(preCanonical.code, 'PRE_CANONICAL');

  const wrongDna = validateNetworkDescriptor(
    makeValidDescriptor({
      holohomes: {
        happSha256: HAPP_SHA,
        dnaIdentity: 'uhC0kWrongDnaIdentity',
        version: '0.1.0',
        buildConfig: null,
        verified: false,
      },
    }),
    opts,
  );
  assert.equal(wrongDna.valid, false);
  assert.equal(wrongDna.code, 'DNA_MISMATCH');

  const wrongHapp = validateNetworkDescriptor(
    makeValidDescriptor({
      holohomes: {
        happSha256: 'deadbeef',
        dnaIdentity: EXPECTED_DNA,
        version: '0.1.0',
        buildConfig: null,
        verified: true,
      },
    }),
    opts,
  );
  assert.equal(wrongHapp.valid, false);
  assert.equal(wrongHapp.code, 'HAPP_MISMATCH');
});

test('validateParticipantHandle enforces safe handles and blocks reserved network roles', () => {
  assert.deepEqual(validateParticipantHandle('Maya-Traveller'), { ok: true, handle: 'maya-traveller' });
  assert.equal(validateParticipantHandle('a').ok, false);
  assert.equal(validateParticipantHandle('holohomes-ops').ok, false);
  assert.equal(validateParticipantHandle('admin').ok, false);
  assert.equal(validateParticipantHandle('unyt-admin').ok, false);
  assert.equal(validateParticipantHandle('bad_handle!').ok, false);
});

test('participant-store binds data directory to network, stays compatible with net:join, and writes zero secrets', () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'hh-standalone-store-'));
  try {
    const desc = makeValidDescriptor();
    savePendingIdentity(tmpDir, 'maya', 'Maya');
    let inspected = inspectDataDir(tmpDir);
    assert.equal(inspected.pendingIdentity?.handle, 'maya');
    assert.equal(inspected.profile, null);

    persistJoinedParticipant(tmpDir, {
      handle: 'maya',
      displayName: 'Maya',
      agentPubKey: 'uhCAkMayaAgentKey',
      holohomesAppId: 'holohomes-maya',
      unytAppId: 'unyt-maya',
      descriptor: desc,
    });

    inspected = inspectDataDir(tmpDir);
    assert.equal(inspected.pendingIdentity, null);
    assert.equal(inspected.marker?.name, 'maya');
    assert.equal(inspected.marker?.networkSeed, desc.networkSeed);
    assert.equal(inspected.profile?.agentPubKey, 'uhCAkMayaAgentKey');

    const profileRaw = readFileSync(path.join(tmpDir, 'participant-profile.json'), 'utf8');
    assert.equal(profileRaw.includes('privateKey'), false);
    assert.equal(profileRaw.includes('capSecret'), false);
    assert.equal(profileRaw.includes('signingKey'), false);
    assert.equal(profileRaw.includes('token'), false);

    // Same network + handle passes
    assert.equal(checkDirectoryBinding(tmpDir, desc, 'maya').ok, true);

    // Different network seed is refused without opening conductor
    const otherNet = makeValidDescriptor({ networkSeed: 'other-seed-2' });
    assert.equal(checkDirectoryBinding(tmpDir, otherNet, 'maya').ok, false);

    // Different handle in same dir is refused
    assert.equal(checkDirectoryBinding(tmpDir, desc, 'alex').ok, false);

    // Pre-canonical conductor dir (no holohomes-node.json) is refused
    const legacyDir = mkdtempSync(path.join(os.tmpdir(), 'hh-legacy-dir-'));
    try {
      mkdirSync(path.join(legacyDir, 'conductor'), { recursive: true });
      writeFileSync(path.join(legacyDir, 'conductor', 'conductor-config.yaml'), '');
      assert.equal(checkDirectoryBinding(legacyDir, desc, 'maya').ok, false);
    } finally {
      rmSync(legacyDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
