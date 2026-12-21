/**
 * Escrow recovery for HoloHomes bookings: what the pinned Unyt runtime lets anyone recover, how
 * the executor resumes interrupted work, and what each participant can verify on their own.
 *
 * Browser- and Node-safe. Pure functions here are shared by the executor service, the UI and the
 * tests; the few functions that call a conductor take an `EscrowContext`.
 *
 * Ground rules (docs/ESCROW_RECOVERY.md):
 * - Money is evidenced only by Unyt RAVEs, re-read from Unyt and checked against the terms.
 *   A HoloHomes event, a local log or UI state is never proof that money moved.
 * - Before retrying a financial operation, look for its RAVE first.
 * - Nothing here moves money except by running the agreement as its one authorised executor,
 *   where the Rhai script decides what (if anything) is due.
 * - An executor that has not been seen is "unavailable", never "gone": absence proves nothing.
 *
 * Capability facts, verified against unyt-sandbox v1.0.0-dev.1 (docs/UNYT_RECOVERY_CAPABILITIES.md):
 * - `ExecutorRules` is `Any | AuthorizedExecutor(one key)`, and a `locked` output is refused under
 *   `Any`, so a lock has exactly one possible executor, fixed when the agreement was created.
 * - Parked links can only be deleted (unparked) by the executor they were parked to.
 * - Updating a Smart Agreement creates a new agreement hash; the lock stays with the old one.
 * - The only time a script sees is the executor's own action time (author-attested).
 * So no participant or secondary executor can release a lock, and this module never offers to.
 */
import type { AgentPubKey } from '@holochain/client';
import {
  CLOSED_OUTCOMES,
  collectIncoming,
  findOrphanPayment,
  isV2Terms,
  spendStanding,
  guestShareOfLock,
  lateHostOrNull,
  paidTo,
  readEscrowExecution,
  retryTransientCommit,
  verifyExecution,
  type BookingPaymentView,
  type BookingViewWithLifecycle,
  type EscrowContext,
  type EscrowExecution,
} from './escrow.ts';
import { addAmounts, amountEq, b64, fromMicros, raw, toMicros, unitAmount, type B64, type UnytTransaction } from './transactor.ts';

// ── Agreement versions and their recovery profile ──────────────────────────────────────────

/**
 * How an escrow agreement can be recovered, by template version. There is one version today: the
 * runtime offers nothing a newer template could use for independent recovery (see the matrix), so
 * no recovery-enabled template exists, and existing agreements keep their exact meaning.
 */
export interface RecoveryProfile {
  template: string;
  template_version: string;
  /** Who can run the agreement, and so release a lock. */
  method: 'original_executor_only';
  participant_recovery: false;
  secondary_executor: false;
  /** What a participant can do without the executor. */
  participant_capabilities: string[];
  limitations: string[];
}

export const LEGACY_ESCROW_PROFILE: RecoveryProfile = {
  template: 'holohomes_booking_escrow',
  template_version: 'v1',
  method: 'original_executor_only',
  participant_recovery: false,
  secondary_executor: false,
  participant_capabilities: [
    'verify every escrow execution on Unyt against the booking terms',
    'check whether your own payment is still parked or was taken into the escrow',
    'collect (write the receipt for) any payout addressed to you',
    're-send a cancellation, checkout or dispute instruction',
  ],
  limitations: [
    'Only the executor named in the agreement can lock, settle, refund or return money. Unyt allows one executor per agreement and fixes it when the agreement is created.',
    'A payment parked but not yet locked can only be returned by that executor. Unyt lets only the executor it was parked to unpark it.',
    'There is no participant timeout: the agreement can only see time through the executor’s own runs.',
    'If the executor never returns, locked funds stay locked. Nothing in the current Unyt release can release them.',
  ],
};

/** Recovery profile for booking agreements v2 (`holohomes_booking_escrow_v2`). */
export const V2_ESCROW_PROFILE: RecoveryProfile = {
  template: 'holohomes_booking_escrow_v2',
  template_version: 'v2',
  method: 'original_executor_only',
  participant_recovery: false,
  secondary_executor: false,
  participant_capabilities: [
    'verify every multi-phase v2 escrow execution (lock, accommodation settlement, deposit inspection, claim, dispute) on Unyt against signed terms',
    'check whether your own payment is still parked, inside the lock grace window, or taken into escrow',
    'resume recording an already-parked PaymentAuthorised event without paying twice',
    'collect (write the receipt for) each payout RAVE addressed to you independently and idempotently',
    're-send a cancellation, checkout, dispute, deposit release, deposit claim or accept-claim instruction',
  ],
  limitations: [
    'Only the executor identity named in the agreement can lock, settle accommodation, release/claim deposits, refund or return money. Restarting that executor with the SAME identity recovers all pending work; failover to a DIFFERENT executor key is unsupported by pinned Unyt.',
    'A payment parked but not yet locked can only be returned by the named executor. Unyt lets only the executor it was parked to unpark it.',
    'Automatic deposit release after inspection_ends and claim settlement after claim_response_until rely on the named executor running on time (no participant timeout exists in pinned Unyt).',
    'If the named executor permanently disappears, locked funds (including held deposits) remain locked.',
  ],
};

