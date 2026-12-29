/**
 * Privacy-conscious message notifications (docs/PRIVATE_MESSAGING.md). Notices are built from
 * `sync_private_messages`, which reports each new incoming message once and carries no content:
 * the toast never contains a message body, a sender name or the listing.
 */
import type { ActionHash, AgentPubKey } from '../../adapters/HoloHomesAdapter';
import type { ConversationContext, ConversationSummary, NewMessageNotice } from '../../adapters/privateMessaging';

export const GUEST_NOTICE = 'You have a new message about your stay.';
export const HOST_NOTICE = 'You have a new message about your listing.';

/** Whether `me` is the guest in a conversation, from its context and my hosted bookings. */
export function amGuest(context: ConversationContext, me: AgentPubKey, hostedRequests: ReadonlySet<ActionHash>): boolean {
  return context.type === 'Enquiry' ? context.guest === me : !hostedRequests.has(context.request_hash);
}

/**
 * The toasts for newly synced messages: one per role at most, and none for a message already
 * announced (by hash), so a repeated or overlapping sync never repeats a toast.
 */
export function noticeToasts(
  notices: NewMessageNotice[],
  announced: Set<ActionHash>,
  me: AgentPubKey,
  hostedRequests: ReadonlySet<ActionHash>,
): string[] {
  let guest = false;
  let host = false;
  for (const n of notices) {
    if (announced.has(n.message_hash) || n.sender === me) continue;
    announced.add(n.message_hash);
    if (amGuest(n.context, me, hostedRequests)) guest = true;
    else host = true;
  }
  return [...(guest ? [GUEST_NOTICE] : []), ...(host ? [HOST_NOTICE] : [])];
}

/** Unread counts by booking request hash, for the Trips and Hosting badges. */
export function unreadByBooking(conversations: ConversationSummary[]): Record<ActionHash, number> {
  const out: Record<ActionHash, number> = {};
  for (const c of conversations) {
    if (c.context.type === 'Booking' && c.unread_count > 0) out[c.context.request_hash] = c.unread_count;
  }
  return out;
}

export function totalUnread(conversations: ConversationSummary[]): number {
  return conversations.reduce((sum, c) => sum + c.unread_count, 0);
}
