import { Info } from 'lucide-react';
import type { PriceCurrency } from '../../lib/currency';

/** The unit a listing priced in `currency` is settled in on the test network. */
export const settlementUnit = (currency: PriceCurrency | string): string => `HHT-${currency}`;

type SettlementNoticeProps = {
  /** The listing's currency: prices are set and quoted in it. */
  currency: PriceCurrency;
  /** Whether this session can pay through test-network escrow (a devnet or net:join wallet). */
  escrowAvailable: boolean;
  compact?: boolean;
};

/**
 * How a stay is actually paid, said once and plainly: prices are in the listing's currency, the
 * only settlement is in HHT test credits through escrow, and test credits have no monetary value.
 * No card, bank or HoloFuel payment exists in this release.
 */
export function SettlementNotice({ currency, escrowAvailable, compact = false }: SettlementNoticeProps) {
  const unit = settlementUnit(currency);
  return (
    <div
      data-testid="settlement-notice"
      className={`flex items-start gap-2 rounded-xl border border-[#B86B21]/30 bg-[#FFF8EF] text-[#4A3A2C] ${compact ? 'px-3 py-2 text-[11px]' : 'px-3.5 py-2.5 text-xs'}`}
    >
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B86B21]" aria-hidden="true" />
      <div className="min-w-0 space-y-1 leading-snug">
        <p>
          <strong className="font-semibold text-[#231D1A]">How you pay:</strong> prices are in {currency}. On the HoloHomes test
          network a stay is paid in <strong className="font-semibold text-[#231D1A]">{unit} test credits</strong> (one {unit}{' '}
          for each 1 {currency}), through escrow, after the host accepts.
        </p>
        <p>
          Test credits have <strong className="font-semibold text-[#231D1A]">no monetary value</strong>. No card, bank or HoloFuel
          payment is taken.
          {!escrowAvailable && ' This session has no test-network wallet, so a booking here involves no payment at all.'}
        </p>
      </div>
    </div>
  );
}