/** The recovery profile matching the booking agreement version (v1 legacy or v2). */
export const recoveryProfileFor = (view: BookingPaymentView): RecoveryProfile =>
  isV2Terms(view.terms) ? V2_ESCROW_PROFILE : LEGACY_ESCROW_PROFILE;

// ── Reading the authoritative escrow record ─────────────────────────────────────────────────

/** A RAVE of the booking's agreement, with what independent checks found. */
export type VerifiedExecution = EscrowExecution & {
  problems: string[];
  /** The agent that authored the RAVE (must be the terms' executor). */
  executor: B64 | null;
  /** Sum of the parked guest payments this run consumed, in the booking's unit. */
  paid_in: string;
  /** Allocation totals by receiver, from the allocations themselves (not the script's report). */
  allocated: { host: string; guest: string; fee: string; other: string };
};

/** The parked payments a RAVE consumed, in `unit`, read from its recorded inputs. */
export function consumedPayments(tx: UnytTransaction, unit: string): string {
  const rave = (tx.details as { RAVE?: { required_inputs?: { consumed_inputs?: unknown } } } | undefined)?.RAVE;
  const consumed = rave?.required_inputs?.consumed_inputs as Record<string, unknown> | undefined;
  const list = consumed?.guest_spender_allocations;
  const items = Array.isArray(list) ? list : list ? [list] : [];
  let total = 0n;
  for (const item of items) {
    const data = (item as { data?: { amount?: Record<string, string> } })?.data ?? (item as { amount?: Record<string, string> });
    total += toMicros(unitAmount(data?.amount, unit));
  }
  return fromMicros(total);
}

/** Every RAVE of the booking's agreement, oldest first, with its author, inputs and checks. */
export async function verifiedHistory(ctx: Pick<EscrowContext, 'unyt'>, view: BookingPaymentView, agreement: B64 | null = view.state.unyt_agreement): Promise<VerifiedExecution[]> {
  if (!agreement) return [];
  const txs = await ctx.unyt.call<UnytTransaction[]>('get_raves_for_smart_agreement', raw(agreement));
  return verifyTransactions(view, txs);
}

/** Pure part of [`verifiedHistory`]: checks RAVE transactions against the booking's terms. */
export function verifyTransactions(view: BookingPaymentView, txs: UnytTransaction[]): VerifiedExecution[] {
  const unit = String(view.terms.unit_index);
  const executor = b64(view.terms.executor);
  const out: VerifiedExecution[] = [];
  // A RAVE read twice (two reads merged, or a DHT read that returns a duplicate) is one
  // execution: counting it twice would double a payout or a lock in the accounting.
  const seen = new Set<B64>();
  for (const tx of txs) {
    const id = b64(tx.id as B64 | Uint8Array);
    if (seen.has(id)) continue;
    seen.add(id);
    const ex = readEscrowExecution(tx);
    if (!ex) continue;
    const author = tx.creator ? b64(tx.creator as B64 | Uint8Array) : null;
    const problems = verifyExecution(view, ex);
    if (author && author !== executor) problems.push(`RAVE was authored by ${author.slice(0, 12)}…, not the booking's executor`);
    const allocated = { host: '0', guest: '0', fee: '0', other: '0' };
    for (const a of ex.output.unyt_allocation ?? []) {
      const who = b64(a.receiver as B64 | Uint8Array);
      const amt = unitAmount(a.amounts, unit);
      const key = who === b64(view.host) ? 'host' : who === b64(view.guest) ? 'guest' : who === b64(view.terms.fee_receiver) ? 'fee' : 'other';
      allocated[key] = addAmounts(allocated[key], amt);
    }
    if (!amountEq(allocated.other, '0')) problems.push(`RAVE pays ${allocated.other} to someone other than the host, the guest or the fee receiver`);
    if (!amountEq(allocated.guest, ex.paid_guest)) problems.push(`RAVE pays the guest ${allocated.guest}, reports ${ex.paid_guest}`);
    const paidIn = consumedPayments(tx, unit);
    const late = lateHostOrNull(view);
    const share =
      ex.outcome === 'guest_cancelled_late' && late === null
        ? null
        : guestShareOfLock(view.terms, ex.outcome, allocated.host, late ?? undefined, allocated.fee);
    if (share === null && ex.outcome === 'guest_cancelled_late') {
      problems.push("cannot check a late cancellation: this booking's price breakdown is not known");
    }
    if (share !== null) {
      const wantGuest = addAmounts(share, paidIn);
      if (!amountEq(allocated.guest, wantGuest)) {
        problems.push(`outcome ${ex.outcome} should pay the guest ${wantGuest} (${share} from the lock + ${paidIn} returned), not ${allocated.guest}`);
      }
    }
    out.push({ ...ex, problems, executor: author, paid_in: paidIn, allocated });
  }
  return out.sort((a, b) => a.timestamp - b.timestamp);
}

