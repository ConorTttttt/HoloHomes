import { DISPUTE_CATEGORY_LABELS } from '../../adapters/privateMessaging';
import type { BookingView } from '../../adapters/HoloHomesAdapter';
import { lifecycleOf } from '../../lib/bookingLifecycle';
import {
  microsToDecimalString,
  parseMicros,
} from '../payment/paymentMath';
import {
  b64,
  type UnytTransaction,
} from '../../../../unyt/lib/transactor.ts';
import type {
  BookingEventView,
  BookingPaymentView,
  EscrowExecution,
  EscrowOutcome,
  EscrowServiceView,
} from '../../../../unyt/lib/escrow.ts';
import type {
  BalanceAvailability,
  CurrencyBalance,
  EscrowBucket,
  EscrowSummaryItem,
  IncomingPayoutItem,
  WalletCurrencyDefinition,
  WalletTransaction,
  WalletTransactionDirection,
  WalletTransactionStatus,
  WalletTransactionType,
} from './walletTypes';

export interface NetworkCurrencyInput {
  symbol: string;
  fiat: string;
  index: string;
  name: string;
  testOnly: boolean;
}

/**
 * Discovers supported wallet currencies dynamically from network metadata and/or
 * registered EscrowService views. Never hardcodes unit indices.
 */
export function mapNetworkCurrencies(
  networkCurrencies?: NetworkCurrencyInput[] | null,
  services?: EscrowServiceView[] | null,
): WalletCurrencyDefinition[] {
  const seen = new Map<string, WalletCurrencyDefinition>();

  if (Array.isArray(networkCurrencies)) {
    for (const c of networkCurrencies) {
      if (!c?.symbol || c.index === undefined || c.index === null || String(c.index).trim() === '') {
        continue;
      }
      const key = String(c.index);
      if (!seen.has(key)) {
        seen.set(key, {
          symbol: c.symbol,
          fiat: c.fiat || c.symbol.replace(/^HHT-/, ''),
          index: key,
          name: c.name || c.symbol,
          testOnly: Boolean(c.testOnly),
        });
      }
    }
  }

  if (Array.isArray(services)) {
    for (const view of services) {
      const s = view?.service;
      if (!s?.currency || s.unit_index === undefined || s.unit_index === null) continue;
      const key = String(s.unit_index);
      if (!seen.has(key)) {
        seen.set(key, {
          symbol: s.currency,
          fiat: s.currency.replace(/^HHT-/, ''),
          index: key,
          name: s.name || s.currency,
          testOnly: Boolean(s.test_network),
        });
      }
    }
  }

  return Array.from(seen.values());
}

/**
 * Extracts a single unit's exact decimal balance from a Unyt UnitMap.
 * Never substitutes missing or invalid data with "0".
 */
export function extractBalanceForUnit(
  unitMap: Record<string, string> | null | undefined,
  unitIndex: string,
): { value: string | null; status: BalanceAvailability } {
  if (!unitMap || typeof unitMap !== 'object') {
    return { value: null, status: 'unavailable' };
  }
  if (!(unitIndex in unitMap)) {
    return { value: null, status: 'missing' };
  }
  const rawVal = unitMap[unitIndex];
  const parsed = parseMicros(rawVal);
  if (parsed === null) {
    return { value: null, status: 'unavailable' };
  }
  return { value: microsToDecimalString(parsed), status: 'available' };
}

/**
 * Produces plain-language escrow explanation and expected next action from authoritative
 * booking payment and lifecycle state. Does not independently derive settlement outcomes.
 */
/**
 * What the verified Unyt record says about a booking's escrow (from `accountEscrow` over
 * `verifiedHistory`, unyt/lib/recovery.ts): whether any RAVE ran, and what is still locked.
 */
export interface EscrowRecord {
  executed: boolean;
  stillLocked: string;
}

