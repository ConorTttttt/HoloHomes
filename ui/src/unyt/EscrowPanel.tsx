import { formatDeadline as when } from '../lib/dates';
import { DISPUTE_CATEGORY_LABELS } from '../adapters/privateMessaging';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  RefreshCw,
  Coins,
  Loader2,
  LockKeyhole,
  ShieldAlert,
} from 'lucide-react';
import {
  acceptWithEscrowPriced,
  authorisePayment,
  DEPOSIT_CLAIM_CATEGORIES,
  escrowServiceForBooking,
  findOrphanPayment,
  isV2Terms,
  lateHostOrNull,
  paidTo,
  sendEscrowSignal,
  type BookingPaymentView,
  type DepositClaimCategory,
} from '../../../unyt/lib/escrow.ts';
import {
  assessRecovery,
  completeReceipts,
  reconcilePayouts,
  recoveryMessage,
  resumeAuthorisation,
  verifiedHistory,
  type RecoveryAssessment,
  type VerifiedExecution,
} from '../../../unyt/lib/recovery.ts';
import { addAmounts, b64, raw, subAmounts, toMicros, unitAmount, type UnytTransaction } from '../../../unyt/lib/transactor.ts';
import { getEscrowSession, type EscrowSession } from './session';
import { breakdownChanges, quoteChanges, shownQuote } from '../lib/quoteMemory';
import { PriceBreakdownLines } from './EscrowQuote';
import { statusExplanation, type BookingLifecycle } from '../lib/bookingLifecycle';
import { EscrowPaymentBreakdown } from '../features/payment/EscrowPaymentBreakdown';
import { notifyWalletMutation } from '../features/wallet/walletEvents';

type Viewer = 'guest' | 'host';
type Props = {
  requestHash: string;
  viewer: Viewer;
  /** The coordinator's lifecycle for this booking; when given, it decides which actions show. */
  lifecycle?: BookingLifecycle | null;
  /** Called after any action here succeeds, so the rest of the app can reconcile. */
  onChanged?: () => void | Promise<void>;
  /** Opens the shared cancellation dialog. Without it the panel offers no cancel button. */
  onCancel?: () => void;
};

/** Fast polling while the executor is expected to act; otherwise slow; none while hidden. */
const POLL_ACTIVE_MS = 4000;
const POLL_IDLE_MS = 30000;

/** An amount in a booking's escrow currency, e.g. "205 HHT-EUR". */
const fmtHht = (x: string, currency: string) => `${x} ${currency}`;
const isPositive = (x: string) => toMicros(x) > 0n;
export function useEscrowSession() {
  const [session, setSession] = useState<EscrowSession | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    getEscrowSession().then(s => live && setSession(s));
    return () => {
      live = false;
    };
  }, []);
  return session;
}

/** Unyt RAVEs paying this agent that it has not yet collected, for one agreement. */
function incomingFor(incoming: UnytTransaction[], agreement: string) {
  return incoming.filter(tx => {
    const sa = (tx.details as { RAVE?: { smart_agreement?: unknown } } | undefined)?.RAVE?.smart_agreement;
    return sa !== undefined && (typeof sa === 'string' ? sa : b64(sa as Uint8Array)) === agreement;
  });
}

