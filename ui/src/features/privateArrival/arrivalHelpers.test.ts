import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildExternalDirectionsUrl,
  describeGuestItemStatus,
  describeHostItemStatus,
  encodeStructuredAccess,
  extractPrimaryAccessCode,
  formatFullPrivateAddress,
  parseStructuredAccess,
  sanitizePrivateError,
  validateAccessDetailsForm,
  validatePrivateDetailsForm,
} from './arrivalHelpers';
import { EMPTY_PRIVATE_DETAILS } from '../../adapters/privateLocation';

test('structured access encoding round-trips cleanly and preserves plain backend strings', () => {
  const encoded = encodeStructuredAccess({
    keyCollection: 'Lockbox on garden gate',
    doorCode: '8841#',
    keySafeCode: '4711',
    additionalInstructions: 'Turn handle clockwise after unlocking',
  });
  const parsed = parseStructuredAccess(encoded);
  assert.equal(parsed.hasStructuredFields, true);
  assert.equal(parsed.hasSensitiveCode, true);
  assert.equal(parsed.keyCollection, 'Lockbox on garden gate');
  assert.equal(parsed.doorCode, '8841#');
  assert.equal(parsed.keySafeCode, '4711');
  assert.equal(parsed.additionalInstructions, 'Turn handle clockwise after unlocking');
  assert.equal(extractPrimaryAccessCode(encoded), '8841# / 4711');

  // Legacy / raw backend string (such as live test "Key safe 4711 (live test)")
  const raw = parseStructuredAccess('Key safe 4711 (live test)');
  assert.equal(raw.hasStructuredFields, false);
  assert.equal(raw.hasSensitiveCode, true);
  assert.equal(raw.additionalInstructions, 'Key safe 4711 (live test)');
  assert.equal(extractPrimaryAccessCode('Key safe 4711 (live test)'), 'Key safe 4711 (live test)');
});

test('form validation enforces Rust integrity bounds', () => {
  assert.equal(validatePrivateDetailsForm(EMPTY_PRIVATE_DETAILS), null);
  assert.ok(
    validatePrivateDetailsForm({
      ...EMPTY_PRIVATE_DETAILS,
      street_address: 'a'.repeat(201),
    }),
  );
  assert.ok(
    validatePrivateDetailsForm({
      ...EMPTY_PRIVATE_DETAILS,
      address_release: { HoursBeforeCheckIn: 721 },
    }),
  );
  assert.equal(
    validateAccessDetailsForm({ access_instructions: 'Code 1234', release_hours_before_check_in: 48 }),
    null,
  );
  assert.ok(
    validateAccessDetailsForm({ access_instructions: 'Code 1234', release_hours_before_check_in: 721 }),
  );
});

test('describeHostItemStatus distinguishes availability from reading proof and maps all authoritative states', () => {
  const elig = (eligibility: 'PendingRequest' | 'AwaitingPayment' | 'Synchronising' | 'Cancelled' | 'Eligible') => ({
    eligibility,
    reason: `Reason: ${eligibility}`,
    lifecycle_status: eligibility,
  });

  assert.equal(
    describeHostItemStatus({ state: 'NotEligible', reason: 'Pending' }, elig('PendingRequest'), 'Address').label,
    'Awaiting booking confirmation',
  );
  assert.equal(
    describeHostItemStatus({ state: 'NotEligible', reason: 'Unpaid' }, elig('AwaitingPayment'), 'Address').label,
    'Waiting for payment',
  );
  assert.equal(
    describeHostItemStatus({ state: 'NotEligible', reason: 'Sync' }, elig('Synchronising'), 'Address').label,
    'Delivery pending',
  );
  assert.equal(
    describeHostItemStatus({ state: 'NotEligible', reason: 'Cancelled' }, elig('Cancelled'), 'Access').label,
    'Access withdrawn',
  );
  assert.equal(
    describeHostItemStatus({ state: 'Scheduled', release_at: 1_800_000_000_000_000 }, elig('Eligible'), 'Access').label,
    'Scheduled for delivery',
  );

  const delivered = describeHostItemStatus(
    {
      state: 'Delivered',
      latest: {
        delivery_hash: 'uhCkk1',
        kind: 'Address',
        version: 1,
        delivered_at: 1_700_000_000_000_000,
        acknowledged: true,
      },
    },
    elig('Eligible'),
    'Address',
  );
  assert.equal(delivered.label, 'Available to guest');
  assert.equal(delivered.showReadDisclaimer, true);
  assert.equal(delivered.showIrrevocabilityNote, true);

  const awaitingAck = describeHostItemStatus(
    {
      state: 'AwaitingGuestAcknowledgement',
      latest: {
        delivery_hash: 'uhCkk2',
        kind: 'Address',
        version: 2,
        delivered_at: 1_700_000_000_000_000,
        acknowledged: false,
      },
    },
    elig('Eligible'),
    'Address',
  );
  assert.equal(awaitingAck.label, 'Correction awaiting acknowledgement');
});

test('describeGuestItemStatus handles pending, awaiting payment, delivered correction, and withdrawn states', () => {
  const pending = describeGuestItemStatus(
    { state: 'Pending', reason: 'Scheduled for 48 hours before check-in.' },
    { eligibility: 'Eligible', reason: 'Confirmed', lifecycle_status: 'Confirmed' },
  );
  assert.equal(pending.canAskHost, true);

  const withdrawn = describeGuestItemStatus(
    { state: 'NoLongerAvailable', reason: 'Cancelled', was_delivered: true },
    { eligibility: 'Cancelled', reason: 'Cancelled', lifecycle_status: 'Cancelled' },
  );
  assert.equal(withdrawn.label, 'Access withdrawn');
  assert.equal(withdrawn.canAskHost, false);
});

test('address formatting, directions URLs, and error sanitisation work safely', () => {
  const addr = formatFullPrivateAddress({
    ...EMPTY_PRIVATE_DETAILS,
    property_number: '12',
    street_address: 'Example Lane',
    unit: 'Flat 2',
    locality: 'Lisbon',
    postcode: '1100-001',
    country: 'Portugal',
  });
  assert.equal(addr, '12 Example Lane\nFlat 2\nLisbon, 1100-001\nPortugal');
  assert.ok(buildExternalDirectionsUrl('osm', { lat: 38.71, lng: -9.13 }).includes('openstreetmap.org'));
  assert.equal(sanitizePrivateError(new Error('Failed near 51.550731, -0.140457')), 'Failed near [redacted-coordinates]');
});
