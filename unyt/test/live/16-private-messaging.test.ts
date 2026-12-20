/**
 * Private messaging on INDEPENDENT conductors (docs/PRIVATE_MESSAGING.md), with real Unyt escrow:
 * the guest, the host, the escrow executor, a second guest and an unrelated peer each run their
 * own Holochain 0.7.1 conductor process; the executor's loop is its own OS process. Every
 * cross-party observation travelled over the network.
 *
 *   MSG 1  enquiries: a guest asks, the host replies; two guests cannot read each other's
 *          conversations; an unrelated agent cannot read either        (scenarios 1, 2, 3, 12)
 *   MSG 2  the enquiry continues into a booking; messages through request, payment and the
 *          confirmed stay; the executor and another booking's guest are refused; ledgers are
 *          untouched by messaging                                      (4, 5, 13, 14, 18)
 *   MSG 3  offline delivery: the host is offline, then the guest; delivery evidence only from
 *          the recipient; idempotent retries; concurrent sends         (6, 7, 8, 10, 11)
 *   MSG 4  both conductors restart, then one drops off the network without a clean disconnect;
 *          histories converge, identical on both sides                 (9, 19)
 *   MSG 5  cancellation: the reason is private, the history stays readable (16)
 *   MSG 6  damaged or invalid input fails safely and writes nothing    (20)
 *   MSG 7  no message text in any signal; the unrelated peer's stored DHT data holds the
 *          ciphertext (positive control) but no message, phone or address marker (12, 17)
 *
 * Scenario 15 (identity switching clears decrypted messages) is a UI property, covered by
 * ui/src/lib/messaging/conversationStore.test.ts.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, test, type TestContext } from 'node:test';
import { decode, encode } from '@msgpack/msgpack';
import type { ActionHash } from '@holochain/client';
import { authorisePayment, sendEscrowSignal, type BookingPaymentView } from '../../lib/escrow.ts';
import { startExecutorProcess, type ExecutorProcess, type Topology } from '../../lib/topology.ts';
import { raw } from '../../lib/transactor.ts';
import type { Participant } from '../../lib/stack.ts';
import { b64, balances, ctx, DAY, nowMicros, retry } from './helpers.ts';
import { hashOf, LONDON, liveTopology, measured, paymentSeen, waitFor, watch, writeNetworkReport } from './network.ts';

let net: Topology;
let executor: ExecutorProcess;
let guest2: Participant;
let stranger: Participant;

/** Fictional markers: none of them may appear in plaintext anywhere outside the two participants. */
const MARKER = 'ZEBRA-PRIVATE-7731';
const PHONE = '+44 7700 900461';
const ADDRESS = '17 Quillfeather Lane';
const SECRETS = [MARKER, PHONE, ADDRESS];
const EUR = '1';

/** Every app signal any conductor's client received during the suite. */
const signals: { who: string; payload: unknown }[] = [];

before(async () => {
  net = await liveTopology('private-messaging');
  executor = await startExecutorProcess(net, { intervalMs: 1000, log: process.env.VERBOSE ? l => console.log(`  [executor] ${l}`) : undefined });
  guest2 = await net.addNode('guest-2', 'guest-2');
  stranger = await net.addNode('stranger', 'stranger');
  for (const p of [net.guest, net.host, net.ops, guest2, stranger]) listen(p);
});
after(async () => {
  try {
    await executor?.stop();
    if (net) writeNetworkReport(net, 'private-messaging');
  } finally {
    await net?.stop();
  }
});

/** Records app signals on `p`'s client (re-attached after a restart). */
function listen(p: Participant) {
  p.hh.client.on('signal', s => {
    const payload = (s as { type?: string; value?: { payload?: unknown } }).value?.payload;
    signals.push({ who: p.name, payload });
  });
}

// ── API mirrors (coordinator/src/message.rs) ───────────────────────────────────────────────

type Target = { type: 'Enquiry'; listing_hash: ActionHash; guest: ActionHash | null } | { type: 'Booking'; request_hash: ActionHash };
type Content = { state: 'Readable'; kind: string; body: string; composed_at: number } | { state: 'Undecryptable' | 'Unavailable'; reason: string };
type View = {
  message_hash: ActionHash;
  message_id: Uint8Array;
  sender: ActionHash;
  recipient: ActionHash;
  sent_at: number;
  from_me: boolean;
  content: Content;
  delivery: { status: 'Sent' } | { status: 'Delivered' | 'Read'; at: number } | null;
  read: boolean;
  cursor: { timestamp: number; message_hash: ActionHash };
};
type Page = {
  conversation_id: ActionHash;
  my_role: 'Host' | 'Guest';
  messages: View[];
  has_more_before: boolean;
  unread_count: number;
  related_enquiry: unknown;
  can_send: boolean;
};
type Summary = { conversation_id: ActionHash; context: { type: string }; unread_count: number; message_count: number; preview: string | null };
type Sync = { new_messages: { conversation_id: ActionHash; message_hash: ActionHash; sender: ActionHash }[]; receipts_written: number; pending: number; unopenable: number };