// ── Conservation of value ───────────────────────────────────────────────────────────────────

export interface EscrowAccounting {
  unit: string;
  currency: string;
  /** Everything the guest's parked payments put into the agreement. */
  paid_in: string;
  /** Out of the agreement, by receiver: from the allocations, each counted once. */
  to_host: string;
  to_guest: string;
  to_fee: string;
  /** Still held in the agreement's lock after the latest run. */
  still_locked: string;
  /** paid_in − (to_host + to_guest + to_fee + still_locked). Must be zero. */
  unaccounted: string;
  balanced: boolean;
  /** Of `to_guest`: the deposit returned on settlement, and any other refund. */
  deposit_returned: string;
  refunded: string;
}

/**
 * Agreement-level accounting of one booking's escrow from its verified RAVEs. Receipts are a
 * separate question (whether each receiver has collected), answered by [`pendingReceipts`].
 */
export function accountEscrow(view: BookingPaymentView, history: VerifiedExecution[]): EscrowAccounting {
  const t = view.terms;
  let paidIn = 0n;
  let host = 0n;
  let guest = 0n;
  let fee = 0n;
  let deposit = 0n;
  for (const h of history) {
    paidIn += toMicros(h.paid_in);
    host += toMicros(h.allocated.host);
    guest += toMicros(h.allocated.guest);
    fee += toMicros(h.allocated.fee);
    if (h.outcome === 'settled' || h.outcome === 'deposit_released') deposit += toMicros(t.deposit);
    else if (h.outcome === 'deposit_claim_settled' || h.outcome === 'deposit_dispute_resolved') {
      deposit += toMicros(h.allocated.guest);
    }
  }
  const locked = history.length ? toMicros(history[history.length - 1].locked || '0') : 0n;
  const unaccounted = paidIn - (host + guest + fee + locked);
  return {
    unit: String(t.unit_index),
    currency: t.currency,
    paid_in: fromMicros(paidIn),
    to_host: fromMicros(host),
    to_guest: fromMicros(guest),
    to_fee: fromMicros(fee),
    still_locked: fromMicros(locked),
    unaccounted: fromMicros(unaccounted),
    balanced: unaccounted === 0n,
    deposit_returned: fromMicros(deposit),
    refunded: fromMicros(guest - deposit),
  };
}

// ── Receipts ────────────────────────────────────────────────────────────────────────────────

const raveAgreement = (tx: UnytTransaction): B64 | null => {
  const sa = (tx.details as { RAVE?: { smart_agreement?: unknown } } | undefined)?.RAVE?.smart_agreement;
  return sa === undefined || sa === null ? null : typeof sa === 'string' ? sa : b64(sa as Uint8Array);
};

/** Payouts from this agreement addressed to the caller that the caller has not yet collected. */
export async function pendingReceipts(ctx: Pick<EscrowContext, 'unyt'>, agreement: B64): Promise<UnytTransaction[]> {
  return (await ctx.unyt.getIncomingRaves()).filter(tx => raveAgreement(tx) === agreement);
}

/**
 * Collects (writes the receipt for) every payout from `agreement` addressed to the caller. Only
 * the receiver's own client can do this on Unyt. Idempotent: a RAVE already collected is skipped,
 * so nothing is credited twice.
 */
export async function completeReceipts(ctx: Pick<EscrowContext, 'unyt'>, agreement: B64, note = 'HoloHomes booking payout'): Promise<B64[]> {
  const r = await collectIncoming(ctx.unyt, { select: tx => raveAgreement(tx) === agreement, note });
  if (r.failed.length) throw new Error(r.failed[0].error);
  return r.collected.map(tx => b64(tx.id));
}

