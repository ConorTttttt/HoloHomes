import { formatDeadline } from '../../lib/dates';
import { isV2Terms, type BookingPaymentView } from '../../../../unyt/lib/escrow.ts';
import { countNights } from '../../lib/dates';
import { PaymentBreakdownCard } from './PaymentBreakdownCard';

export interface EscrowPaymentBreakdownProps {
  view: BookingPaymentView;
  availableBalance: string | null;
  creditLimit: string | null;
  compact?: boolean;
  heading?: string;
}



/**
 * What the guest is about to authorise, from the host's signed terms: the totals are the terms'
 * own, and the stay is itemised from the quote the terms were written from when that quote is
 * visible and agrees with them (`pricing === 'Itemised'`). Nothing is recalculated here.
 */
export function EscrowPaymentBreakdown({
  view,
  availableBalance,
  creditLimit,
  compact = true,
  heading = 'Payment breakdown (from the signed terms)',
}: EscrowPaymentBreakdownProps) {
  const t = view.terms;
  const v2 = isV2Terms(t);
  const itemised = view.agreed_quote && (view.pricing ?? 'Legacy') === 'Itemised' ? view.agreed_quote.breakdown : null;
  const lateHost = view.late_cancel_host_payout ?? t.late_cancel_host_amount;

  return (
    <div data-testid="escrow-payment-breakdown">
      <PaymentBreakdownCard
        compact={compact}
        heading={heading}
        breakdown={itemised}
        nights={itemised?.nights ?? Math.max(1, countNights(view.check_in, view.check_out))}
        accommodationSubtotal={t.accommodation}
        securityDeposit={t.deposit}
        serviceFee={t.service_fee}
        feePayer={v2 ? 'Host' : 'Guest'}
        totalPayment={t.total}
        currency={t.currency}
        availableBalance={availableBalance}
        creditLimit={creditLimit}
        cancellationPolicySummary={{
          policy: t.policy,
          headline: `Free cancellation until ${formatDeadline(t.cancel_deadline)}`,
          subline: v2
            ? `After that deadline, a guest cancellation keeps ${lateHost} ${t.currency} for the host (service fee is deducted from the host's share), and the remainder plus deposit are refunded.`
            : `After that deadline, a guest cancellation pays ${lateHost} ${t.currency} to the host (plus ${t.service_fee} ${t.currency} service fee), and the remainder is refunded.`,
        }}
        holoFuelReference={t.price_reference ?? null}
      />
    </div>
  );
}
