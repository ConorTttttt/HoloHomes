/**
 * Helpers for the live tests. These run the real released Unyt hApp and the real HoloHomes hApp
 * on a private local conductor; nothing here is mocked.
 */
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ActionHash } from '@holochain/client';
import { collectPayouts, escrowHistory, runExecutorPass, type BookingPaymentView, type EscrowContext } from '../../lib/escrow.ts';
import { retry, sleep, startStack, until, type Participant, type Stack } from '../../lib/stack.ts';
import { b64, raw, subAmounts, unitAmount, type B64 } from '../../lib/transactor.ts';

export const DAY = 86_400_000_000; // micros

/** What these helpers need of a test network: a single-conductor `Stack` or a multi-conductor `Topology`. */
export type EscrowNet = Pick<Stack, 'host' | 'guest' | 'ops' | 'service' | 'serviceHash'>;
export const nowMicros = () => Date.now() * 1000;

export async function liveStack(label: string): Promise<Stack> {
  const root = process.env.HC_TMP ?? os.tmpdir();
  const dataDir = mkdtempSync(path.join(root, `hh-unyt-${label}-`));
  const stack = await startStack({ dataDir, log: process.env.VERBOSE ? m => console.log(`[${label}] ${m}`) : undefined });
  return stack;
}

const hashOf = (record: unknown): ActionHash => (record as { signed_action: { hashed: { hash: ActionHash } } }).signed_action.hashed.hash;

export async function createCottage(
  host: Participant,
  opts: { title?: string; policy?: 'Flexible' | 'Moderate' | 'Strict'; currency?: 'GBP' | 'EUR' | 'USD'; nightly?: number } = {},
) {
  const record = await host.hh.call('create_listing', {
    title: opts.title ?? 'Example HoloHomes Cottage',
    description: 'A test listing on the HoloHomes Test network. Prices are in HHT test credits.',
    location: { lat: 51.5072, lng: -0.1276 },
    max_guests: 4,
    nightly_price: opts.nightly ?? 50,
    currency: opts.currency ?? 'GBP', // escrow settles in its HHT unit, 1 HHT-GBP per GBP
    cancellation_policy: opts.policy ?? 'Flexible',
    property_type: 'Cottage',
  });
  return hashOf(record);
}

/** Guest requests `nights` nights starting `startInDays` from now; host accepts with escrow. */
export async function requestAndAccept(
  stack: EscrowNet,
  listing: ActionHash,
  opts: { guest?: Participant; startInDays?: number; nights?: number; startAt?: number; serviceHash?: B64 } = {},
) {
  const guest = opts.guest ?? stack.guest;
  const checkIn = opts.startAt ?? Math.floor(nowMicros() / DAY + (opts.startInDays ?? 10)) * DAY;
  const checkOut = checkIn + (opts.nights ?? 3) * DAY;
  const request = hashOf(
    await retry('request booking', () =>
      guest.hh.call('request_booking', { listing_hash: listing, check_in: checkIn, check_out: checkOut, guests: 2, message: 'live test' }),
    ),
  );
  const accepted = await retry('host accepts with escrow', () =>
    stack.host.hh.acceptWithEscrow({ request_hash: request, escrow_service_hash: raw(opts.serviceHash ?? stack.serviceHash) }),
  );
  return { request, accepted, checkIn, checkOut, guest };
}

/** The booking's payment view as `who` sees it, once `ready` holds. */
export function paymentView(who: Participant, request: ActionHash, ready: (v: BookingPaymentView) => boolean = () => true) {
  return until(`payment view for ${who.name}`, async () => {
    const v = await who.hh.getBookingPayment(request);
    return v && ready(v) ? v : null;
  });
}

export const ctx = (p: Participant): EscrowContext => ({ hh: p.hh, unyt: p.unyt });

/** Runs executor passes until the booking shows `outcome` as its last outcome. */
export async function executeUntil(stack: EscrowNet, request: ActionHash, outcome: string, resolutions?: Map<string, string>) {
  return until(`escrow outcome ${outcome}`, async () => {
    await runExecutorPass({ ...ctx(stack.ops), service: stack.service }, { resolutions });
    const v = await stack.ops.hh.getBookingPayment(request);
    return v?.state.last_outcome === outcome ? v : null;
  });
}

/** A participant's ledger balance in one HHT unit (default "0", HHT-GBP). */
export async function balance(p: Participant, unit = '0'): Promise<string> {
  return unitAmount((await p.unyt.getLedger()).balance, unit);
}

export async function balances(stack: EscrowNet, extra: Participant[] = [], unit = '0') {
  const out: Record<string, string> = {};
  for (const p of [stack.host, stack.guest, stack.ops, ...extra]) out[p.name] = await balance(p, unit);
  return out;
}

/** Ledger changes in `unit` since `before`, as plain numbers (exact here: all test amounts are whole HHT). */
export async function delta(stack: EscrowNet, before: Record<string, string>, extra: Participant[] = [], unit = '0') {
  const now = await balances(stack, extra, unit);
  return Object.fromEntries(Object.keys(now).map(k => [k, Number(subAmounts(now[k], before[k] ?? '0'))]));
}

/** Collects every payout addressed to these participants (receivers must collect on Unyt). */
export async function collectAll(ps: Participant[], expect = 1) {
  for (const p of ps) {
    let got = 0;
    await until(`${p.name} collects`, async () => {
      got += (await collectPayouts(p.unyt)).length;
      return got >= expect || null;
    });
  }
}

export { b64, escrowHistory, retry, sleep, until, type B64 };