// ── Payout reconciliation ───────────────────────────────────────────────────────────────────
//
// An escrow run allocates money to receivers; each receiver's own client must then write a
// receipt before the amount is in its ledger. Between the two, three different things can be
// true for a receiver, and they must not be confused (docs/FINANCIAL_RECONCILIATION.md):
//
// - collected         a Receipt for the RAVE is on the receiver's own Unyt chain. Authoritative:
//                     the receiver's own chain is read locally, never "not found yet".
// - awaiting_receipt  the RAVE is listed as incoming: valid, visible, not yet collected.
// - not_yet_visible   a verified RAVE pays the receiver, but its conductor does not list it as
//                     incoming yet (DHT propagation of the RAVE's links to the receiver).
//
// A RAVE that is neither collected nor visible is never treated as "nothing owed": the verified
// agreement history says what is owed, the receiver's chain says what was collected.

export type PayoutState = 'collected' | 'awaiting_receipt' | 'not_yet_visible';

export interface PayoutClaim {
  rave: B64;
  outcome: string;
  /** What the RAVE allocates to this receiver, in the booking's unit. */
  amount: string;
  state: PayoutState;
}

export interface PayoutReconciliation {
  claims: PayoutClaim[];
  /** Sum of the claims that are not collected yet. */
  outstanding: string;
  /** True when every claim is collected (vacuously true when nothing is owed). */
  reconciled: boolean;
  /** False if the receipt scan stopped at its page bound before reaching the oldest RAVE. */
  receipts_complete: boolean;
}

/** The RAVE a Unyt history item collects, if it is an escrow receipt. */
export function receiptRave(item: unknown): B64 | null {
  if (!item || typeof item !== 'object') return null;
  const rec = item as { tx_type?: unknown; details?: { Receipt?: { source?: { ExecutionInstance?: unknown } } } };
  if (rec.tx_type !== undefined && rec.tx_type !== 'Receipt') return null;
  const src = rec.details?.Receipt?.source?.ExecutionInstance;
  return src === undefined || src === null ? null : typeof src === 'string' ? src : b64(src as Uint8Array);
}

/**
 * RAVEs this agent has written receipts for, read from its own Unyt history (newest first), back
 * to `sinceMicros` or the start of its chain, at most `maxPages` pages.
 */
export async function collectedRaves(
  ctx: Pick<EscrowContext, 'unyt'>,
  opts: { sinceMicros?: number; maxPages?: number; perPage?: number } = {},
): Promise<{ raves: Set<B64>; complete: boolean }> {
  const raves = new Set<B64>();
  let high: number | null = null;
  const maxPages = opts.maxPages ?? 20;
  for (let page = 0; page < maxPages; page++) {
    const h = (await ctx.unyt.getHistory(opts.perPage ?? 50, high)) as { items?: unknown[]; low_boundary?: number; end_of_chain?: boolean };
    const items = h?.items ?? [];
    let older = false;
    for (const item of items) {
      const r = receiptRave(item);
      if (r) raves.add(r);
      const ts = Number((item as { timestamp?: unknown }).timestamp);
      if (opts.sinceMicros !== undefined && Number.isFinite(ts) && ts < opts.sinceMicros) older = true;
    }
    if (h?.end_of_chain || older || !items.length || typeof h?.low_boundary !== 'number') return { raves, complete: true };
    high = h.low_boundary;
  }
  return { raves, complete: false };
}

/** Pure part of [`reconcilePayouts`]. */
export function classifyPayouts(
  history: VerifiedExecution[],
  me: AgentPubKey | B64,
  unit: string | number,
  incoming: ReadonlySet<B64>,
  collected: ReadonlySet<B64>,
  receiptsComplete = true,
): PayoutReconciliation {
  const claims: PayoutClaim[] = [];
  let outstanding = 0n;
  for (const h of history) {
    if (h.problems.length) continue; // an unverified RAVE is not a claim (and is reported elsewhere)
    const amount = paidTo(h.output, me, unit);
    if (toMicros(amount) <= 0n) continue;
    const state: PayoutState = collected.has(h.rave) ? 'collected' : incoming.has(h.rave) ? 'awaiting_receipt' : 'not_yet_visible';
    if (state !== 'collected') outstanding += toMicros(amount);
    claims.push({ rave: h.rave, outcome: h.outcome, amount, state });
  }
  return { claims, outstanding: fromMicros(outstanding), reconciled: outstanding === 0n, receipts_complete: receiptsComplete };
}

/**
 * Every verified payout of a booking's agreement addressed to `me`, and whether `me` has collected
 * it. Reads the agreement's RAVEs, `me`'s incoming list and `me`'s own receipts. Moves no money.
 */
