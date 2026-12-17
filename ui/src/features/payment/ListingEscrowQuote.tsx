import { useEffect, useState } from 'react';
import type { PaymentQuote } from '../../../../unyt/lib/escrow.ts';
import { unitAmount } from '../../../../unyt/lib/transactor.ts';
import { getEscrowSession } from '../../unyt/session';
import { PaymentBreakdownCard } from './PaymentBreakdownCard';

export interface ListingEscrowQuoteProps {
  /** The coordinator's quote, as fetched (and remembered for the price-changed notice) by useEscrowQuote. */
  quote: PaymentQuote;
}

const formatDeadline = (micros: number): string =>
  new Date(micros / 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * The escrow quote for the selected stay with the guest's live spending capacity in its currency.
 * Only the balance and credit limit are read here; the price is the coordinator's quote, itemised
 * from its hh-pricing-v2 breakdown, never recomputed.
 */
export function ListingEscrowQuote({ quote }: ListingEscrowQuoteProps) {
  const [balance, setBalance] = useState<string | null>(null);
  const [creditLimit, setCreditLimit] = useState<string | null>(null);
  const unit = String(quote.unit_index);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const session = await getEscrowSession();
      if (!session || cancelled) return;
      const [ledger, credit] = await Promise.all([
        session.unyt.getLedger().catch(() => null),
        session.unyt.getMyCurrentAppliedCreditLimit().catch(() => null),
      ]);
      if (cancelled) return;
      // A ledger read that omits the unit means no activity yet: 0. A failed read is unknown.
      setBalance(ledger ? unitAmount(ledger.balance, unit) : null);
      setCreditLimit(credit && unit in credit ? unitAmount(credit, unit) : null);
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [unit, quote.total]);

  return (
    <div data-testid="listing-escrow-quote">
      <PaymentBreakdownCard
        compact
        heading={`Escrow price (${quote.currency}): what you would authorise`}
        breakdown={quote.breakdown}
        nightlyRate={quote.nightly}
        nights={quote.nights}
        accommodationSubtotal={quote.accommodation}
        securityDeposit={quote.deposit}
        serviceFee={quote.service_fee}
        totalPayment={quote.total}
        currency={quote.currency}
        availableBalance={balance}
        creditLimit={creditLimit}
        cancellationPolicySummary={{
          policy: quote.policy,
          headline: `Free cancellation until ${formatDeadline(quote.cancel_deadline)}`,
          subline: `After that deadline, a guest cancellation leaves ${quote.late_cancel_host_amount} ${quote.currency} to the host. Cancelling before the stay begins always refunds the cleaning fee and the deposit.`,
        }}
        isTestCurrency={quote.test_network}
      />
    </div>
  );
}
