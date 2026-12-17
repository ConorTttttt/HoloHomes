import { useEffect, useState } from 'react';
import { escrowServiceFor, type PaymentQuote } from '../../../../unyt/lib/escrow.ts';
import { raw } from '../../../../unyt/lib/transactor.ts';
import { getEscrowSession } from '../../unyt/session';
import { PaymentBreakdownCard } from './PaymentBreakdownCard';
import { parseMicros, microsToDecimalString } from './paymentMath';

export interface ListingEscrowQuoteProps {
  listingHash: string;
  listingCurrency: string;
  checkInUs: number | null;
  checkOutUs: number | null;
}

const formatDeadline = (micros: number): string =>
  new Date(micros / 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function readUnitValue(
  map: Record<string, string> | null | undefined,
  unitIndex: string,
  fallbackZeroWhenCreditPresent?: Record<string, string> | null,
): string | null {
  if (!map || typeof map !== 'object') return null;
  if (unitIndex in map) {
    const p = parseMicros(map[unitIndex]);
    return p !== null ? microsToDecimalString(p) : null;
  }
  if (fallbackZeroWhenCreditPresent && unitIndex in fallbackZeroWhenCreditPresent) {
    return '0';
  }
  return null;
}

/**
 * Shows an authoritative backend PaymentQuote + live Unyt spending capacity inside
 * ListingDetail when a live Unyt session is active and valid stay dates are selected.
 * Renders nothing outside live Unyt sessions so mock/launcher previews stay unchanged.
 */
export function ListingEscrowQuote({
  listingHash,
  listingCurrency,
  checkInUs,
  checkOutUs,
}: ListingEscrowQuoteProps) {
  const [quote, setQuote] = useState<PaymentQuote | null>(null);
  const [balance, setBalance] = useState<string | null>(null);
  const [creditLimit, setCreditLimit] = useState<string | null>(null);

  useEffect(() => {
    if (!checkInUs || !checkOutUs || checkOutUs <= checkInUs) {
      setQuote(null);
      return;
    }

    let cancelled = false;
    (async () => {
      const session = await getEscrowSession();
      if (!session || cancelled) return;
      const serviceView = escrowServiceFor(session.services, listingCurrency, session.devnet.network.executor);
      if (!serviceView) {
        if (!cancelled) setQuote(null);
        return;
      }

      const [q, ledgerRes, creditRes] = await Promise.all([
        session.hh.quote({
          listing_hash: raw(listingHash),
          check_in: checkInUs,
          check_out: checkOutUs,
          escrow_service_hash: serviceView.service_hash,
        }),
        session.unyt.getLedger().catch(() => null),
        session.unyt.getMyCurrentAppliedCreditLimit().catch(() => null),
      ]);

      if (cancelled) return;
      const idx = String(q.unit_index);
      setQuote(q);
      setCreditLimit(readUnitValue(creditRes, idx));
      setBalance(readUnitValue(ledgerRes?.balance, idx, creditRes));
    })().catch(() => {
      if (!cancelled) setQuote(null);
    });

    return () => {
      cancelled = true;
    };
  }, [listingHash, listingCurrency, checkInUs, checkOutUs]);

  if (!quote) return null;

  return (
    <div data-testid="listing-escrow-quote">
      <PaymentBreakdownCard
        compact
        heading={`HHT escrow quote (${quote.currency})`}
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
          subline: `After that deadline, a guest cancellation leaves ${quote.late_cancel_host_amount} ${quote.currency} to the host.`,
        }}
        isTestCurrency={quote.test_network}
      />
    </div>
  );
}