export async function reconcilePayouts(
  ctx: Pick<EscrowContext, 'unyt'>,
  view: BookingPaymentView,
  me: AgentPubKey | B64,
  history?: VerifiedExecution[],
): Promise<PayoutReconciliation> {
  const runs = history ?? (await verifiedHistory(ctx, view));
  if (!runs.some(h => toMicros(paidTo(h.output, me, view.terms.unit_index)) > 0n)) {
    return classifyPayouts([], me, view.terms.unit_index, new Set(), new Set());
  }
  const sinceMicros = Math.min(...runs.map(h => h.timestamp));
  const [incomingTxs, mine] = await Promise.all([ctx.unyt.getIncomingRaves(), collectedRaves(ctx, { sinceMicros })]);
  const incoming = new Set(incomingTxs.map(tx => b64(tx.id as B64 | Uint8Array)));
  return classifyPayouts(runs, me, view.terms.unit_index, incoming, mine.raves, mine.complete);
}

// ── The derived recovery status ─────────────────────────────────────────────────────────────

/**
 * Where a booking's escrow stands, as far as recovery goes. Separate from the booking status,
 * the payment status and the dispute status, and never stored: it is recomputed from the
 * lifecycle, the verified Unyt record and this agent's pending receipts on every read.
 */
export type RecoveryStatus =
  /** Nothing is in flight, or money is locked during an ongoing stay. */
  | 'Healthy'
  /** A signed instruction is waiting for the executor, within the normal delay. */
  | 'AwaitingExecution'
  /** Unyt shows an execution HoloHomes has not recorded yet. The money outcome is already verified. */
  | 'Synchronising'
  /** A payout to this agent exists on Unyt and only this agent's client can collect it. */
  | 'ReceiptPending'
  /** The executor has not acted for longer than expected. An observation, not proof it is gone. */
  | 'ExecutorUnavailable'
  /** The records do not match the terms. Do not trust the status; a person must look. */
  | 'ManualInterventionRequired'
  /** The escrow is closed, every execution is recorded and checked, nothing awaits collection. */
  | 'Reconciled';

/** What is outstanding, in the order the escrow would deal with it. */
export type OutstandingOperation =
  | 'agreement_not_created'
  | 'payment_not_parked'
  | 'authorisation_not_recorded'
  | 'lock_pending'
  | 'lock_not_recorded'
  | 'cancellation_pending'
  | 'settlement_pending'
  | 'dispute_awaiting_award'
  | 'inspection_pending'
  | 'deposit_claim_pending'
  | 'deposit_disputed'
  | 'execution_not_recorded'
  | 'receipt_pending'
  | 'late_payment_return_pending'
  | 'previous_execution_failed'
  | null;

export type ParticipantAction =
  /** Re-read Unyt and HoloHomes now. Always safe. */
  | 'check_status'
  /** Write the receipt for a payout addressed to you. */
  | 'complete_receipt'
  /** Record the PaymentAuthorised event for a payment already parked (no second payment). */
  | 'resume_authorisation'
  /** Re-send a cancellation mirror that did not reach HoloHomes. */
  | 'resend_cancellation'
  /** Show the per-RAVE record and the accounting. */
  | 'view_payment_history'
  | 'view_recovery_details';

export interface RecoveryAssessment {
  status: RecoveryStatus;
  outstanding: OutstandingOperation;
  /** The newest verified RAVE, if any. */
  last_verified_execution: { rave: B64; outcome: string; at: number } | null;
  /** Unyt RAVEs that HoloHomes has no `EscrowExecuted` event for. */
  unrecorded: VerifiedExecution[];
  /** The money outcome is proven by RAVEs that match the terms (not by HoloHomes events alone). */
  financial_outcome_verified: boolean;
  /** The outcome Unyt shows, which may be ahead of the HoloHomes record. */
  verified_outcome: string | null;
  accounting: EscrowAccounting | null;
  /** Payouts to this viewer not yet collected, in the booking's unit. */
  receipt_pending: string;
  actions: ParticipantAction[];
  profile: RecoveryProfile;
  /** Independent recovery is never available on the current runtime, so this is always null. */
  earliest_participant_recovery: number | null;
  problems: string[];
  /** How long the executor step has been awaited, if one is (micros since epoch). */
  awaiting_executor_since: number | null;
}