export function describeEscrowState(
  payment: BookingPaymentView,
  booking: BookingView,
  role: 'guest' | 'host',
  record: EscrowRecord | null = null,
): {
  plainExplanation: string;
  expectedNextAction: string;
  bucket: EscrowBucket;
  isOutstanding: boolean;
  lockedAmount: string | null;
} {
  const lc = lifecycleOf(booking);
  const ps = payment.state.payment_status;
  const currency = payment.terms.currency;
  const closedOnHoloHomes = ps === 'Settled' || ps === 'Refunded' || ps === 'PartiallyRefunded';

  // Unyt has run the escrow to completion but HoloHomes has not recorded it yet (recovery's
  // "Synchronising"). The money has left the lock: it is in the receivers' incoming payouts or
  // already in their ledgers, so counting it here as held or pending would count it twice.
  if (record?.executed && !closedOnHoloHomes && parseMicros(record.stillLocked) === 0n && ps !== 'Unpaid' && ps !== 'PaymentFailed') {
    return {
      plainExplanation:
        'The escrow service has already paid this booking out on Unyt; HoloHomes is catching up. Anything paid to you is listed under payouts to collect or in your balance.',
      expectedNextAction: 'Nothing to do: HoloHomes records the settlement shortly',
      bucket: 'settled_or_closed',
      isOutstanding: false,
      lockedAmount: '0',
    };
  }
  // What is actually in the lock, from Unyt, once a lock exists; the terms' total before that.
  const locked = record?.executed ? record.stillLocked : payment.terms.total;

  if (lc.status === 'CancellationPending') {
    const isRefundAll =
      lc.cancellation?.guest_refund &&
      parseMicros(lc.cancellation.guest_refund) === parseMicros(payment.terms.total);
    return {
      plainExplanation:
        role === 'guest'
          ? isRefundAll
            ? 'Your refund is being processed by the escrow service.'
            : 'Your cancellation has been recorded and the settlement split is being processed.'
          : 'This booking was cancelled and the escrow settlement is being processed.',
      expectedNextAction: lc.awaiting_executor
        ? 'Waiting for the escrow service to settle the refund'
        : 'Awaiting settlement confirmation',
      bucket: role === 'guest' ? 'pending_refund' : 'settled_or_closed',
      isOutstanding: true,
      lockedAmount: locked,
    };
  }

  switch (ps) {
    case 'Unpaid':
      return {
        plainExplanation:
          role === 'guest'
            ? `Your stay is accepted. Authorise ${payment.terms.total} ${currency} into escrow to confirm your booking.`
            : 'Accepted and awaiting the guest’s escrow payment authorisation.',
        expectedNextAction:
          role === 'guest'
            ? 'Authorise escrow payment in Trips before the deadline'
            : 'Wait for guest payment authorisation',
        bucket: 'awaiting_payment',
        isOutstanding: lc.status === 'AwaitingPayment',
        lockedAmount: null,
      };

    case 'AuthorisationPending':
      return {
        plainExplanation:
          role === 'guest'
            ? 'Your payment authorisation was submitted and is waiting to lock in escrow.'
            : 'The guest submitted payment authorisation; waiting for escrow lock confirmation.',
        expectedNextAction: 'Waiting for escrow lock confirmation',
        bucket: role === 'guest' ? 'held_in_escrow' : 'pending_payout',
        isOutstanding: true,
        lockedAmount: locked,
      };

    case 'PaymentFailed':
      return {
        plainExplanation:
          role === 'guest'
            ? 'The previous payment attempt did not lock in escrow. No funds are held.'
            : 'The guest’s payment did not lock in escrow.',
        expectedNextAction:
          role === 'guest'
            ? 'Retry payment or cancel before the payment deadline'
            : 'Wait for guest to retry before deadline',
        bucket: 'awaiting_payment',
        isOutstanding: lc.status === 'AwaitingPayment',
        lockedAmount: null,
      };

    case 'FundsLocked':
      return {
        plainExplanation:
          role === 'guest'
            ? 'Your payment is held in escrow until the booking’s settlement conditions are met.'
            : 'The guest’s payment is locked in escrow and will settle after check-out.',
        expectedNextAction:
          lc.status === 'Confirmed'
            ? 'Check in when your stay begins'
            : lc.status === 'CheckedIn'
              ? 'Check out at the end of the stay to start deposit settlement'
              : 'Your security deposit is awaiting settlement',
        bucket: role === 'guest' ? 'held_in_escrow' : 'pending_payout',
        isOutstanding: true,
        lockedAmount: locked,
      };

    case 'SettlementPending':
      return {
        plainExplanation:
          role === 'guest'
            ? 'Your security deposit is awaiting settlement following check-out.'
            : 'Stay checked out; accommodation payout and deposit return are awaiting settlement.',
        expectedNextAction: 'Waiting for escrow settlement execution',
        bucket: role === 'guest' ? 'held_in_escrow' : 'pending_payout',
        isOutstanding: true,
        lockedAmount: locked,
      };

    case 'Disputed':
      return {
        plainExplanation:
          'A dispute is open. Funds remain safely locked in escrow until the dispute is resolved.',
        expectedNextAction: 'Awaiting dispute resolution from the escrow executor',
        bucket: 'held_in_escrow',
        isOutstanding: true,
        lockedAmount: locked,
      };

    // Booking agreements v2: the accommodation is settled; the deposit stays locked for inspection.
    case 'DepositHeld':
      return {
        plainExplanation:
          role === 'guest'
            ? `Stay settled. Your ${payment.terms.deposit} ${currency} deposit is held for the host's inspection and comes back automatically unless the host claims part of it.`
            : `Accommodation paid out. The guest's ${payment.terms.deposit} ${currency} deposit is held for your inspection: release it, or claim up to the deposit before the inspection ends.`,
        expectedNextAction:
          lc.status === 'DepositClaimed'
            ? role === 'guest'
              ? 'Accept or dispute the host’s deposit claim'
              : 'Waiting for the guest to answer your deposit claim'
            : lc.status === 'DepositDisputed'
              ? 'Awaiting the escrow executor’s decision on the deposit claim'
              : role === 'guest'
                ? 'Nothing to do: the deposit returns when the inspection ends'
                : 'Release the deposit or make a claim before the inspection ends',
        bucket: role === 'guest' ? 'held_in_escrow' : 'pending_payout',
        isOutstanding: true,
        lockedAmount: record?.executed ? record.stillLocked : payment.terms.deposit,
      };

    case 'Settled':
      return {
        plainExplanation:
          role === 'guest'
            ? 'Stay settled. Your accommodation payment completed and your refundable deposit was released.'
            : 'Stay settled. Your accommodation payout has been released from escrow.',
        expectedNextAction: 'Completed — no further payment action needed',
        bucket: 'settled_or_closed',
        isOutstanding: false,
        lockedAmount: '0',
      };

    case 'Refunded':
      return {
        plainExplanation:
          role === 'guest'
            ? 'This booking was refunded in full according to the cancellation terms.'
            : 'This booking was cancelled with a full refund to the guest.',
        expectedNextAction: 'Completed — refund settled',
        bucket: 'settled_or_closed',
        isOutstanding: false,
        lockedAmount: '0',
      };

    case 'PartiallyRefunded':
      return {
        plainExplanation:
          'This booking settled under the late-cancellation policy.',
        expectedNextAction: 'Completed — settlement executed',
        bucket: 'settled_or_closed',
        isOutstanding: false,
        lockedAmount: '0',
      };
  }
}

