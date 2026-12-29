import { ArrowDownLeft, ArrowUpRight, CheckCircle2, AlertTriangle, Loader2 } from 'lucide-react';
import { formatExactAmount, microsToDecimalString, parseMicros } from '../payment/paymentMath';
import type {
  IncomingPayoutItem,
  PayoutCollectionProgress,
  PayoutCollectionResult,
} from './walletTypes';

export interface PendingPayoutsCardProps {
  payouts: IncomingPayoutItem[];
  isCollecting: boolean;
  progress: PayoutCollectionProgress | null;
  lastResult: PayoutCollectionResult | null;
  onCollect: () => void;
  onOpenBooking?: (role: 'guest' | 'host', bookingHash: string) => void;
}

function summarizeByCurrency(payouts: IncomingPayoutItem[]): Array<{ currency: string; total: string }> {
  const totals = new Map<string, bigint>();
  for (const p of payouts) {
    const m = parseMicros(p.amount);
    if (m !== null && m > 0n) {
      totals.set(p.currency, (totals.get(p.currency) ?? 0n) + m);
    }
  }
  return Array.from(totals.entries()).map(([currency, micros]) => ({
    currency,
    total: microsToDecimalString(micros),
  }));
}

export function PendingPayoutsCard({
  payouts,
  isCollecting,
  progress,
  lastResult,
  onCollect,
  onOpenBooking,
}: PendingPayoutsCardProps) {
  const hasPending = payouts.length > 0;
  const hasResult = Boolean(
    lastResult &&
      (lastResult.collected.length > 0 ||
        lastResult.failed.length > 0 ||
        lastResult.skippedAlreadyCollected.length > 0),
  );

  if (!hasPending && !hasResult) return null;

  const currencyTotals = summarizeByCurrency(payouts);

  return (
    <section
      aria-labelledby="pending-payouts-heading"
      data-testid="pending-payouts-card"
      className="rounded-2xl border border-[#C5E5D4] bg-[#F3FAF6] p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#E7F4ED] text-[#1F6E4A]">
            <ArrowDownLeft className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 id="pending-payouts-heading" className="text-base font-semibold text-[#231D1A]">
              {hasPending
                ? `${payouts.length} incoming ${payouts.length === 1 ? 'payment' : 'payments'} ready to collect`
                : 'Incoming payment collection'}
            </h2>
            <p className="mt-0.5 text-xs text-[#4A423D]">
              {hasPending
                ? 'Unyt escrow allocations addressed to your account settle into your ledger balance once you collect their receipt.'
                : 'Receipt collection status from your Unyt ledger.'}
            </p>
            {currencyTotals.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2" data-testid="pending-payouts-totals">
                {currencyTotals.map(t => (
                  <span
                    key={t.currency}
                    className="inline-flex items-center rounded-full border border-[#C5E5D4] bg-white px-2.5 py-0.5 text-xs font-bold text-[#1F6E4A] tabular-nums"
                  >
                    {formatExactAmount(t.total, t.currency)}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        {hasPending && (
          <button
            type="button"
            disabled={isCollecting}
            onClick={onCollect}
            data-testid="collect-pending-payments-btn"
            className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-[#1F6E4A] px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-[#18583B] disabled:opacity-50 cursor-pointer"
          >
            {isCollecting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                <span>
                  {progress
                    ? `Collecting ${progress.current} of ${progress.total}…`
                    : 'Collecting…'}
                </span>
              </>
            ) : (
              <span>Collect pending payments</span>
            )}
          </button>
        )}
      </div>

      {hasPending && (
        <ul className="space-y-2" data-testid="pending-payouts-list">
          {payouts.map(item => (
            <li
              key={`${item.raveHash}-${item.unitIndex}`}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#C5E5D4] bg-white px-3.5 py-2.5 text-xs"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-[#231D1A]">
                    {item.listingTitle ?? 'Escrow settlement allocation'}
                  </span>
                  {item.bookingRole && (
                    <span className="rounded-full border border-[#E8E2D9] bg-[#FAF9F6] px-2 py-0.5 text-[10px] font-semibold text-[#6B625C]">
                      {item.bookingRole === 'host' ? 'Host payout' : 'Deposit / refund'}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#6B625C]">
                  <span className="font-mono">RAVE {item.raveHash.slice(0, 12)}…</span>
                  {item.bookingHash && (
                    <span className="font-mono">Booking {item.bookingHash.slice(0, 10)}…</span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <span className="text-sm font-bold text-[#1F6E4A] tabular-nums">
                  +{formatExactAmount(item.amount, item.currency)}
                </span>
                {item.bookingHash && item.bookingRole && onOpenBooking && (
                  <button
                    type="button"
                    onClick={() => onOpenBooking(item.bookingRole!, item.bookingHash!)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E8E2D9] bg-[#FAF9F6] px-2.5 py-1 text-[11px] font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer"
                  >
                    <span>Booking</span>
                    <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {lastResult && hasResult && (
        <div className="space-y-2 text-xs" role="status" data-testid="payout-collection-result">
          {lastResult.collected.length > 0 && (
            <div className="flex items-start gap-2 rounded-xl border border-[#C5E5D4] bg-white px-3.5 py-2.5 text-[#1F6E4A]">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="space-y-0.5">
                <p className="font-semibold">
                  Collected {lastResult.collected.length}{' '}
                  {lastResult.collected.length === 1 ? 'payment' : 'payments'} into your verified
                  ledger balance
                </p>
                <p className="text-[11px] text-[#4A423D] tabular-nums">
                  {lastResult.collected
                    .map(
                      c =>
                        `${formatExactAmount(c.amount, c.currency)}${c.listingTitle ? ` (${c.listingTitle})` : ''}`,
                    )
                    .join(' · ')}
                </p>
              </div>
            </div>
          )}

          {lastResult.skippedAlreadyCollected.length > 0 && lastResult.collected.length === 0 && (
            <div className="flex items-start gap-2 rounded-xl border border-[#C5E5D4] bg-white px-3.5 py-2.5 text-[#1F6E4A]">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <p className="font-semibold">
                {lastResult.skippedAlreadyCollected.length}{' '}
                {lastResult.skippedAlreadyCollected.length === 1 ? 'payment was' : 'payments were'}{' '}
                already collected into your verified ledger.
              </p>
            </div>
          )}

          {lastResult.failed.length > 0 && (
            <div className="flex items-start gap-2 rounded-xl border border-[#C83E37]/30 bg-[#FDF2F1] px-3.5 py-2.5 text-[#C83E37]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="space-y-0.5">
                <p className="font-semibold">
                  {lastResult.failed.length}{' '}
                  {lastResult.failed.length === 1 ? 'receipt' : 'receipts'} could not be collected
                  yet
                </p>
                <ul className="space-y-0.5 text-[11px]">
                  {lastResult.failed.map(f => (
                    <li key={f.raveHash}>
                      {formatExactAmount(f.amount, f.currency)} ({f.raveHash.slice(0, 10)}…):{' '}
                      {f.reason}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
