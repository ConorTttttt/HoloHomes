import { ERROR_CODES, errorCodeOf, type OfferTerms, type ZomeFunctionsV2 } from '../../contracts/bookingAgreementsV2';

// Only expose this capability once the adapter can also read and reconcile v2 bookings.
export type Agreements = {
  [K in keyof ZomeFunctionsV2]: (input: ZomeFunctionsV2[K]['input']) => Promise<ZomeFunctionsV2[K]['output']>;
};

export function feedback(error: unknown) {
  const code = errorCodeOf(error);
  return code
    ? ERROR_CODES[code]
    : 'Could not verify the result. Check your connection and refresh before trying again.';
}

export type PromotionResolution =
  | { ok: true; promotion_hash: string; terms: OfferTerms }
  | { ok: false; error: string };

/**
 * Safely resolves a user-entered promotion code against active PUBLIC promotions for a listing.
 * Accepts an exact promotion hash, an unambiguous case-insensitive title, or an unambiguous hash
 * prefix (8+ chars). Private offers are never resolved through public codes.
 */
export function resolvePublicPromotionCode(
  promotions: readonly [string, OfferTerms][],
  rawInput: string,
  nowMicros = Date.now() * 1000,
): PromotionResolution {
  const input = rawInput.trim();
  if (!input) return { ok: false, error: 'Enter a public promotion code or ID.' };
  const exact = promotions.find(([hash]) => hash === input);
  if (exact) {
    if (exact[1].expires_at <= nowMicros) {
      return { ok: false, error: ERROR_CODES.OFFER_EXPIRED };
    }
    return { ok: true, promotion_hash: exact[0], terms: exact[1] };
  }
  const lower = input.toLowerCase();
  const titleMatches = promotions.filter(([, terms]) => terms.title.trim().toLowerCase() === lower);
  const matches =
    titleMatches.length > 0
      ? titleMatches
      : input.length >= 8
        ? promotions.filter(([hash]) => hash.toLowerCase().startsWith(lower))
        : [];
  if (matches.length === 0) {
    return {
      ok: false,
      error: 'No active public promotion matched that code for this listing. Private offers are tied to your identity and appear below.',
    };
  }
  if (matches.length > 1) {
    return {
      ok: false,
      error: 'Multiple public promotions matched that code. Select the offer from the list or paste its full promotion ID.',
    };
  }
  const [promotion_hash, terms] = matches[0];
  if (terms.expires_at <= nowMicros) {
    return { ok: false, error: ERROR_CODES.OFFER_EXPIRED };
  }
  return { ok: true, promotion_hash, terms };
}