/**
 * Classifies a BookingView with payment info into a user-facing EscrowSummaryItem.
 */
export function classifyEscrowItem(params: {
  booking: BookingView;
  agentKey: string;
  listingTitle: string;
  listingPhotoUrl?: string | null;
  roleHint?: 'guest' | 'host';
  record?: EscrowRecord | null;
}): EscrowSummaryItem | null {
  const { booking, agentKey, listingTitle, listingPhotoUrl, roleHint, record = null } = params;
  const payment = booking.payment;
  if (!payment) return null;

  const role: 'guest' | 'host' =
    roleHint ?? (b64(payment.host) === agentKey ? 'host' : 'guest');
  const lc = lifecycleOf(booking);
  const info = describeEscrowState(payment, booking, role, record);

  return {
    bookingHash: booking.request_hash,
    role,
    listingHash: booking.request.listing_hash,
    listingTitle,
    listingPhotoUrl: listingPhotoUrl ?? null,
    checkInUs: booking.request.check_in,
    checkOutUs: booking.request.check_out,
    currency: payment.terms.currency,
    accommodation: payment.terms.accommodation,
    deposit: payment.terms.deposit,
    serviceFee: payment.terms.service_fee,
    total: payment.terms.total,
    lockedAmount: info.lockedAmount,
    lifecycle: lc,
    paymentStatus: payment.state.payment_status,
    plainExplanation: info.plainExplanation,
    expectedNextAction: info.expectedNextAction,
    isOutstanding: info.isOutstanding,
    bucket: info.bucket,
    priceReference: payment.terms.price_reference ?? null,
  };
}

export interface BookingAgreementContext {
  bookingHash: string;
  role: 'guest' | 'host';
  listingTitle: string;
}

type RaveAllocation = { receiver: unknown; amounts: Record<string, string> };

function getRaveDetails(tx: UnytTransaction): {
  smartAgreementHash: string | null;
  allocations: RaveAllocation[] | null;
} {
  const rave = (
    tx.details as
      | {
          RAVE?: {
            smart_agreement?: unknown;
            output?: { unyt_allocation?: RaveAllocation[] };
          };
        }
      | undefined
  )?.RAVE;
  const topOutput = (tx as { output?: { unyt_allocation?: RaveAllocation[] } }).output;
  const sa = rave?.smart_agreement;
  const smartAgreementHash =
    sa !== undefined && sa !== null
      ? typeof sa === 'string'
        ? sa
        : b64(sa as Uint8Array)
      : null;
  const allocations = Array.isArray(rave?.output?.unyt_allocation)
    ? rave.output.unyt_allocation
    : Array.isArray(topOutput?.unyt_allocation)
      ? topOutput.unyt_allocation
      : null;
  return { smartAgreementHash, allocations };
}

function normalizeTimestampMs(rawTs: unknown): number | null {
  const n = Number(rawTs ?? 0);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n > 1e14 ? Math.floor(n / 1000) : n;
}

/**
 * Extracts collectible incoming RAVE payouts addressed to `agentKey`, linking each to its
 * matching HoloHomes booking by smart agreement hash when available.
 */
export function extractIncomingPayouts(params: {
  incomingRaves: UnytTransaction[];
  currencies: WalletCurrencyDefinition[];
  agentKey: string;
  bookingsByAgreement?: Map<string, BookingAgreementContext>;
}): IncomingPayoutItem[] {
  const { incomingRaves, currencies, agentKey, bookingsByAgreement } = params;
  const byIndex = new Map(currencies.map(c => [c.index, c]));
  const items: IncomingPayoutItem[] = [];

  for (const tx of incomingRaves) {
    const raveHash = b64(tx.id);
    const { smartAgreementHash, allocations } = getRaveDetails(tx);
    const bookingCtx = smartAgreementHash
      ? bookingsByAgreement?.get(smartAgreementHash) ?? null
      : null;
    const timestampMs = normalizeTimestampMs(tx.timestamp ?? (tx as { executed_timestamp?: unknown }).executed_timestamp);

    const perUnitMicros = new Map<string, bigint>();

    // Prefer explicit allocation entries addressed to `agentKey` so recipient identity is verified
    if (allocations) {
      for (const alloc of allocations) {
        if (b64(alloc.receiver as Uint8Array | string) !== agentKey) continue;
        for (const [idx, val] of Object.entries(alloc.amounts ?? {})) {
          const m = parseMicros(val);
          if (m !== null && m > 0n) {
            perUnitMicros.set(idx, (perUnitMicros.get(idx) ?? 0n) + m);
          }
        }
      }
    }

    // Fall back to `tx.amount` only when RAVE output allocations are absent (e.g., simplified fixtures)
    if (perUnitMicros.size === 0 && !allocations && tx.amount) {
      for (const [idx, val] of Object.entries(tx.amount)) {
        const m = parseMicros(val);
        if (m !== null && m > 0n) {
          perUnitMicros.set(idx, (perUnitMicros.get(idx) ?? 0n) + m);
        }
      }
    }

    for (const [unitIndex, micros] of perUnitMicros.entries()) {
      const currency = byIndex.get(unitIndex)?.symbol ?? currencies[0]?.symbol ?? 'HHT';
      items.push({
        raveHash,
        agreementHash: smartAgreementHash,
        amount: microsToDecimalString(micros),
        currency,
        unitIndex,
        bookingHash: bookingCtx?.bookingHash ?? null,
        bookingRole: bookingCtx?.role ?? null,
        listingTitle: bookingCtx?.listingTitle ?? null,
        timestampMs,
      });
    }
  }

  return items;
}

