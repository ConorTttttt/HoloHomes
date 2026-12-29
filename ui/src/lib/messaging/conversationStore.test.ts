import test from 'node:test';
import assert from 'node:assert/strict';
import type { ConversationPage, ConversationTarget, PrivateMessageView } from '../../adapters/privateMessaging';
import {
  ConversationStore,
  classifySendError,
  clearConversationStore,
  isTransientSendError,
  sendWithRetry,
  storeFor,
} from './conversationStore';

const ME = 'uhCAkMe';
const HOST = 'uhCAkHost';
const T: ConversationTarget = { type: 'Booking', request_hash: 'uhCkkReq1' };

function msg(n: number, opts: Partial<PrivateMessageView> = {}): PrivateMessageView {
  const hash = `uhCkkMsg${n}`;
  return {
    message_hash: hash,
    message_id: `id${n}`,
    conversation_id: 'uhCEkConv',
    sender: HOST,
    recipient: ME,
    sent_at: n * 1000,
    from_me: false,
    content: { state: 'Readable', kind: 'Text', body: `body ${n}`, composed_at: n * 1000 },
    delivery: null,
    read: false,
    cursor: { timestamp: n * 1000, message_hash: hash },
    ...opts,
  };
}

function page(messages: PrivateMessageView[], extra: Partial<ConversationPage> = {}): ConversationPage {
  return {
    conversation_id: 'uhCEkConv',
    context: { type: 'Booking', request_hash: 'uhCkkReq1' },
    listing_hash: 'uhCkkListing',
    host: HOST,
    guest: ME,
    my_role: 'Guest',
    messages,
    has_more_before: false,
    has_more_after: false,
    unread_count: messages.filter((m) => !m.from_me && !m.read).length,
    related_enquiry: null,
    can_send: true,
    cannot_send_reason: null,
    ...extra,
  };
}

test('merging pages never duplicates and keeps conversation order', () => {
  const store = new ConversationStore(ME);
  store.mergePage(T, page([msg(3), msg(1)]));
  store.mergePage(T, page([msg(2), msg(3)]));
  assert.deepEqual(
    store.display(T).map((m) => m.body),
    ['body 1', 'body 2', 'body 3'],
  );
  assert.equal(store.latestCursor(T)?.message_hash, 'uhCkkMsg3');
  assert.equal(store.oldestCursor(T)?.message_hash, 'uhCkkMsg1');
});

test('equal timestamps order by hash, deterministically', () => {
  const store = new ConversationStore(ME);
  const a = msg(5, { message_hash: 'uhCkkB', cursor: { timestamp: 5000, message_hash: 'uhCkkB' }, message_id: 'b' });
  const b = msg(5, { message_hash: 'uhCkkA', cursor: { timestamp: 5000, message_hash: 'uhCkkA' }, message_id: 'a' });
  store.mergePage(T, page([a, b]));
  assert.deepEqual(store.display(T).map((m) => m.messageHash), ['uhCkkA', 'uhCkkB']);
});

test('an outgoing message goes Sending → Sent → Delivered → Read, keyed by its logical id', () => {
  const store = new ConversationStore(ME);
  store.addPending(T, 'abc', 'hello', 10_000);
  assert.equal(store.display(T)[0].status, 'sending');
  const sent = msg(10, { message_id: 'abc', from_me: true, sender: ME, recipient: HOST, delivery: { status: 'Sent' } });
  store.confirmSent(T, sent);
  assert.deepEqual(store.display(T).map((m) => [m.status, m.body]), [['sent', 'body 10']]);
  store.mergePage(T, page([{ ...sent, delivery: { status: 'Delivered', at: 11_000 } }]));
  assert.equal(store.display(T)[0].status, 'delivered');
  store.mergePage(T, page([{ ...sent, delivery: { status: 'Read', at: 12_000 } }]));
  assert.equal(store.display(T)[0].status, 'read');
});

test('a sync that already holds a pending message replaces the local copy (no duplicate)', () => {
  const store = new ConversationStore(ME);
  store.addPending(T, 'abc', 'hello');
  store.mergePage(T, page([msg(10, { message_id: 'abc', from_me: true, sender: ME })]));
  assert.equal(store.display(T).length, 1);
  assert.equal(store.display(T)[0].status, 'sent');
});

