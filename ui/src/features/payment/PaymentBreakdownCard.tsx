import { AlertTriangle, Info, Lock, ShieldCheck } from 'lucide-react';
import type { PriceBreakdown, PriceReference } from '../../../../unyt/lib/escrow.ts';
import {
  evaluatePaymentBalance,
  formatExactAmount,
  itemiseStay,
  parseMicros,
} from './paymentMath';

export interface PaymentDiscountLine {
  label: string;
  /** Positive discount magnitude (rendered as "-<amount> <currency>"). */
  amount: string;
}

export interface CancellationSummaryInfo {
  policy: string;
  headline: string;
  subline?: string;
}

export interface PaymentBreakdownCardProps {
  /**
   * The coordinator's itemised hh-pricing-v2 price (standard, weekend and custom-date nights,
   * discount, cleaning fee). When given, the stay lines come from it, exactly as quoted or as
   * signed; nothing is recomputed here.
   */
  breakdown?: PriceBreakdown | null;
  /**
   * The nightly rate, for terms without an itemised breakdown (legacy, pre-hh-pricing-v2). Never
   * derived by dividing a total: when absent, the stay is shown as one accommodation line.
   */
  nightlyRate?: string | null;
  /** Number of nights for the stay. */
  nights: number;
  /** Accommodation subtotal after nightly calculations/discounts (or before if discounts are separate). */
  accommodationSubtotal: string;
  /** Optional itemized discounts applied. */
  discounts?: PaymentDiscountLine[];
  /** Optional cleaning fee if separated from accommodation subtotal. */
  cleaningFee?: string | null;
  /** Refundable security deposit held in escrow. */
  securityDeposit: string;
  /** Platform / escrow executor service fee. */
  serviceFee: string;
  /** Who pays the service fee ('Guest' in v1, 'Host' in v2). */
  feePayer?: 'Guest' | 'Host';
  /** Total amount to authorise/lock. */
  totalPayment: string;
  /** Payment currency symbol, e.g. "HHT-GBP", "HHT-EUR", "HHT-USD". */
  currency: string;
  /** Authoritative available ledger balance for `currency`, or null if unavailable. */
  availableBalance: string | null;
  /** Optional mutual-credit limit for `currency`. */
  creditLimit?: string | null;
  /** Plain-language cancellation policy summary. */
  cancellationPolicySummary?: CancellationSummaryInfo | null;
  /** Fixed HoloFuel reference from payment terms (carries mandatory DEMO pricing disclaimer). */
  holoFuelReference?: PriceReference | null;
  /** Whether `currency` is a test-only credit unit. */
  isTestCurrency?: boolean;
  /** Compact variant for embedding inside escrow cards. */
  compact?: boolean;
  /** Optional heading override. */
  heading?: string;
}