const enquiry = (listing: ActionHash, g: ActionHash | null = null): Target => ({ type: 'Enquiry', listing_hash: listing, guest: g });
const booking = (request: ActionHash): Target => ({ type: 'Booking', request_hash: request });
const newId = () => new Uint8Array(randomBytes(16));

const send = (who: Participant, target: Target, body: string, message_id: Uint8Array = newId()) =>
  retry(`${who.name} sends`, () => who.hh.call<View>('send_private_message', { target, body, message_id }), 60, 500);
const page = (who: Participant, target: Target, limit = 100) =>
  who.hh.call<Page>('get_conversation_messages', { target, before: null, after: null, limit });
const bodies = async (who: Participant, target: Target) =>
  (await page(who, target)).messages.map(m => (m.content.state === 'Readable' ? m.content.body : `<${m.content.state}>`));
const sync = (who: Participant) => who.hh.call<Sync>('sync_private_messages');
/** Sync failures the polling helpers tolerate (a later poll retries, as the app's own polling does). Reported per test. */
const syncErrors: { who: string; ms: number; error: string }[] = [];
const t0Suite = Date.now();
const trySync = (who: Participant) =>
  sync(who).catch(e => {
    syncErrors.push({ who: who.name, ms: Date.now() - t0Suite, error: String(e instanceof Error ? e.message : e).slice(0, 240) });
    return null;
  });

/** Waits until `who` reads `body` in `target`; returns that message's view. */
async function arrives(t: TestContext, who: Participant, target: Target, body: string, timeoutMs = 180_000) {
  return waitFor(t, net, `"${body.slice(0, 32)}" reaches ${who.name}`, async () => {
    await trySync(who);
    return (await page(who, target)).messages.find(m => m.content.state === 'Readable' && m.content.body === body) ?? null;
  }, timeoutMs);
}

let listing: ActionHash;
let req: ActionHash;

// ── MSG 1 ──────────────────────────────────────────────────────────────────────────────────