test('a failed send is retryable when nothing was refused, and final when the rules refused it', () => {
  const store = new ConversationStore(ME);
  store.addPending(T, 'net', 'one');
  store.markFailed(T, 'net', new Error('Websocket closed: timeout'));
  store.addPending(T, 'rule', 'two');
  store.markFailed(T, 'rule', new Error("Only the listing's host and this conversation's guest can use it"));
  const [net, rule] = store.display(T);
  assert.equal(net.status, 'failed');
  assert.equal(net.retryable, true);
  assert.match(net.detail ?? '', /Nothing was sent in plaintext/);
  assert.equal(rule.retryable, false);
  assert.equal(store.pendingBody(T, 'net'), 'one');
  store.markSending(T, 'net');
  assert.equal(store.display(T)[0].status, 'sending');
});

test('undecryptable and unavailable messages are shown as such, without a body', () => {
  const store = new ConversationStore(ME);
  store.mergePage(
    T,
    page([
      msg(1, { content: { state: 'Undecryptable', reason: 'bad' } }),
      msg(2, { content: { state: 'Unavailable', reason: 'not yet' } }),
    ]),
  );
  assert.deepEqual(
    store.display(T).map((m) => [m.status, m.body]),
    [
      ['undecryptable', null],
      ['unavailable', null],
    ],
  );
  assert.deepEqual(store.unreadIncoming(T), [], 'only readable messages are marked read');
});

test('marking read updates local state and the unread count', () => {
  const store = new ConversationStore(ME);
  store.mergePage(T, page([msg(1), msg(2)]));
  assert.deepEqual(store.unreadIncoming(T), ['uhCkkMsg1', 'uhCkkMsg2']);
  store.markReadLocally(T, ['uhCkkMsg1', 'uhCkkMsg2']);
  assert.deepEqual(store.unreadIncoming(T), []);
  assert.equal(store.meta(T)?.unread_count, 0);
});

test('a different identity gets an empty store and the previous one is cleared', () => {
  clearConversationStore();
  const guest = storeFor('uhCAkGuest');
  guest.mergePage(T, page([msg(1)]));
  assert.equal(storeFor('uhCAkGuest'), guest, 'same identity, same store');
  const host = storeFor('uhCAkOther');
  assert.notEqual(host, guest);
  assert.equal(host.size(), 0);
  assert.equal(guest.size(), 0, "the previous identity's decrypted messages are dropped");
  clearConversationStore();
});

test('nothing is written to browser storage', () => {
  const writes: string[] = [];
  const g = globalThis as { localStorage?: unknown; sessionStorage?: unknown };
  const fake = { setItem: (k: string) => writes.push(k), getItem: () => null, removeItem: () => {} };
  g.localStorage = fake;
  g.sessionStorage = fake;
  try {
    const store = storeFor('uhCAkWriter');
    store.addPending(T, 'x', 'secret text');
    store.mergePage(T, page([msg(1)]));
    store.display(T);
    assert.deepEqual(writes, []);
  } finally {
    delete g.localStorage;
    delete g.sessionStorage;
    clearConversationStore();
  }
});

test('sendWithRetry retries only errors that wrote nothing, and stops after a bound', async () => {
  let calls = 0;
  const result = await sendWithRetry(
    async () => {
      calls++;
      if (calls < 3) throw new Error('source chain head has moved');
      return 'ok';
    },
    { sleep: async () => {} },
  );
  assert.equal(result, 'ok');
  assert.equal(calls, 3);

  calls = 0;
  await assert.rejects(
    sendWithRetry(
      async () => {
        calls++;
        throw new Error('Websocket closed');
      },
      { sleep: async () => {} },
    ),
  );
  assert.equal(calls, 1, 'an uncertain outcome is not retried blindly; the person retries with the same id');

  calls = 0;
  await assert.rejects(
    sendWithRetry(
      async () => {
        calls++;
        throw new Error('HeadMoved');
      },
      { attempts: 4, sleep: async () => {} },
    ),
  );
  assert.equal(calls, 4);
});

test('error classification', () => {
  assert.equal(isTransientSendError(new Error('DepMissingFromDht')), true);
  assert.equal(isTransientSendError(new Error('timeout')), false);
  assert.equal(classifySendError(new Error('Messages are limited to 2000 characters')).retryable, false);
  assert.equal(classifySendError(new Error('You can reply once this guest has written to you about this listing')).retryable, false);
});
