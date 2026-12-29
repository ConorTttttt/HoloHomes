/**
 * Private messaging: mirrors of the Rust types in
 * dnas/rentals/zomes/coordinator/rentals/src/message.rs (docs/PRIVATE_MESSAGING.md).
 *
 * Every message is sealed on the sender's conductor to the recipient's agent key and published
 * as ciphertext; it is opened and verified on the reader's own conductor. The browser receives
 * plaintext only from its own conductor, keeps it in memory only, and drops it when the
 * identity changes (lib/messaging/conversationStore.ts). Nothing here is written to
 * localStorage, sessionStorage or IndexedDB.
 *
 * Hashes are base64 strings, as elsewhere in the adapters. `message_id` is the 16-byte logical
 * id as lowercase hex.
 */
import type { ActionHash, AgentPubKey } from './HoloHomesAdapter';

/** Base64 of an `EntryHash` that is never stored: a conversation's stable id. */
export type ConversationId = string;

/** Which conversation (serde: internally tagged by `type`). */
export type ConversationTarget =
  | {
      type: 'Enquiry';
      listing_hash: ActionHash;
      /** Omit as the guest (it is you). As the host, the guest who wrote to you. */
      guest?: AgentPubKey | null;
    }
  | { type: 'Booking'; request_hash: ActionHash };

/** The public context of a conversation, as stored. */
export type ConversationContext =
  | { type: 'Enquiry'; listing_hash: ActionHash; guest: AgentPubKey }
  | { type: 'Booking'; request_hash: ActionHash };

export type MessageKind =
  | 'Text'
  | 'BookingRequestNote'
  | 'AcceptanceNote'
  | 'DeclineNote'
  | 'CancellationReason'
  | 'DisputeDetails'
  | 'SpecialOffer';

export type MessageState =
  | { state: 'Readable'; kind: MessageKind; body: string; composed_at: number }
  /** Fetched but it did not open or verify: show that it is unavailable, never its content. */
  | { state: 'Undecryptable'; reason: string }
  /** Indexed but not yet on this device. */
  | { state: 'Unavailable'; reason: string };

export type DeliveryState =
  /** On the sender's chain and being published. Not evidence of delivery. */
  | { status: 'Sent' }
  /** The recipient's conductor fetched and opened it (its signed receipt). */
  | { status: 'Delivered'; at: number }
  /** The recipient chose to send a read receipt. */
  | { status: 'Read'; at: number };

export type MessageCursor = { timestamp: number; message_hash: ActionHash };

export type PrivateMessageView = {
  message_hash: ActionHash;
  message_id: string;
  conversation_id: ConversationId;
  sender: AgentPubKey;
  recipient: AgentPubKey;
  /** Microseconds, the sender's signed clock. */
  sent_at: number;
  from_me: boolean;
  content: MessageState;
  delivery: DeliveryState | null;
  read: boolean;
  cursor: MessageCursor;
};

export type ConversationRole = 'Host' | 'Guest';

export type ConversationPage = {
  conversation_id: ConversationId;
  context: ConversationContext;
  listing_hash: ActionHash;
  host: AgentPubKey;
  guest: AgentPubKey;
  my_role: ConversationRole;
  messages: PrivateMessageView[];
  has_more_before: boolean;
  has_more_after: boolean;
  unread_count: number;
  /** A booking conversation: the same guest's earlier enquiry about this listing. */
  related_enquiry: ConversationContext | null;
  can_send: boolean;
  cannot_send_reason: string | null;
};

export type ConversationSummary = {
  conversation_id: ConversationId;
  context: ConversationContext;
  listing_hash: ActionHash | null;
  counterpart: AgentPubKey | null;
  my_role: ConversationRole | null;
  message_count: number;
  unread_count: number;
  last_activity: number;
  last_message_hash: ActionHash;
  last_from_me: boolean;
  /** Decrypted on this conductor; in-memory only. */
  preview: string | null;
};

/** A newly delivered incoming message. No content: safe for notifications. */
export type NewMessageNotice = {
  conversation_id: ConversationId;
  context: ConversationContext;
  message_hash: ActionHash;
  sender: AgentPubKey;
  sent_at: number;
};

export type SyncOutcome = {
  new_messages: NewMessageNotice[];
  receipts_written: number;
  pending: number;
  unopenable: number;
};

export interface PrivateMessagingAdapter {
  /** Seals and publishes. Retrying with the same `messageId` never writes twice. */
  sendPrivateMessage(target: ConversationTarget, body: string, messageId: string): Promise<PrivateMessageView>;
  getConversationMessages(
    target: ConversationTarget,
    opts?: { before?: MessageCursor | null; after?: MessageCursor | null; limit?: number },
  ): Promise<ConversationPage>;
  getPrivateConversations(opts?: { includePreview?: boolean }): Promise<ConversationSummary[]>;
  /** Fetches, verifies and receipts new incoming messages; reports each once. */
  syncPrivateMessages(): Promise<SyncOutcome>;
  markConversationRead(target: ConversationTarget, messages: ActionHash[], sendReadReceipt?: boolean): Promise<number>;
  /** Calls back on a hash-only hint that a conversation changed (remote signal). Returns an unsubscribe. */
  onPrivateMessageHint?(callback: (conversationId: ConversationId) => void): () => void;
}

export function targetOf(context: ConversationContext): ConversationTarget {
  return context.type === 'Booking'
    ? { type: 'Booking', request_hash: context.request_hash }
    : { type: 'Enquiry', listing_hash: context.listing_hash, guest: context.guest };
}

/** A stable key for a target, for in-memory caches (never a storage key). */
export function targetKey(target: ConversationTarget): string {
  return target.type === 'Booking'
    ? `booking:${target.request_hash}`
    : `enquiry:${target.listing_hash}:${target.guest ?? 'me'}`;
}

export const MESSAGE_KIND_LABELS: Record<MessageKind, string | null> = {
  Text: null,
  BookingRequestNote: 'Note with the booking request',
  AcceptanceNote: 'Note with the acceptance',
  DeclineNote: 'Note with the decline',
  CancellationReason: 'Cancellation reason',
  DisputeDetails: 'Dispute details',
  SpecialOffer: 'Private offer',
};

/** Public dispute categories (rentals_integrity::DISPUTE_CATEGORIES). */
export const DISPUTE_CATEGORY_LABELS: Record<string, string> = {
  not_as_described: 'Not as described',
  damage: 'Damage',
  access: 'Access problem',
  cleanliness: 'Cleanliness',
  safety: 'Safety',
  payment: 'Payment',
  cancellation: 'Cancellation',
  other: 'Other (details shared privately)',
};

export const MAX_MESSAGE_CHARS = 2000;

/** 16 random bytes as hex: a message's logical id, kept across retries. */
export function newMessageId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function bytesToHex(bytes: Uint8Array | number[]): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