test('MSG 1: a guest enquires privately, the host replies; two guests cannot read each other; strangers are refused', async t => {
  listing = hashOf(
    await net.host.hh.call('create_listing', {
      title: 'Messaging loft',
      description: 'A test listing for private messaging on independent conductors. HHT test credits only.',
      location: LONDON,
      max_guests: 4,
      currency: 'EUR',
      cancellation_policy: 'Moderate',
      property_type: 'Loft',
      nightly_price: 80,
    }),
  );
  for (const g of [net.guest, guest2, stranger]) {
    await waitFor(t, net, `listing reaches ${g.name}`, async () => (await g.hh.call('get_listing', listing)) ?? null);
  }

  // The host cannot open a conversation cold, nor enquire about its own listing.
  await assert.rejects(
    net.host.hh.call('send_private_message', { target: enquiry(listing, net.guest.key), body: 'hello', message_id: newId() }),
    /once this guest has written/,
  );
  await assert.rejects(net.host.hh.call('send_private_message', { target: enquiry(listing), body: 'hello', message_id: newId() }), /own listing/);

  await send(net.guest, enquiry(listing), `Is there parking? ${MARKER} call me on ${PHONE}`);
  await send(guest2, enquiry(listing), 'Are pets allowed? (guest 2)');
  await arrives(t, net.host, enquiry(listing, net.guest.key), `Is there parking? ${MARKER} call me on ${PHONE}`);
  await arrives(t, net.host, enquiry(listing, guest2.key), 'Are pets allowed? (guest 2)');
  await send(net.host, enquiry(listing, net.guest.key), `Yes, at ${ADDRESS}.`);
  await send(net.host, enquiry(listing, guest2.key), 'Small dogs are fine.');
  await arrives(t, net.guest, enquiry(listing), `Yes, at ${ADDRESS}.`);
  await arrives(t, guest2, enquiry(listing), 'Small dogs are fine.');

  assert.deepEqual(await bodies(net.guest, enquiry(listing)), [`Is there parking? ${MARKER} call me on ${PHONE}`, `Yes, at ${ADDRESS}.`]);
  assert.deepEqual(await bodies(guest2, enquiry(listing)), ['Are pets allowed? (guest 2)', 'Small dogs are fine.']);
  // One conversation per guest per listing: the host sees two, each guest one.
  const hostList = await net.host.hh.call<Summary[]>('get_private_conversations', { include_preview: false });
  assert.equal(hostList.filter(c => c.context.type === 'Enquiry').length, 2);
  assert.ok(hostList.every(c => c.preview === null), 'no preview unless asked for');

  // Neither guest, nor the unrelated agent, nor the executor, can open the other's conversation.
  for (const [who, target] of [
    [guest2, enquiry(listing, net.guest.key)],
    [net.guest, enquiry(listing, guest2.key)],
    [stranger, enquiry(listing, net.guest.key)],
    [net.ops, enquiry(listing, net.guest.key)],
  ] as const) {
    await assert.rejects(page(who, target), /Only the listing's host and this conversation's guest/, `${who.name} is refused`);
    await assert.rejects(who.hh.call('send_private_message', { target, body: 'intrude', message_id: newId() }), /Only the listing's host|own listing/);
  }
  assert.deepEqual(await stranger.hh.call<Summary[]>('get_private_conversations', { include_preview: true }), []);
});

// ── MSG 2 ──────────────────────────────────────────────────────────────────────────────────

test('MSG 2: the enquiry continues into a paid booking; messages flow through the confirmed stay; the executor and another guest are refused; ledgers are untouched', async t => {
  const eur = net.services.EUR;
  const checkIn = (Math.floor(nowMicros() / DAY) + 21) * DAY;
  req = hashOf(
    await retry('request booking', () =>
      net.guest.hh.call('request_booking', { listing_hash: listing, check_in: checkIn, check_out: checkIn + 3 * DAY, guests: 2, message: `We arrive late. ${MARKER}` }),
    60, 500),
  );
  await waitFor(t, net, 'booking request reaches the host', async () => (await net.host.hh.getBooking(req))?.lifecycle);
  assert.equal((await net.host.hh.getBooking(req))!.request.message, '', 'the public request carries no text');
  await arrives(t, net.host, booking(req), `We arrive late. ${MARKER}`);
  const hostPage = await page(net.host, booking(req));
  assert.equal(hostPage.messages[0].content.state === 'Readable' && hostPage.messages[0].content.kind, 'BookingRequestNote');
  assert.ok(hostPage.related_enquiry, 'the booking conversation points at the enquiry before it');
  assert.deepEqual(await bodies(net.host, enquiry(listing, net.guest.key)), [`Is there parking? ${MARKER} call me on ${PHONE}`, `Yes, at ${ADDRESS}.`], 'the enquiry stays as it was');

  await retry('host accepts with escrow', () => net.host.hh.acceptWithEscrow({ request_hash: req, escrow_service_hash: raw(eur.hash) }), 60, 500);
  await watch(net.guest, req, lc => lc.status === 'AwaitingPayment', { t0: Date.now(), timeoutMs: 180_000 });
  await send(net.guest, booking(req), 'Paying now.');
  await arrives(t, net.host, booking(req), 'Paying now.');

  const view = (await paymentSeen(t, net, net.guest, req, 'terms reach the guest')).value as BookingPaymentView;
  await authorisePayment(ctx(net.guest), view, eur.service);
  await executor.waitFor(new RegExp(`${b64(req)} → locked recorded`), { timeoutMs: 180_000 });
  await watch(net.host, req, lc => lc.status === 'Confirmed', { t0: Date.now(), timeoutMs: 180_000 });

  // Messaging during the confirmed stay moves no money.
  const locked = await balances(net, [guest2], EUR);
  await send(net.host, booking(req), `Door code is with the concierge. ${PHONE}`);
  await arrives(t, net.guest, booking(req), `Door code is with the concierge. ${PHONE}`);
  await send(net.guest, booking(req), 'Thanks, see you Friday.');
  await arrives(t, net.host, booking(req), 'Thanks, see you Friday.');
  assert.deepEqual(await balances(net, [guest2], EUR), locked, 'messages never touch the ledgers');

  // The executor holds the booking's records but is not a participant; neither is guest 2.
  for (const who of [net.ops, guest2, stranger]) {
    await assert.rejects(page(who, booking(req)), /Only the listing's host and this conversation's guest/, `${who.name} is refused`);
    await assert.rejects(who.hh.call('send_private_message', { target: booking(req), body: 'intrude', message_id: newId() }), /Only the listing's host/);
  }
  assert.deepEqual(await bodies(net.guest, booking(req)), [
    `We arrive late. ${MARKER}`,
    'Paying now.',
    `Door code is with the concierge. ${PHONE}`,
    'Thanks, see you Friday.',
  ]);
});

// ── MSG 3 ──────────────────────────────────────────────────────────────────────────────────

test('MSG 3: offline host, then offline guest; delivery evidence only from the recipient; retries and concurrent sends neither lose nor duplicate', async t => {
  t.after(() => { for (const e of syncErrors.splice(0)) t.diagnostic(`sync error (${e.who}, +${e.ms} ms): ${e.error}`); });
  await net.stopNode('host');
  const sent = await send(net.guest, booking(req), 'Sent while you were offline');
  assert.deepEqual(sent.delivery, { status: 'Sent' }, 'publishing is not delivery');
  // A retry with the same logical id returns the same message, written once.
  const retried = await send(net.guest, booking(req), 'Sent while you were offline', sent.message_id);
  assert.equal(b64(retried.message_hash), b64(sent.message_hash));
  await new Promise(r => setTimeout(r, 3000));
  const stillSent = (await page(net.guest, booking(req))).messages.find(m => b64(m.message_hash) === b64(sent.message_hash))!;
  assert.deepEqual(stillSent.delivery, { status: 'Sent' }, 'no delivery evidence while the host is offline');

  measured(t, net, 'host conductor restart (MSG 3)', await net.startNode('host'));
  listen(net.host);
  await arrives(t, net.host, booking(req), 'Sent while you were offline', 300_000);
  const { value: delivered } = await waitFor(t, net, 'delivery receipt reaches the guest', async () => {
    // The host's app keeps polling sync_private_messages (it writes the Delivered receipt). A sync that
    // failed while the message was already readable would otherwise never be retried by this test.
    await trySync(net.host);
    const m = (await page(net.guest, booking(req))).messages.find(x => b64(x.message_hash) === b64(sent.message_hash));
    return m?.delivery?.status === 'Delivered' || m?.delivery?.status === 'Read' ? m : null;
  }, 240_000);
  assert.ok(delivered.delivery && 'at' in delivered.delivery);

  // Read receipts are opt-in: marking read without one leaves the sender at Delivered.
  const unread = (await page(net.host, booking(req))).messages.filter(m => !m.from_me && !m.read).map(m => m.message_hash);
  assert.ok(unread.some(h => b64(h) === b64(sent.message_hash)));
  await net.host.hh.call('mark_conversation_read', { target: booking(req), messages: unread, send_read_receipt: false });
  assert.equal((await page(net.host, booking(req))).unread_count, 0);
  await new Promise(r => setTimeout(r, 3000));
  const afterRead = (await page(net.guest, booking(req))).messages.find(x => b64(x.message_hash) === b64(sent.message_hash))!;
  assert.equal(afterRead.delivery?.status, 'Delivered');

  // The guest goes offline; the host replies; the guest comes back and retrieves it.
  await net.stopNode('guest');
  await send(net.host, booking(req), 'Replying while you are offline');
  measured(t, net, 'guest conductor restart (MSG 3)', await net.startNode('guest'));
  listen(net.guest);
  await arrives(t, net.guest, booking(req), 'Replying while you are offline', 300_000);

  // Concurrent sends from both sides: both kept, in the same order on both conductors.
  await Promise.all([send(net.guest, booking(req), 'Concurrent from the guest'), send(net.host, booking(req), 'Concurrent from the host')]);
  await arrives(t, net.host, booking(req), 'Concurrent from the guest');
  await arrives(t, net.guest, booking(req), 'Concurrent from the host');
  const g = await page(net.guest, booking(req));
  const h = await page(net.host, booking(req));
  assert.deepEqual(g.messages.map(m => b64(m.message_hash)), h.messages.map(m => b64(m.message_hash)), 'one order on both sides');
  const ids = g.messages.map(m => b64(m.message_hash));
  assert.equal(new Set(ids).size, ids.length, 'no message appears twice');
  assert.equal(g.messages.filter(m => m.content.state === 'Readable' && m.content.body === 'Sent while you were offline').length, 1);
});

// ── MSG 4 ──────────────────────────────────────────────────────────────────────────────────

test('MSG 4: both conductors restart and recover the history; a node that drops off without a clean disconnect converges', async t => {
  const beforeGuest = (await page(net.guest, booking(req))).messages.map(m => b64(m.message_hash));
  for (const n of ['guest', 'host']) await net.stopNode(n);
  for (const n of ['host', 'guest']) measured(t, net, `${n} conductor restart (MSG 4)`, await net.startNode(n));
  listen(net.guest);
  listen(net.host);
  const { value: recovered } = await waitFor(t, net, 'guest reads its history after the restart', async () => {
    const p = await page(net.guest, booking(req)).catch(() => null);
    return p && p.messages.length >= beforeGuest.length ? p : null;
  }, 240_000);
  assert.deepEqual(recovered.messages.map(m => b64(m.message_hash)), beforeGuest, 'the same history, in the same order');
  await waitFor(t, net, 'host reads the same history after the restart', async () => {
    const p = await page(net.host, booking(req)).catch(() => null);
    return p && JSON.stringify(p.messages.map(m => b64(m.message_hash))) === JSON.stringify(beforeGuest) ? p : null;
  }, 240_000);
  assert.ok(recovered.messages.every(m => m.content.state === 'Readable'), 'every message still opens');

  // The guest vanishes from the network (SIGSTOP) while the host writes, then returns.
  net.pauseNode('guest');
  await send(net.host, booking(req), 'Written while your node was unreachable');
  await new Promise(r => setTimeout(r, 5000));
  net.resumeNode('guest');
  // A frozen node keeps its stale view and is not republished to: it catches up by gossip, which
  // after a dropped relay connection took minutes in practice (docs/PRIVATE_MESSAGING.md). The
  // bound is generous; the measured time is reported.
  await arrives(t, net.guest, booking(req), 'Written while your node was unreachable', 600_000);
  const g = (await page(net.guest, booking(req))).messages.map(m => b64(m.message_hash));
  await waitFor(t, net, 'host and guest converge on one history', async () =>
    JSON.stringify((await page(net.host, booking(req))).messages.map(m => b64(m.message_hash))) === JSON.stringify(g) || null,
  );
});

// ── MSG 5 ──────────────────────────────────────────────────────────────────────────────────

test('MSG 5: a cancellation reason travels privately and the conversation stays readable afterwards', async t => {
  const checkIn = (Math.floor(nowMicros() / DAY) + 40) * DAY;
  const plain = hashOf(
    await retry('request (plain)', () =>
      guest2.hh.call('request_booking', { listing_hash: listing, check_in: checkIn, check_out: checkIn + 2 * DAY, guests: 1, message: '' }),
    60, 500),
  );
  await waitFor(t, net, 'plain request reaches the host', async () => (await net.host.hh.getBooking(plain))?.lifecycle);
  await retry('plain accept', () => net.host.hh.call('respond_to_booking', { request_hash: plain, decision: 'Accepted', note: 'Welcome!' }), 60, 500);
  await arrives(t, guest2, booking(plain), 'Welcome!');
  await watch(guest2, plain, lc => lc.status === 'AcceptedNoEscrow' || lc.status === 'Confirmed', { t0: Date.now(), timeoutMs: 180_000 });
  await retry('guest 2 cancels', () => guest2.hh.call('cancel_booking', { booking_request_hash: plain, reason: `Family emergency, reach me on ${PHONE}` }), 60, 500);
  await arrives(t, net.host, booking(plain), `Family emergency, reach me on ${PHONE}`);
  const resp = await waitFor(t, net, 'the cancellation reaches the host', async () => {
    const b = await net.host.hh.getBooking(plain);
    return b?.lifecycle?.status === 'Cancelled' ? b : null;
  });
  t.diagnostic(`net cancelled booking status ${resp.value.lifecycle?.status}`);
  const hostPage = await page(net.host, booking(plain));
  assert.deepEqual(
    hostPage.messages.map(m => (m.content.state === 'Readable' ? [m.content.kind, m.content.body] : null)),
    [
      ['AcceptanceNote', 'Welcome!'],
      ['CancellationReason', `Family emergency, reach me on ${PHONE}`],
    ],
  );
  // After cancellation both may still read, and still write (within the window).
  await send(net.host, booking(plain), 'Sorry to hear that; refunds are automatic.');
  await arrives(t, guest2, booking(plain), 'Sorry to hear that; refunds are automatic.');
});

// ── MSG 6 ──────────────────────────────────────────────────────────────────────────────────

test('MSG 6: invalid input fails safely and writes nothing', async () => {
  const before = (await page(net.guest, booking(req))).messages.length;
  await assert.rejects(net.guest.hh.call('send_private_message', { target: booking(req), body: 'x'.repeat(2001), message_id: newId() }), /2000/);
  await assert.rejects(net.guest.hh.call('send_private_message', { target: booking(req), body: '   ', message_id: newId() }), /empty/);
  await assert.rejects(net.guest.hh.call('send_private_message', { target: booking(req), body: 'bad id', message_id: new Uint8Array(5) }), /16 bytes|message id/i);
  // A hash that is no booking request: refused, nothing written.
  await assert.rejects(net.guest.hh.call('send_private_message', { target: booking(listing), body: 'wrong target', message_id: newId() }));
  // A cursor that names no message, and a mark-read of someone else's message, change nothing.
  await net.guest.hh.call('mark_conversation_read', { target: booking(req), messages: [listing], send_read_receipt: true });
  assert.equal((await page(net.guest, booking(req))).messages.length, before);
});

// ── MSG 7 ──────────────────────────────────────────────────────────────────────────────────

test('MSG 7: no message text in any signal; the unrelated peer holds the ciphertext but no plaintext marker', async t => {
  // Signals carried hints only.
  const hints = signals.filter(s => (s.payload as { type?: string } | undefined)?.type === 'PrivateMessageHint');
  t.diagnostic(`net signals observed: ${signals.length}, private message hints: ${hints.length}`);
  assert.ok(hints.length > 0, 'online recipients received hash-only hints');
  const signalBytes = Buffer.from(encode(signals.map(s => s.payload), { ignoreUndefined: true }));
  for (const s of SECRETS) assert.ok(!signalBytes.includes(Buffer.from(s)), `no signal contains ${s}`);
  for (const h of hints) {
    assert.deepEqual(Object.keys(h.payload as object).sort(), ['conversation_id', 'from', 'message_hash', 'type'], 'a hint carries hashes only');
  }

  // Positive control: one sealed message as the unrelated peer fetches it from the DHT.
  const sealedHash = (await page(net.guest, booking(req))).messages.find(m => m.content.state === 'Readable' && m.content.body.includes(MARKER))!.message_hash;
  const { value: record } = await waitFor(t, net, 'the stranger fetches a sealed message record', async () =>
    (await stranger.hh.call<{ entry: { Present?: { entry: Uint8Array } } } | null>('get_listing', sealedHash).catch(() => null)) ?? null,
  );
  const entry = decode(record.entry.Present!.entry) as { sealed: { nonce: Uint8Array; encrypted_data: Uint8Array }; content_commitment: Uint8Array };
  const ciphertext = entry.sealed.encrypted_data;
  assert.ok(ciphertext.length > 32 && entry.content_commitment.length === 39);

  const node = net.nodeOf(stranger);
  const cells = (await node.conductor.admin.listApps({})).flatMap(a =>
    Object.values(a.cell_info).flat().flatMap(c => ('value' in c && 'cell_id' in (c.value as object) ? [(c.value as { cell_id: [Uint8Array, Uint8Array] }).cell_id] : [])),
  );
  const hhCell = cells.find(c => b64(c[0]) === net.holohomesDnaHash)!;
  assert.ok(hhCell, "the stranger's HoloHomes cell");
  const { value: held } = await waitFor(t, net, "the stranger's stored DHT data includes the sealed message", async () => {
    const dump = Buffer.from(encode(await node.conductor.admin.dumpFullState({ cell_id: hhCell }), { ignoreUndefined: true }));
    return dump.includes(Buffer.from(ciphertext)) && dump.includes(Buffer.from(entry.content_commitment)) ? dump : null;
  }, 240_000);
  t.diagnostic(`net stranger full state: ${held.length} bytes, holds the ciphertext and the commitment`);
  for (const s of SECRETS) assert.ok(!held.includes(Buffer.from(s)), `the stranger's stored data does not contain ${s}`);
  // The public booking records it holds carry no free text either.
  assert.ok(!held.includes(Buffer.from('We arrive late')), 'the request note is not public');
  assert.ok(!held.includes(Buffer.from('Family emergency')), 'the cancellation reason is not public');
});

// ── MSG 8 ──────────────────────────────────────────────────────────────────────────────────

/** Arrival information and dispute markers (fictional), for the integrated privacy scan. */
const ARRIVAL = {
  street: 'Wendleberry Crescent (privacy scan)',
  instructions: 'Lift to floor 9, KESTREL door',
  code: 'Door code 90417 KESTREL-ACCESS',
  lat: 51.5481237,
  lng: -0.1423871,
};
const DISPUTE_DETAIL = 'QUOKKA-DISPUTE-5521 the boiler failed';

/** A cell's full stored state as bytes: msgpack (the binary form) and JSON (decimal text). */
async function heldState(p: Participant, dnaHash: string) {
  const node = net.nodeOf(p);
  const apps = await node.conductor.admin.listApps({});
  const cells = apps.flatMap(a =>
    Object.values(a.cell_info).flat().flatMap(c => ('value' in c && 'cell_id' in (c.value as object) ? [(c.value as { cell_id: [Uint8Array, Uint8Array] }).cell_id] : [])),
  );
  const mine = cells.filter(c => b64(c[0]) === dnaHash && b64(c[1]) === b64(p.key));
  assert.equal(mine.length, 1, `${p.name}'s cell of ${dnaHash.slice(0, 12)}`);
  const dump = await node.conductor.admin.dumpFullState({ cell_id: mine[0] });
  return Buffer.concat([Buffer.from(encode(dump, { ignoreUndefined: true })), Buffer.from(JSON.stringify(dump, (_k, v) => (typeof v === 'bigint' ? String(v) : v)))]);
}

test('MSG 8 (integrated privacy): arrival information and dispute details reach only the booking parties; the executor, another guest and an unrelated peer hold ciphertext but no address, coordinates, code, instructions or dispute details', async t => {
  const eur = net.services.EUR;
  const privateListing = hashOf(
    await net.host.hh.call('create_listing', {
      title: 'Privacy scan loft',
      description: 'Integrated privacy regression listing. HHT test credits only.',
      exact_location: { lat: ARRIVAL.lat, lng: ARRIVAL.lng },
      private_details: {
        street_address: ARRIVAL.street,
        property_number: '41',
        unit: '',
        postcode: 'NW5 9ZZ',
        locality: 'London',
        country: 'United Kingdom',
        arrival_instructions: ARRIVAL.instructions,
        parking_instructions: '',
        directions: '',
        address_release: 'OnConfirmation',
      },
      access_details: { access_instructions: ARRIVAL.code, release_hours_before_check_in: 720 },
      max_guests: 2,
      currency: 'EUR',
      cancellation_policy: 'Moderate',
      property_type: 'Loft',
      nightly_price: 75,
    }),
  );
  // The public listing carries only the public area.
  const { value: found } = await waitFor(t, net, 'the private listing reaches the stranger (public area only)', async () =>
    (await stranger.hh.call<{ matches: { listing_hash: ActionHash; listing: Record<string, unknown> }[] }>('search_listings', { center: { lat: ARRIVAL.lat, lng: ARRIVAL.lng }, radius_km: 10, method: 'Both' })).matches.find(
      m => b64(m.listing_hash) === b64(privateListing),
    ) ?? null,
  );
  const publicListing = JSON.stringify(found.listing);
  for (const s of [ARRIVAL.street, ARRIVAL.instructions, ARRIVAL.code, String(ARRIVAL.lat), String(ARRIVAL.lng)]) assert.ok(!publicListing.includes(s), `the public listing does not carry ${s}`);

  // A paid booking: the address and code are delivered, sealed, to the guest only.
  const checkIn = (Math.floor(nowMicros() / DAY) + 9) * DAY;
  // The stranger seeing the listing says nothing about the guest's node: a full-arc node reads
  // only what it holds itself (RESTART_RECOVERY.md, section 3.5), so wait on the guest's.
  // request_booking then retries "Listing not found" on its own, bounded (holoHomesRetryPolicy).
  await waitFor(t, net, 'the private listing reaches the guest', async () => (await net.guest.hh.call('get_listing', privateListing)) ?? null);
  const r = hashOf(await net.guest.hh.call('request_booking', { listing_hash: privateListing, check_in: checkIn, check_out: checkIn + 2 * DAY, guests: 1, message: '' }));
  await waitFor(t, net, 'privacy-scan request reaches the host', async () => (await net.host.hh.getBooking(r))?.lifecycle);
  await retry('accept (privacy scan)', () => net.host.hh.acceptWithEscrow({ request_hash: r, escrow_service_hash: raw(eur.hash) }), 60, 500);
  const v = (await paymentSeen(t, net, net.guest, r, 'privacy-scan terms reach the guest')).value as BookingPaymentView;
  await authorisePayment(ctx(net.guest), v, eur.service);
  await executor.waitFor(new RegExp(`${b64(r)} → locked recorded`), { timeoutMs: 180_000 });
  const { value: info } = await waitFor(t, net, 'sealed arrival information reaches the guest', async () => {
    await net.guest.hh.call('ask_host_for_arrival_info', r).catch(() => null);
    const i = await net.guest.hh.call<{ address: { state: string; info?: { street_address: string } }; access: { state: string; info?: { access_instructions: string } } }>('get_arrival_info', r);
    return i.address.state === 'Delivered' && i.access.state === 'Delivered' ? i : null;
  }, 240_000);
  assert.equal(info.address.info!.street_address, ARRIVAL.street);
  assert.equal(info.access.info!.access_instructions, ARRIVAL.code);
  for (const who of [net.ops, guest2, stranger]) {
    await assert.rejects(who.hh.call('get_arrival_info', r), /Only the booking's guest/, `${who.name} cannot read the arrival information`);
  }

  // The host hides the property (status Archived). New guests no longer find it; this booking's
  // guest keeps its arrival information and its private conversation with the host.
  const latest = (await net.host.hh.call('get_listing', privateListing)) as { signed_action: { hashed: { hash: ActionHash } } };
  await net.host.hh.call('update_listing', {
    original_listing_hash: privateListing,
    previous_listing_hash: latest.signed_action.hashed.hash,
    title: 'Privacy scan loft',
    description: 'Integrated privacy regression listing. HHT test credits only.',
    max_guests: 2,
    status: 'Archived',
    nightly_price: 75,
  });
  await waitFor(t, net, 'the hidden property leaves the stranger\'s search', async () => {
    const m = (await stranger.hh.call<{ matches: { listing_hash: ActionHash }[] }>('search_listings', { center: { lat: ARRIVAL.lat, lng: ARRIVAL.lng }, radius_km: 10, method: 'Both' })).matches;
    return !m.some(x => b64(x.listing_hash) === b64(privateListing)) || null;
  }, 240_000);
  const stillHeld = await net.guest.hh.call<{ address: { state: string }; access: { state: string } }>('get_arrival_info', r);
  assert.deepEqual([stillHeld.address.state, stillHeld.access.state], ['Delivered', 'Delivered'], 'hiding keeps authorised arrival information');
  await send(net.guest, booking(r), 'Is the property still available for our dates?');
  await arrives(t, net.host, booking(r), 'Is the property still available for our dates?');
  await send(net.host, booking(r), 'Yes, your booking is unaffected.');
  await arrives(t, net.guest, booking(r), 'Yes, your booking is unaffected.');

  // A dispute: the category is public, the details are a private message.
  const locked = (await paymentSeen(t, net, net.guest, r, 'privacy-scan lock reaches the guest', x => x.state.payment_status === 'FundsLocked')).value;
  await sendEscrowSignal(ctx(net.guest), locked, 'dispute', DISPUTE_DETAIL, 'cleanliness');
  await arrives(t, net.host, booking(r), DISPUTE_DETAIL);
  // The executor can see Disputed (from the Unyt instruction) before the HoloHomes event that
  // mirrors it arrives: wait for the public event itself, then check what it says.
  const disputed = await waitFor(t, net, 'the executor holds the public dispute event', async () => {
    const x = await net.ops.hh.getBookingPayment(r);
    const opened = x?.events.find(e => typeof e.event.kind === 'object' && 'DisputeOpened' in e.event.kind);
    return opened ? { x, opened } : null;
  }, 240_000);
  assert.deepEqual(disputed.value.opened.event.kind, { DisputeOpened: { reason: 'cleanliness' } }, 'the public event names the category only');
  assert.ok(!JSON.stringify(disputed.value.x?.events).includes('QUOKKA'), 'no dispute detail on any public event');

  // Positive control: the executor and the stranger hold the guest's sealed arrival delivery.
  const markers = [ARRIVAL.street, ARRIVAL.instructions, ARRIVAL.code, DISPUTE_DETAIL, 'QUOKKA-DISPUTE-5521'];
  const coordinateBytes = [ARRIVAL.lat, ARRIVAL.lng].map(x => Buffer.from(encode(x)));
  for (const who of [net.ops, guest2, stranger]) {
    const { value: held } = await waitFor(t, net, `${who.name}'s stored data holds this booking's records`, async () => {
      const h = await heldState(who, net.holohomesDnaHash);
      return h.includes(Buffer.from(b64(r))) || h.includes(Buffer.from(r)) ? h : null;
    }, 240_000);
    for (const m of markers) assert.ok(!held.includes(Buffer.from(m)), `${who.name}'s HoloHomes data does not contain "${m}"`);
    // The messaging markers too, for the two that never took part in those conversations (guest 2
    // wrote one of them itself in MSG 5).
    if (who !== guest2) for (const m of SECRETS) assert.ok(!held.includes(Buffer.from(m)), `${who.name}'s HoloHomes data does not contain "${m}"`);
    for (const [i, c] of coordinateBytes.entries()) assert.ok(!held.includes(c), `${who.name}'s HoloHomes data does not contain the exact ${i ? 'longitude' : 'latitude'}`);
    for (const x of [ARRIVAL.lat, ARRIVAL.lng]) assert.ok(!held.includes(Buffer.from(String(x))), `${who.name}'s HoloHomes data does not contain ${x} as text`);
    const unyt = await heldState(who, net.unytDnaHash);
    for (const m of [DISPUTE_DETAIL, 'QUOKKA-DISPUTE-5521', ARRIVAL.code, ARRIVAL.street]) assert.ok(!unyt.includes(Buffer.from(m)), `${who.name}'s Unyt data does not contain "${m}"`);
    t.diagnostic(`net privacy scan ${who.name}: HoloHomes ${held.length} bytes, Unyt ${unyt.length} bytes, no marker`);
  }
  // The guest's own conductor holds the plaintext only because it opened its deliveries: the scan
  // detects plaintext when it is there (positive control for the scanner itself).
  const guestHeld = await heldState(net.guest, net.holohomesDnaHash);
  t.diagnostic(`net privacy scan guest (control): ${guestHeld.length} bytes; plaintext street present in guest's own state: ${guestHeld.includes(Buffer.from(ARRIVAL.street))}`);
  const hostHeld = await heldState(net.host, net.holohomesDnaHash);
  assert.ok(hostHeld.includes(Buffer.from(ARRIVAL.street)) || hostHeld.includes(Buffer.from(ARRIVAL.code)), "control: the host's own private entries contain the plaintext, so the scanner would find it");
});
