import { OfferForm } from '../features/booking/HostTerms';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AlertTriangle, Lock, RotateCcw, Send, X } from 'lucide-react';
import type { HoloHomesAdapter } from '../adapters/HoloHomesAdapter';
import {
  MAX_MESSAGE_CHARS,
  MESSAGE_KIND_LABELS,
  newMessageId,
  targetOf,
  type ConversationTarget,
} from '../adapters/privateMessaging';
import { STATUS_LABELS, sendWithRetry, storeFor } from '../lib/messaging/conversationStore';

/** How often an open conversation looks for new messages and receipts. Signals only speed it up. */
const POLL_MS = 5000;
const PAGE = 50;

export type OpenConversation = {
  target: ConversationTarget;
  /** The listing's title, shown under the heading. */
  title: string;
  /** e.g. "Messages with your host" */
  heading: string;
};

type LoadState = 'synchronising' | 'ready' | 'unavailable';

/**
 * One private conversation: an enquiry about a listing or a booking's conversation
 * (docs/PRIVATE_MESSAGING.md). The conductor seals and opens messages; this component holds
 * decrypted text in memory only and never writes it to browser storage.
 */
export function PrivateConversationDrawer({
  adapter,
  conversation,
  onClose,
  onOpen,
  onRead,
  onToast,
}: {
  adapter: HoloHomesAdapter;
  conversation: OpenConversation;
  onClose: () => void;
  /** Opens another conversation (the enquiry that led to a booking). */
  onOpen: (next: OpenConversation) => void;
  /** Messages were marked read: unread counts should be refreshed. */
  onRead?: () => void;
  onToast: (message: string, isError?: boolean) => void;
}) {
  const { target } = conversation;
  const store = storeFor(adapter.myAgent);
  useSyncExternalStore(
    (l) => store.subscribe(l),
    () => store.getVersion(),
  );
  const [load, setLoad] = useState<LoadState>(store.meta(target) ? 'ready' : 'synchronising');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  // Callbacks from the parent change identity on every render; the sync loop must not restart.
  const onReadRef = useRef(onRead);
  onReadRef.current = onRead;
  const meta = store.meta(target);
  const messages = store.display(target);

  const markRead = useCallback(async () => {
    const unread = store.unreadIncoming(target);
    if (unread.length === 0) return;
    try {
      await adapter.markConversationRead(target, unread, false);
      store.markReadLocally(target, unread);
      onReadRef.current?.();
    } catch {
      // Stays unread; tried again on the next refresh.
    }
  }, [adapter, store, target]);

  /** Newer messages and receipts (incremental: only what is after the newest held). */
  const refresh = useCallback(
    async (initial: boolean) => {
      try {
        if (initial) await adapter.syncPrivateMessages().catch(() => undefined);
        const after = initial ? null : store.latestCursor(target);
        const page = await adapter.getConversationMessages(target, after ? { after, limit: 200 } : { limit: PAGE });
        // Receipts change on messages already held: re-read the newest page for their status.
        if (after) {
          const latest = await adapter.getConversationMessages(target, { limit: PAGE });
          store.mergePage(target, { ...latest, messages: [...latest.messages, ...page.messages] });
        } else {
          store.mergePage(target, page);
        }
        setLoad('ready');
        setLoadError(null);
        await markRead();
      } catch (err) {
        if (!store.meta(target)) {
          setLoad('unavailable');
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [adapter, store, target, markRead],
  );

  useEffect(() => {
    void refresh(true);
    const timer = setInterval(() => void refresh(false), POLL_MS);
    const unsubscribe = adapter.onPrivateMessageHint?.((conversationId) => {
      if (conversationId === store.meta(target)?.conversation_id) void refresh(false);
    });
    return () => {
      clearInterval(timer);
      unsubscribe?.();
    };
  }, [adapter, refresh, store, target]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages.length]);

  const deliver = async (messageId: string, body: string) => {
    try {
      const sent = await sendWithRetry(() => adapter.sendPrivateMessage(target, body, messageId));
      store.confirmSent(target, sent);
    } catch (err) {
      store.markFailed(target, messageId, err);
    }
  };

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = draft.trim();
    if (!body) return;
    if (body.length > MAX_MESSAGE_CHARS) {
      onToast(`Messages are limited to ${MAX_MESSAGE_CHARS} characters.`, true);
      return;
    }
    const id = newMessageId();
    store.addPending(target, id, body);
    setDraft('');
    await deliver(id, body);
  };

  const retry = async (messageId: string) => {
    const body = store.pendingBody(target, messageId);
    if (body === null) return;
    store.markSending(target, messageId);
    await deliver(messageId, body);
  };

  const loadEarlier = async () => {
    const before = store.oldestCursor(target);
    if (!before) return;
    setLoadingEarlier(true);
    try {
      const page = await adapter.getConversationMessages(target, { before, limit: PAGE });
      const current = store.meta(target);
      store.mergePage(target, current ? { ...current, ...page, has_more_after: current.has_more_after } : page);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not load earlier messages', true);
    } finally {
      setLoadingEarlier(false);
    }
  };

  const counterpart = meta?.my_role === 'Host' ? 'guest' : 'host';
  const canSend = meta ? meta.can_send : load !== 'unavailable';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="messages-drawer-title"
      data-testid="private-conversation"
      className="fixed inset-0 z-50 flex justify-end bg-[#2B2320]/40 backdrop-blur-[2px]"
    >
      <div className="flex h-full w-full max-w-md flex-col pb-[var(--safe-bottom)] pt-[var(--safe-top)] sm:border-l border-[#E8E2D9] bg-white shadow-2xl">
        <div className="border-b border-[#E8E2D9] px-5 py-4">
          <div className="flex items-center justify-between">
            <h2 id="messages-drawer-title" className="font-editorial text-lg font-semibold text-[#231D1A]">
              {conversation.heading}
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close messages drawer"
              className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
          <p className="mt-1 text-xs text-[#6B625C]">
            {conversation.title}
            {target.type === 'Enquiry' ? ' · Enquiry' : ' · Booking'}
          </p>
          <div
            className="mt-2.5 flex items-center gap-1.5 rounded-lg bg-[#F4EDE4] px-2.5 py-1.5 text-[11px] font-medium text-[#6B625C]"
            data-testid="private-indicator"
          >
            <Lock className="h-3.5 w-3.5 shrink-0 text-[#1F6E4A]" aria-hidden="true" />
            <span>Private · end-to-end encrypted between you and the {counterpart}</span>
          </div>
          {meta?.my_role === 'Host' && canSend && <div className="max-h-[35vh] overflow-auto">
            <OfferForm adapter={adapter} listing={meta.listing_hash} guest={meta.guest}
              request={target.type === 'Booking' ? target.request_hash : undefined}/>
          </div>}
          {meta?.related_enquiry && (
            <button
              type="button"
              className="mt-2 text-[11px] font-medium text-[#B86B21] underline cursor-pointer"
              onClick={() =>
                onOpen({ ...conversation, target: targetOf(meta.related_enquiry!), heading: 'Earlier enquiry' })
              }
            >
              Show the enquiry before this booking
            </button>
          )}
        </div>

        <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto bg-[#FAF9F6] p-5" aria-live="polite">
          {meta?.has_more_before && (
            <div className="text-center">
              <button
                type="button"
                onClick={loadEarlier}
                disabled={loadingEarlier}
                className="text-xs font-medium text-[#B86B21] underline disabled:opacity-50 cursor-pointer"
              >
                {loadingEarlier ? 'Loading…' : 'Load earlier messages'}
              </button>
            </div>
          )}
          {load === 'synchronising' && messages.length === 0 ? (
            <p className="text-center text-xs text-[#6B625C]">Synchronising messages…</p>
          ) : load === 'unavailable' && messages.length === 0 ? (
            <div className="rounded-xl border border-[#E8E2D9] bg-white p-3 text-center text-xs text-[#6B625C]" role="alert">
              <p className="font-medium text-[#231D1A]">This conversation is unavailable right now.</p>
              <p className="mt-1">{conversationErrorText(loadError)}</p>
            </div>
          ) : messages.length === 0 ? (
            <p className="text-center text-xs text-[#6B625C]">
              {target.type === 'Enquiry'
                ? 'No messages yet. Ask the host about this place; only the two of you can read it.'
                : 'No messages yet. Only you and the ' + counterpart + ' can read this conversation.'}
            </p>
          ) : (
            messages.map((msg) => {
              const label = msg.kind ? MESSAGE_KIND_LABELS[msg.kind] : null;
              const status = STATUS_LABELS[msg.status];
              const problem = msg.status === 'undecryptable' || msg.status === 'unavailable';
              return (
                <div
                  key={msg.key}
                  className={`flex flex-col ${msg.fromMe ? 'items-end' : 'items-start'}`}
                  data-testid="private-message"
                  data-status={msg.status}
                >
                  <span className="mb-1 text-[11px] text-[#6B625C]">
                    {msg.fromMe ? 'You' : counterpart === 'host' ? 'Host' : 'Guest'}
                    {label ? ` · ${label}` : ''}
                    {' · '}
                    {new Date(msg.at / 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                  </span>
                  <div
                    className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                      problem
                        ? 'border border-dashed border-[#D9CFC2] bg-white italic text-[#6B625C]'
                        : msg.fromMe
                          ? 'bg-[#2B2320] text-white'
                          : 'border border-[#E8E2D9] bg-white text-[#231D1A]'
                    } ${msg.status === 'sending' ? 'opacity-70' : ''}`}
                  >
                    {problem ? (
                      <span className="inline-flex items-center gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                        {msg.status === 'undecryptable'
                          ? 'This message could not be decrypted or verified on this device.'
                          : 'This message has not reached this device yet.'}
                      </span>
                    ) : msg.kind === 'SpecialOffer' || msg.body?.startsWith('hh.offer.v1:') ? (
                      <span className="block space-y-1 text-xs" data-testid="private-offer-card">
                        <span className="font-semibold">
                          {msg.fromMe ? 'You sent a signed private offer' : 'Private offer received'}
                        </span>
                        <span className="block opacity-85">
                          {msg.fromMe
                            ? 'Only this guest can view and redeem this offer from the listing page.'
                            : 'Open the listing and check Special offers to inspect the discounted quote and redeem it.'}
                        </span>
                      </span>
                    ) : (
                      msg.body
                    )}
                  </div>
                  {msg.fromMe && status && (
                    <span
                      className={`mt-1 inline-flex items-center gap-1 text-[10px] ${msg.status === 'failed' ? 'text-[#B3261E]' : 'text-[#6B625C]'}`}
                      data-testid="delivery-status"
                    >
                      {status}
                      {msg.status === 'sent' && ` · delivered when the ${counterpart} is next online`}
                      {msg.status === 'failed' && msg.detail && ` · ${msg.detail}`}
                      {msg.retryable && (
                        <button
                          type="button"
                          onClick={() => void retry(msg.messageId)}
                          className="ml-1 inline-flex items-center gap-0.5 font-semibold underline cursor-pointer"
                        >
                          <RotateCcw className="h-3 w-3" aria-hidden="true" /> Retry
                        </button>
                      )}
                      {msg.status === 'failed' && !msg.retryable && (
                        <button
                          type="button"
                          onClick={() => store.discardPending(target, msg.messageId)}
                          className="ml-1 font-semibold underline cursor-pointer"
                        >
                          Dismiss
                        </button>
                      )}
                    </span>
                  )}
                </div>
              );
            })
          )}
        </div>

        {canSend ? (
          <form onSubmit={send} className="flex items-center gap-2 border-t border-[#E8E2D9] bg-white p-4">
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={`Write a private message to the ${counterpart}…`}
              maxLength={MAX_MESSAGE_CHARS}
              aria-label="Message text"
              className="flex-1 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3.5 py-2.5 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
            />
            <button
              type="submit"
              disabled={!draft.trim()}
              aria-label="Send message"
              className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#2B2320] text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] disabled:opacity-50 cursor-pointer"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
            </button>
          </form>
        ) : (
          <p className="border-t border-[#E8E2D9] bg-white p-4 text-center text-xs text-[#6B625C]" data-testid="cannot-send">
            {meta?.cannot_send_reason ?? 'New messages cannot be sent in this conversation.'}
          </p>
        )}
      </div>
    </div>
  );
}

/** A conductor error, reduced to what the person can act on (never a message body). */
function conversationErrorText(error: string | null): string {
  if (!error) return 'Try again in a moment.';
  if (/Only the listing's host/.test(error)) return 'Only the listing’s host and this guest can open it.';
  if (/could not be read|not found|Unavailable/i.test(error)) {
    return 'The listing or booking has not reached your node yet. It will appear once your node is in sync.';
  }
  return 'Your node could not reach the network. Try again in a moment.';
}
