import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, Copy, ShieldCheck, ShieldAlert, X } from 'lucide-react';
import { formatExactAmount } from '../payment/paymentMath';
import type { WalletTransaction } from './walletTypes';

export interface TransactionDetailsProps {
  transaction: WalletTransaction | null;
  onClose: () => void;
  onOpenBooking?: (role: 'guest' | 'host', bookingHash: string) => void;
}

export function TransactionDetails({
  transaction,
  onClose,
  onOpenBooking,
}: TransactionDetailsProps) {
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!transaction) return;
    setCopied(false);
    closeBtnRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [transaction, onClose]);

  if (!transaction) return null;

  const copyRef = async () => {
    try {
      await navigator.clipboard.writeText(transaction.referenceId);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="tx-details-title"
      className="fixed inset-0 z-[70] flex items-end justify-center bg-[#2B2320]/45 backdrop-blur-[2px] sm:items-stretch sm:justify-end"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-t-3xl border-t border-[#E8E2D9] bg-white shadow-2xl sm:max-h-full sm:max-w-md sm:rounded-none sm:border-t-0 sm:border-l">
        <div className="flex items-center justify-between border-b border-[#E8E2D9] px-5 py-4">
          <div className="min-w-0">
            <h2 id="tx-details-title" className="font-editorial text-lg font-semibold text-[#231D1A]">
              Transaction details
            </h2>
            <p className="mt-0.5 text-xs text-[#6B625C]">
              {transaction.category === 'informational'
                ? 'Booking milestone event'
                : 'Authoritative payment record'}
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close transaction details"
            className="min-h-10 min-w-10 flex items-center justify-center rounded-xl text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5 text-xs">
          {/* Primary headline & amount */}
          <div className="rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-4 space-y-1.5">
            <div className="text-xs font-medium text-[#6B625C]">{transaction.title}</div>
            <div className="font-editorial text-2xl font-semibold text-[#231D1A] tabular-nums break-words">
              {transaction.amount !== null
                ? `${transaction.direction === 'in' ? '+' : transaction.direction === 'out' ? '−' : ''}${formatExactAmount(transaction.amount, transaction.currency)}`
                : transaction.category === 'informational'
                  ? 'No funds moved'
                  : 'Amount unavailable'}
            </div>
            <p className="text-xs leading-relaxed text-[#6B625C]">{transaction.description}</p>
          </div>

          {/* Metadata rows */}
          <dl className="divide-y divide-[#E8E2D9] rounded-2xl border border-[#E8E2D9] bg-white">
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <dt className="text-[#6B625C]">Status</dt>
              <dd className="font-semibold capitalize text-[#231D1A]">{transaction.status}</dd>
            </div>
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <dt className="text-[#6B625C]">Direction</dt>
              <dd className="font-semibold capitalize text-[#231D1A]">
                {transaction.direction === 'in'
                  ? 'Incoming'
                  : transaction.direction === 'out'
                    ? 'Outgoing'
                    : transaction.direction === 'locked'
                      ? 'Held in escrow'
                      : 'Informational'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <dt className="text-[#6B625C]">Date & time</dt>
              <dd className="font-medium text-[#231D1A] tabular-nums text-right">
                {transaction.timestampMs
                  ? new Date(transaction.timestampMs).toLocaleString()
                  : 'Unavailable'}
              </dd>
            </div>
            {transaction.listingTitle && (
              <div className="flex items-center justify-between gap-3 px-4 py-3">
                <dt className="text-[#6B625C]">Property</dt>
                <dd className="font-semibold text-[#231D1A] text-right break-words max-w-[60%]">
                  {transaction.listingTitle}
                </dd>
              </div>
            )}
            <div className="px-4 py-3 space-y-1.5">
              <dt className="text-[#6B625C]">Reference identifier</dt>
              <dd className="flex items-center justify-between gap-2 rounded-lg bg-[#FAF9F6] px-2.5 py-1.5">
                <span className="truncate font-mono text-[11px] text-[#231D1A]">
                  {transaction.referenceId}
                </span>
                <button
                  type="button"
                  onClick={copyRef}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#E8E2D9] bg-white px-2 py-1 text-[11px] font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer"
                >
                  {copied ? (
                    <>
                      <Check className="h-3 w-3 text-[#1F6E4A]" aria-hidden="true" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" aria-hidden="true" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </dd>
            </div>
          </dl>

          {/* Escrow execution split */}
          {transaction.breakdown && (
            <div className="rounded-2xl border border-[#E8E2D9] bg-white p-4 space-y-2">
              <h3 className="font-semibold text-[#231D1A]">Agreement settlement split</h3>
              <div className="grid grid-cols-2 gap-2 text-xs tabular-nums">
                {transaction.breakdown.host !== undefined && (
                  <div className="rounded-lg bg-[#FAF9F6] p-2.5">
                    <div className="text-[11px] text-[#6B625C]">Host allocation</div>
                    <div className="font-semibold text-[#231D1A]">
                      {formatExactAmount(transaction.breakdown.host, transaction.currency)}
                    </div>
                  </div>
                )}
                {transaction.breakdown.guest !== undefined && (
                  <div className="rounded-lg bg-[#FAF9F6] p-2.5">
                    <div className="text-[11px] text-[#6B625C]">Guest return</div>
                    <div className="font-semibold text-[#231D1A]">
                      {formatExactAmount(transaction.breakdown.guest, transaction.currency)}
                    </div>
                  </div>
                )}
                {transaction.breakdown.fee !== undefined && (
                  <div className="rounded-lg bg-[#FAF9F6] p-2.5">
                    <div className="text-[11px] text-[#6B625C]">Service fee</div>
                    <div className="font-semibold text-[#231D1A]">
                      {formatExactAmount(transaction.breakdown.fee, transaction.currency)}
                    </div>
                  </div>
                )}
                {transaction.breakdown.locked !== undefined && (
                  <div className="rounded-lg bg-[#FAF9F6] p-2.5">
                    <div className="text-[11px] text-[#6B625C]">Remaining locked</div>
                    <div className="font-semibold text-[#231D1A]">
                      {formatExactAmount(transaction.breakdown.locked, transaction.currency)}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Unyt verification badge */}
          {transaction.verified !== undefined && (
            <div
              className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 ${
                transaction.verified
                  ? 'border-[#C5E5D4] bg-[#E7F4ED] text-[#1F6E4A]'
                  : 'border-[#C83E37]/30 bg-[#FDF2F1] text-[#C83E37]'
              }`}
            >
              {transaction.verified ? (
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              ) : (
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              <div>
                <p className="font-semibold">
                  {transaction.verified
                    ? 'Verified against booking terms'
                    : 'Agreement mismatch detected'}
                </p>
                {transaction.verificationProblems && transaction.verificationProblems.length > 0 && (
                  <p className="mt-0.5 text-[11px]">
                    {transaction.verificationProblems.join('; ')}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E8E2D9] px-5 py-3.5">
          {transaction.bookingHash && transaction.bookingRole && onOpenBooking ? (
            <button
              type="button"
              onClick={() => {
                onOpenBooking(transaction.bookingRole!, transaction.bookingHash!);
                onClose();
              }}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-[#2B2320] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] cursor-pointer"
            >
              <span>Open related booking</span>
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : (
            <span />
          )}

          <button
            type="button"
            onClick={onClose}
            className="min-h-10 rounded-xl border border-[#E8E2D9] bg-white px-4 py-2 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