export interface AssessInput {
  view: BookingPaymentView;
  /** From [`verifiedHistory`]; empty if the agreement is unknown or nothing ran yet. */
  history: VerifiedExecution[];
  /** The coordinator's lifecycle, for awaiting/delay and cancellation state. */
  lifecycle?: BookingViewWithLifecycle['lifecycle'] | null;
  /** Payouts on this agreement addressed to the viewer and not yet collected. */
  pending?: UnytTransaction[];
  viewer?: 'guest' | 'host' | 'executor' | 'other';
  /** Whether the guest's own parked spend is still parked (from get_parked_link_standing). */
  spend_standing?: 'Parked' | 'Unparked' | 'NotHeld' | null;
  /** An agreement and parked spend found on Unyt for this booking with no PaymentAuthorised event. */
  orphan_payment?: { agreement: B64; spend: B64 } | null;
  /** The time to judge deadlines against (micros); passed in so the result is deterministic. */
  now?: number;
}

const recordedRaves = (view: BookingPaymentView) =>
  new Set(view.events.flatMap(e => (typeof e.event.kind === 'object' && 'EscrowExecuted' in e.event.kind ? [e.event.kind.EscrowExecuted.unyt_rave] : [])));

const lastFailure = (view: BookingPaymentView) => {
  const failure = [...view.events].reverse().find(e => typeof e.event.kind === 'object' && 'ExecutionFailed' in e.event.kind);
  const lastExec = [...view.events].reverse().find(e => typeof e.event.kind === 'object' && 'EscrowExecuted' in e.event.kind);
  return failure && (!lastExec || Number(failure.timestamp) > Number(lastExec.timestamp)) ? failure : null;
};


/**
 * Derives a booking's recovery status from verified records. Pure and deterministic: the same
 * inputs give the same answer, on any device.
 */
export function assessRecovery(input: AssessInput): RecoveryAssessment {
  const { view, history, lifecycle } = input;
  const s = view.state;
  const profile = recoveryProfileFor(view);
  const known = recordedRaves(view);
  const unrecorded = history.filter(h => !known.has(h.rave));
  const problems = [...new Set(history.flatMap(h => h.problems))];
  const latest = history.length ? history[history.length - 1] : null;
  const unit = String(view.terms.unit_index);
  const me = input.viewer === 'guest' ? view.guest : input.viewer === 'host' ? view.host : input.viewer === 'executor' ? view.terms.fee_receiver : null;
  const receiptPending = me
    ? fromMicros(
        (input.pending ?? []).reduce((sum, tx) => {
          const out = (tx.details as { RAVE?: { output?: { unyt_allocation?: { receiver: unknown; amounts: Record<string, string> }[] } } })?.RAVE?.output;
          for (const a of out?.unyt_allocation ?? []) if (b64(a.receiver as B64) === b64(me as AgentPubKey)) sum += toMicros(unitAmount(a.amounts, unit));
          return sum;
        }, 0n),
      )
    : '0';
  const accounting = history.length ? accountEscrow(view, history) : null;
  if (accounting && !accounting.balanced) problems.push(`escrow does not balance: ${accounting.unaccounted} ${view.terms.currency} unaccounted for`);
  const verifiedOutcome = latest?.outcome ?? null;
  const financialVerified = history.length > 0 && problems.length === 0;

  const actions = new Set<ParticipantAction>(['check_status']);
  if (history.length) actions.add('view_payment_history');
  actions.add('view_recovery_details');
  if (toMicros(receiptPending) > 0n) actions.add('complete_receipt');
  if (input.viewer === 'guest' && input.orphan_payment) actions.add('resume_authorisation');
  if (lifecycle?.status === 'CancellationPending' && lifecycle.actions?.can_escrow_cancel) actions.add('resend_cancellation');

  // What is outstanding, from the most specific evidence available.
  let outstanding: OutstandingOperation = null;
  const awaiting = !!lifecycle?.awaiting_executor;
  if (input.orphan_payment) outstanding = 'authorisation_not_recorded';
  else if (unrecorded.length) outstanding = unrecorded.some(u => u.outcome === 'locked') && s.payment_status === 'AuthorisationPending' ? 'lock_not_recorded' : 'execution_not_recorded';
  else if (s.payment_status === 'PaymentFailed' && lastFailure(view)) outstanding = 'previous_execution_failed';
  else if (lifecycle?.status === 'CancellationPending') outstanding = 'cancellation_pending';
  else if (s.payment_status === 'AuthorisationPending') {
    const deadline = isV2Terms(view.terms) ? view.terms.v2.lock_deadline : view.terms.payment_deadline;
    outstanding = s.booking_status === 'Expired' || (lifecycle?.status === 'AwaitingPayment' && (input.now ?? Date.now() * 1000) > deadline)
      ? 'late_payment_return_pending'
      : 'lock_pending';
  }
  else if (s.payment_status === 'SettlementPending' || lifecycle?.status === 'SettlementPending') outstanding = 'settlement_pending';
  else if (s.payment_status === 'Disputed') outstanding = 'dispute_awaiting_award';
  else if (lifecycle?.status === 'DepositDisputed') outstanding = 'deposit_disputed';
  else if (lifecycle?.status === 'DepositClaimed') outstanding = 'deposit_claim_pending';
  else if (lifecycle?.status === 'InspectionPending') outstanding = 'inspection_pending';
  else if (toMicros(receiptPending) > 0n) outstanding = 'receipt_pending';

  let status: RecoveryStatus;
  if (problems.length) status = 'ManualInterventionRequired';
  else if (unrecorded.length || input.orphan_payment) status = lifecycle?.executor_delayed ? 'ExecutorUnavailable' : 'Synchronising';
  else if (awaiting && lifecycle?.executor_delayed) status = 'ExecutorUnavailable';
  else if (awaiting) status = 'AwaitingExecution';
  else if (toMicros(receiptPending) > 0n) status = 'ReceiptPending';
  else if (verifiedOutcome && CLOSED_OUTCOMES.has(verifiedOutcome) && financialVerified) status = 'Reconciled';
  else status = 'Healthy';
  // A payout waiting for this agent outranks a quiet "healthy": the agent has something to do.
  if (status === 'Healthy' && toMicros(receiptPending) > 0n) status = 'ReceiptPending';

  return {
    status,
    outstanding,
    last_verified_execution: latest ? { rave: latest.rave, outcome: latest.outcome, at: latest.timestamp } : null,
    unrecorded,
    financial_outcome_verified: financialVerified,
    verified_outcome: verifiedOutcome,
    accounting,
    receipt_pending: receiptPending,
    actions: [...actions],
    profile,
    earliest_participant_recovery: null,
    problems,
    awaiting_executor_since: lifecycle && 'awaiting_executor_since' in lifecycle ? ((lifecycle as { awaiting_executor_since?: number | null }).awaiting_executor_since ?? null) : null,
  };
}