/**
 * Sums unit amounts from Unyt `getIncomingRaves()` transactions.
 */
export function sumIncomingRavesByUnit(
  incomingRaves: UnytTransaction[],
  agentKey: string,
  unitIndex: string,
): string | null {
  let total = 0n;
  let sawAny = false;
  for (const tx of incomingRaves) {
    const { allocations } = getRaveDetails(tx);
    if (allocations) {
      for (const alloc of allocations) {
        if (b64(alloc.receiver as Uint8Array | string) === agentKey) {
          const m = parseMicros(alloc.amounts?.[unitIndex]);
          if (m !== null && m > 0n) {
            total += m;
            sawAny = true;
          }
        }
      }
      continue;
    }
    const direct = tx.amount?.[unitIndex];
    if (direct !== undefined) {
      const m = parseMicros(direct);
      if (m !== null && m > 0n) {
        total += m;
        sawAny = true;
      }
    }
  }
  return sawAny ? microsToDecimalString(total) : '0';
}

/**
 * Aggregates per-currency balances cleanly without combining different currencies or
 * double-counting locked escrow funds, pending refunds, pending payouts, and ledger balances.
 */
export function buildCurrencyBalances(params: {
  currencies: WalletCurrencyDefinition[];
  ledgerBalanceMap: Record<string, string> | null;
  creditLimitMap: Record<string, string> | null;
  escrowItems: EscrowSummaryItem[];
  incomingRaves: UnytTransaction[];
  agentKey: string;
  ledgerFailed?: boolean;
  /** Released-but-not-yet-visible payouts to this agent, by unit index (see `releasedNotArrived`). */
  releasedNotArrivedByUnit?: Record<string, string>;
}): Record<string, CurrencyBalance> {
  const {
    currencies,
    ledgerBalanceMap,
    creditLimitMap,
    escrowItems,
    incomingRaves,
    agentKey,
    ledgerFailed = false,
    releasedNotArrivedByUnit = {},
  } = params;

  const result: Record<string, CurrencyBalance> = {};

  for (const currency of currencies) {
    let extracted = ledgerFailed
      ? { value: null, status: 'unavailable' as BalanceAvailability }
      : extractBalanceForUnit(ledgerBalanceMap, currency.index);

    const creditExtracted = creditLimitMap
      ? extractBalanceForUnit(creditLimitMap, currency.index)
      : { value: null, status: 'unavailable' as BalanceAvailability };

    // On Unyt, `get_ledger().balance` omits units with zero activity until a spend/receipt occurs,
    // while `get_my_current_applied_credit_limit()` lists every active unit index on the network.
    if (
      !ledgerFailed &&
      ledgerBalanceMap !== null &&
      extracted.status === 'missing' &&
      creditExtracted.status === 'available'
    ) {
      extracted = { value: '0', status: 'available' };
    }

    let spendingPower: string | null = extracted.value;
    if (extracted.value !== null && creditExtracted.value !== null) {
      const lb = parseMicros(extracted.value);
      const cl = parseMicros(creditExtracted.value);
      if (lb !== null && cl !== null) {
        spendingPower = microsToDecimalString(lb + cl);
      }
    }

    let heldInEscrowMicros = 0n;
    let pendingRefundsMicros = 0n;
    let pendingHostPayoutsMicros = 0n;

    // Each escrow item contributes to at most ONE category so funds are never counted twice.
    for (const item of escrowItems) {
      if (item.currency !== currency.symbol) continue;
      if (item.bucket === 'held_in_escrow' && item.role === 'guest') {
        const m = parseMicros(item.lockedAmount ?? item.total);
        if (m !== null && m > 0n) heldInEscrowMicros += m;
      } else if (item.bucket === 'pending_refund' && item.role === 'guest') {
        const refundAmt = item.lifecycle.cancellation?.guest_refund ?? item.lockedAmount ?? item.total;
        const m = parseMicros(refundAmt);
        if (m !== null && m > 0n) pendingRefundsMicros += m;
      } else if (item.bucket === 'pending_payout' && item.role === 'host') {
        // Host payout on a normal stay is accommodation (deposit returns to guest).
        const m = parseMicros(item.accommodation);
        if (m !== null && m > 0n) pendingHostPayoutsMicros += m;
      }
    }

    const unclaimedIncoming = ledgerFailed
      ? null
      : sumIncomingRavesByUnit(incomingRaves, agentKey, currency.index);

    result[currency.symbol] = {
      currency,
      ledgerBalance: extracted.value,
      creditLimit: creditExtracted.value,
      availableSpendingPower: spendingPower,
      heldInEscrow: ledgerFailed ? null : microsToDecimalString(heldInEscrowMicros),
      pendingRefunds: ledgerFailed ? null : microsToDecimalString(pendingRefundsMicros),
      pendingHostPayouts: ledgerFailed ? null : microsToDecimalString(pendingHostPayoutsMicros),
      unclaimedIncoming,
      releasedNotArrived: ledgerFailed ? null : (releasedNotArrivedByUnit[currency.index] ?? '0'),
      balanceStatus: extracted.status,
    };
  }

  return result;
}

