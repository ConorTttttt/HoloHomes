/**
 * The browser mock's version of private messaging (coordinator/src/message.rs), for `npm run dev`
 * and the mock e2e suite. Same participant rules, conversation ids, idempotent sends, receipts and
 * read state; no encryption and no DHT (the mock is one process). Real privacy comes only from
 * the zome.
 *
 * Messages are held in memory only, never in the mock's localStorage state: a reload starts again
 * from the seed conversations.
 */
import type { ActionHash, AgentPubKey } from './HoloHomesAdapter';
import type {
  ConversationContext,
  ConversationPage,
  ConversationSummary,
  ConversationTarget,
  MessageCursor,
  MessageKind,
  PrivateMessageView,
  SyncOutcome,
} from './privateMessaging';
import { MAX_MESSAGE_CHARS } from './privateMessaging';

export type MockParties = { host: AgentPubKey; guest: AgentPubKey; listing_hash: ActionHash; check_out: number | null };

/** Resolves a conversation's participants from the mock's listings and bookings. */
export type MockPartiesResolver = (context: ConversationContext) => MockParties | null;

type MockMessage = {
  hash: ActionHash;
  message_id: string;
  context: ConversationContext;
  conversation_id: string;
  sender: AgentPubKey;
  recipient: AgentPubKey;
  kind: MessageKind;
  body: string;
  sent_at: number;
  delivered_at: number | null;
  read_receipt_at: number | null;
};

type MockNetwork = {
  messages: MockMessage[];
  /** agent → message hashes it marked read (its private markers). */
  readBy: Map<AgentPubKey, Set<ActionHash>>;
  /** agent → message hashes it receipted (reported as new once). */
  receiptedBy: Map<AgentPubKey, Set<ActionHash>>;
  counter: number;
};


export function conversationIdOf(context: ConversationContext): string {
  return context.type === 'Booking'
    ? `uhCEkMockConvBooking_${context.request_hash}`
    : `uhCEkMockConvEnquiry_${context.listing_hash}_${context.guest}`;
}

function contextOf(target: ConversationTarget, me: AgentPubKey): ConversationContext {
  return target.type === 'Booking'
    ? { type: 'Booking', request_hash: target.request_hash }
    : { type: 'Enquiry', listing_hash: target.listing_hash, guest: target.guest ?? me };
}

function sameContext(a: ConversationContext, b: ConversationContext): boolean {
  return conversationIdOf(a) === conversationIdOf(b);
}

function set(map: Map<AgentPubKey, Set<ActionHash>>, agent: AgentPubKey): Set<ActionHash> {
  let s = map.get(agent);
  if (!s) map.set(agent, (s = new Set()));
  return s;
}

export class MockMessaging {
  /** The whole mock "network": one process, so one shared set of messages. In memory only. */
  private readonly network: MockNetwork = { messages: [], readBy: new Map(), receiptedBy: new Map(), counter: 0 };

  constructor(
    private readonly me: () => AgentPubKey,
    private readonly parties: MockPartiesResolver,
    private readonly now: () => number = () => Date.now() * 1000,
  ) {}

  private resolve(target: ConversationTarget) {
    const me = this.me();
    const context = contextOf(target, me);
    const parties = this.parties(context);
    if (!parties) throw new Error("This conversation's listing or booking could not be read");
    if (context.type === 'Enquiry' && parties.host === context.guest) {
      throw new Error('A host cannot enquire about their own listing');
    }
    if (me !== parties.host && me !== parties.guest) {
      throw new Error("Only the listing's host and this conversation's guest can use it");
    }
    return { me, context, parties, id: conversationIdOf(context), other: me === parties.host ? parties.guest : parties.host };
  }

  /** Seeds a message as if `sender` had sent it (seed data, and the mock's booking notes). */
  seed(
    context: ConversationContext,
    sender: AgentPubKey,
    recipient: AgentPubKey,
    body: string,
    kind: MessageKind,
    sentAt: number,
    alreadySeen = false,
  ) {
    if (!body.trim()) return;
    const hash = `uhCkkMockMsg${String(this.network.counter + 1).padStart(6, '0')}`;
    if (alreadySeen) {
      set(this.network.readBy, recipient).add(hash);
      set(this.network.receiptedBy, recipient).add(hash);
    }
    this.network.messages.push({
      hash: `uhCkkMockMsg${String(++this.network.counter).padStart(6, '0')}`,
      message_id: `seed${this.network.counter.toString(16).padStart(28, '0')}`,
      context,
      conversation_id: conversationIdOf(context),
      sender,
      recipient,
      kind,
      body: body.trim(),
      sent_at: sentAt,
      delivered_at: sentAt,
      read_receipt_at: null,
    });
  }

  /** A booking note from the current agent to the booking's other participant. */
  sendNote(requestHash: ActionHash, kind: MessageKind, body: string) {
    if (!body.trim()) return;
    const { me, context, other } = this.resolve({ type: 'Booking', request_hash: requestHash });
    this.seed(context, me, other, body, kind, this.now());
  }

  send(target: ConversationTarget, body: string, messageId: string): PrivateMessageView {
    const { me, context, parties, id, other } = this.resolve(target);
    const trimmed = body.trim();
    if (!trimmed) throw new Error('Message body cannot be empty');
    if (trimmed.length > MAX_MESSAGE_CHARS) throw new Error(`Messages are limited to ${MAX_MESSAGE_CHARS} characters`);
    const existing = this.network.messages.find((m) => m.message_id === messageId && m.sender === me && m.conversation_id === id);
    if (existing) return this.view(existing, me);
    if (context.type === 'Enquiry' && me === parties.host && !this.network.messages.some((m) => m.conversation_id === id && m.sender === parties.guest)) {
      throw new Error('You can reply once this guest has written to you about this listing');
    }
    const message: MockMessage = {
      hash: `uhCkkMockMsg${String(++this.network.counter).padStart(6, '0')}`,
      message_id: messageId,
      context,
      conversation_id: id,
      sender: me,
      recipient: other,
      kind: 'Text',
      body: trimmed,
      sent_at: this.now(),
      delivered_at: null,
      read_receipt_at: null,
    };
    this.network.messages.push(message);
    return this.view(message, me);
  }