/** What this person should understand right now, in their own terms. */
function headline(
  viewer: Viewer,
  v: BookingPaymentView,
  received: string,
  failure: string | null,
  lc: BookingLifecycle | null | undefined,
  outstanding = '0',
) {
  const t = v.terms;
  const HHT = (x: string) => fmtHht(x, t.currency);
  const s = v.state;
  const outcome = s.last_outcome;
  // States the escrow's own view cannot tell apart, which the booking lifecycle can.
  if (lc?.status === 'CancellationPending') {
    return { tone: 'wait', title: 'Cancellation pending', body: statusExplanation(lc, viewer) };
  }
  if (lc?.status === 'PaymentReconciling') {
    return { tone: 'wait', title: 'Checking payment window', body: statusExplanation(lc, viewer) };
  }
  if (lc?.status === 'InspectionPending') {
    return {
      tone: 'wait',
      title: viewer === 'guest' ? 'Stay complete: deposit in inspection' : 'Inspect deposit',
      body: statusExplanation(lc, viewer),
    };
  }
  if (lc?.status === 'DepositClaimed') {
    return {
      tone: 'action',
      title: viewer === 'guest' ? 'Deposit claim awaiting response' : 'Deposit claim pending',
      body: statusExplanation(lc, viewer),
    };
  }
  if (lc?.status === 'DepositDisputed') {
    return {
      tone: 'bad',
      title: 'Deposit claim disputed',
      body: statusExplanation(lc, viewer),
    };
  }
  if (lc?.status === 'AwaitingPayment' && lc.awaiting_executor && s.payment_status === 'PaymentFailed') {
    return { tone: 'wait', title: 'Payment deadline passed', body: statusExplanation(lc, viewer) };
  }
  if (s.booking_status === 'Expired') {
    return viewer === 'guest'
      ? { tone: 'muted', title: 'Reservation lapsed', body: `It wasn't paid by ${when(t.payment_deadline)}, so the dates were released. Nothing was charged.` }
      : { tone: 'muted', title: 'Reservation lapsed', body: `The guest didn't pay by ${when(t.payment_deadline)}. The dates are free again.` };
  }
  if (s.booking_status === 'Cancelled') {
    if (s.payment_status === 'Unpaid') {
      return { tone: 'muted', title: 'Cancelled before payment', body: 'No money moved.' };
    }
    if (outcome === 'guest_cancelled_late') {
      return viewer === 'guest'
        ? { tone: 'muted', title: 'Cancelled after the free-cancellation deadline', body: `You were refunded ${HHT(received)}. The host kept ${HHT(lateHostOrNull(v) ?? t.late_cancel_host_amount)} under the ${t.policy} policy; the cleaning fee and deposit came back to you.` }
        : { tone: 'good', title: 'Guest cancelled late', body: `Under the ${t.policy} policy you received ${HHT(received)}. The rest was refunded to the guest.` };
    }
    return viewer === 'guest'
      ? { tone: 'muted', title: 'Cancelled: full refund', body: `${HHT(received)} was returned to you.` }
      : { tone: 'muted', title: 'Cancelled: guest refunded in full', body: 'The guest got all of their payment back.' };
  }
  switch (s.payment_status) {
    case 'Unpaid':
      return viewer === 'guest'
        ? { tone: 'action', title: 'Pay now to confirm your stay', body: `Pay by ${when(t.payment_deadline)}. The dates are held for you until then.` }
        : { tone: 'wait', title: 'Waiting for the guest to pay', body: `They have until ${when(t.payment_deadline)}. The dates stay held until then.` };
    case 'AuthorisationPending':
      return viewer === 'guest'
        ? { tone: 'wait', title: 'Waiting for escrow lock', body: 'The escrow executor locks it in the agreement, usually within a few seconds.' }
        : { tone: 'wait', title: 'Waiting for escrow lock', body: 'Waiting for the escrow executor to lock the funds.' };
    case 'PaymentFailed':
      return viewer === 'guest'
        ? { tone: 'bad', title: 'Your payment could not be locked', body: `${failure ?? 'The escrow refused it.'} Check your wallet and contact support before taking further action.` }
        : { tone: 'bad', title: "The guest's payment could not be locked", body: failure ?? 'The escrow refused it.' };
    case 'FundsLocked':
      return viewer === 'guest'
        ? {
            tone: 'good',
            title: 'Payment confirmed: your payment is locked',
            body: isV2Terms(t)
              ? `After your stay, press Check out. The host then receives ${HHT(t.v2.host_payout)} (${HHT(t.service_fee)} service fee from host earnings) and your ${HHT(t.deposit)} deposit remains held for the 24 h inspection window.`
              : `After your stay, press Check out. The host then receives ${HHT(t.accommodation)} and your ${HHT(t.deposit)} deposit comes back to you.`,
          }
        : {
            tone: 'good',
            title: `Confirmed: ${HHT(t.total)} is locked for this stay`,
            body: isV2Terms(t)
              ? `You receive ${HHT(t.v2.host_payout)} net (${HHT(t.accommodation)} stay minus ${HHT(t.service_fee)} service fee) when the guest checks out, or once ${when(t.host_settle_after)} has passed after you check them out.`
              : `You receive ${HHT(t.accommodation)} when the guest checks out, or once ${when(t.host_settle_after)} has passed after you check them out.`,
          };
    case 'SettlementPending':
      return { tone: 'wait', title: 'Settlement in progress', body: 'The escrow executor is paying everyone out.' };
    case 'Disputed':
      return { tone: 'bad', title: 'Dispute open: funds held', body: 'Nothing is paid out until the escrow executor resolves the dispute.' };
    case 'Settled':
      if (outcome === 'dispute_resolved') {
        return { tone: 'good', title: 'Dispute resolved', body: `You received ${HHT(received)} from this booking.` };
      }
      // Settled is the agreement's outcome; the money is in this person's balance only once their
      // own account has written the receipt (docs/FINANCIAL_RECONCILIATION.md).
      if (isPositive(outstanding)) {
        return viewer === 'guest'
          ? { tone: 'good', title: 'Stay complete', body: `Your ${HHT(received)} deposit has been released to you and is not in your balance yet.` }
          : { tone: 'good', title: 'Stay complete: payout released', body: `${HHT(received)} for this stay has been released to you and is not in your balance yet.` };
      }
      return viewer === 'guest'
        ? { tone: 'good', title: 'Stay complete', body: `Your ${HHT(received)} deposit was returned to your balance.` }
        : { tone: 'good', title: 'You have been paid', body: `${HHT(received)} for this stay is in your balance.` };
    default:
      return { tone: 'muted', title: s.payment_status, body: '' };
  }
}

const TONE: Record<string, string> = {
  action: 'border-[#B86B21]/40 bg-[#FFF8EF]',
  wait: 'border-[#E8E2D9] bg-white',
  good: 'border-[#1F6E4A]/30 bg-[#EEF6F1]',
  bad: 'border-[#C83E37]/30 bg-[#FDF2F1]',
  muted: 'border-[#E8E2D9] bg-white',
};