function outcomeToTxMeta(
  outcome: EscrowOutcome,
  role: 'guest' | 'host' | 'other',
  ex: { paid_host: string; paid_guest: string; paid_fee: string; locked: string },
): {
  type: WalletTransactionType;
  title: string;
  description: string;
  amount: string | null;
  direction: WalletTransactionDirection;
  status: WalletTransactionStatus;
} {
  switch (outcome) {
    case 'locked':
      return {
        type: 'escrow_lock',
        title: 'Escrow payment locked',
        description:
          role === 'guest'
            ? 'Your stay payment and refundable deposit are locked in escrow.'
            : 'Guest payment is locked in escrow for this stay.',
        amount: ex.locked,
        direction: role === 'guest' ? 'locked' : 'neutral',
        status: 'locked',
      };
    case 'settled':
      return role === 'host'
        ? {
            type: 'accommodation_payout',
            title: 'Accommodation payout released',
            description: 'Host accommodation payout settled from escrow.',
            amount: ex.paid_host,
            direction: 'in',
            status: 'completed',
          }
        : {
            type: 'deposit_return',
            title: 'Stay settled · deposit returned',
            description: 'Stay completed and refundable security deposit returned.',
            amount: ex.paid_guest,
            direction: 'in',
            status: 'completed',
          };
    case 'host_cancelled_full_refund':
    case 'guest_cancelled_full_refund':
    case 'cancelled_before_confirmation':
    case 'late_payment_returned':
      return {
        type: 'refund',
        title: 'Escrow refund settled',
        description: 'Locked funds were returned to the guest under cancellation terms.',
        amount: ex.paid_guest,
        direction: role === 'guest' ? 'in' : 'neutral',
        status: 'completed',
      };
    case 'guest_cancelled_late':
      return role === 'host'
        ? {
            type: 'accommodation_payout',
            title: 'Late-cancellation payout',
            description: 'Partial payout released under the cancellation policy.',
            amount: ex.paid_host,
            direction: 'in',
            status: 'completed',
          }
        : {
            type: 'refund',
            title: 'Partial cancellation refund',
            description: 'Partial refund returned under the cancellation policy.',
            amount: ex.paid_guest,
            direction: 'in',
            status: 'completed',
          };
    case 'dispute_resolved':
      return {
        type: 'dispute_settlement',
        title: 'Dispute settled',
        description: 'Escrow dispute resolved and funds allocated.',
        amount: role === 'host' ? ex.paid_host : ex.paid_guest,
        direction: 'in',
        status: 'completed',
      };
    case 'disputed':
    case 'held':
      return {
        type: 'escrow_lock',
        title: 'Funds held for dispute',
        description: 'Escrow funds remain locked pending dispute resolution.',
        amount: ex.locked,
        direction: 'locked',
        status: 'disputed',
      };
    // Booking agreements v2 (holohomes_booking_escrow_v2).
    case 'accommodation_settled':
      return role === 'host'
        ? {
            type: 'accommodation_payout',
            title: 'Accommodation payout released',
            description: 'Accommodation paid out after the HoloHomes fee; the deposit stays locked for inspection.',
            amount: ex.paid_host,
            direction: 'in',
            status: 'completed',
          }
        : {
            type: 'escrow_lock',
            title: 'Stay settled · deposit held for inspection',
            description: 'The host was paid; your refundable deposit stays locked until the inspection ends.',
            amount: ex.locked,
            direction: 'locked',
            status: 'locked',
          };
    case 'deposit_released':
      return {
        type: 'deposit_return',
        title: 'Deposit returned',
        description: 'The refundable security deposit was returned to the guest.',
        amount: ex.paid_guest,
        direction: role === 'guest' ? 'in' : 'neutral',
        status: 'completed',
      };
    case 'deposit_claimed':
    case 'deposit_disputed':
      return {
        type: 'escrow_lock',
        title: outcome === 'deposit_claimed' ? 'Deposit claim made' : 'Deposit claim disputed',
        description: 'The deposit stays locked until the claim is accepted, answered or resolved.',
        amount: ex.locked,
        direction: 'locked',
        status: outcome === 'deposit_disputed' ? 'disputed' : 'locked',
      };
    case 'deposit_claim_settled':
    case 'deposit_dispute_resolved':
      return {
        type: role === 'host' ? 'dispute_settlement' : 'deposit_return',
        title: outcome === 'deposit_claim_settled' ? 'Deposit claim settled' : 'Deposit dispute resolved',
        description: 'The claimed part of the deposit went to the host and the rest back to the guest.',
        amount: role === 'host' ? ex.paid_host : ex.paid_guest,
        direction: role === 'other' ? 'neutral' : 'in',
        status: 'completed',
      };
    case 'expired':
      return {
        type: 'booking_event',
        title: 'Reservation expired unpaid',
        description: 'Payment deadline passed without a lock; no funds moved.',
        amount: '0',
        direction: 'neutral',
        status: 'completed',
      };
  }
}

