import { ArrowDownLeft, Clock, Lock, RotateCcw } from 'lucide-react';
import { formatExactAmount, parseMicros } from '../payment/paymentMath';
import type { CurrencyBalance } from './walletTypes';

export interface CurrencyBalanceCardProps {
  balance: CurrencyBalance;
  selected: boolean;
  onSelect: (currencySymbol: string) => void;
}

const FIAT_LABELS: Record<string, string> = {
  GBP: 'British Pound credits',
  EUR: 'Euro credits',
  USD: 'US Dollar credits',
};

export function CurrencyBalanceCard({
  balance,
  selected,
  onSelect,
}: CurrencyBalanceCardProps) {
  const { currency } = balance;
  const symbol = currency.symbol;

  const heldMicros = parseMicros(balance.heldInEscrow);
  const refundMicros = parseMicros(balance.pendingRefunds);
  const payoutMicros = parseMicros(balance.pendingHostPayouts);
  const unclaimedMicros = parseMicros(balance.unclaimedIncoming);
  const arrivingMicros = parseMicros(balance.releasedNotArrived);

  const hasHeld = heldMicros !== null && heldMicros > 0n;
  const hasRefunds = refundMicros !== null && refundMicros > 0n;
  const hasPayouts = payoutMicros !== null && payoutMicros > 0n;
  const hasUnclaimed = unclaimedMicros !== null && unclaimedMicros > 0n;
  const hasArriving = arrivingMicros !== null && arrivingMicros > 0n;

  return (
    <button
      type="button"
      onClick={() => onSelect(symbol)}
      aria-pressed={selected}
      data-testid={`currency-card-${symbol}`}
      data-currency={symbol}
      className={`group flex w-full min-w-0 flex-col justify-between rounded-2xl border p-4 sm:p-5 text-left transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#B86B21] ${
        selected
          ? 'border-[#B86B21] bg-[#FFFDF9] ring-1 ring-[#B86B21]'
          : 'border-[#E8E2D9] bg-white hover:border-[#D4CBC0]'
      }`}
    >
      <div className="w-full min-w-0">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-bold text-[#231D1A]">{symbol}</span>
              {currency.testOnly && (
                <span className="rounded-md border border-[#E8E2D9] bg-[#FAF9F6] px-1.5 py-0.5 text-[10px] font-semibold text-[#6B625C]">
                  Test unit
                </span>
              )}
            </div>
            <p className="mt-0.5 truncate text-xs text-[#6B625C]">
              {FIAT_LABELS[currency.fiat] ?? currency.name}
            </p>
          </div>
          {selected && (
            <span className="shrink-0 rounded-full bg-[#F4EDE4] px-2 py-0.5 text-[10px] font-semibold text-[#9A5718]">
              Filtered
            </span>
          )}
        </div>

        {/* Ledger balance */}
        <div className="mt-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-[#6B625C]">
            Ledger balance
          </div>
          {balance.balanceStatus === 'available' && balance.ledgerBalance !== null ? (
            <div
              data-testid="ledger-balance"
              className="mt-1 break-words font-editorial text-2xl font-semibold text-[#231D1A] tabular-nums"
            >
              {formatExactAmount(balance.ledgerBalance, symbol)}
            </div>
          ) : (
            <div
              data-testid="ledger-balance"
              className="mt-1 inline-flex items-center rounded-lg border border-[#E8E2D9] bg-[#FAF9F6] px-2.5 py-1 text-xs font-semibold text-[#6B625C]"
            >
              {balance.balanceStatus === 'missing' ? 'No currency data' : 'Unavailable'}
            </div>
          )}

          {balance.creditLimit !== null && balance.balanceStatus === 'available' && (
            <p className="mt-1 text-[11px] text-[#6B625C] tabular-nums">
              Spending power (incl. {formatExactAmount(balance.creditLimit, symbol)} limit):{' '}
              <span data-testid="spending-power" className="font-semibold text-[#231D1A]">
                {formatExactAmount(balance.availableSpendingPower, symbol)}
              </span>
            </p>
          )}
        </div>
      </div>

      {/* Separate breakdown for held escrow, pending refunds, payouts, and unclaimed claims */}
      <div className="mt-4 w-full space-y-1.5 border-t border-[#E8E2D9] pt-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[#6B625C]">
            <Lock className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
            <span>Held in escrow</span>
          </span>
          <span
            data-testid="held-in-escrow"
            className={`font-semibold tabular-nums ${hasHeld ? 'text-[#231D1A]' : 'text-[#6B625C]'}`}
          >
            {balance.heldInEscrow === null ? 'Unavailable' : formatExactAmount(balance.heldInEscrow, symbol)}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[#6B625C]">
            <RotateCcw className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
            <span>Pending refunds</span>
          </span>
          <span
            data-testid="pending-refunds"
            className={`font-semibold tabular-nums ${hasRefunds ? 'text-[#9A5718]' : 'text-[#6B625C]'}`}
          >
            {balance.pendingRefunds === null ? 'Unavailable' : formatExactAmount(balance.pendingRefunds, symbol)}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[#6B625C]">
            <Clock className="h-3.5 w-3.5 text-[#1F6E4A]" aria-hidden="true" />
            <span>Pending host payouts</span>
          </span>
          <span
            data-testid="pending-host-payouts"
            className={`font-semibold tabular-nums ${hasPayouts ? 'text-[#1F6E4A]' : 'text-[#6B625C]'}`}
          >
            {balance.pendingHostPayouts === null ? 'Unavailable' : formatExactAmount(balance.pendingHostPayouts, symbol)}
          </span>
        </div>

        {hasUnclaimed && (
          <div className="flex items-center justify-between gap-2 rounded-lg bg-[#E7F4ED] px-2 py-1 text-[#1F6E4A]">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <ArrowDownLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Ready to collect</span>
            </span>
            <span data-testid="ready-to-collect" className="font-semibold tabular-nums">
              {formatExactAmount(balance.unclaimedIncoming, symbol)}
            </span>
          </div>
        )}
        {hasArriving && (
          <div className="flex items-center justify-between gap-2 rounded-lg bg-[#F4F1EC] px-2 py-1 text-[#4A423D]">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <ArrowDownLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span title="Released by the escrow service; your account has not received it yet">Released, arriving</span>
            </span>
            <span data-testid="released-not-arrived" className="font-semibold tabular-nums">
              {formatExactAmount(balance.releasedNotArrived, symbol)}
            </span>
          </div>
        )}
      </div>
    </button>
  );
}