  private view(m: MockMessage, me: AgentPubKey): PrivateMessageView {
    const fromMe = m.sender === me;
    return {
      message_hash: m.hash,
      message_id: m.message_id,
      conversation_id: m.conversation_id,
      sender: m.sender,
      recipient: m.recipient,
      sent_at: m.sent_at,
      from_me: fromMe,
      content: { state: 'Readable', kind: m.kind, body: m.body, composed_at: m.sent_at },
      delivery: fromMe
        ? m.read_receipt_at
          ? { status: 'Read', at: m.read_receipt_at }
          : m.delivered_at
            ? { status: 'Delivered', at: m.delivered_at }
            : { status: 'Sent' }
        : null,
      read: !fromMe && set(this.network.readBy, me).has(m.hash),
      cursor: { timestamp: m.sent_at, message_hash: m.hash },
    };
  }

  page(target: ConversationTarget, opts: { before?: MessageCursor | null; after?: MessageCursor | null; limit?: number } = {}): ConversationPage {
    const { me, context, parties, id, other } = this.resolve(target);
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const all = this.network.messages
      .filter((m) => m.conversation_id === id)
      .sort((a, b) => a.sent_at - b.sent_at || (a.hash < b.hash ? -1 : 1));
    const key = (m: MockMessage) => [m.sent_at, m.hash] as const;
    const lt = (m: MockMessage, c: MessageCursor) => key(m)[0] < c.timestamp || (key(m)[0] === c.timestamp && m.hash < c.message_hash);
    const gt = (m: MockMessage, c: MessageCursor) => key(m)[0] > c.timestamp || (key(m)[0] === c.timestamp && m.hash > c.message_hash);
    const inRange = all.filter((m) => (!opts.before || lt(m, opts.before)) && (!opts.after || gt(m, opts.after)));
    const page = opts.after && !opts.before ? inRange.slice(0, limit) : inRange.slice(Math.max(0, inRange.length - limit));
    const read = set(this.network.readBy, me);
    const enquiry: ConversationContext = { type: 'Enquiry', listing_hash: parties.listing_hash, guest: parties.guest };
    return {
      conversation_id: id,
      context,
      listing_hash: parties.listing_hash,
      host: parties.host,
      guest: parties.guest,
      my_role: me === parties.host ? 'Host' : 'Guest',
      messages: page.map((m) => this.view(m, me)),
      has_more_before: page.length > 0 && all.indexOf(page[0]) > 0,
      has_more_after: page.length > 0 && all.indexOf(page[page.length - 1]) < all.length - 1,
      unread_count: all.filter((m) => m.sender === other && !read.has(m.hash)).length,
      related_enquiry:
        context.type === 'Booking' && this.network.messages.some((m) => sameContext(m.context, enquiry)) ? enquiry : null,
      can_send: true,
      cannot_send_reason: null,
    };
  }

  conversations(includePreview: boolean): ConversationSummary[] {
    const me = this.me();
    const byId = new Map<string, MockMessage[]>();
    for (const m of this.network.messages) {
      if (m.sender !== me && m.recipient !== me) continue;
      const list = byId.get(m.conversation_id) ?? [];
      list.push(m);
      byId.set(m.conversation_id, list);
    }
    const read = set(this.network.readBy, me);
    const out: ConversationSummary[] = [];
    for (const [id, list] of byId) {
      list.sort((a, b) => a.sent_at - b.sent_at);
      const last = list[list.length - 1];
      const parties = this.parties(last.context);
      out.push({
        conversation_id: id,
        context: last.context,
        listing_hash: parties?.listing_hash ?? null,
        counterpart: last.sender === me ? last.recipient : last.sender,
        my_role: parties ? (parties.host === me ? 'Host' : 'Guest') : null,
        message_count: list.length,
        unread_count: list.filter((m) => m.sender !== me && !read.has(m.hash)).length,
        last_activity: last.sent_at,
        last_message_hash: last.hash,
        last_from_me: last.sender === me,
        preview: includePreview ? last.body.slice(0, 140) : null,
      });
    }
    return out.sort((a, b) => b.last_activity - a.last_activity);
  }

  sync(): SyncOutcome {
    const me = this.me();
    const done = set(this.network.receiptedBy, me);
    const fresh = this.network.messages.filter((m) => m.recipient === me && !done.has(m.hash));
    for (const m of fresh) {
      done.add(m.hash);
      m.delivered_at ??= this.now();
    }
    return {
      new_messages: fresh.map((m) => ({
        conversation_id: m.conversation_id,
        context: m.context,
        message_hash: m.hash,
        sender: m.sender,
        sent_at: m.sent_at,
      })),
      receipts_written: new Set(fresh.map((m) => m.conversation_id)).size,
      pending: 0,
      unopenable: 0,
    };
  }

  markRead(target: ConversationTarget, hashes: ActionHash[], sendReadReceipt: boolean): number {
    const { me, id, other } = this.resolve(target);
    const read = set(this.network.readBy, me);
    const wanted = new Set(hashes);
    let n = 0;
    for (const m of this.network.messages) {
      if (m.conversation_id !== id || m.sender !== other || !wanted.has(m.hash) || read.has(m.hash)) continue;
      read.add(m.hash);
      if (sendReadReceipt) m.read_receipt_at = this.now();
      n++;
    }
    return n;
  }
}
