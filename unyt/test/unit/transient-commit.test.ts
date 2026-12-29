/**
 * Transient commit failures (found by live suite 14, INT 2): a commit whose validation needs a
 * record the conductor cannot fetch as valid yet is retried, briefly; every other failure is
 * reported at once. No network: the commits are stand-ins.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppClient } from '@holochain/client';
import {
  holoHomesRetryPolicy,
  HoloHomesClient,
  isHeadMovedError,
  isMissingDependencyError,
  isRetryableUnytWrite,
  isTransientCommitError,
  PaymentNotRecordedError,
  retryTransientCommit,
} from '../../lib/escrow.ts';

// The message Holochain 0.7.1 returned in suite 14 when the guest recorded its payment seconds
// after the host's conductor came back online.
const DEP_MISSING =
  'Source chain error: The commit could not be completed but may be retried: DepMissingFromDht([AnyDhtHash(uhCkkKIWd7PqfZ-dvReGTfFIfSJjxRyp4E26r2xJZUy7q9MIFCDFx)])';

/** A fake clock whose sleeps advance it, so the tests run instantly. */
function clock() {
  let t = 0;
  const slept: number[] = [];
  return {
    slept,
    now: () => t,
    sleep: async (ms: number) => {
      slept.push(ms);
      t += ms;
    },
  };
}

test('recognises a missing-dependency commit as transient, and nothing else', () => {
  assert.equal(isTransientCommitError(new Error(DEP_MISSING)), true);
  assert.equal(isTransientCommitError(DEP_MISSING), true);
  for (const other of [
    'Source chain error: InvalidCommit: Only the guest can authorise the payment',
    'The payment deadline has passed; this reservation expired',
    'could not connect to Holochain Conductor API',
    'Source chain error: HeadMoved',
  ]) {
    assert.equal(isTransientCommitError(new Error(other)), false, other);
  }
});

test('retries a transient failure until the commit succeeds, backing off', async () => {
  const c = clock();
  let calls = 0;
  const r = await retryTransientCommit(
    async () => {
      if (++calls < 4) throw new Error(DEP_MISSING);
      return 'recorded';
    },
    { sleep: c.sleep, now: c.now },
  );
  assert.deepEqual(r, { value: 'recorded', attempts: 4 });
  assert.deepEqual(c.slept, [500, 1000, 2000]);
});

test('reports any other failure at once, without retrying', async () => {
  const c = clock();
  let calls = 0;
  await assert.rejects(
    retryTransientCommit(
      async () => {
        calls++;
        throw new Error('Source chain error: InvalidCommit: Only the guest can authorise the payment');
      },
      { sleep: c.sleep, now: c.now },
    ),
    /Only the guest/,
  );
  assert.equal(calls, 1);
  assert.deepEqual(c.slept, []);
});

test('gives up after the time limit with the last transient error', async () => {
  const c = clock();
  let calls = 0;
  await assert.rejects(
    retryTransientCommit(
      async () => {
        calls++;
        throw new Error(DEP_MISSING);
      },
      { timeoutMs: 10_000, sleep: c.sleep, now: c.now },
    ),
    /DepMissingFromDht/,
  );
  // 0.5 + 1 + 2 + 4 = 7.5 s of waiting; the next wait (5 s) would pass the 10 s limit.
  assert.deepEqual(c.slept, [500, 1000, 2000, 4000]);
  assert.equal(calls, 5);
  assert.ok(c.now() <= 10_000);
});

test('a payment that could not be recorded says the money is in escrow and must not be paid again', () => {
  const e = new PaymentNotRecordedError('uhCkkAgreement', 'uhCkkSpend', new Error(DEP_MISSING));
  assert.equal(e.name, 'PaymentNotRecordedError');
  assert.equal(e.agreement, 'uhCkkAgreement');
  assert.equal(e.spend, 'uhCkkSpend');
  assert.match(e.message, /in escrow/);
  assert.match(e.message, /Do not pay again/);
  assert.match(e.message, /Resume payment/);
});

test('a host accepting with escrow before the request has validated on its conductor is retried, not failed', async () => {
  // Found by the network-node rehearsal: the host saw the guest's request and accepted at once.
  const calls: string[] = [];
  const answers: (() => unknown)[] = [
    () => {
      throw new Error(DEP_MISSING);
    },
    () => ({ response_hash: new Uint8Array(39), terms_hash: new Uint8Array(39), terms: {} }),
  ];
  const client = {
    myPubKey: new Uint8Array(39),
    callZome: async (req: { fn_name: string }) => {
      calls.push(req.fn_name);
      return answers.shift()!();
    },
  } as unknown as AppClient;
  const accepted = await new HoloHomesClient(client).acceptWithEscrow({ request_hash: new Uint8Array(39), escrow_service_hash: new Uint8Array(39) });
  assert.ok(accepted.terms_hash);
  assert.deepEqual(calls, ['accept_booking_with_escrow', 'accept_booking_with_escrow']);

  // Any other refusal (dates taken, not the host, ...) is reported at once.
  const refused: string[] = [];
  const strict = {
    myPubKey: new Uint8Array(39),
    callZome: async (req: { fn_name: string }) => {
      refused.push(req.fn_name);
      throw new Error('Guest precondition failed: these dates overlap an accepted booking');
    },
  } as unknown as AppClient;
  await assert.rejects(new HoloHomesClient(strict).acceptWithEscrow({ request_hash: new Uint8Array(39), escrow_service_hash: new Uint8Array(39) }), /overlap/);
  assert.equal(refused.length, 1);
});

