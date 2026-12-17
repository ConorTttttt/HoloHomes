import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CANONICAL_HOLOHOMES_DNA_HASH,
  encodeInvitationUri,
  parseInvitationText,
  validateInvitationClient,
  validateParticipantHandleClient,
} from './inviteParser';
import type { NetworkInvitation } from './walletConnectionTypes';

function sampleInvite(overrides?: Partial<NetworkInvitation>): NetworkInvitation {
  return {
    schema: 2,
    name: 'HoloHomes Test',
    warning: 'Test network. HHT credits have no monetary value.',
    bootstrapUrl: 'http://127.0.0.1:47300',
    networkSeed: 'holohomes-test-1',
    holohomesDnaHash: 'uhC0kSeededHH',
    holohomes: {
      happSha256: '66ca3d8c',
      dnaIdentity: CANONICAL_HOLOHOMES_DNA_HASH,
      version: '0.1.0-alpha.1',
      buildConfig: 'hh-canonical-1-b0b52d7c6854',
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
  };
}

test('parseInvitationText and encodeInvitationUri handle JSON and QR URI round-trip', () => {
  const invite = sampleInvite();
  const uri = encodeInvitationUri(invite);
  assert.ok(uri.startsWith('holohomes-invite:v1:'));

  const parsedUri = parseInvitationText(uri);
  assert.equal(parsedUri.ok, true);
  if (parsedUri.ok) {
    assert.equal(parsedUri.source, 'uri');
    assert.deepEqual(parsedUri.descriptor, invite);
  }

  const parsedJson = parseInvitationText(JSON.stringify(invite));
  assert.equal(parsedJson.ok, true);
  if (parsedJson.ok) {
    assert.equal(parsedJson.source, 'json');
    assert.equal(parsedJson.descriptor.name, 'HoloHomes Test');
  }
});

test('validateInvitationClient accepts canonical v2 invite and rejects pre-canonical or mismatched DNA', () => {
  const valid = validateInvitationClient(sampleInvite());
  assert.equal(valid.valid, true);
  assert.equal(valid.canonicalVerified, true);

  const preCanonical = validateInvitationClient(sampleInvite({ schema: 1, holohomes: undefined }));
  assert.equal(preCanonical.valid, false);
  assert.equal(preCanonical.code, 'PRE_CANONICAL');

  const wrongDna = validateInvitationClient(
    sampleInvite({
      holohomes: {
        happSha256: '66ca3d8c',
        dnaIdentity: 'uhC0kWrongDna',
        version: '0.1.0',
        buildConfig: null,
        verified: false,
      },
    }),
  );
  assert.equal(wrongDna.valid, false);
  assert.equal(wrongDna.code, 'DNA_MISMATCH');
});

test('validateParticipantHandleClient rejects reserved roles and invalid syntax', () => {
  assert.deepEqual(validateParticipantHandleClient('Alex-Host'), { ok: true, handle: 'alex-host' });
  assert.equal(validateParticipantHandleClient('holohomes-ops').ok, false);
  assert.equal(validateParticipantHandleClient('admin').ok, false);
  assert.equal(validateParticipantHandleClient('-bad').ok, false);
});
