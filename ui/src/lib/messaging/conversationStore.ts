/**
 * In-memory state of private conversations for ONE identity (docs/PRIVATE_MESSAGING.md).
 *
 * - Decrypted messages live only here, in memory. Nothing is written to browser storage.
 * - `storeFor(agent)` returns the store of the current identity; asking for another identity
 *   discards everything held for the previous one (decrypted text included).
 * - Outgoing messages get a logical id when composed. A failed send keeps its id, so a retry is
 *   idempotent on the conductor: it returns the message already written instead of writing it
 *   twice, even when the first attempt's outcome was never seen.
 */
import type {
  ActionHash,
  AgentPubKey,
} from '../../adapters/HoloHomesAdapter';
import type {
  ConversationPage,
  ConversationTarget,
  MessageKind,
  PrivateMessageView,
} from '../../adapters/privateMessaging';
import { targetKey } from '../../adapters/privateMessaging';

/** What the person sees for one message. */
export type DisplayStatus =
  | 'sending'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed'
  | 'received'
  | 'unavailable'
  | 'undecryptable';

export type DisplayMessage = {
  key: string;
  messageId: string;
  messageHash: ActionHash | null;
  fromMe: boolean;
  body: string | null;
  kind: MessageKind | null;
  status: DisplayStatus;
  /** Microseconds. */
  at: number;
  /** Why it failed or cannot be shown. */
  detail: string | null;
  /** A failed send that can be retried with the same logical id. */
  retryable: boolean;
};

type Pending = {
  messageId: string;
  body: string;
  status: 'sending' | 'failed';
  error: string | null;
  retryable: boolean;
  createdAtUs: number;
};

type ConversationState = {
  page: Omit<ConversationPage, 'messages'> | null;
  messages: Map<ActionHash, PrivateMessageView>;
  pending: Map<string, Pending>;
};

export class ConversationStore {
  private readonly conversations = new Map<string, ConversationState>();
  private listeners = new Set<() => void>();
  private version = 0;

  constructor(readonly agent: AgentPubKey) {}

  private state(target: ConversationTarget): ConversationState {
    const key = targetKey(target);
    let s = this.conversations.get(key);
    if (!s) {
      s = { page: null, messages: new Map(), pending: new Map() };
      this.conversations.set(key, s);
    }
    return s;
  }

