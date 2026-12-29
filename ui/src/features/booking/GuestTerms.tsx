import { formatDeadline as when } from '../../lib/dates';
import { useEffect, useState } from 'react';
import type { OfferRef, OfferTerms, QuoteV2, ZomeFunctionsV2 } from '../../contracts/bookingAgreementsV2';
import { feedback, resolvePublicPromotionCode, type Agreements } from './agreements';

type PrivateOffers = ZomeFunctionsV2['list_my_private_offers']['output'];
type PublicPromotions = [string, OfferTerms][];
type Selection = { listing_hash: string; check_in: number | null; check_out: number | null; guests: number };

export function useGuestTerms(api: Agreements | undefined, selection: Selection) {
  const { listing_hash, check_in, check_out, guests } = selection;
  const [offer, apply] = useState<OfferRef | null>(null);
  const [offers, setOffers] = useState<PrivateOffers>([]);
  const [promotions, setPromotions] = useState<PublicPromotions>([]);
  const [unavailable, setUnavailable] = useState(false);
  const [result, setResult] = useState<{ key: string; quote?: QuoteV2; error?: string }>();
  const key = JSON.stringify([listing_hash, check_in, check_out, guests, offer]);
  useEffect(() => {
    if (!api) return;
    let active = true;
    api.list_my_private_offers(null).then(
      (items) => {
        if (active) setOffers(items.filter((item) => item.terms.listings.includes(listing_hash)));
      },
      () => active && setUnavailable(true),
    );
    api.get_listing_promotions(listing_hash).then(
      (items) => {
        if (active) setPromotions(items);
      },
      () => {
        if (active) setPromotions([]);
      },
    );
    return () => {
      active = false;
    };
  }, [api, listing_hash]);
  useEffect(() => {
    if (!api || !check_in || !check_out) return;
    let active = true;
    setResult(undefined);
    api.quote_booking_v2({ listing_hash, check_in, check_out, guests, offer, escrow_service_hash: null }).then(
      (quote) => active && setResult({ key, quote }),
      (error) => active && setResult({ key, error: feedback(error) }),
    );
    return () => {
      active = false;
    };
  }, [api, key, listing_hash, check_in, check_out, guests, offer]);
  const current = result?.key === key ? result : undefined;
  const quote = current?.quote;
  const error = current?.error ?? quote?.problems.map((p) => p.message).join(' ');
  return {
    offer,
    apply,
    offers,
    promotions,
    unavailable,
    quote,
    error,
    blocked: !!api && (!quote || !quote.money || !!error || (!!offer && !quote.money.offer)),
  };
}

export function GuestTerms({ terms, enabled }: { terms: ReturnType<typeof useGuestTerms>; enabled: boolean }) {
  const { offer, apply, offers, promotions = [], unavailable, quote: q, error } = terms;
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const m = q?.money;
  const applyCode = () => {
    const res = resolvePublicPromotionCode(promotions, code);
    if (!res.ok) {
      setCodeError(res.error);
      return;
    }
    setCodeError(null);
    apply({ Promotion: { promotion_hash: res.promotion_hash } });
  };
  return (
    <div className="space-y-2 text-xs">
      <details>
        <summary className="cursor-pointer py-2 font-semibold">
          Special offers{!enabled && ' · unavailable'}
        </summary>
        <p>
          {enabled
            ? 'Enter a public promotion code or ID. Private offers are tied to your identity.'
            : 'This network supports automatic listing discounts only.'}
        </p>
        <div className="my-2 flex gap-2">
          <input
            disabled={!enabled}
            aria-label="Promotion code or ID"
            placeholder="Promotion code or ID"
            autoComplete="off"
            value={code}
            className="min-w-0 flex-1 rounded-lg border p-2 disabled:opacity-50"
            onChange={(e) => {
              setCode(e.target.value);
              if (codeError) setCodeError(null);
            }}
          />
          <button
            type="button"
            disabled={!enabled || !code.trim()}
            className="underline disabled:opacity-50"
            onClick={applyCode}
          >
            Apply
          </button>
        </div>
        {codeError && <p role="alert" className="text-[#C83E37]">{codeError}</p>}
        {promotions.map(([hash, promo]) => {
          const expired = promo.expires_at <= Date.now() * 1000;
          const discountLabel = 'Percent' in promo.discount ? `${promo.discount.Percent}% off` : `${promo.discount.Fixed} off`;
          return (
            <button
              key={hash}
              type="button"
              className="block py-1.5 underline disabled:opacity-60"
              disabled={expired}
              onClick={() => {
                setCodeError(null);
                apply({ Promotion: { promotion_hash: hash } });
              }}
            >
              {promo.title} ({discountLabel}) · {expired ? 'Expired' : 'Expires'} {when(promo.expires_at)}
            </button>
          );
        })}
        {unavailable && <p>Private offers could not be loaded.</p>}
        {offers.map(({ terms: offerTerms, signature }) => {
          const expired = offerTerms.expires_at <= Date.now() * 1000;
          const discountLabel = 'Percent' in offerTerms.discount ? `${offerTerms.discount.Percent}% off` : `${offerTerms.discount.Fixed} off`;
          return (
            <button
              key={signature}
              type="button"
              className="block py-2 font-medium text-[#1F6E4A] underline disabled:opacity-60"
              disabled={expired}
              onClick={() => {
                setCodeError(null);
                apply({ Private: { terms: offerTerms, signature } });
              }}
            >
              Private offer: {offerTerms.title} ({discountLabel}) · {expired ? 'Expired' : 'Expires'} {when(offerTerms.expires_at)}
            </button>
          );
        })}
      </details>
      {offer && (
        <button type="button" className="underline" onClick={() => apply(null)}>
          Remove offer
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      {enabled && !q && !error && <p role="status">Choose dates to check availability and pricing.</p>}
      {q && m && (
        <div className="space-y-2 rounded-xl bg-[#F4EDE4] p-3 tabular-nums" role="status">
          <strong>
            {m.currency ? 'Escrow required · ' + m.currency : 'No escrow'} ·{' '}
            {q.policy?.policy.cancellation_policy ?? 'Policy unavailable'}
          </strong>
          <p>
            {q.auto_accept === 'Instant' ? 'Instant booking if host is online' : 'Host approval required'}{' '}
            {q.auto_accept_reason}
          </p>
          <p>
            {m.nights} nights · {m.accommodation_subtotal}
          </p>
          <p>Automatic discount −{m.automatic_discount}</p>
          {m.offer && (
            <p>
              {m.offer.title} applied −{m.offer.amount}
            </p>
          )}
          {offer && !m.offer && <p>Offer not applied. Remove it or choose another stay.</p>}
          <p>Cleaning {m.cleaning_fee}</p>
          <p>Accommodation {m.accommodation}</p>
          <p>Refundable deposit {m.security_deposit}</p>
          {m.fee_payer === 'Guest' && <p>Guest fee {m.service_fee}</p>}
          {m.fee_payer === 'Host' && <p>Service fee ({m.service_fee} {m.currency ?? m.listing_currency}) paid by host</p>}
          <strong className="block text-base">
            Total {m.guest_total} {m.currency ?? m.listing_currency}
          </strong>
          {q.payment_window_micros && (
            <p>Payment window if accepted now: {Math.round(q.payment_window_micros / 60_000_000)} minutes (plus 10 min lock grace).</p>
          )}
          {q.free_cancellation_available && q.free_cancellation_until ? (
            <p>Free cancellation until {when(q.free_cancellation_until)}</p>
          ) : (
            <p>Free cancellation unavailable</p>
          )}
        </div>
      )}
    </div>
  );
}
