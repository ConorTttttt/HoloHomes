import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeHashToBase64 } from '@holochain/client';
import { mediaRoleCondition } from './mediaRole';

const dna = new Uint8Array([132, 45, 36, 1, 2, 3]);
const cell = (d: Uint8Array) => ({ media: [{ type: 'provisioned', value: { cell_id: [d, new Uint8Array([7])] as [Uint8Array, Uint8Array] } }] });

test('media role: present when it is the expected DNA, or when no expectation is given', () => {
  assert.deepEqual(mediaRoleCondition(cell(dna), encodeHashToBase64(dna)).condition, 'present');
  assert.deepEqual(mediaRoleCondition(cell(dna), null).condition, 'present');
});

test('media role: another media DNA is incompatible (never used); a rentals-only app is absent', () => {
  assert.equal(mediaRoleCondition(cell(new Uint8Array([132, 45, 36, 9])), encodeHashToBase64(dna)).condition, 'incompatible');
  assert.equal(mediaRoleCondition({ rentals: [] } as never, encodeHashToBase64(dna)).condition, 'absent');
  assert.equal(mediaRoleCondition(undefined, null).condition, 'absent');
});
