import { Info } from 'lucide-react';
import { CurrencyBalanceCard } from './CurrencyBalanceCard';
import type { WalletSnapshot } from './walletTypes';

export interface WalletOverviewProps {
  snapshot: WalletSnapshot;
  selectedCurrency: string;
  onSelectCurrency: (currencySymbol: string) => void;
}

export function WalletOverview({
  snapshot,
  selectedCurrency,
  onSelectCurrency,
}: WalletOverviewProps) {
  const hasCurrencies = snapshot.currencies.length > 0;

  return (
    <section aria-labelledby="wallet-balances-heading" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2
            id="wallet-balances-heading"
            className="font-editorial text-xl font-semibold text-[#231D1A]"
          >
            Balances by currency
          </h2>
          <p className="mt-0.5 text-xs text-[#6B625C]">
            Each currency sits in its own ledger balance. Select a card to filter activity below.
          </p>
        </div>

        {selectedCurrency !== 'all' && (
          <button
            type="button"
            onClick={() => onSelectCurrency('all')}
            className="rounded-full border border-[#E8E2D9] bg-white px-3 py-1.5 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer"
          >
            Show all currencies
          </button>
        )}
      </div>

      {hasCurrencies ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {snapshot.currencies.map(curr => {
            const balance = snapshot.balancesByCurrency[curr.symbol];
            if (!balance) return null;
            return (
              <CurrencyBalanceCard
                key={curr.symbol}
                balance={balance}
                selected={selectedCurrency === curr.symbol}
                onSelect={sym =>
                  onSelectCurrency(selectedCurrency === sym ? 'all' : sym)
                }
              />
            );
          })}
        </div>
      ) : (
        <div className="rounded-2xl border border-[#E8E2D9] bg-white p-6 text-center text-xs text-[#6B625C]">
          No currency ledgers are available for this session.
        </div>
      )}

      {/* Persistent discreet test-credit notice */}
      <div className="flex items-start gap-2.5 rounded-xl border border-[#E8E2D9] bg-[#F4EDE4]/70 px-3.5 py-2.5 text-xs text-[#6B625C]">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#B86B21]" aria-hidden="true" />
        <p className="leading-relaxed">
          <strong className="font-semibold text-[#231D1A]">Test credits notice:</strong> HHT-GBP,
          HHT-EUR, and HHT-USD are separate HoloHomes Test network units with no real monetary
          value. Ledger balances, funds held in escrow, and uncollected settlements are shown
          separately and are never converted into a single combined total.
        </p>
      </div>
    </section>
  );
}