  private changed() {
    this.version++;
    for (const l of this.listeners) l();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getVersion(): number {
    return this.version;
  }

  /** Merges a page from the conductor. Messages are keyed by hash, so repeats never duplicate. */
  mergePage(target: ConversationTarget, page: ConversationPage) {
    const s = this.state(target);
    const { messages, ...meta } = page;
    s.page = meta;
    for (const m of messages) {
      s.messages.set(m.message_hash, m);
      s.pending.delete(m.message_id);
    }
    this.changed();
  }

  meta(target: ConversationTarget): Omit<ConversationPage, 'messages'> | null {
    return this.conversations.get(targetKey(target))?.page ?? null;
  }

  /** The newest cursor held, for incremental sync. */
  latestCursor(target: ConversationTarget) {
    const all = [...(this.conversations.get(targetKey(target))?.messages.values() ?? [])];
    all.sort(compareMessages);
    return all.length ? all[all.length - 1].cursor : null;
  }

  oldestCursor(target: ConversationTarget) {
    const all = [...(this.conversations.get(targetKey(target))?.messages.values() ?? [])];
    all.sort(compareMessages);
    return all.length ? all[0].cursor : null;
  }

  addPending(target: ConversationTarget, messageId: string, body: string, nowUs = Date.now() * 1000) {
    this.state(target).pending.set(messageId, {
      messageId,
      body,
      status: 'sending',
      error: null,
      retryable: false,
      createdAtUs: nowUs,
    });
    this.changed();
  }

  markSending(target: ConversationTarget, messageId: string) {
    const p = this.state(target).pending.get(messageId);
    if (!p) return;
    p.status = 'sending';
    p.error = null;
    this.changed();
  }

  markFailed(target: ConversationTarget, messageId: string, error: unknown) {
    const p = this.state(target).pending.get(messageId);
    if (!p) return;
    const { message, retryable } = classifySendError(error);
    p.status = 'failed';
    p.error = message;
    p.retryable = retryable;
    this.changed();
  }

  confirmSent(target: ConversationTarget, view: PrivateMessageView) {
    const s = this.state(target);
    s.pending.delete(view.message_id);
    s.messages.set(view.message_hash, view);
    this.changed();
  }

  discardPending(target: ConversationTarget, messageId: string) {
    this.state(target).pending.delete(messageId);
    this.changed();
  }

  pendingBody(target: ConversationTarget, messageId: string): string | null {
    return this.conversations.get(targetKey(target))?.pending.get(messageId)?.body ?? null;
  }

  /** Confirmed messages in conversation order (deduplicated by logical id), then local ones. */
  display(target: ConversationTarget): DisplayMessage[] {
    const s = this.conversations.get(targetKey(target));
    if (!s) return [];
    const confirmed = [...s.messages.values()].sort(compareMessages);
    const seenIds = new Set<string>();
    const out: DisplayMessage[] = [];
    for (const m of confirmed) {
      if (m.message_id && seenIds.has(m.message_id)) continue;
      if (m.message_id) seenIds.add(m.message_id);
      out.push(toDisplay(m));
    }
    const local = [...s.pending.values()]
      .filter((p) => !seenIds.has(p.messageId))
      .sort((a, b) => a.createdAtUs - b.createdAtUs);
    for (const p of local) {
      out.push({
        key: `pending:${p.messageId}`,
        messageId: p.messageId,
        messageHash: null,
        fromMe: true,
        body: p.body,
        kind: 'Text',
        status: p.status,
        at: p.createdAtUs,
        detail: p.error,
        retryable: p.status === 'failed' && p.retryable,
      });
    }
    return out;
  }

  /** Incoming messages shown and not yet marked read. */
  unreadIncoming(target: ConversationTarget): ActionHash[] {
    const s = this.conversations.get(targetKey(target));
    if (!s) return [];
    return [...s.messages.values()]
      .filter((m) => !m.from_me && !m.read && m.content.state === 'Readable')
      .map((m) => m.message_hash);
  }

  markReadLocally(target: ConversationTarget, hashes: ActionHash[]) {
    const s = this.state(target);
    const set = new Set(hashes);
    for (const m of s.messages.values()) if (set.has(m.message_hash)) m.read = true;
    if (s.page) s.page = { ...s.page, unread_count: Math.max(0, s.page.unread_count - hashes.length) };
    this.changed();
  }

  /** How many conversations are held (for tests and diagnostics; never their content). */
  size(): number {
    return this.conversations.size;
  }

  clear() {
    this.conversations.clear();
    this.changed();
  }
}

export function compareMessages(a: PrivateMessageView, b: PrivateMessageView): number {
  if (a.cursor.timestamp !== b.cursor.timestamp) return a.cursor.timestamp - b.cursor.timestamp;
  return a.cursor.message_hash < b.cursor.message_hash ? -1 : a.cursor.message_hash > b.cursor.message_hash ? 1 : 0;
}

export function toDisplay(m: PrivateMessageView): DisplayMessage {
  const base = {
    key: m.message_hash,
    messageId: m.message_id,
    messageHash: m.message_hash,
    fromMe: m.from_me,
    at: m.sent_at,
    retryable: false,
  };
  switch (m.content.state) {
    case 'Readable':
      return {
        ...base,
        body: m.content.body,
        kind: m.content.kind,
        detail: null,
        status: m.from_me ? deliveryStatus(m) : 'received',
      };
    case 'Undecryptable':
      return { ...base, body: null, kind: null, detail: m.content.reason, status: 'undecryptable' };
    case 'Unavailable':
      return { ...base, body: null, kind: null, detail: m.content.reason, status: 'unavailable' };
  }
}

function deliveryStatus(m: PrivateMessageView): DisplayStatus {
  switch (m.delivery?.status) {
    case 'Read':
      return 'read';
    case 'Delivered':
      return 'delivered';
    default:
      return 'sent';
  }
}

export const STATUS_LABELS: Record<DisplayStatus, string> = {
  sending: 'Sending…',
  sent: 'Sent',
  delivered: 'Delivered',
  read: 'Read',
  failed: 'Not sent',
  received: '',
  unavailable: 'Not on this device yet',
  undecryptable: 'Message unavailable',
};

/**
 * Whether a failed send may be retried with the same logical id. Network, timeout, a moved
 * chain head and missing dependencies wrote nothing (or, for an unseen outcome, the retry finds
 * what was written). Refusals by the rules (not a participant, too long, closed) are final.
 */
export function classifySendError(error: unknown): { message: string; retryable: boolean } {
  const text = error instanceof Error ? error.message : String(error);
  if (/Only the listing's host|limited to|cannot be empty|conversation closed|own listing|once this guest has written|not part of this conversation/i.test(text)) {
    return { message: firstLine(text), retryable: false };
  }
  return {
    message: 'Not sent: your conductor could not publish it privately. Nothing was sent in plaintext.',
    retryable: true,
  };
}

/** Errors for which nothing was committed and an immediate retry is safe. */
export function isTransientSendError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /source chain head has moved|HeadMoved|DepMissingFromDht|may be retried/i.test(text);
}

function firstLine(text: string): string {
  const match = /"([^"]{8,300})"/.exec(text);
  return (match ? match[1] : text).split('\n')[0].slice(0, 300);
}

let current: ConversationStore | null = null;

/**
 * The store of `agent`. A different agent than last time gets a fresh store and the previous
 * identity's decrypted messages are dropped.
 */
export function storeFor(agent: AgentPubKey): ConversationStore {
  if (!current || current.agent !== agent) {
    current?.clear();
    current = new ConversationStore(agent);
  }
  return current;
}

/** Drops every decrypted message held (sign-out, identity switch, adapter reset). */
export function clearConversationStore() {
  current?.clear();
  current = null;
}

/**
 * Sends one message: retries only failures that wrote nothing (bounded), with the same logical
 * id throughout. Any other failure is left for the person to retry.
 */
export async function sendWithRetry<T>(
  send: () => Promise<T>,
  opts: { attempts?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const attempts = opts.attempts ?? 4;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let delay = 300;
  for (let i = 1; ; i++) {
    try {
      return await send();
    } catch (e) {
      if (i >= attempts || !isTransientSendError(e)) throw e;
      await sleep(delay);
      delay = Math.min(delay * 2, 3000);
    }
  }
}