export function PaymentBreakdownCard({
  breakdown = null,
  nightlyRate = null,
  nights,
  accommodationSubtotal,
  discounts = [],
  cleaningFee,
  securityDeposit,
  serviceFee,
  feePayer = 'Guest',
  totalPayment,
  currency,
  availableBalance,
  creditLimit,
  cancellationPolicySummary,
  holoFuelReference,
  isTestCurrency = currency.startsWith('HHT-'),
  compact = false,
  heading = 'Payment authorisation summary',
}: PaymentBreakdownCardProps) {
  const balanceEval = evaluatePaymentBalance({
    availableBalance,
    creditLimit,
    totalPayment,
  });

  const depositMicros = parseMicros(securityDeposit);
  const hasDeposit = depositMicros !== null && depositMicros > 0n;
  const stayLines = itemiseStay(breakdown, { nightlyRate, nights, accommodationSubtotal, discounts }, r =>
    formatExactAmount(r, currency),
  );
  const effectiveCleaning = breakdown ? breakdown.cleaning_fee : cleaningFee;
  const cleaningMicros = parseMicros(effectiveCleaning);
  const hasCleaning = cleaningMicros !== null && cleaningMicros > 0n;
  const serviceMicros = parseMicros(serviceFee);
  const hasServiceFee = serviceMicros !== null && serviceMicros > 0n;

  return (
    <section
      aria-label={heading}
      className={`rounded-2xl border border-[#E8E2D9] bg-white ${compact ? 'p-4' : 'p-5'} space-y-4`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-[#231D1A]">{heading}</h3>
          <p className="mt-0.5 text-xs text-[#6B625C]">
            Review the stay cost, refundable security deposit, and escrow total before authorising.
          </p>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full border border-[#E8E2D9] bg-[#FAF9F6] px-2.5 py-1 text-[11px] font-semibold text-[#231D1A]">
          <Lock className="h-3 w-3 text-[#B86B21]" aria-hidden="true" />
          <span>{currency}</span>
        </span>
      </div>

      {isTestCurrency && (
        <p
          data-testid="breakdown-settlement-unit"
          className="flex items-start gap-1.5 rounded-xl border border-[#B86B21]/30 bg-[#FFF8EF] px-3 py-2 text-[11px] leading-relaxed text-[#4A3A2C]"
        >
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B86B21]" aria-hidden="true" />
          <span>
            Paid in <strong className="font-semibold text-[#231D1A]">{currency} test credits</strong>, which have no monetary
            value. No card, bank or HoloFuel payment is taken.
          </span>
        </p>
      )}

      {/* Stay & fee lines */}
      <div className="space-y-2.5 text-xs">
        {stayLines.map(line => (
          <div
            key={line.label}
            data-testid={line.testid}
            className={`flex items-baseline justify-between gap-3 ${line.discount ? 'text-[#1F6E4A]' : ''}`}
          >
            <span className={line.discount ? '' : 'text-[#6B625C]'}>{line.label}</span>
            <span className={`font-medium tabular-nums ${line.discount ? '' : 'text-[#231D1A]'}`}>
              {line.discount ? '−' : ''}
              {formatExactAmount(line.amount, currency)}
            </span>
          </div>
        ))}

        {hasCleaning && (
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[#6B625C]" data-testid="breakdown-cleaning">Cleaning fee (once per stay)</span>
            <span className="font-medium text-[#231D1A] tabular-nums">
              {formatExactAmount(effectiveCleaning, currency)}
            </span>
          </div>
        )}

        {feePayer === 'Guest' ? (
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[#6B625C]">Escrow service fee</span>
            <span className="font-medium text-[#231D1A] tabular-nums">
              {hasServiceFee ? formatExactAmount(serviceFee, currency) : formatExactAmount('0', currency)}
            </span>
          </div>
        ) : (
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[#6B625C]">Service fee (paid by host)</span>
            <span className="font-medium text-[#6B625C] tabular-nums">
              {formatExactAmount('0', currency)}
            </span>
          </div>
        )}

        {/* Refundable deposit separated visually */}
        <div className="rounded-xl border border-[#C5E5D4] bg-[#F3FAF6] px-3 py-2.5">
          <div className="flex items-baseline justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-[#231D1A]">Security deposit</span>
              <span className="inline-flex items-center gap-1 rounded-full bg-[#E7F4ED] px-2 py-0.5 text-[10px] font-semibold text-[#1F6E4A]">
                <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                Refundable
              </span>
            </div>
            <span className="font-semibold text-[#1F6E4A] tabular-nums">
              {hasDeposit ? formatExactAmount(securityDeposit, currency) : formatExactAmount('0', currency)}
            </span>
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-[#1F6E4A]/90">
            {hasDeposit
              ? 'Held safely in escrow during your stay and returned in full upon normal check-out.'
              : 'No additional security deposit is required for this stay.'}
          </p>
        </div>

        <div className="border-t border-[#E8E2D9] pt-2.5 flex items-baseline justify-between gap-3">
          <span className="text-sm font-semibold text-[#231D1A]">Total to authorise</span>
          <span className="text-base font-bold text-[#231D1A] tabular-nums" data-testid="breakdown-total">
            {formatExactAmount(totalPayment, currency)}
          </span>
        </div>
      </div>

      {/* Wallet balance & remaining balance */}
      <div className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3 text-xs space-y-1.5">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-[#6B625C]">Available {currency} balance</span>
          <span className="font-semibold text-[#231D1A] tabular-nums">
            {balanceEval.balanceUnavailable
              ? 'Unavailable'
              : formatExactAmount(availableBalance, currency)}
          </span>
        </div>

        {creditLimit !== undefined && creditLimit !== null && parseMicros(creditLimit) !== null && (
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[#6B625C]">Mutual-credit limit</span>
            <span className="font-medium text-[#231D1A] tabular-nums">
              {formatExactAmount(creditLimit, currency)}
            </span>
          </div>
        )}

        {balanceEval.effectiveSpendingPower !== null && (
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[#6B625C]">Available spending capacity</span>
            <span className="font-semibold text-[#231D1A] tabular-nums">
              {formatExactAmount(balanceEval.effectiveSpendingPower, currency)}
            </span>
          </div>
        )}

        <div className="flex items-baseline justify-between gap-3">
          <span className="text-[#6B625C]">
            {balanceEval.remainingSpendingPower !== null
              ? 'Remaining spending capacity after payment'
              : 'Remaining balance after payment'}
          </span>
          <span
            className={`font-semibold tabular-nums ${
              balanceEval.confirmedInsufficient ? 'text-[#C83E37]' : 'text-[#231D1A]'
            }`}
          >
            {balanceEval.balanceUnavailable
              ? 'Unavailable'
              : formatExactAmount(
                  balanceEval.remainingSpendingPower ?? balanceEval.remainingLedgerBalance,
                  currency,
                )}
          </span>
        </div>

        {balanceEval.confirmedInsufficient && (
          <div
            role="alert"
            className="mt-2 flex items-start gap-2 rounded-lg border border-[#C83E37]/30 bg-[#FDF2F1] px-2.5 py-2 text-[11px] font-medium text-[#C83E37]"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              Your available {currency} spending capacity is below the{' '}
              {formatExactAmount(totalPayment, currency)} required to authorise this stay.
            </span>
          </div>
        )}
      </div>

      {/* Cancellation summary */}
      {cancellationPolicySummary && (
        <div className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2.5 text-xs">
          <p className="font-semibold text-[#231D1A]">
            {cancellationPolicySummary.policy} cancellation policy
          </p>
          <p className="mt-0.5 text-[#231D1A]">{cancellationPolicySummary.headline}</p>
          {cancellationPolicySummary.subline && (
            <p className="mt-0.5 text-[11px] leading-relaxed text-[#6B625C]">
              {cancellationPolicySummary.subline}
            </p>
          )}
        </div>
      )}

      {/* HoloFuel reference price (retains existing DEMO disclaimer) */}
      {holoFuelReference && (
        <div className="rounded-xl border border-dashed border-[#B86B21]/50 bg-[#FFF8EF]/60 p-3 text-xs tabular-nums">
          <p className="text-[#231D1A]">
            Demo estimate only, not a payment option: reference total ≈{' '}
            <span className="font-semibold">
              {Number(holoFuelReference.total_equivalent).toLocaleString(undefined, {
                maximumFractionDigits: 0,
              })}{' '}
              HoloFuel
            </span>{' '}
            at {holoFuelReference.unit_price} {holoFuelReference.display_currency} each (fixed when accepted).
          </p>
          <p className="mt-1 text-[10px] font-semibold uppercase tracking-wide text-[#B86B21]">
            Demo pricing: HOT token price from CoinGecko, used as a stand-in for HoloFuel. Must be
            replaced with actual HoloFuel pricing before release.
          </p>
        </div>
      )}

    </section>
  );
}
