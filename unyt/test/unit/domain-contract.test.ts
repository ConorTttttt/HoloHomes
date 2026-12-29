/**
 * Contract tests: the TypeScript mirrors of the coordinator's domain enums, and the escrow
 * outcomes, must match their authoritative definitions. They read the Rust and Rhai sources, so
 * renaming or adding a status on one side without the other fails here, not in a live session.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BOOKING_STATUSES, ESCROW_OUTCOMES, PAYMENT_STATUSES } from '../../lib/escrow.ts';

const repo = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8');
const PAYMENT_RS = repo('dnas/rentals/zomes/coordinator/rentals/src/payment.rs');
const RHAI = repo('unyt/templates/holohomes_booking_escrow/execution_code.rhai');
const RHAI_V2 = repo('unyt/templates/holohomes_booking_escrow_v2/execution_code.rhai');
const INTEGRITY_PAYMENT_RS = repo('dnas/rentals/zomes/integrity/rentals/src/payment.rs');

/** The variant names of `pub enum <name> { ... }` in Rust source (unit variants, doc comments skipped). */
function rustEnumVariants(source: string, name: string): string[] {
  const start = source.indexOf(`pub enum ${name} {`);
  assert.ok(start >= 0, `pub enum ${name} not found`);
  const body = source.slice(source.indexOf('{', start) + 1, source.indexOf('\n}', start));
  return body
    .split('\n')
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('//') && !l.startsWith('#'))
    .map(l => l.replace(/[,{(].*$/, '').trim())
    .filter(Boolean);
}

test('PaymentStatus and BookingStatus mirror the coordinator enums exactly', () => {
  assert.deepEqual([...PAYMENT_STATUSES], rustEnumVariants(PAYMENT_RS, 'PaymentStatus'));
  assert.deepEqual([...BOOKING_STATUSES], rustEnumVariants(PAYMENT_RS, 'BookingStatus'));
});

const scriptOutcomes = (script: string) => {
  const fromScript = new Set<string>();
  for (const m of script.matchAll(/outcome = (?:if [^{]+\{ "([a-z_]+)" \} else \{ "([a-z_]+)" \}|"([a-z_]+)")/g)) {
    for (const o of m.slice(1)) if (o) fromScript.add(o);
  }
  return fromScript;
};

test('EscrowOutcome lists exactly the outcomes the escrow scripts (v1 and v2) can report', () => {
  const v1 = scriptOutcomes(RHAI);
  const v2 = scriptOutcomes(RHAI_V2);
  assert.deepEqual([...new Set([...v1, ...v2])].sort(), [...ESCROW_OUTCOMES].sort());
  // The v1 script's outcomes are exactly Alpha 1.3's; v2 adds the deposit-inspection ones.
  assert.deepEqual([...v1].sort(), [...ESCROW_OUTCOMES].slice(0, 11).sort());
});

test('integrity validation accepts exactly the outcomes the escrow script reports', () => {
  // EscrowExecuted events with any other outcome are rejected by validation, so the lists must match.
  const m = /pub const ESCROW_OUTCOMES: \[&str; \d+\] = \[([^\]]*)\]/.exec(INTEGRITY_PAYMENT_RS);
  assert.ok(m, 'ESCROW_OUTCOMES not found in the integrity zome');
  const integrity = [...m[1].matchAll(/"([a-z_]+)"/g)].map(x => x[1]);
  assert.deepEqual([...integrity].sort(), [...ESCROW_OUTCOMES].sort());
});

test('the coordinator handles every outcome the escrow script reports', () => {
  // derive_state folds EscrowExecuted events by outcome string; an outcome it never names would
  // fall through to its default arm and be shown as an unknown state.
  for (const outcome of ESCROW_OUTCOMES) {
    assert.ok(PAYMENT_RS.includes(`"${outcome}"`), `payment.rs does not handle outcome "${outcome}"`);
  }
});