/** Plain-language summary of an assessment for the guest or the host. Never claims more than is verified. */
export function recoveryMessage(a: RecoveryAssessment, viewer: 'guest' | 'host', currency: string): { title: string; body: string } | null {
  const amt = (x: string) => `${x} ${currency}`;
  const outcomeWords: Record<string, string> = {
    locked: 'Your payment was locked in escrow',
    settled: 'Settlement was executed',
    accommodation_settled: 'Accommodation payout was executed; the deposit remains locked for inspection',
    deposit_released: 'The security deposit release was executed',
    deposit_claimed: 'The host deposit claim was registered in escrow',
    deposit_claim_settled: 'The deposit claim settlement was executed',
    deposit_disputed: 'The deposit claim dispute was registered in escrow',
    deposit_dispute_resolved: 'The deposit dispute award was executed',
    dispute_resolved: 'The dispute award was executed',
    host_cancelled_full_refund: 'The refund was executed',
    guest_cancelled_full_refund: 'The refund was executed',
    guest_cancelled_late: 'The cancellation refund was executed',
    expired: 'The returned payment was executed',
    cancelled_before_confirmation: 'The returned payment was executed',
    late_payment_returned: 'The late payment was returned',
    disputed: 'The dispute was registered by the escrow',
    held: 'The escrow recorded your instruction',
  };
  switch (a.status) {
    case 'ManualInterventionRequired':
      return {
        title: 'Payment records need checking',
        body: `The Unyt records for this booking do not match its agreed terms, so the status shown cannot be trusted. Nothing here will be retried automatically. ${a.problems.join('; ')}`,
      };
    case 'Synchronising':
      return {
        title: 'Payment executed: updating the booking',
        body: `${outcomeWords[a.verified_outcome ?? ''] ?? 'An escrow execution was verified'} on Unyt and matches the agreed terms. The booking record catches up when the escrow service next runs.`,
      };
    case 'ReceiptPending':
      return {
        title: viewer === 'guest' ? 'Your refund has been executed' : 'Your payment has been executed',
        body: `${amt(a.receipt_pending)} is waiting for your account to receive it. This app collects it automatically; you can also do it now.`,
      };
    case 'ExecutorUnavailable':
      return {
        title: 'The escrow service is temporarily unavailable',
        body:
          (a.outstanding === 'settlement_pending'
            ? 'Your payment is locked. Settlement is waiting for the escrow service to reconnect. '
            : a.outstanding === 'cancellation_pending'
              ? 'Your cancellation is recorded. No refund has been made yet. '
              : a.outstanding === 'lock_pending'
                ? 'Your payment is parked in the agreement and has not been locked yet. '
                : a.outstanding === 'dispute_awaiting_award'
                  ? 'The funds stay locked until the dispute is resolved. '
                  : '') +
          'We will check again automatically. This agreement requires its original executor to complete the next step; nobody else can move the money.',
      };
    case 'AwaitingExecution':
      return { title: 'Waiting for the escrow service', body: 'It normally runs within a few seconds.' };
    default:
      return null;
  }
}