export function mapEscrowExecutionToTransaction(params: {
  execution: EscrowExecution & { problems?: string[] };
  booking: BookingView;
  listingTitle: string;
  agentKey: string;
  roleHint?: 'guest' | 'host';
}): WalletTransaction {
  const { execution, booking, listingTitle, agentKey, roleHint } = params;
  const currency = booking.payment?.terms.currency ?? 'HHT';
  const role: 'guest' | 'host' | 'other' =
    roleHint ??
    (booking.payment && b64(booking.payment.host) === agentKey
      ? 'host'
      : booking.payment && b64(booking.payment.guest) === agentKey
        ? 'guest'
        : 'other');

  const meta = outcomeToTxMeta(execution.outcome, role, execution);
  return {
    id: `rave:${execution.rave}`,
    dedupKey: `rave:${execution.rave}`,
    type: meta.type,
    category: execution.outcome === 'expired' ? 'informational' : 'financial',
    title: meta.title,
    description: meta.description,
    amount: meta.amount,
    currency,
    direction: meta.direction,
    status: meta.status,
    timestampMs: execution.timestamp > 0 ? Math.floor(execution.timestamp / 1000) : null,
    bookingHash: booking.request_hash,
    bookingRole: role === 'other' ? null : role,
    listingHash: booking.request.listing_hash,
    listingTitle,
    referenceId: execution.rave,
    source: 'unyt_rave',
    verified: (execution.problems?.length ?? 0) === 0,
    verificationProblems: execution.problems ?? [],
    breakdown: {
      host: execution.paid_host,
      guest: execution.paid_guest,
      fee: execution.paid_fee,
      locked: execution.locked,
    },
  };
}

export function mapBookingEventToTransaction(params: {
  eventView: BookingEventView;
  booking: BookingView;
  listingTitle: string;
  agentKey: string;
  roleHint?: 'guest' | 'host';
}): WalletTransaction | null {
  const { eventView, booking, listingTitle, agentKey, roleHint } = params;
  const payment = booking.payment;
  if (!payment) return null;

  const currency = payment.terms.currency;
  const role: 'guest' | 'host' | 'other' =
    roleHint ??
    (b64(payment.host) === agentKey
      ? 'host'
      : b64(payment.guest) === agentKey
        ? 'guest'
        : 'other');
  const eventHash = b64(eventView.event_hash);
  const timestampMs = Math.floor(eventView.timestamp / 1000);
  const kind = eventView.event.kind;

  if (typeof kind === 'object' && 'PaymentAuthorised' in kind) {
    const spendHash = kind.PaymentAuthorised.unyt_spend;
    return {
      id: `spend:${spendHash}`,
      dedupKey: `spend:${spendHash}`,
      type: 'booking_payment',
      category: 'financial',
      title: 'Payment authorised',
      description:
        role === 'guest'
          ? 'You authorised payment into the stay escrow agreement.'
          : 'The guest authorised payment for this stay.',
      amount: payment.terms.total,
      currency,
      direction: role === 'guest' ? 'out' : 'neutral',
      status:
        payment.state.payment_status === 'AuthorisationPending' ? 'pending' : 'completed',
      timestampMs,
      bookingHash: booking.request_hash,
      bookingRole: role === 'other' ? null : role,
      listingHash: booking.request.listing_hash,
      listingTitle,
      referenceId: spendHash,
      source: 'holohomes_escrow',
    };
  }

  if (typeof kind === 'object' && 'EscrowExecuted' in kind) {
    const ex = kind.EscrowExecuted;
    const meta = outcomeToTxMeta(ex.outcome, role, ex);
    return {
      id: `rave:${ex.unyt_rave}`,
      dedupKey: `rave:${ex.unyt_rave}`,
      type: meta.type,
      category: ex.outcome === 'expired' ? 'informational' : 'financial',
      title: meta.title,
      description: meta.description,
      amount: meta.amount,
      currency,
      direction: meta.direction,
      status: meta.status,
      timestampMs,
      bookingHash: booking.request_hash,
      bookingRole: role === 'other' ? null : role,
      listingHash: booking.request.listing_hash,
      listingTitle,
      referenceId: ex.unyt_rave,
      source: 'holohomes_escrow',
      breakdown: {
        host: ex.paid_host,
        guest: ex.paid_guest,
        fee: ex.paid_fee,
        locked: ex.locked,
      },
    };
  }

  if (typeof kind === 'object' && 'DisputeOpened' in kind) {
    return {
      id: `event:${eventHash}`,
      dedupKey: `event:${eventHash}`,
      type: 'booking_event',
      category: 'informational',
      title: 'Dispute opened',
      // The public record holds a category only; any details are in the private conversation.
      description: DISPUTE_CATEGORY_LABELS[kind.DisputeOpened.reason]
        ? `A dispute was opened: ${DISPUTE_CATEGORY_LABELS[kind.DisputeOpened.reason]}.`
        : 'A dispute was opened for this stay.',
      amount: null,
      currency,
      direction: 'neutral',
      status: 'disputed',
      timestampMs,
      bookingHash: booking.request_hash,
      bookingRole: role === 'other' ? null : role,
      listingHash: booking.request.listing_hash,
      listingTitle,
      referenceId: eventHash,
      source: 'holohomes_escrow',
    };
  }

  if (typeof kind === 'object' && 'ExecutionFailed' in kind) {
    return {
      id: `event:${eventHash}`,
      dedupKey: `event:${eventHash}`,
      type: 'booking_event',
      category: 'informational',
      title: 'Escrow check failed',
      description: kind.ExecutionFailed.reason || 'Escrow execution could not complete.',
      amount: null,
      currency,
      direction: 'neutral',
      status: 'failed',
      timestampMs,
      bookingHash: booking.request_hash,
      bookingRole: role === 'other' ? null : role,
      listingHash: booking.request.listing_hash,
      listingTitle,
      referenceId: eventHash,
      source: 'holohomes_escrow',
    };
  }

  if (kind === 'CheckedIn' || kind === 'CheckedOut') {
    return {
      id: `event:${eventHash}`,
      dedupKey: `event:${eventHash}`,
      type: 'booking_event',
      category: 'informational',
      title: kind === 'CheckedIn' ? 'Check-in confirmed' : 'Check-out confirmed',
      description:
        kind === 'CheckedIn'
          ? 'Stay check-in milestone recorded.'
          : 'Stay check-out milestone recorded.',
      amount: null,
      currency,
      direction: 'neutral',
      status: 'completed',
      timestampMs,
      bookingHash: booking.request_hash,
      bookingRole: role === 'other' ? null : role,
      listingHash: booking.request.listing_hash,
      listingTitle,
      referenceId: eventHash,
      source: 'holohomes_escrow',
    };
  }

  return null;
}

