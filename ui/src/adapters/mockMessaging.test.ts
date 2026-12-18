import test from 'node:test';
import assert from 'node:assert/strict';
import { MockMessaging, type MockParties } from './mockMessaging';
import type { ConversationContext } from './privateMessaging';

const HOST = 'uhCAkHost';
const GUEST = 'uhCAkGuest';
const STRANGER = 'uhCAkStranger';
const LISTING = 'uhCkkListing';

function setup() {
  let me = GUEST;
  let clock = 1_000;
  const parties = (c: ConversationContext): MockParties | null =>
    c.type === 'Enquiry'
      ? { host: HOST, guest: c.guest, listing_hash: c.listing_hash, check_out: null }
      : c.request_hash === 'uhCkkReq'
        ? { host: HOST, guest: GUEST, listing_hash: LISTING, check_out: null }
        : null;
  const m = new MockMessaging(() => me, parties, () => (clock += 10));
  return { m, as: (agent: string) => (me = agent) };
}

test('enquiries: guest first, host replies, strangers are refused, retries are idempotent', () => {
  const { m, as } = setup();
  as(HOST);
  assert.throws(
    () => m.send({ type: 'Enquiry', listing_hash: LISTING, guest: GUEST }, 'hi', '01'),
    /once this guest has written/,
  );
  as(GUEST);
  const first = m.send({ type: 'Enquiry', listing_hash: LISTING }, 'Is parking available?', 'aa');
  const again = m.send({ type: 'Enquiry', listing_hash: LISTING }, 'Is parking available?', 'aa');
  assert.equal(again.message_hash, first.message_hash, 'same logical id → same message');
  as(HOST);
  assert.equal(m.page({ type: 'Enquiry', listing_hash: LISTING, guest: GUEST }).unread_count, 1);
  m.send({ type: 'Enquiry', listing_hash: LISTING, guest: GUEST }, 'Yes', 'bb');
  as(STRANGER);
  assert.throws(() => m.page({ type: 'Enquiry', listing_hash: LISTING, guest: GUEST }), /Only the listing's host/);
  assert.deepEqual(m.conversations(false), []);
});

test('delivery and read evidence come only from the recipient', () => {
  const { m, as } = setup();
  const target = { type: 'Booking' as const, request_hash: 'uhCkkReq' };
  as(GUEST);
  const sent = m.send(target, 'Arriving at 3', 'cc');
  assert.deepEqual(sent.delivery, { status: 'Sent' });
  as(HOST);
  const synced = m.sync();
  assert.equal(synced.new_messages.length, 1);
  assert.equal(m.sync().new_messages.length, 0, 'reported once');
  m.markRead(target, [sent.message_hash], true);
  as(GUEST);
  assert.equal(m.page(target).messages[0].delivery?.status, 'Read');
});

test('a host cannot enquire about their own listing', () => {
  const { m, as } = setup();
  as(HOST);
  assert.throws(() => m.send({ type: 'Enquiry', listing_hash: LISTING }, 'hi', 'dd'), /own listing/);
});

test('booking conversation links back to the enquiry; paging is ordered and bounded', () => {
  const { m, as } = setup();
  as(GUEST);
  m.send({ type: 'Enquiry', listing_hash: LISTING }, 'Question', 'e0');
  const target = { type: 'Booking' as const, request_hash: 'uhCkkReq' };
  for (let i = 0; i < 5; i++) m.send(target, `n${i}`, `f${i}`);
  const p = m.page(target, { limit: 2 });
  assert.deepEqual(p.messages.map((x) => x.content.state === 'Readable' && x.content.body), ['n3', 'n4']);
  assert.equal(p.has_more_before, true);
  assert.deepEqual(p.related_enquiry, { type: 'Enquiry', listing_hash: LISTING, guest: GUEST });
  const earlier = m.page(target, { before: p.messages[0].cursor, limit: 2 });
  assert.deepEqual(earlier.messages.map((x) => x.content.state === 'Readable' && x.content.body), ['n1', 'n2']);
});