// ── Participant recovery (guest/host clients) ───────────────────────────────────────────────

/**
 * Guest: records `PaymentAuthorised` for a payment that is already parked, instead of paying
 * again. Returns null when there is nothing to resume.
 */
export async function resumeAuthorisation(ctx: EscrowContext, view: BookingPaymentView) {
  if (b64(ctx.hh.myPubKey) !== b64(view.guest)) throw new Error('Only the guest can resume their payment');
  const orphan = await findOrphanPayment(ctx, view);
  if (!orphan) return null;
  await retryTransientCommit(() => ctx.hh.recordEvent(view.request_hash, { PaymentAuthorised: { unyt_agreement: orphan.agreement, unyt_spend: orphan.spend } }));
  return orphan;
}

/**
 * Guest or host: everything a participant client can safely do to bring a booking up to date
 * without the executor. It never moves money: it collects payouts addressed to the caller,
 * resumes an interrupted authorisation, and reports the verified state.
 */
export async function participantReconcile(ctx: EscrowContext, view: BookingPaymentView, viewer: 'guest' | 'host', lifecycle?: BookingViewWithLifecycle['lifecycle'] | null) {
  let orphan: { agreement: B64; spend: B64 } | null = null;
  if (viewer === 'guest' && !view.state.unyt_agreement) {
    orphan = await findOrphanPayment(ctx, view).catch(() => null);
  }
  const agreement = view.state.unyt_agreement ?? orphan?.agreement ?? null;
  const history = agreement ? await verifiedHistory(ctx, view, agreement) : [];
  const collected = agreement ? await completeReceipts(ctx, agreement) : [];
  const pending = agreement ? await pendingReceipts(ctx, agreement) : [];
  let spend_standing: AssessInput['spend_standing'] = null;
  const authorised = view.events.find(e => typeof e.event.kind === 'object' && 'PaymentAuthorised' in e.event.kind);
  if (viewer === 'guest' && authorised && typeof authorised.event.kind === 'object' && 'PaymentAuthorised' in authorised.event.kind) {
    spend_standing = (await spendStanding(ctx, authorised.event.kind.PaymentAuthorised.unyt_spend).catch(() => null)) as AssessInput['spend_standing'];
  }
  return {
    collected,
    assessment: assessRecovery({ view, history, lifecycle, pending, viewer, spend_standing, orphan_payment: orphan }),
  };
}

export { escrowHistory, findOrphanPayment, findOwnAgreement, ownParkedSpends, spendStanding, type SpendStanding } from './escrow.ts';
export * from './retry.ts';

// ── Read-only status report (CLI, DEV panel, tests) ─────────────────────────────────────────

export interface BookingRecoveryReport {
  booking: B64;
  agreement: B64 | null;
  booking_status: string;
  payment_status: string;
  recorded_outcome: string | null;
  assessment: RecoveryAssessment;
}

/**
 * Assesses each booking from Unyt and HoloHomes without changing anything: no execution, no
 * events, no receipts. Any participant can run it for the bookings it can see.
 */
export async function recoveryReport(
  ctx: Pick<EscrowContext, 'unyt'>,
  views: { view: BookingPaymentView; lifecycle?: BookingViewWithLifecycle['lifecycle'] | null }[],
  viewer: AssessInput['viewer'],
): Promise<BookingRecoveryReport[]> {
  const out: BookingRecoveryReport[] = [];
  for (const { view, lifecycle } of views) {
    const agreement = view.state.unyt_agreement;
    const history = agreement ? await verifiedHistory(ctx, view, agreement) : [];
    const pending = agreement && viewer !== 'other' ? await pendingReceipts(ctx, agreement) : [];
    out.push({
      booking: b64(view.request_hash),
      agreement,
      booking_status: view.state.booking_status,
      payment_status: view.state.payment_status,
      recorded_outcome: view.state.last_outcome,
      assessment: assessRecovery({ view, history, lifecycle, pending, viewer }),
    });
  }
  return out;
}