/**
 * Maps raw Unyt `getHistory()` records defensively without assuming an exact unstable shape.
 */
export function mapUnytHistoryToTransactions(
  historyResult: unknown,
  currencies: WalletCurrencyDefinition[],
): { items: WalletTransaction[]; supported: boolean } {
  let rawEntries: unknown[] | null = null;
  if (Array.isArray(historyResult)) {
    rawEntries = historyResult;
  } else if (historyResult && typeof historyResult === 'object') {
    const obj = historyResult as Record<string, unknown>;
    if (Array.isArray(obj.items)) rawEntries = obj.items;
    else if (Array.isArray(obj.transactions)) rawEntries = obj.transactions;
    else if (Array.isArray(obj.history)) rawEntries = obj.history;
  }

  if (!rawEntries) {
    return { items: [], supported: false };
  }

  const byIndex = new Map(currencies.map(c => [c.index, c]));
  const items: WalletTransaction[] = [];

  for (const entry of rawEntries) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const rawId = rec.id ?? rec.hash ?? rec.action_hash;
    if (!rawId) continue;
    const id = b64(rawId as Uint8Array | string);
    const txTypeRaw = String(rec.tx_type ?? rec.transaction_type ?? rec.type ?? rec.kind ?? '');
    const txTypeStr = txTypeRaw.toLowerCase();
    const details = rec.details as Record<string, unknown> | undefined;
    const timestampMs = normalizeTimestampMs(rec.timestamp ?? rec.created_at);

    let amountStr: string | null = null;
    let currencySymbol = currencies[0]?.symbol ?? 'HHT';
    const amountMap = rec.amount as Record<string, string> | undefined;
    if (amountMap && typeof amountMap === 'object') {
      for (const [idx, val] of Object.entries(amountMap)) {
        const m = parseMicros(val);
        if (m !== null && (m !== 0n || Object.keys(amountMap).length === 1)) {
          amountStr = microsToDecimalString(m < 0n ? -m : m);
          currencySymbol = byIndex.get(idx)?.symbol ?? currencySymbol;
          break;
        }
      }
    }

    // Receipt entries reference the underlying RAVE hash in `details.Receipt.source.ExecutionInstance`
    const receiptObj = details?.Receipt as
      | { source?: { ExecutionInstance?: unknown } }
      | undefined;
    const receiptRaveRaw = receiptObj?.source?.ExecutionInstance;
    const receiptRaveHash = receiptRaveRaw
      ? b64(receiptRaveRaw as Uint8Array | string)
      : null;

    if (txTypeRaw === 'Receipt' && receiptRaveHash) {
      items.push({
        id: `unyt:${id}`,
        dedupKey: `rave:${receiptRaveHash}`,
        type: 'accommodation_payout',
        category: 'financial',
        title: 'Escrow payout collected',
        description: 'Collected into your Unyt ledger.',
        amount: amountStr,
        currency: currencySymbol,
        direction: 'in',
        status: 'completed',
        timestampMs,
        referenceId: receiptRaveHash,
        source: 'unyt_history',
      });
      continue;
    }

    if (txTypeRaw === 'ParkedSpend') {
      items.push({
        id: `spend:${id}`,
        dedupKey: `spend:${id}`,
        type: 'booking_payment',
        category: 'financial',
        title: 'Payment authorised',
        description: 'Parked spend recorded on your Unyt account.',
        amount: amountStr,
        currency: currencySymbol,
        direction: 'out',
        status: 'completed',
        timestampMs,
        referenceId: id,
        source: 'unyt_history',
      });
      continue;
    }

    if (txTypeRaw === 'Parked') {
      items.push({
        id: `unyt:${id}`,
        dedupKey: `tx:${id}`,
        type: 'booking_event',
        category: 'informational',
        title: 'Agreement signal recorded',
        description: 'Signed instruction parked on a Unyt Smart Agreement.',
        amount: null,
        currency: currencySymbol,
        direction: 'neutral',
        status: 'completed',
        timestampMs,
        referenceId: id,
        source: 'unyt_history',
      });
      continue;
    }

    const raveDetails = details?.RAVE as
      | {
          smart_agreement_title?: string;
          output?: { credit_limit?: Record<string, string> | null };
        }
      | undefined;
    const isCreditRave =
      Boolean(raveDetails?.output?.credit_limit) ||
      txTypeStr.includes('credit') ||
      (raveDetails?.smart_agreement_title ?? '').toLowerCase().includes('credit');

    if (isCreditRave) {
      const creditMap = raveDetails?.output?.credit_limit ?? undefined;
      let creditAmt: string | null = amountStr;
      let creditCurr = currencySymbol;
      if (!creditAmt && creditMap) {
        const firstEntry = Object.entries(creditMap)[0];
        if (firstEntry) {
          creditAmt = firstEntry[1];
          creditCurr = byIndex.get(firstEntry[0])?.symbol ?? creditCurr;
        }
      }
      items.push({
        id: `unyt:${id}`,
        dedupKey: `tx:${id}`,
        type: 'credit_allocation',
        category: 'informational',
        title: 'Mutual-credit limit applied',
        description: 'Unyt credit limit check recorded for your account.',
        amount: creditAmt,
        currency: creditCurr,
        direction: 'neutral',
        status: 'completed',
        timestampMs,
        referenceId: id,
        source: 'unyt_history',
      });
      continue;
    }

    const isRave = txTypeStr.includes('rave');
    const type: WalletTransactionType = txTypeStr.includes('fee') ? 'service_fee' : 'other';

    items.push({
      id: `unyt:${id}`,
      dedupKey: isRave ? `rave:${id}` : `tx:${id}`,
      type,
      category: 'financial',
      title: 'Ledger transaction',
      description: 'Recorded on your Unyt ledger.',
      amount: amountStr,
      currency: currencySymbol,
      direction: 'neutral',
      status: 'completed',
      timestampMs,
      referenceId: id,
      source: 'unyt_history',
    });
  }

  return { items, supported: true };
}

