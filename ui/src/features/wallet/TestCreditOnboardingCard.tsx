import { useState } from 'react';
import { CheckCircle2, Clock, Coins, Info, Loader2, RefreshCw } from 'lucide-react';
import { formatExactAmount } from '../payment/paymentMath';
import type { CreditCheckOutcome, CreditOnboardingStatus } from './walletConnectionTypes';
import type { WalletSnapshot } from './walletTypes';

export interface TestCreditOnboardingCardProps {
  walletSnapshot: WalletSnapshot | null;
  creditStatus: CreditOnboardingStatus;
  appliedCreditLimits: Record<string, string>;
  onRequestTestCredits?: () => Promise<CreditCheckOutcome>;
  compact?: boolean;
}

const SUPPORTED_HHT_SYMBOLS = [
  { symbol: 'HHT-GBP', label: 'British Pound test credit', fallbackIndex: '0' },
  { symbol: 'HHT-EUR', label: 'Euro test credit', fallbackIndex: '1' },
  { symbol: 'HHT-USD', label: 'US Dollar test credit', fallbackIndex: '2' },
] as const;

export function TestCreditOnboardingCard({
  walletSnapshot,
  creditStatus,
  appliedCreditLimits,
  onRequestTestCredits,
  compact = false,
}: TestCreditOnboardingCardProps) {
  const [requesting, setRequesting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isConnected = walletSnapshot?.status === 'connected' && !walletSnapshot.isMockPreview;

  const handleRequest = async () => {
    if (!onRequestTestCredits) return;
    setRequesting(true);
    setError(null);
    setFeedback(null);
    try {
      const outcome = await onRequestTestCredits();
      setFeedback(outcome.message);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to check or request test credits right now.',
      );
    } finally {
      setRequesting(false);
    }
  };

  return (
    <div
      data-testid="test-credit-onboarding-card"
      className="rounded-2xl border border-[#E8E2D9] bg-white p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#F4EDE4] text-[#B86B21]">
            <Coins className="h-4.5 w-4.5" aria-hidden="true" />
          </span>
          <div>
            <h3 className="text-sm font-semibold text-[#231D1A]">
              Authorised HHT Test Credits
            </h3>
            <p className="mt-0.5 text-xs text-[#6B625C]">
              Mutual-credit spending limits issued by the community ledger—never real money.
            </p>
          </div>
        </div>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
            creditStatus === 'active'
              ? 'border-[#C5E5D4] bg-[#E7F4ED] text-[#1F6E4A]'
              : creditStatus === 'pending_approval'
                ? 'border-[#B86B21]/35 bg-[#FFF8EF] text-[#9A5718]'
                : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#6B625C]'
          }`}
        >
          {creditStatus === 'active' ? (
            <>
              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
              <span>Test credits active</span>
            </>
          ) : creditStatus === 'pending_approval' ? (
            <>
              <Clock className="h-3 w-3" aria-hidden="true" />
              <span>Pending approval / activation</span>
            </>
          ) : (
            <span>Awaiting wallet connection</span>
          )}
        </span>
      </div>

      <div className={`grid grid-cols-1 gap-3 ${compact ? 'sm:grid-cols-3' : 'md:grid-cols-3'}`}>
        {SUPPORTED_HHT_SYMBOLS.map(item => {
          const bal = walletSnapshot?.balancesByCurrency[item.symbol];
          const rawLimit =
            bal?.creditLimit ??
            appliedCreditLimits[bal?.currency.index ?? item.fallbackIndex] ??
            null;

          return (
            <div
              key={item.symbol}
              data-testid={`credit-onboarding-${item.symbol}`}
              className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3 text-xs space-y-1.5"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="font-bold text-[#231D1A]">{item.symbol}</span>
                <span className="text-[10px] text-[#6B625C]">Test unit</span>
              </div>
              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="text-[#6B625C]">Available balance</span>
                <span className="font-semibold text-[#231D1A] tabular-nums">
                  {bal?.ledgerBalance !== null && bal?.ledgerBalance !== undefined
                    ? formatExactAmount(bal.ledgerBalance, item.symbol)
                    : isConnected
                      ? '0'
                      : 'Unavailable'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#6B625C]">Mutual-credit capacity</span>
                <span className="font-semibold text-[#1F6E4A] tabular-nums">
                  {bal?.availableSpendingPower !== null && bal?.availableSpendingPower !== undefined
                    ? formatExactAmount(bal.availableSpendingPower, item.symbol)
                    : rawLimit
                      ? formatExactAmount(rawLimit, item.symbol)
                      : 'Pending'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#6B625C]">Escrowed funds</span>
                <span className="font-medium text-[#231D1A] tabular-nums">
                  {bal?.heldInEscrow !== null && bal?.heldInEscrow !== undefined
                    ? formatExactAmount(bal.heldInEscrow, item.symbol)
                    : isConnected
                      ? '0'
                      : 'Unavailable'}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {creditStatus === 'pending_approval' && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-xl border border-[#B86B21]/35 bg-[#FFF8EF] px-3.5 py-2.5 text-xs text-[#9A5718]"
        >
          <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            Your community credit limit has not been confirmed yet. Select{' '}
            <strong>Check credit status</strong> to run the community’s authorised credit check.
            If operator approval is required on this network, balances stay pending until approved.
          </span>
        </div>
      )}

      {feedback && (
        <p role="status" className="text-xs font-medium text-[#1F6E4A]">
          {feedback}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs font-medium text-[#C83E37]">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <p className="flex items-start gap-1.5 text-[11px] text-[#6B625C]">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B86B21]" aria-hidden="true" />
          <span>
            HHT-GBP, HHT-EUR, and HHT-USD are non-monetary mutual-credit test units authorised by the
            community network.
          </span>
        </p>

        {onRequestTestCredits && isConnected && (
          <button
            type="button"
            disabled={requesting}
            onClick={handleRequest}
            data-testid="request-test-credits-btn"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3.5 py-1.5 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] disabled:opacity-50 cursor-pointer"
          >
            {requesting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>
              {creditStatus === 'active' ? 'Verify credit capacity' : 'Request authorised test credits'}
            </span>
          </button>
        )}
      </div>
    </div>
  );
}
