import type { BookingPaymentView } from '../../../../unyt/lib/escrow.ts';
import { countNights } from '../../lib/dates';
import { PaymentBreakdownCard } from './PaymentBreakdownCard';
import { microsToDecimalString, parseMicros } from './paymentMath';

export interface EscrowPaymentBreakdownProps {
  view: BookingPaymentView;
  availableBalance: string | null;
  creditLimit: string | null;
  compact?: boolean;
  heading?: string;
}

const formatDeadline = (micros: number): string =>
  new Date(micros / 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Renders PaymentBreakdownCard directly from authoritative backend PaymentTerms
 * without recreating financial calculations in the frontend.
 */
export function EscrowPaymentBreakdown({
  view,
  availableBalance,
  creditLimit,
  compact = true,
  heading = 'Authoritative payment breakdown',
}: EscrowPaymentBreakdownProps) {
  const t = view.terms;
  const nights = Math.max(1, countNights(view.check_in, view.check_out));
  const accomMicros = parseMicros(t.accommodation);
  const nightlyRate =
    accomMicros !== null ? microsToDecimalString(accomMicros / BigInt(nights)) : t.accommodation;

  return (
    <div data-testid="escrow-payment-breakdown">
      <PaymentBreakdownCard
        compact={compact}
        heading={heading}
        nightlyRate={nightlyRate}
        nights={nights}
        accommodationSubtotal={t.accommodation}
        securityDeposit={t.deposit}
        serviceFee={t.service_fee}
        totalPayment={t.total}
        currency={t.currency}
        availableBalance={availableBalance}
        creditLimit={creditLimit}
        cancellationPolicySummary={{
          policy: t.policy,
          headline: `Free cancellation until ${formatDeadline(t.cancel_deadline)}`,
          subline: `After that deadline, a guest cancellation pays ${t.late_cancel_host_amount} ${t.currency} to the host (plus ${t.service_fee} ${t.currency} service fee), and the remainder is refunded.`,
        }}
        holoFuelReference={t.price_reference ?? null}
      />
    </div>
  );
}
