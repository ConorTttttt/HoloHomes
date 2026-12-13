import type {
  ActionHash,
  AgentPubKey,
  BookingMessage,
  BookingStatus,
  BookingView,
} from '../adapters/HoloHomesAdapter';
import { getBookingStatus } from '../adapters/HoloHomesAdapter';

export type TrackedBookingStatus = BookingStatus;

export type AgentNotificationState = {
  /** Last-read timestamp (Unix microseconds) per thread key (`booking_request_hash`). */
  lastReadByThread: Record<ActionHash, number>;
  /** Last-seen status of host incoming bookings (`request_hash -> status`). */
  hostBookingStatuses: Record<ActionHash, TrackedBookingStatus>;
  /** Last-seen status of guest trips (`request_hash -> status`). */
  guestBookingStatuses: Record<ActionHash, TrackedBookingStatus>;
  /** Host-side cancelled booking hashes not yet acknowledged/dismissed by the host. */
  unseenHostCancellations: ActionHash[];
  /** Guest-side booking status changes not yet viewed by the guest in Trips. */
  unseenGuestUpdates: ActionHash[];
};

export type BookingTransition = {
  booking: BookingView;
  from: TrackedBookingStatus | null;
  to: TrackedBookingStatus;
};

export type BookingTransitionResult = {
  nextStatuses: Record<ActionHash, TrackedBookingStatus>;
  transitions: BookingTransition[];
  withdrawnPendingHashes: ActionHash[];
};

const STORAGE_PREFIX = 'holohomes.notifications.v1.';

/** Formats the default booking request message with correct singular/plural grammar. */
export function formatDefaultBookingMessage(nights: number, guests: number): string {
  const guestLabel = guests === 1 ? 'guest' : 'guests';
  return `Hi! Requesting a ${nights}-night stay for ${guests} ${guestLabel}.`;
}

export function emptyNotificationState(): AgentNotificationState {
  return {
    lastReadByThread: {},
    hostBookingStatuses: {},
    guestBookingStatuses: {},
    unseenHostCancellations: [],
    unseenGuestUpdates: [],
  };
}

export function loadAgentNotificationState(agentPubKey: AgentPubKey): AgentNotificationState {
  const fallback = emptyNotificationState();
  if (!agentPubKey || typeof localStorage === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${agentPubKey}`);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<AgentNotificationState>;
    return {
      lastReadByThread: parsed.lastReadByThread ?? {},
      hostBookingStatuses: parsed.hostBookingStatuses ?? {},
      guestBookingStatuses: parsed.guestBookingStatuses ?? {},
      unseenHostCancellations: Array.isArray(parsed.unseenHostCancellations)
        ? parsed.unseenHostCancellations
        : [],
      unseenGuestUpdates: Array.isArray(parsed.unseenGuestUpdates)
        ? parsed.unseenGuestUpdates
        : [],
    };
  } catch {
    return fallback;
  }
}

export function saveAgentNotificationState(
  agentPubKey: AgentPubKey,
  state: AgentNotificationState,
): void {
  if (!agentPubKey || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${agentPubKey}`, JSON.stringify(state));
  } catch {
    // Ignore quota/private-mode errors
  }
}

/**
 * Computes unread message counts per thread (`booking_request_hash`) for messages
 * authored by someone other than `myAgent` with `sent_at > lastReadByThread[thread]`.
 */
export function computeUnreadMessagesByThread(
  messages: BookingMessage[],
  myAgent: AgentPubKey,
  lastReadByThread: Record<ActionHash, number>,
): Record<ActionHash, number> {
  const counts: Record<ActionHash, number> = {};
  for (const msg of messages) {
    if (msg.sender === myAgent) continue;
    const threadKey = msg.booking_request_hash;
    if (!threadKey) continue;
    const lastRead = lastReadByThread[threadKey] ?? 0;
    if (msg.sent_at > lastRead) {
      counts[threadKey] = (counts[threadKey] ?? 0) + 1;
    }
  }
  return counts;
}

/**
 * Returns a new state with `threadHash` marked read up to `upToTimestampUs`
 * (never moving backwards if already read further).
 */
export function markThreadRead(
  state: AgentNotificationState,
  threadHash: ActionHash,
  upToTimestampUs: number = Date.now() * 1000,
): AgentNotificationState {
  const prev = state.lastReadByThread[threadHash] ?? 0;
  const nextTs = Math.max(prev, upToTimestampUs);
  if (nextTs === prev) return state;
  return {
    ...state,
    lastReadByThread: {
      ...state.lastReadByThread,
      [threadHash]: nextTs,
    },
  };
}

/**
 * Returns newly arrived messages authored by another peer that were not in `seenMessageIds`.
 */
export function detectNewIncomingMessages(
  seenMessageIds: ReadonlySet<string>,
  nextMessages: BookingMessage[],
  myAgent: AgentPubKey,
): BookingMessage[] {
  return nextMessages.filter((m) => m.sender !== myAgent && !seenMessageIds.has(m.id));
}

/**
 * Compares previous persisted booking statuses against the latest fetched bookings
 * to detect status transitions (including `Accepted -> Cancelled`, new `Pending` requests,
 * and withdrawn `Pending` requests).
 */
export function detectBookingStatusTransitions(
  prevStatuses: Record<ActionHash, TrackedBookingStatus>,
  bookings: BookingView[],
): BookingTransitionResult {
  const nextStatuses: Record<ActionHash, TrackedBookingStatus> = {};
  const transitions: BookingTransition[] = [];

  for (const booking of bookings) {
    const status = getBookingStatus(booking);
    nextStatuses[booking.request_hash] = status;
    const prev = prevStatuses[booking.request_hash] ?? null;
    if (prev !== status) {
      transitions.push({ booking, from: prev, to: status });
    }
  }

  const withdrawnPendingHashes: ActionHash[] = [];
  for (const [hash, prevStatus] of Object.entries(prevStatuses)) {
    if (prevStatus === 'Pending' && !(hash in nextStatuses)) {
      withdrawnPendingHashes.push(hash);
    }
  }

  return { nextStatuses, transitions, withdrawnPendingHashes };
}
