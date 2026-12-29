import test from 'node:test';
import assert from 'node:assert/strict';
import type { ConversationSummary, NewMessageNotice } from '../../adapters/privateMessaging';
import { GUEST_NOTICE, HOST_NOTICE, noticeToasts, totalUnread, unreadByBooking } from './notices';

const ME = 'uhCAkMe';

function notice(hash: string, context: NewMessageNotice['context'], sender = 'uhCAkOther'): NewMessageNotice {
  return { conversation_id: 'c', context, message_hash: hash, sender, sent_at: 1 };
}

test('toasts are generic, one per role, and never repeat', () => {
  const announced = new Set<string>();
  const hosted = new Set(['uhCkkHostedReq']);
  const batch = [
    notice('m1', { type: 'Booking', request_hash: 'uhCkkMyTrip' }),
    notice('m2', { type: 'Booking', request_hash: 'uhCkkMyTrip' }),
    notice('m3', { type: 'Booking', request_hash: 'uhCkkHostedReq' }),
    notice('m4', { type: 'Enquiry', listing_hash: 'uhCkkL', guest: 'uhCAkSomeGuest' }),
  ];
  assert.deepEqual(noticeToasts(batch, announced, ME, hosted), [GUEST_NOTICE, HOST_NOTICE]);
  assert.deepEqual(noticeToasts(batch, announced, ME, hosted), [], 'the same messages are not announced twice');
  assert.deepEqual(
    noticeToasts([notice('m5', { type: 'Enquiry', listing_hash: 'uhCkkL', guest: ME })], announced, ME, hosted),
    [GUEST_NOTICE],
  );
  for (const t of [GUEST_NOTICE, HOST_NOTICE]) assert.doesNotMatch(t, /uhC|body|from /);
});

test('my own messages are never announced', () => {
  assert.deepEqual(
    noticeToasts([notice('m1', { type: 'Booking', request_hash: 'r' }, ME)], new Set(), ME, new Set()),
    [],
  );
});

test('unread counts by booking and in total', () => {
  const base = {
    listing_hash: null,
    counterpart: null,
    my_role: 'Guest' as const,
    message_count: 3,
    last_activity: 1,
    last_message_hash: 'h',
    last_from_me: false,
    preview: null,
  };
  const list: ConversationSummary[] = [
    { ...base, conversation_id: 'a', context: { type: 'Booking', request_hash: 'r1' }, unread_count: 2 },
    { ...base, conversation_id: 'b', context: { type: 'Booking', request_hash: 'r2' }, unread_count: 0 },
    { ...base, conversation_id: 'c', context: { type: 'Enquiry', listing_hash: 'l', guest: ME }, unread_count: 1 },
  ];
  assert.deepEqual(unreadByBooking(list), { r1: 2 });
  assert.equal(totalUnread(list), 3);
});
