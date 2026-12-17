import { useState } from 'react';
import { ArrowUpRight, ChevronDown, ChevronUp, Lock, ShieldCheck } from 'lucide-react';
import { countNights, formatRangeShort } from '../../lib/dates';
import { LifecycleBadge } from '../../components/LifecycleBadge';
import { PaymentBreakdownCard } from '../payment/PaymentBreakdownCard';
import {
  formatExactAmount,
  microsToDecimalString,
  parseMicros,
} from '../payment/paymentMath';
import type { CurrencyBalance, EscrowSummaryItem } from './walletTypes';

export interface EscrowSummaryProps {
  items: EscrowSummaryItem[];
  balancesByCurrency: Record<string, CurrencyBalance>;
  onOpenBooking: (role: 'guest' | 'host', bookingHash: string) => void;
}

export function EscrowSummary({
  items,
  balancesByCurrency,
  onOpenBooking,
}: EscrowSummaryProps) {
  const [expandedHash, setExpandedHash] = useState<string | null>(null);
  const [showSettled, setShowSettled] = useState(false);

  const outstanding = items.filter(i => i.isOutstanding);
  const completed = items.filter(i => !i.isOutstanding);
  const visibleItems = showSettled ? items : outstanding;

  return (
    <section aria-labelledby="escrow-summary-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2
            id="escrow-summary-heading"
            className="font-editorial text-xl font-semibold text-[#231D1A]"
          >
            Escrow & upcoming settlements
          </h2>
          <p className="mt-0.5 text-xs text-[#6B625C]">
            Clear status of booking funds held in Unyt Smart Agreements.
          </p>
        </div>

        {completed.length > 0 && (
          <button
            type="button"
            onClick={() => setShowSettled(s => !s)}
            className="rounded-full border border-[#E8E2D9] bg-white px-3 py-1.5 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer"
          >
            {showSettled
              ? `Hide settled (${completed.length})`
              : `Show settled (${completed.length})`}
          </button>
        )}
      </div>

      {visibleItems.length === 0 ? (
        <div className="rounded-2xl border border-[#E8E2D9] bg-white p-6 text-center space-y-2">
          <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-[#F4EDE4] text-[#B86B21]">
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
          </div>
          <p className="text-sm font-semibold text-[#231D1A]">No outstanding escrow bookings</p>
          <p className="mx-auto max-w-md text-xs text-[#6B625C]">
            When you book a stay or accept a guest request with HHT escrow, the locked funds,
            deposit, and next settlement step appear here.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {visibleItems.map(item => {
            const expanded = expandedHash === item.bookingHash;
            const bal = balancesByCurrency[item.currency];

            return (
              <article
                key={`${item.role}-${item.bookingHash}`}
                className="rounded-2xl border border-[#E8E2D9] bg-white p-4 sm:p-5 space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full border border-[#E8E2D9] bg-[#FAF9F6] px-2 py-0.5 text-[11px] font-semibold text-[#6B625C]">
                        {item.role === 'host' ? 'Hosting' : 'Trip'}
                      </span>
                      <LifecycleBadge lifecycle={item.lifecycle} viewer={item.role} />
                      <span className="font-mono text-[11px] text-[#6B625C]">
                        Ref {item.bookingHash.slice(0, 10)}…
                      </span>
                    </div>

                    <h3 className="text-base font-semibold text-[#231D1A] break-words">
                      {item.listingTitle}
                    </h3>
                    <p className="text-xs text-[#6B625C]">
                      {formatRangeShort(item.checkInUs, item.checkOutUs)}
                    </p>
                  </div>

                  <div className="text-left sm:text-right shrink-0">
                    <div className="text-[11px] font-medium uppercase tracking-wider text-[#6B625C]">
                      {item.lockedAmount && item.lockedAmount !== '0'
                        ? 'Total in escrow'
                        : 'Escrow total'}
                    </div>
                    <div className="mt-0.5 text-lg font-bold text-[#231D1A] tabular-nums">
                      {formatExactAmount(item.total, item.currency)}
                    </div>
                  </div>
                </div>

                {/* Plain-language explanation */}
                <div className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3.5 py-2.5 text-xs space-y-1">
                  <p className="flex items-start gap-2 font-medium text-[#231D1A]">
                    <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B86B21]" aria-hidden="true" />
                    <span>{item.plainExplanation}</span>
                  </p>
                  <p className="pl-5 text-[11px] text-[#6B625C]">
                    Next step: <span className="font-semibold text-[#231D1A]">{item.expectedNextAction}</span>
                  </p>
                </div>

                {/* Compact breakdown strip */}
                <div className="grid grid-cols-3 gap-2 rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-xs">
                  <div className="min-w-0">
                    <div className="text-[11px] text-[#6B625C]">Stay</div>
                    <div className="truncate font-semibold text-[#231D1A] tabular-nums">
                      {formatExactAmount(item.accommodation, item.currency)}
                    </div>
                  </div>
                  <div className="min-w-0">
                    <div className="text-[11px] text-[#6B625C]">Deposit</div>
                    <div className="truncate font-semibold text-[#1F6E4A] tabular-nums">
                      {formatExactAmount(item.deposit, item.currency)}
                    </div>
                  </div>
                  <div className="min-w-0">
                    <div className="text-[11px] text-[#6B625C]">Service fee</div>
                    <div className="truncate font-semibold text-[#231D1A] tabular-nums">
                      {formatExactAmount(item.serviceFee, item.currency)}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setExpandedHash(expanded ? null : item.bookingHash)}
                    className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-1.5 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer"
                  >
                    <span>{expanded ? 'Hide breakdown' : 'Full payment details'}</span>
                    {expanded ? (
                      <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => onOpenBooking(item.role, item.bookingHash)}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-[#2B2320] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#1A1513] cursor-pointer"
                  >
                    <span>Open in {item.role === 'host' ? 'Hosting' : 'Trips'}</span>
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>

                {expanded && (() => {
                  const nights = Math.max(1, countNights(item.checkInUs, item.checkOutUs));
                  const accomMicros = parseMicros(item.accommodation);
                  const nightlyRate =
                    accomMicros !== null
                      ? microsToDecimalString(accomMicros / BigInt(nights))
                      : item.accommodation;
                  return (
                    <div className="pt-2">
                      <PaymentBreakdownCard
                        compact
                        heading="Escrow terms breakdown"
                        nightlyRate={nightlyRate}
                        nights={nights}
                        accommodationSubtotal={item.accommodation}
                        securityDeposit={item.deposit}
                        serviceFee={item.serviceFee}
                        totalPayment={item.total}
                        currency={item.currency}
                        availableBalance={bal?.ledgerBalance ?? null}
                        creditLimit={bal?.creditLimit ?? null}
                        holoFuelReference={item.priceReference ?? null}
                      />
                    </div>
                  );
                })()}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
