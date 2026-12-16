import test from 'node:test';
import assert from 'node:assert/strict';
import { Api } from './api';

// Holochain 0.7.1's refusal of a commit whose validation needs a record this conductor has not
// validated yet (seen when a host accepted a request seconds after it arrived).
const DEP_MISSING =
  'Source chain error: The commit could not be completed but may be retried: DepMissingFromDht([AnyDhtHash(uhCkkKIWd7PqfZ-dvReGTfFIfSJjxRyp4E26r2xJZUy7q9MIFCDFx)])';

/** An `Api` over a stand-in websocket that answers with `answers`, in order. */
function apiWith(answers: (() => unknown)[]) {
  const calls: string[] = [];
  const client = {
    myPubKey: new Uint8Array(39),
    callZome: async (req: { fn_name: string }) => {
      calls.push(req.fn_name);
      return answers.shift()!();
    },
  };
  const api = new (Api as unknown as new (c: unknown) => Api)(client);
  return { api, calls };
}

test('a write refused only because a record is still propagating is retried until it commits', async () => {
  const { api, calls } = apiWith([
    () => {
      throw new Error(DEP_MISSING);
    },
    () => ({ signed_action: {}, entry: {} }),
  ]);
  const record = await api.respondToBooking({ request_hash: new Uint8Array(39), decision: 'Accepted', note: '' });
  assert.ok(record);
  assert.deepEqual(calls, ['respond_to_booking', 'respond_to_booking']);
});

test('any other refusal is returned at once, without a retry', async () => {
  const { api, calls } = apiWith([
    () => {
      throw new Error('Guest precondition failed: these dates overlap an accepted booking');
    },
  ]);
  await assert.rejects(api.respondToBooking({ request_hash: new Uint8Array(39), decision: 'Accepted', note: '' }), /overlap/);
  assert.deepEqual(calls, ['respond_to_booking']);
});