const HEAD_MOVED =
  'Source chain error: Attempted to commit a bundle to the source chain, but the source chain head has moved since the bundle began. Bundle head: Some(ActionHash(uhCkk…))';

test('a moved chain head is retried only where the caller opts in', async () => {
  assert.equal(isHeadMovedError(new Error(HEAD_MOVED)), true);
  assert.equal(isTransientCommitError(new Error(HEAD_MOVED)), false, 'the default predicate is unchanged');
  assert.equal(isRetryableUnytWrite(new Error(HEAD_MOVED)), true);
  assert.equal(isRetryableUnytWrite(new Error(DEP_MISSING)), true);
  assert.equal(isRetryableUnytWrite(new Error('Source chain error: InvalidCommit: Only the guest can authorise the payment')), false);

  const c = clock();
  let calls = 0;
  const r = await retryTransientCommit(
    async () => {
      calls++;
      if (calls < 3) throw new Error(HEAD_MOVED);
      return 'parked';
    },
    { sleep: c.sleep, now: c.now, isTransient: isRetryableUnytWrite },
  );
  assert.deepEqual(r, { value: 'parked', attempts: 3 });

  let plain = 0;
  await assert.rejects(
    retryTransientCommit(async () => {
      plain++;
      throw new Error(HEAD_MOVED);
    }, { sleep: c.sleep, now: c.now }),
    /head has moved/,
  );
  assert.equal(plain, 1, 'without the opt-in a moved head is thrown at once');
});

// What the coordinator returns (as a guest error, before writing anything) when the record a
// write builds on has not reached this conductor yet: suite 16 MSG 8, suite 13 NET 6.
const NOT_ARRIVED = [
  'Wasm runtime error while working with Ribosome: RuntimeError: WasmError { file: "", line: 0, error: Guest("Listing not found") }',
  'Guest("Record uhCkkX not found (it may not have reached this node yet)")',
  'Guest("Booking request not found (it may not have reached this node yet)")',
  "Guest(\"The host's acceptance is not visible yet; try again shortly\")",
  'Guest("This booking\'s payment details are still synchronising; try again shortly")',
];

test('a dependency still propagating is retried for a write the person made, never for a read or a timeout', async () => {
  for (const m of NOT_ARRIVED) assert.equal(isMissingDependencyError(new Error(m)), true, m);
  for (const m of [
    'Listing not found: request timed out',
    'internal_error: get_links response channel dropped: likely response timeout',
    'Guest("Only the guest can authorise the payment")',
    'Guest("These dates are not available")',
  ]) {
    assert.equal(isMissingDependencyError(new Error(m)), false, m);
  }
  const write = holoHomesRetryPolicy('request_booking');
  assert.equal(write.timeoutMs, 30_000);
  assert.equal(write.isTransient(new Error(NOT_ARRIVED[0])), true);
  assert.equal(write.isTransient(new Error(DEP_MISSING)), true);
  assert.equal(holoHomesRetryPolicy('get_listing').isTransient(new Error(NOT_ARRIVED[0])), false, 'a poll does not wait on a missing record');
  const bg = holoHomesRetryPolicy('sync_private_messages');
  assert.equal(bg.timeoutMs, 5_000);
  assert.equal(bg.isTransient(new Error(NOT_ARRIVED[1])), false);
});

test('a write refused until the listing arrives succeeds once, and a listing that never arrives gives the original error', async () => {
  const c = clock();
  let calls = 0;
  const { value, attempts } = await retryTransientCommit(
    async () => {
      if (++calls < 4) throw new Error(NOT_ARRIVED[0]);
      return 'request-hash';
    },
    { ...holoHomesRetryPolicy('request_booking'), now: c.now, sleep: c.sleep },
  );
  assert.deepEqual([value, attempts, calls], ['request-hash', 4, 4]);

  const c2 = clock();
  await assert.rejects(
    retryTransientCommit(async () => {
      throw new Error(NOT_ARRIVED[0]);
    }, { ...holoHomesRetryPolicy('request_booking'), now: c2.now, sleep: c2.sleep }),
    /Listing not found/,
  );
  assert.ok(c2.now() <= 30_000, `bounded: ${c2.now()} ms`);
});