/** HHT escrow status and actions for one booking, from the guest's or the host's side. */
export function EscrowPanel({ requestHash, viewer, lifecycle, onChanged, onCancel }: Props) {
  const session = useEscrowSession();
  const [view, setView] = useState<BookingPaymentView | null>(null);
  const [history, setHistory] = useState<VerifiedExecution[]>([]);
  // Payouts on this agreement addressed to me that my client has not collected yet.
  const [pending, setPending] = useState<UnytTransaction[]>([]);
  // A payment I parked whose HoloHomes authorisation event is missing (my client stopped mid-way).
  const [orphan, setOrphan] = useState<{ agreement: string; spend: string } | null>(null);
  const [lastChecked, setLastChecked] = useState<number | null>(null);
  // A financial action waiting for an explicit confirmation.
  const [confirming, setConfirming] = useState<{ label: string; text: string; run: () => void } | null>(null);
  /** The terms (hash and total) the guest explicitly accepted after a price change. */
  const [acknowledged, setAcknowledged] = useState<string | null>(null);
  const inFlight = useRef(false);
  const [balance, setBalance] = useState<string | null>(null);
  const [creditLimit, setCreditLimit] = useState<string | null>(null);
  const [receiptVerified, setReceiptVerified] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [checkedForSpend, setCheckedForSpend] = useState<boolean>();
  const [arriving, setArriving] = useState('0');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [disputeReason, setDisputeReason] = useState('');
  const [disputeCategory, setDisputeCategory] = useState('other');
  const [showDispute, setShowDispute] = useState(false);
  const [showClaim, setShowClaim] = useState(false);
  const [claimAmount, setClaimAmount] = useState('');
  const [claimCategory, setClaimCategory] = useState<DepositClaimCategory>('damage');
  const [claimReason, setClaimReason] = useState('');
  const [showMore, setShowMore] = useState(false);
  const collecting = useRef(false);
  // Each refresh gets a number; an older one that finishes late is dropped.
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    if (!session) return;
    const gen = ++generation.current;
    const v = await session.hh.getBookingPayment(raw(requestHash));
    if (gen !== generation.current) return;
    setView(v);
    let recoveredAgreement: string | undefined;
    if (v && viewer === 'guest' && !v.state.unyt_agreement) {
      try {
        const lost = await findOrphanPayment(session, v);
        if (gen !== generation.current) return;
        setOrphan(lost);
        setCheckedForSpend(true);
        recoveredAgreement = lost?.agreement;
      } catch {
        if (gen === generation.current) setCheckedForSpend(false);
        return;
      }
    } else {
      setOrphan(null);
      setCheckedForSpend(true);
    }
    const agreement = v?.state.unyt_agreement ?? recoveredAgreement;
    if (agreement && v) {
      // Every RAVE re-read from Unyt and checked against the terms, its author and its inputs.
      const runs = await verifiedHistory(session, v, agreement);
      if (gen !== generation.current) return;
      setHistory(runs);
      // Payouts land in your balance only once your own client writes a receipt for them, so
      // collect this booking's payouts as soon as they show up. What is owed comes from the
      // verified runs, what was collected from your own chain: a payout whose RAVE has not yet
      // reached this conductor is still owed and still polled for, never taken as "nothing due".
      const owed = await reconcilePayouts(session, v, session.me, runs).catch(() => null);
      const mine = incomingFor(await session.unyt.getIncomingRaves(), agreement);
      const visible = mine.reduce((sum, tx) => addAmounts(sum, paidTo((tx.details as { RAVE: { output: never } }).RAVE.output, session.me, v.terms.unit_index)), '0');
      // A receipt scan cut short cannot show that a payout was collected: count only what is visible then.
      if (gen !== generation.current) return;
      setReceiptVerified(!!owed?.receipts_complete && owed.reconciled && owed.claims.length > 0);
      setArriving(owed && owed.receipts_complete ? owed.outstanding : visible);
      setPending(mine);
      if (mine.length && !collecting.current) {
        collecting.current = true;
        try {
          await completeReceipts(session, agreement);
          const after = await reconcilePayouts(session, v, session.me, runs).catch(() => null);
          if (gen !== generation.current) return;
          setReceiptVerified(!!after?.receipts_complete && after.reconciled && after.claims.length > 0);
          setArriving(after && after.receipts_complete ? after.outstanding : '0');
          setPending([]);
          notifyWalletMutation('escrow-receipt');
        } catch {
          /* retried on the next refresh; shown as a pending receipt meanwhile */
        } finally {
          collecting.current = false;
        }
      }
    }
    setLastChecked(Date.now());
    // The balance and credit limit in this booking's currency: each HHT unit is a separate ledger balance.
    if (v) {
      const unitKey = String(v.terms.unit_index);
      const [ledger, creditMap] = await Promise.all([
        session.unyt.getLedger(),
        session.unyt.getMyCurrentAppliedCreditLimit().catch(() => null),
      ]);
      // The ledger omits a unit with no activity yet: once it has been read, a missing unit is 0.
      // The credit limit is a separate figure (spending capacity), never added to the balance here.
      setCreditLimit(creditMap && unitKey in creditMap ? unitAmount(creditMap, unitKey) : null);
      setBalance(unitAmount(ledger.balance, unitKey));
    }
  }, [session, requestHash, viewer]);

  // An action's confirmation ("Payment sent…") is stale once the booking has moved on.
  const lifecycleStatus = lifecycle?.status;
  useEffect(() => {
    setMessage(m => (m && !m.error ? null : m));
    setConfirming(null);
  }, [lifecycleStatus, view?.state.payment_status, view && b64(view.terms_hash)]);

  // Poll fast only while something is expected to change (a payment locking, a cancellation or
  // settlement awaiting the executor, payouts arriving); slowly otherwise; never while hidden.
  const settled = !!lifecycle && ['Completed', 'Cancelled', 'Expired', 'Declined', 'Withdrawn'].includes(lifecycle.status) && !lifecycle.awaiting_executor;
  const waitingForReceipt = view && !receiptVerified && (
    (view.state.payment_status === 'Settled' && (viewer === 'host' || isPositive(view.terms.deposit))) ||
    (view.state.payment_status === 'Refunded' && viewer === 'guest') ||
    view.state.payment_status === 'PartiallyRefunded'
  );
  const active = !lifecycle || lifecycle.awaiting_executor || isPositive(arriving) || waitingForReceipt;
  useEffect(() => {
    if (!session) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    let first = true;
    const tick = async () => {
      if (stopped) return;
      // The first load always runs, so the panel renders even in a background tab.
      if (first || document.visibilityState === 'visible') await refresh().catch(() => {});
      first = false;
      if (!stopped && !(settled && !active)) timer = setTimeout(tick, active ? POLL_ACTIVE_MS : POLL_IDLE_MS);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh().catch(() => {});
    };
    tick();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [session, refresh, settled, active]);

  if (!session || !view) return null;
  const s = view.state;
  const t = view.terms;
  const HHT = (x: string) => fmtHht(x, t.currency);
  const ctx = { hh: session.hh, unyt: session.unyt };
  const me = viewer === 'guest' ? view.guest : view.host;
  const received = history.filter(run => !run.problems.length).reduce((sum, h) => addAmounts(sum, paidTo(h.output, me, t.unit_index)), '0');
  const failure =
    [...view.events]
      .reverse()
      .map(e => e.event.kind)
      .map(k => (typeof k === 'object' && 'ExecutionFailed' in k ? k.ExecutionFailed.reason : null))
      .find(Boolean) ?? null;
  const marker = 'hh.payment.v1.' + session.me + '.' + requestHash;
  let blocked = attempted;
  try { blocked ||= localStorage.getItem(marker) !== null; } catch { blocked = true; }
  const uncertain = viewer === 'guest' && s.payment_status === 'Unpaid' && (blocked || !checkedForSpend || !!orphan);
  const head = busy === 'Pay'
    ? { tone: 'wait', title: 'Authorising…', body: 'Keep this window open.' }
    : uncertain && !blocked && checkedForSpend === undefined
    ? {tone:'wait', title:'Checking for earlier payments…', body:''}
    : uncertain
    ? { tone: 'wait', title: 'Checking payment status', body: 'Payment is unverified. Do not pay again. Check your wallet and refresh. If still unresolved, contact support with your booking reference.' }
    : !receiptVerified && ['Refunded', 'PartiallyRefunded'].includes(s.payment_status) && (viewer === 'guest' || s.payment_status === 'PartiallyRefunded')
    ? { tone: 'wait', title: s.booking_status === 'Expired' ? 'Reservation expired' : s.payment_status === 'Refunded' ? 'Cancelled: full refund issued' : 'Cancellation settled', body: 'Check the wallet receipt before treating these funds as available.' }
    : waitingForReceipt && !isPositive(arriving)
    ? { tone: 'wait', title: 'Stay complete', body: 'Checking wallet receipts before confirming availability.' }
    : headline(viewer, view, received, failure, lifecycle, arriving);
  // Recovery is derived, never stored: lifecycle + verified Unyt record + my pending receipts.
  const recovery: RecoveryAssessment = assessRecovery({
    view,
    history,
    lifecycle: lifecycle as never,
    pending,
    viewer,
    orphan_payment: orphan,
  });
  const recoveryNote = recoveryMessage(recovery, viewer, t.currency);
  // The coordinator's estimate follows the escrow script's policy; use it, so the refund shown is
  // computed in one place. The local formula is only for an older coordinator without estimates.
  const estimate = lifecycle?.cancellation?.route === 'Escrow' ? lifecycle.cancellation : null;
  const v2 = isV2Terms(t);
  const lateCancel = estimate ? estimate.late : Date.now() * 1000 > t.cancel_deadline;
  const lateRefund =
    estimate?.guest_refund ??
    (v2
      ? subAmounts(t.total, lateHostOrNull(view) ?? t.late_cancel_host_amount)
      : subAmounts(subAmounts(t.total, lateHostOrNull(view) ?? t.late_cancel_host_amount), t.service_fee));
  const open =
    (s.payment_status === 'FundsLocked' || s.payment_status === 'SettlementPending') &&
    lifecycle?.status !== 'CancellationPending';
  // With a lifecycle, the coordinator says what this agent may do; without one (older
  // coordinator), fall back to the escrow's own view.
  const may = lifecycle?.actions;
  const checkedOut = viewer === 'guest' ? s.guest_checked_out : s.host_checked_out;
  const checkedIn = viewer === 'guest' ? s.guest_checked_in : s.host_checked_in;
  const problems = history.flatMap(h => h.problems);

  const act = async (label: string, fn: () => Promise<unknown>, done: string) => {
    // One submission at a time, whatever the button state says.
    if (inFlight.current) return;
    inFlight.current = true;
    setConfirming(null);
    setBusy(label);
    setMessage(null);
    try {
      if (label === 'Pay') {
        if (localStorage.getItem(marker)) throw new Error('Check the existing payment in your wallet.');
        localStorage.setItem(marker, 'pending');
        setAttempted(true);
      }
      await fn();
      if (label !== 'Pay') setMessage({ text: done });
      await refresh();
      await onChanged?.();
      notifyWalletMutation('escrow-action');
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };
  /** Financial actions ask once more, in words, before anything is signed. */
  const confirmFirst = (label: string, text: string, run: () => void) => () => setConfirming({ label, text, run });

  const button = (label: string, onClick: () => void, tone: 'primary' | 'plain' | 'danger' = 'plain') => (
    <button
      type="button"
      disabled={busy !== null || (!!confirming && label !== 'Back')}
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-45 cursor-pointer ${
        tone === 'primary'
          ? 'bg-[#1F6E4A] text-white hover:bg-[#18583B]'
          : tone === 'danger'
            ? 'border border-[#C83E37]/30 bg-white text-[#C83E37] hover:bg-[#FDF2F1]'
            : 'border border-[#E8E2D9] bg-white text-[#231D1A] hover:bg-[#F4EDE4]'
      }`}
    >
      {busy === label && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
      <span>{label}</span>
    </button>
  );

  // The one thing this person can do next, if anything.
  let primary: ReactNode = null;
  const canPay = !uncertain && !orphan && s.payment_status === 'Unpaid' && (may
    ? may.can_pay
    : s.booking_status === 'AwaitingPayment');
  const canCheckIn = may ? may.can_check_in : open && !checkedIn && s.payment_status === 'FundsLocked';
  const canCheckOut = may ? may.can_check_out : open && !checkedOut;
  const canDispute = may ? may.can_dispute : open;
  const canEscrowCancel = !!onCancel && (may ? may.can_escrow_cancel : s.payment_status === 'FundsLocked');
  const canReleaseDeposit = v2 && viewer === 'host' && (may ? may.can_release_deposit : lifecycle?.status === 'InspectionPending');
  const canClaimDeposit = v2 && viewer === 'host' && (may ? may.can_claim_deposit : lifecycle?.status === 'InspectionPending');
  const canAcceptClaim = v2 && viewer === 'guest' && (may ? may.can_accept_claim : lifecycle?.status === 'DepositClaimed');
  const canDisputeClaim = v2 && viewer === 'guest' && (may ? may.can_dispute_claim : lifecycle?.status === 'DepositClaimed');
  // The escrow price shown when this guest requested the stay, if it differs from the signed terms.
  const shown = viewer === 'guest' ? shownQuote(session.me, requestHash) : null;
  const priceChanges = shown ? quoteChanges(shown, t) : [];
  const lineChanges = shown ? breakdownChanges(shown.breakdown, view.agreed_quote?.breakdown) : [];
  const priceChanged = priceChanges.length > 0 || lineChanges.length > 0;
  // A changed price is paid only after the guest has explicitly accepted these exact terms.
  const termsKey = `${b64(view.terms_hash)}|${t.total}`;
  const needsAcknowledgement = viewer === 'guest' && canPay && priceChanged && acknowledged !== termsKey;
  if (viewer === 'guest' && canPay && needsAcknowledgement) {
    primary = (
      <span data-testid="pay-needs-acknowledgement" className="text-[#7C4A14]">
        Confirm the changed price below to pay.
      </span>
    );
  } else if (viewer === 'guest' && canPay) {
    primary = button(
      `Pay ${HHT(t.total)}`,
      confirmFirst(
        'Pay',
        `${priceChanged && shown ? `The price changed since you requested: ${HHT(shown!.total)} then, ${HHT(t.total)} in the host's terms. ` : ''}Pay ${HHT(t.total)} into this booking's escrow agreement? It is locked by the escrow service and released only under the booking's terms. ${t.currency} are test credits with no monetary value.`,
        () =>
          act(
            'Pay',
            () =>
              authorisePayment(
                ctx,
                view,
                session.services.find(sv => b64(sv.service_hash) === b64(t.escrow_service_hash))?.service ?? session.service,
                // Only these reviewed terms can be paid; anything else is refused as stale.
                { terms_hash: view.terms_hash, total: t.total },
              ),
            'Payment sent. It is locked as soon as the escrow service runs.',
          ),
      ),
      'primary',
    );
  } else if (canCheckIn) {
    primary = button(viewer === 'guest' ? "I've arrived" : 'Guest has arrived', () =>
      act('arrived', () => session.hh.recordEvent(raw(requestHash), 'CheckedIn'), 'Check-in noted on the booking.'));
  }
  const checkout =
    canCheckOut
      ? button(viewer === 'guest' ? 'Check out' : 'Mark guest checked out', confirmFirst(
          'checkout',
          viewer === 'guest'
            ? v2
              ? `Check out? This instructs the escrow to pay the host ${HHT(t.v2!.host_payout)} (${HHT(t.service_fee)} service fee from host earnings). Your ${HHT(t.deposit)} deposit remains held for the 24 h inspection period.`
              : `Check out? This instructs the escrow to pay the host ${HHT(t.accommodation)} and return your ${HHT(t.deposit)} deposit.`
            : `Record that the guest checked out? You are paid when the guest checks out, or after ${when(t.host_settle_after)}.`,
          () => act('checkout', () => sendEscrowSignal(ctx, view, 'checkout'),
            viewer === 'guest'
              ? v2
                ? 'Checked out. Accommodation settlement is queued; your deposit stays held for the inspection window.'
                : 'Checked out. The host is paid and your deposit comes back in a few seconds.'
              : `Noted. You are paid when the guest checks out, or automatically after ${when(t.host_settle_after)}.`)),
          viewer === 'guest' ? 'primary' : 'plain')
      : null;

  return (
    <section
      aria-label={viewer === 'guest' ? 'Your payment' : 'Your earnings'}
      className="mt-4 rounded-2xl border border-[#E8E2D9] bg-[#FBF8F4] p-4 text-xs text-[#231D1A]"
      data-testid={`escrow-panel-${viewer}`}
      data-request-hash={requestHash}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <LockKeyhole className="h-4 w-4 text-[#B86B21]" aria-hidden="true" />
          <h3 className="font-semibold">{viewer === 'guest' ? 'Your payment' : 'Your earnings'}</h3>
        </div>
        <span className="tabular-nums text-[#6B625C]">
          Your {t.currency} balance: <span className="font-semibold text-[#231D1A]">{balance === null ? '…' : HHT(balance)}</span>
        </span>
      </div>

      {/* Where things stand, in this person's terms */}
      <div className={`mt-3 rounded-xl border p-3 ${TONE[head.tone]}`} role="status">
        <p className="text-sm font-semibold">{head.title}</p>
        {receiptVerified && ['Settled', 'Refunded', 'PartiallyRefunded'].includes(s.payment_status) && <p className="font-semibold">Funds available</p>}
        {uncertain && checkedForSpend !== undefined && !busy && !recoveryNote && button('Check payment status', () => act('Check payment status', refresh, 'Payment status checked.'))}
        {head.body && <p className="mt-0.5 text-[#4A423D]">{head.body}</p>}
        {isPositive(arriving) && (
          <p className="mt-1 flex items-center gap-1.5 text-[#1F6E4A]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            {HHT(arriving)} on its way to your balance…
          </p>
        )}
        {recoveryNote && recovery.status !== 'AwaitingExecution' && (
          <RecoveryNotice
            assessment={recovery}
            title={recoveryNote.title}
            body={recoveryNote.body}
            busy={busy}
            onCheck={() => act('Check payment status', refresh, 'Checked Unyt and HoloHomes just now.')}
            onReceipt={
              recovery.actions.includes('complete_receipt') && view.state.unyt_agreement
                ? () => act('Complete receipt', () => completeReceipts(ctx, view.state.unyt_agreement!), 'Received into your balance.')
                : undefined
            }
            onResume={
              recovery.actions.includes('resume_authorisation')
                ? confirmFirst(
                    'Resume payment',
                    'Record the payment you already parked on this booking? Nothing is paid again; this only tells HoloHomes about it.',
                    () => act('Resume payment', () => resumeAuthorisation(ctx, view), 'Your earlier payment is recorded on the booking.'),
                  )
                : undefined
            }
          />
        )}
        {confirming && (confirming.label !== 'Pay' || (canPay && !needsAcknowledgement)) && (
          <div className="mt-3 rounded-lg border border-[#B86B21]/40 bg-white p-2" role="alertdialog" aria-label="Confirm">
            <p>{confirming.text}</p>
            <div className="mt-2 flex gap-2">
              <button type="button" autoFocus disabled={!!busy} className="rounded-lg bg-[#1F6E4A] px-4 py-2 font-semibold text-white" onClick={confirming.run}>Confirm: {confirming.label}</button>
              {button('Back', () => setConfirming(null))}
            </div>
          </div>
        )}
        {viewer === 'guest' && canPay && (
          <div className="mt-3">
            <EscrowPaymentBreakdown
              view={view}
              availableBalance={balance}
              creditLimit={creditLimit}
              compact
            />
          </div>
        )}
        {!confirming && busy !== 'Pay' && (primary || (viewer === 'guest' && checkout)) && (
          <div className="mt-3 flex flex-wrap gap-2">
            {primary}
            {viewer === 'guest' && checkout}
          </div>
        )}
      </div>

      {/* The money, from this person's side */}
      {viewer === 'guest' && !canPay && !uncertain && !view.agreed_quote ? (
        <p className="mt-3 tabular-nums text-[#4A423D]">
          {v2 ? (
            <>
              You pay <span className="font-semibold text-[#231D1A]">{HHT(t.total)}</span>: {HHT(t.accommodation)} for the stay
              {' + '}
              {HHT(t.deposit)} refundable deposit (service fee {HHT(t.service_fee)} paid by host), all in {t.currency} test credits (no monetary value).
            </>
          ) : (
            <>
              You pay <span className="font-semibold text-[#231D1A]">{HHT(t.total)}</span>: {HHT(t.accommodation)} for the stay
              {' + '}
              {HHT(t.deposit)} refundable deposit + {HHT(t.service_fee)} HoloHomes escrow fee, all in {t.currency} test credits (no monetary value).
            </>
          )}
          {isPositive(received) && <> Returned to you so far: <span className="font-semibold">{HHT(received)}</span>.</>}
        </p>
      ) : null}
      {/* At the guest's payment step the payment breakdown above itemises these same terms. */}
      {view.agreed_quote && (view.pricing ?? 'Legacy') === 'Itemised' && !(viewer === 'guest' && canPay) ? (
        <details className="mt-2 rounded-lg border border-[#E8E2D9] bg-white px-3 py-2 tabular-nums" data-testid="agreed-breakdown">
          <summary className="cursor-pointer font-semibold">Agreed price breakdown (fixed when the host accepted)</summary>
          <div className="mt-1.5">
            <PriceBreakdownLines
              b={view.agreed_quote.breakdown}
              currency={t.currency}
              viewer={viewer}
              feePayer={v2 ? 'Host' : 'Guest'}
              hostPayout={v2 ? t.v2!.host_payout : undefined}
            />
          </div>
        </details>
      ) : null}
      {view.pricing === 'Unknown' ? (
        <p className="mt-2 text-[#6B625C]" data-testid="pricing-synchronising">The price breakdown is still synchronising; payment opens when it arrives.</p>
      ) : view.pricing === 'Inconsistent' ? (
        <p className="mt-2 flex items-start gap-1.5 rounded-lg border border-[#C83E37]/30 bg-white p-2 text-[#C83E37]" data-testid="pricing-inconsistent">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          The host's price breakdown contradicts the signed terms, so this booking cannot be paid: {(view.quote_problems ?? []).join('; ')}
        </p>
      ) : null}
      {viewer === 'guest' && canPay && priceChanged ? (
        <div data-testid="price-changed" className="mt-2 rounded-lg border border-[#B86B21]/40 bg-[#FFF7ED] px-3 py-2 tabular-nums text-[#7C4A14]">
          <p className="font-semibold">The price differs from the escrow price you saw when you requested this stay.</p>
          <ul className="mt-1 list-disc pl-4">
            {priceChanges.map(c => (
              <li key={c.part}>
                {c.part === 'service_fee' ? 'HoloHomes fee' : c.part === 'currency' ? 'Currency' : c.part[0].toUpperCase() + c.part.slice(1)}:{' '}
                {c.part === 'currency' ? `${c.was} → ${c.now}` : `${fmtHht(c.was, shown!.currency)} → ${HHT(c.now)}`}
              </li>
            ))}
            {lineChanges.map(c => (
              <li key={c.line}>
                {c.line}: {c.was} → {c.now}
              </li>
            ))}
          </ul>
          <p className="mt-1">You pay what the host's signed terms say, itemised in the payment breakdown above. Check it before paying.</p>
          <label className="mt-1.5 flex items-start gap-2 font-semibold">
            <input
              type="checkbox"
              data-testid="acknowledge-price-change"
              checked={acknowledged === termsKey}
              onChange={e => setAcknowledged(e.target.checked ? termsKey : null)}
            />
            <span>I accept the new price of {HHT(t.total)}.</span>
          </label>
        </div>
      ) : null}
      {viewer === 'guest' ? null : (
        <p className="mt-3 tabular-nums text-[#4A423D]">
          {v2 ? (
            <>
              You earn <span className="font-semibold text-[#231D1A]">{HHT(t.v2!.host_payout)}</span> net ({HHT(t.accommodation)} stay minus {HHT(t.service_fee)} HoloHomes service fee).
              {' '}The {HHT(t.deposit)} refundable deposit is held separately for inspection and is not yours unless claimed.
            </>
          ) : (
            <>
              You earn <span className="font-semibold text-[#231D1A]">{HHT(t.accommodation)}</span> for this stay
              {' + '}
              {HHT(t.deposit)} deposit and the {HHT(t.service_fee)} HoloHomes fee are held with it and are not yours.
            </>
          )}
          {isPositive(received) && <> Received so far: <span className="font-semibold">{HHT(received)}</span>.</>}
        </p>
      )}

      {(canReleaseDeposit || canClaimDeposit || canAcceptClaim || canDisputeClaim) && (
        <div className="mt-3 space-y-2 rounded-xl border border-[#E8E2D9] bg-white p-3" data-testid="deposit-inspection-actions">
          <p className="font-semibold text-[#231D1A]">Deposit inspection ({HHT(t.deposit)} held)</p>
          <div className="flex flex-wrap gap-2">
            {canReleaseDeposit &&
              button('Release deposit early', confirmFirst(
                'Release deposit',
                `Release the full ${HHT(t.deposit)} refundable deposit back to the guest now?`,
                () => act('Release deposit', () => sendEscrowSignal(ctx, view, 'release_deposit'), 'Deposit release sent to escrow.'),
              ), 'primary')}
            {canClaimDeposit && !showClaim &&
              button('Claim from deposit', () => setShowClaim(true), 'danger')}
            {canAcceptClaim &&
              button('Accept deposit claim', confirmFirst(
                'Accept claim',
                'Accept the host deposit claim? The claimed amount goes to the host and any remainder returns to you.',
                () => act('Accept claim', () => sendEscrowSignal(ctx, view, 'accept_claim'), 'Deposit claim acceptance sent.'),
              ), 'plain')}
            {canDisputeClaim && !showDispute &&
              button('Dispute deposit claim', () => setShowDispute(true), 'danger')}
          </div>
          {canClaimDeposit && showClaim && (
            <div className="grid gap-2 pt-1 sm:grid-cols-2">
              <input
                type="number"
                inputMode="decimal"
                min="0.000001"
                step="0.01"
                max={t.deposit}
                value={claimAmount}
                onChange={e => setClaimAmount(e.target.value)}
                placeholder={`Amount (max ${t.deposit})`}
                aria-label="Deposit claim amount"
                className="rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-xs"
              />
              <select
                value={claimCategory}
                onChange={e => setClaimCategory(e.target.value as DepositClaimCategory)}
                aria-label="Deposit claim category"
                className="rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-xs"
              >
                {DEPOSIT_CLAIM_CATEGORIES.map(cat => (
                  <option key={cat} value={cat}>{cat.replaceAll('_', ' ')}</option>
                ))}
              </select>
              <input
                value={claimReason}
                onChange={e => setClaimReason(e.target.value)}
                placeholder="Details (sent privately to the guest)"
                aria-label="Deposit claim details"
                className="rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-xs sm:col-span-2"
              />
              <div className="flex gap-2 sm:col-span-2">
                {button('Submit claim', confirmFirst(
                  'Submit claim',
                  `Claim ${HHT(claimAmount || '0')} from the ${HHT(t.deposit)} security deposit? The guest can accept or dispute it until ${when(t.v2!.claim_response_until)}.`,
                  () => act('Submit claim', async () => {
                    await sendEscrowSignal(ctx, view, 'claim_deposit', claimReason.trim(), claimCategory, claimAmount.trim());
                    setShowClaim(false);
                  }, 'Deposit claim submitted to escrow.'),
                ), 'danger')}
                {button('Cancel', () => setShowClaim(false))}
              </div>
            </div>
          )}
        </div>
      )}

      <HoloFuelReference terms={t} />

      {problems.length > 0 && (
        <p className="mt-2 flex items-start gap-1.5 rounded-lg border border-[#C83E37]/30 bg-white p-2 text-[#C83E37]">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          The Unyt records do not match this booking's terms: {problems.join('; ')}
        </p>
      )}

      {message && (
        <p className={`mt-2 flex items-center gap-1.5 ${message.error ? 'text-[#C83E37]' : 'text-[#1F6E4A]'}`}>
          {message.error ? <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" /> : <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
          {message.text}
        </p>
      )}

      {/* Less common actions and the details, out of the way */}
      <button
        type="button"
        onClick={() => setShowMore(m => !m)}
        className="mt-3 inline-flex items-center gap-1 font-semibold text-[#6B625C] hover:text-[#231D1A] cursor-pointer"
        aria-expanded={showMore}
      >
        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showMore ? 'rotate-180' : ''}`} aria-hidden="true" />
        More options and details
      </button>
      {showMore && (
        <div className="mt-2 space-y-3 border-t border-[#E8E2D9] pt-3">
          <p className="text-[#6B625C]">
            Cancellation policy <span className="font-mono">{t.policy}</span> (a demo policy): free cancellation until{' '}
            {when(t.cancel_deadline)}. After that, a guest cancellation leaves the host {HHT(lateHostOrNull(view) ?? t.late_cancel_host_amount)}
            {lateHostOrNull(view) !== null && lateHostOrNull(view) !== t.late_cancel_host_amount ? <> (the policy share of the nights; the cleaning fee is refunded)</> : null}.
          </p>

          {(canCheckOut || canEscrowCancel || canDispute) && (
            <div className="flex flex-wrap gap-2">
              {viewer === 'host' && checkout}
              {canEscrowCancel &&
                button(
                  lifecycle?.status === 'CancellationPending'
                    ? 'Re-send cancellation'
                    : s.payment_status !== 'FundsLocked'
                      ? 'Cancel and return the payment'
                      : viewer === 'host'
                        ? 'Cancel stay (guest gets a full refund)'
                        : lateCancel
                          ? `Cancel stay (about ${HHT(lateRefund)} back)`
                          : `Cancel stay (full refund of ${HHT(t.total)})`,
                  () => onCancel?.(),
                  'danger',
                )}
              {canDispute && !showDispute && button('Report a problem (dispute)', () => setShowDispute(true), 'danger')}
            </div>
          )}

          {showDispute && (
            <div className="flex flex-col gap-2 sm:flex-row">
              <select
                value={disputeCategory}
                onChange={e => setDisputeCategory(e.target.value)}
                aria-label="Dispute category"
                className="rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-xs focus:border-[#B86B21] focus:outline-none"
              >
                {Object.entries(DISPUTE_CATEGORY_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>{value === 'other' ? 'Other' : label}</option>
                ))}
              </select>
              <input
                value={disputeReason}
                onChange={e => setDisputeReason(e.target.value)}
                placeholder="What went wrong? Sent privately to the other party."
                aria-label="Dispute details"
                className="flex-1 rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-xs focus:border-[#B86B21] focus:outline-none"
              />
              {button('Open dispute', confirmFirst(
                'Open dispute',
                'Open a dispute? The funds stay locked until the escrow service resolves it; neither of you can release them meanwhile.',
                () =>
                  act('Open dispute', async () => {
                    // Only the category is public; the details go into the private conversation.
                    await sendEscrowSignal(ctx, view, 'dispute', disputeReason.trim(), disputeCategory);
                    setShowDispute(false);
                  }, 'Dispute opened. The funds stay locked until the escrow service resolves it.'),
              ), 'danger')}
            </div>
          )}

          <p className="text-[#6B625C]">
            Held by a Unyt Smart Agreement and run by the <span className="font-semibold">trusted HoloHomes test executor</span>{' '}
            (<span className="font-mono">{b64(t.executor).slice(0, 12)}…</span>). Unyt enforces the lock and who may run it; the
            executor decides when it runs and settles disputes.
          </p>

          <RecoveryDetails assessment={recovery} currency={t.currency} lastChecked={lastChecked} />

          {history.length > 0 && (
            <div>
              <p className="font-semibold text-[#6B625C]">Unyt settlement record</p>
              <ul className="mt-1 space-y-1">
                {history.map(h => (
                  <li key={h.rave} className="flex flex-wrap items-center gap-2 tabular-nums">
                    <Coins className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
                    <span className="font-semibold">{h.outcome}</span>
                    <span className="text-[#6B625C]">
                      host {HHT(h.paid_host)} · guest {HHT(h.paid_guest)} · fee {HHT(h.paid_fee)}
                      {isPositive(h.locked) ? ` · locked ${HHT(h.locked)}` : ''}
                    </span>
                    <span className="font-mono text-[10px] text-[#6B625C]">{h.rave.slice(0, 14)}…</span>
                    {h.problems.length > 0 && <span className="text-[#C83E37]">does not match terms</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * What the recovery assessment means for this person right now, and the only actions that are
 * genuinely available. Nothing here moves money: checking, collecting a payout addressed to you,
 * and recording a payment you already made.
 */
function RecoveryNotice({
  assessment,
  title,
  body,
  busy,
  onCheck,
  onReceipt,
  onResume,
}: {
  assessment: RecoveryAssessment;
  title: string;
  body: string;
  busy: string | null;
  onCheck: () => void;
  onReceipt?: () => void;
  onResume?: () => void;
}) {
  const bad = assessment.status === 'ManualInterventionRequired';
  const small = 'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold disabled:opacity-45 cursor-pointer';
  return (
    <div
      className={`mt-2 rounded-lg border p-2 ${bad ? 'border-[#C83E37]/30 bg-[#FDF2F1] text-[#C83E37]' : 'border-[#B86B21]/30 bg-white text-[#9A5718]'}`}
      data-testid="recovery-notice"
      data-recovery-status={assessment.status}
    >
      <p className="flex items-start gap-1.5 font-semibold">
        {bad ? <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
        {title}
      </p>
      <p className="mt-0.5 text-[#4A423D]">{body}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" disabled={busy !== null} onClick={onCheck} className={`${small} border-[#E8E2D9] bg-white text-[#231D1A]`}>
          <RefreshCw className="h-3 w-3" aria-hidden="true" /> Check payment status
        </button>
        {onReceipt && (
          <button type="button" disabled={busy !== null} onClick={onReceipt} className={`${small} border-[#1F6E4A]/40 bg-white text-[#1F6E4A]`}>
            Complete receipt
          </button>
        )}
        {onResume && (
          <button type="button" disabled={busy !== null} onClick={onResume} className={`${small} border-[#1F6E4A]/40 bg-white text-[#1F6E4A]`}>
            Resume my payment
          </button>
        )}
      </div>
    </div>
  );
}

const OUTSTANDING_TEXT: Record<string, string> = {
  authorisation_not_recorded: 'a payment parked on Unyt is not yet recorded on the booking',
  lock_pending: 'the escrow service has to lock the payment',
  lock_not_recorded: 'the lock happened on Unyt; the booking record is catching up',
  cancellation_pending: 'the escrow service has to apply the cancellation policy',
  settlement_pending: 'the escrow service has to settle the stay',
  dispute_awaiting_award: 'the escrow service has to resolve the dispute',
  execution_not_recorded: 'an execution on Unyt is not yet on the booking record',
  receipt_pending: 'a payout is waiting for your account to receive it',
  late_payment_return_pending: 'the escrow service has to return a payment made after the deadline',
  previous_execution_failed: 'the last attempt was refused by the escrow agreement',
  inspection_pending: 'the deposit is held for the host inspection window',
  deposit_claim_pending: 'the host claimed part of the deposit; awaiting guest response or deadline',
  deposit_disputed: 'the deposit claim is disputed and awaiting executor resolution',
};

/** Recovery details for the curious, kept out of the main flow. */
function RecoveryDetails({ assessment: a, currency, lastChecked }: { assessment: RecoveryAssessment; currency: string; lastChecked: number | null }) {
  const acc = a.accounting;
  return (
    <div className="rounded-lg border border-[#E8E2D9] bg-white p-2 text-[#4A423D]" data-testid="recovery-details">
      <p className="font-semibold text-[#6B625C]">Payment recovery details</p>
      <ul className="mt-1 space-y-0.5">
        <li>
          Outstanding: {a.outstanding ? OUTSTANDING_TEXT[a.outstanding] ?? a.outstanding : 'nothing'}
          {lastChecked ? ` · checked ${new Date(lastChecked).toLocaleTimeString()}` : ''}
        </li>
        <li>
          Last verified execution:{' '}
          {a.last_verified_execution ? `${a.last_verified_execution.outcome} (${a.last_verified_execution.rave.slice(0, 12)}…)` : 'none yet'}
          {' · '}
          {a.financial_outcome_verified ? 'checked against the terms on Unyt' : 'no verified financial outcome yet'}
        </li>
        {acc && (
          <li className="tabular-nums">
            In escrow: {acc.paid_in} {currency} paid in = host {acc.to_host} + guest {acc.to_guest} + fee {acc.to_fee} + still locked{' '}
            {acc.still_locked}
            {acc.balanced ? ' (balances)' : ` (does not balance by ${acc.unaccounted})`}
          </li>
        )}
        <li>
          Recovery: only the agreement&apos;s original escrow executor can lock, settle or refund. Neither you nor HoloHomes can release
          the money another way, and there is no automatic timeout.
        </li>
      </ul>
    </div>
  );
}

/**
 * The booking total in HoloFuel terms, fixed when the host accepted.
 * DEMO PRICING: priced from HOT on CoinGecko as a stand-in for HoloFuel.
 * TODO(release): replace with actual HoloFuel pricing.
 */
function HoloFuelReference({ terms }: { terms: BookingPaymentView['terms'] }) {
  const p = terms.price_reference;
  if (!p) {
    return (
      <p className="mt-2 text-[#6B625C]">No HoloFuel reference price was available when this booking was accepted.</p>
    );
  }
  const hf = Number(p.total_equivalent).toLocaleString(undefined, { maximumFractionDigits: 0 });
  return (
    <div className="mt-2 rounded-lg border border-dashed border-[#B86B21]/50 bg-white p-2 tabular-nums">
      <p>
        Demo estimate only, not a payment option: total ≈ <span className="font-semibold">{hf} HoloFuel</span> at {p.unit_price} {p.display_currency} each, priced{' '}
        {when(Number(p.priced_at))} and fixed when the booking was accepted.
      </p>
      <p className="mt-1 text-[10px] font-semibold uppercase tracking-wide text-[#B86B21]">
        Demo pricing: HOT token price from CoinGecko, used as a stand-in for HoloFuel. Must be replaced with actual HoloFuel
        pricing before release.
      </p>
    </div>
  );
}

/**
 * Host: accept a request and publish its HHT escrow terms in one step, with the executor's
 * escrow service for the listing's currency (HHT-EUR for a EUR listing, and so on).
 */
export function AcceptWithEscrowButton({
  requestHash,
  disabled,
  onDone,
  onError,
  onBusyChange,
}: {
  requestHash: string;
  disabled?: boolean;
  onDone: () => void | Promise<void>;
  onError: (message: string) => void;
  /** Lets the caller disable its other decision buttons while this one is in flight. */
  onBusyChange?: (busy: boolean) => void;
}) {
  const session = useEscrowSession();
  const [busy, setBusyState] = useState(false);
  const setBusy = (b: boolean) => {
    setBusyState(b);
    onBusyChange?.(b);
  };
  if (!session) return null;
  return (
    <button
      type="button"
      disabled={disabled || busy}
      onClick={async () => {
        setBusy(true);
        try {
          // Attaches the DEMO oracle price (HOT as a stand-in for HoloFuel) when one is available.
          const service = await escrowServiceForBooking(session.hh, raw(requestHash), session.devnet.network.executor);
          await acceptWithEscrowPriced(session.hh, session.unyt, {
            request_hash: raw(requestHash),
            escrow_service_hash: service.service_hash,
          });
          await onDone();
        } catch (e) {
          onError(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(false);
        }
      }}
      title="Accept, and ask the guest to pay in HHT test credits (in the listing's currency) through the Unyt escrow agreement"
      className="inline-flex items-center gap-1.5 rounded-xl border border-[#1F6E4A]/40 bg-white px-4 py-2 text-xs font-semibold text-[#1F6E4A] hover:bg-[#EEF6F1] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
    >
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <LockKeyhole className="h-3.5 w-3.5" aria-hidden="true" />}
      <span>Accept with HHT escrow</span>
    </button>
  );
}
