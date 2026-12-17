import test from 'node:test';
import assert from 'node:assert/strict';
import type { BookingMessage, BookingView } from '../adapters/HoloHomesAdapter';
import {
  computeUnreadMessagesByThread,
  detectBookingStatusTransitions,
  detectNewIncomingMessages,
  emptyNotificationState,
  formatDefaultBookingMessage,
  markThreadRead,
  migrateTrackedStatuses,
} from './notifications';
import { mockNonEscrowLifecycle } from '../adapters/mockLifecycle';

/** The booking as the host sees it, with the lifecycle the coordinator would derive. */
function withLifecycle(view: BookingView, now = 1_790_000_000_000_000): BookingView {
  return { ...view, lifecycle: mockNonEscrowLifecycle(view, 'uhCAkHost', 'uhCAkHost', false, now) };
}

function makeBookingView(
  requestHash: string,
  decision: 'Accepted' | 'Declined' | 'Cancelled' | null,
  note = '',
): BookingView {
  return {
    request_hash: requestHash,
    request_record: {
      signed_action: {
        hashed: {
          hash: requestHash,
          content: { author: 'uhCAkGuestAgent', timestamp: 1_700_000_000_000_000 },
        },
      },
      entry: {
        Present: {
          listing_hash: 'uhCkkListing01',
          check_in: 1_796_600_000_000_000,
          check_out: 1_796_859_200_000_000,
          guests: 2,
          message: 'Hello!',
        },
      },
    },
    request: {
      listing_hash: 'uhCkkListing01',
      check_in: 1_796_600_000_000_000,
      check_out: 1_796_859_200_000_000,
      guests: 2,
      message: 'Hello!',
    },
    response_hash: decision ? `resp-${requestHash}` : null,
    response: decision
      ? {
          request_hash: requestHash,
          decision,
          note,
        }
      : null,
  };
}

test('formatDefaultBookingMessage uses singular for 1 guest and plural for multiple guests', () => {
  assert.equal(
    formatDefaultBookingMessage(3, 1),
    'Hi! Requesting a 3-night stay for 1 guest.',
  );
  assert.equal(
    formatDefaultBookingMessage(5, 2),
    'Hi! Requesting a 5-night stay for 2 guests.',
  );
  assert.equal(
    formatDefaultBookingMessage(1, 4),
    'Hi! Requesting a 1-night stay for 4 guests.',
  );
});

test('computeUnreadMessagesByThread and markThreadRead track unread counts per agent cleanly', () => {
  const hostAgent = 'uhCAkHost01';
  const guestAgent = 'uhCAkGuest01';
  const messages: BookingMessage[] = [
    {
      id: 'm1',
      booking_request_hash: 'req-1',
      sender: guestAgent,
      sender_label: 'Guest',
      body: 'Hi, is early check-in possible?',
      sent_at: 1000,
    },
    {
      id: 'm2',
      booking_request_hash: 'req-1',
      sender: hostAgent,
      sender_label: 'You',
      body: 'Sure thing!',
      sent_at: 2000,
    },
    {
      id: 'm3',
      booking_request_hash: 'req-1',
      sender: guestAgent,
      sender_label: 'Guest',
      body: 'Awesome, thanks!',
      sent_at: 3000,
    },
    {
      id: 'm4',
      booking_request_hash: 'req-2',
      sender: guestAgent,
      sender_label: 'Guest',
      body: 'Question on declined dates',
      sent_at: 4000,
    },
  ];

  // Host initially has 2 unread messages in req-1 (own message m2 is excluded) and 1 in req-2
  const initialState = emptyNotificationState();
  const initialUnread = computeUnreadMessagesByThread(
    messages,
    hostAgent,
    initialState.lastReadByThread,
  );
  assert.deepEqual(initialUnread, { 'req-1': 2, 'req-2': 1 });

  // Marking req-1 read up to 3000 clears req-1 while leaving req-2 unread
  const afterRead = markThreadRead(initialState, 'req-1', 3000);
  const unreadAfterRead = computeUnreadMessagesByThread(
    messages,
    hostAgent,
    afterRead.lastReadByThread,
  );
  assert.deepEqual(unreadAfterRead, { 'req-2': 1 });

  // A new message arriving at 5000 in req-1 increments unread count to 1
  const withNew = [
    ...messages,
    {
      id: 'm5',
      booking_request_hash: 'req-1',
      sender: guestAgent,
      sender_label: 'Guest',
      body: 'Arriving at 3pm',
      sent_at: 5000,
    },
  ];
  assert.deepEqual(
    computeUnreadMessagesByThread(withNew, hostAgent, afterRead.lastReadByThread),
    { 'req-1': 1, 'req-2': 1 },
  );

  // detectNewIncomingMessages only flags messages from other peers not in seen set
  const seen = new Set(messages.map((m) => m.id));
  const newlyArrived = detectNewIncomingMessages(seen, withNew, hostAgent);
  assert.equal(newlyArrived.length, 1);
  assert.equal(newlyArrived[0].id, 'm5');
});

test('detectBookingStatusTransitions detects Accepted -> Cancelled once without duplicate alerts', () => {
  // Poll 1: booking is Accepted, another is Pending
  const poll1 = detectBookingStatusTransitions({}, [
    withLifecycle(makeBookingView('req-accepted', 'Accepted')),
    withLifecycle(makeBookingView('req-pending', null)),
  ]);
  assert.equal(poll1.nextStatuses['req-accepted'], 'AcceptedNoEscrow');
  assert.equal(poll1.nextStatuses['req-pending'], 'Requested');
  assert.equal(poll1.withdrawnPendingHashes.length, 0);

  // Poll 2: req-accepted is Cancelled by guest, req-pending is withdrawn (disappears)
  const poll2 = detectBookingStatusTransitions(poll1.nextStatuses, [
    withLifecycle(makeBookingView('req-accepted', 'Cancelled', 'Flight cancelled')),
  ]);
  assert.equal(poll2.transitions.length, 1);
  assert.equal(poll2.transitions[0].from, 'AcceptedNoEscrow');
  assert.equal(poll2.transitions[0].to, 'Cancelled');
  assert.equal(poll2.transitions[0].booking.response?.note, 'Flight cancelled');
  assert.deepEqual(poll2.withdrawnPendingHashes, ['req-pending']);

  // Poll 3: same state -> zero duplicate transitions or alerts
  const poll3 = detectBookingStatusTransitions(poll2.nextStatuses, [
    withLifecycle(makeBookingView('req-accepted', 'Cancelled', 'Flight cancelled')),
  ]);
  assert.equal(poll3.transitions.length, 0);
  assert.equal(poll3.withdrawnPendingHashes.length, 0);
});

test('statuses stored by the previous version migrate without inventing transitions', () => {
  const migrated = migrateTrackedStatuses({
    a: 'Pending',
    b: 'Accepted',
    c: 'Declined',
    d: 'Cancelled',
    e: 'Confirmed',
    f: 'Nonsense',
  });
  assert.deepEqual(migrated, { a: 'Requested', c: 'Declined', d: 'Cancelled', e: 'Confirmed' });
  // A legacy 'Accepted' is dropped, so the booking is seen afresh (from === null: no toast).
  const diff = detectBookingStatusTransitions(migrated, [withLifecycle(makeBookingView('b', 'Accepted'))]);
  assert.equal(diff.transitions[0].from, null);
  // A legacy pending request that has gone counts as withdrawn.
  assert.deepEqual(diff.withdrawnPendingHashes, ['a']);
});
