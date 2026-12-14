/**
 * The coordinator's escrow quote for the selected stay: what the guest authorises if the host
 * accepts with escrow (devnet only; nothing renders without an escrow session). The quote is
 * fetched again whenever the listing, dates or guest count change, and an answer for an older
 * selection is discarded.
 */
import { useEffect, useState } from 'react';
import { escrowServiceFor, type PaymentQuote } from '../../../unyt/lib/escrow.ts';
import { raw } from '../../../unyt/lib/transactor.ts';
import { useEscrowSession } from './EscrowPanel';

export type EscrowQuoteState =
  | { kind: 'none' }
  | { kind: 'loading' }
  | { kind: 'ready'; quote: PaymentQuote }
  | { kind: 'error'; message: string };

export function useEscrowQuote(
  listingHash: string,
  listingCurrency: string,
  checkInUs: number | null,
  checkOutUs: number | null,
  guests: number,
): { state: EscrowQuoteState; me: string | null } {
  const session = useEscrowSession();
  const key = session && checkInUs !== null && checkOutUs !== null ? `${listingHash}|${checkInUs}|${checkOutUs}|${guests}` : null;
  const [state, setState] = useState<{ key: string | null; value: EscrowQuoteState }>({ key: null, value: { kind: 'none' } });

  useEffect(() => {
    if (!session || key === null || checkInUs === null || checkOutUs === null) return;
    const service = escrowServiceFor(session.services, listingCurrency);
    if (!service) {
      setState({ key, value: { kind: 'none' } });
      return;
    }
    let current = true;
    setState({ key, value: { kind: 'loading' } });
    session.hh
      .quote({ listing_hash: raw(listingHash), check_in: checkInUs, check_out: checkOutUs, escrow_service_hash: service.service_hash })
      .then(
        quote => current && setState({ key, value: { kind: 'ready', quote } }),
        (e: unknown) => current && setState({ key, value: { kind: 'error', message: e instanceof Error ? e.message : String(e) } }),
      );
    return () => {
      current = false;
    };
  }, [session, key, listingHash, listingCurrency, checkInUs, checkOutUs]);

  // A quote for any other selection is stale: never show it.
  const value: EscrowQuoteState = state.key === key && key !== null ? state.value : { kind: key === null ? 'none' : 'loading' };
  return { state: value, me: session?.me ?? null };
}

export function EscrowQuoteSummary({ state }: { state: EscrowQuoteState }) {
  if (state.kind === 'none') return null;
  if (state.kind === 'loading') {
    return (
      <div data-testid="escrow-quote" className="rounded-xl border border-[#E8E2D9] bg-white px-3.5 py-2.5 text-xs text-[#6B625C]">
        Getting the escrow price…
      </div>
    );
  }
  if (state.kind === 'error') {
    return (
      <div data-testid="escrow-quote" className="rounded-xl border border-[#E8E2D9] bg-white px-3.5 py-2.5 text-xs text-[#C83E37]">
        No escrow price for these dates: {state.message}
      </div>
    );
  }
  const q = state.quote;
  const amount = (a: string) => `${a} ${q.currency}`;
  return (
    <div data-testid="escrow-quote" className="space-y-1.5 rounded-xl border border-[#0f766e]/30 bg-[#F0FAF8] p-3.5 text-xs tabular-nums text-[#231D1A]">
      <div className="font-semibold">Escrow price (what you would authorise)</div>
      <div className="flex justify-between">
        <span>
          {q.nights} {q.nights === 1 ? 'night' : 'nights'} × {amount(q.nightly)}
        </span>
        <span>{amount(q.accommodation)}</span>
      </div>
      <div className="flex justify-between">
        <span>Refundable deposit</span>
        <span>{amount(q.deposit)}</span>
      </div>
      <div className="flex justify-between">
        <span>HoloHomes escrow fee</span>
        <span>{amount(q.service_fee)}</span>
      </div>
      <div className="flex justify-between border-t border-[#0f766e]/20 pt-1.5 font-bold">
        <span>Total</span>
        <span>{amount(q.total)}</span>
      </div>
      <p className="text-[11px] leading-snug text-[#4A423D]">
        If the host accepts with escrow, this is the amount you pay, fixed in the terms the host signs. Escrow charges the
        nightly price only: the estimate's cleaning fee, weekend rates and discounts do not apply to it.
        {q.test_network && <> HHT test credits · no real monetary value.</>}
      </p>
    </div>
  );
}