/**
 * Deduplicates transactions sharing the same underlying payment/RAVE/spend key,
 * preferring entries with richer booking/listing context and Unyt RAVE verification.
 */
export function deduplicateTransactions(items: WalletTransaction[]): WalletTransaction[] {
  const sourceRank: Record<WalletTransaction['source'], number> = {
    unyt_rave: 4,
    holohomes_escrow: 3,
    unyt_incoming: 2,
    unyt_history: 1,
  };

  const merged = new Map<string, WalletTransaction>();

  for (const item of items) {
    const existing = merged.get(item.dedupKey);
    if (!existing) {
      merged.set(item.dedupKey, item);
      continue;
    }
    const existingRank = sourceRank[existing.source];
    const nextRank = sourceRank[item.source];
    const primary = nextRank > existingRank ? item : existing;
    const secondary = nextRank > existingRank ? existing : item;

    merged.set(item.dedupKey, {
      ...secondary,
      ...primary,
      bookingHash: primary.bookingHash ?? secondary.bookingHash ?? null,
      bookingRole: primary.bookingRole ?? secondary.bookingRole ?? null,
      listingHash: primary.listingHash ?? secondary.listingHash ?? null,
      listingTitle: primary.listingTitle ?? secondary.listingTitle ?? null,
      timestampMs: primary.timestampMs ?? secondary.timestampMs ?? null,
      breakdown: primary.breakdown ?? secondary.breakdown,
      verified: primary.verified ?? secondary.verified,
      verificationProblems: primary.verificationProblems ?? secondary.verificationProblems,
    });
  }

  return Array.from(merged.values()).sort((a, b) => {
    const ta = a.timestampMs ?? 0;
    const tb = b.timestampMs ?? 0;
    if (tb !== ta) return tb - ta;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Sanitizes raw transport, WebSocket, or Holochain errors before showing to users.
 * Strips tokens, signing keys, and internal stack details.
 */
export function sanitizeWalletError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (!msg) return 'Unable to reach your wallet right now. Please try again.';

  const lower = msg.toLowerCase();
  if (lower.includes('timeout') || lower.includes('timed out')) {
    return 'Wallet connection timed out while loading ledger details. Please retry.';
  }
  if (lower.includes('websocket') || lower.includes('econnrefused') || lower.includes('network')) {
    return 'Network interruption while reaching your Unyt wallet. Check your connection and retry.';
  }
  if (lower.includes('token') || lower.includes('capsecret') || lower.includes('signingkey')) {
    return 'Wallet session authentication could not be verified. Please reconnect.';
  }
  if (lower.includes('credit') || lower.includes('insufficient')) {
    return 'Insufficient available funds or credit limit for this operation.';
  }
  return 'Could not retrieve complete wallet data from the network. Please retry.';
}
