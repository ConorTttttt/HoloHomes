/**
 * A host's pricing and offers for one listing, as edited in "Manage pricing & offers".
 *
 * Everything a guest is charged comes from the listing entry's hh-pricing-v2 fields (nightly
 * price, weekend multiplier, cleaning fee, custom date prices, weekly and monthly discounts, one
 * special offer). The coordinator prices quotes and signed terms from those fields with
 * `price_stay`; the preview here uses its TypeScript twin, `priceStay`, so the host sees what a
 * guest would be quoted.
 *
 * Pausing: the listing entry has no "paused" flag (adding one changes the integrity zome). A
 * paused offer is therefore removed from the published listing, so no guest is quoted it, and
 * kept on this device so the host can resume it. See docs/PROPERTY_LOCATION_AND_OFFERS.md.
 */
import type { ListingExtras, SpecialOffer } from '../adapters/HoloHomesAdapter';
import { priceStay, type PriceBreakdown } from '../../../unyt/lib/pricing.ts';
import { checkPricingConfig, toCents, type PricingCheck } from './pricingValidation';
import { addDaysIso, isoDateToUnixUs } from './dates';

export type OfferKind = 'weekly' | 'monthly' | 'special';
export const OFFER_KINDS: OfferKind[] = ['weekly', 'monthly', 'special'];

/** The editable pricing of a listing. Money in the listing's currency units (two decimals). */
export type PricingDraft = {
  nightly_price: number;
  /** Weekend surcharge in percent: Friday and Saturday nights cost nightly × (1 + pct/100). */
  weekend_percent: number;
  cleaning_fee: number;
  weekly_percent: number;
  monthly_percent: number;
  special_offer: SpecialOffer | null;
  custom_day_prices: Record<string, number>;
};

/** Offers taken off the listing but kept to resume. */
export type PausedOffers = {
  weekly?: number;
  monthly?: number;
  special?: SpecialOffer;
};

export type OfferStatus = 'active' | 'scheduled' | 'expired' | 'paused' | 'none';

export function draftFromExtras(extras: ListingExtras | undefined): PricingDraft {
  const m = extras?.weekend_multiplier;
  return {
    nightly_price: extras?.nightly_price ?? 0,
    weekend_percent: typeof m === 'number' && m > 1 ? Math.round((m - 1) * 100) : 0,
    cleaning_fee: extras?.cleaning_fee ?? 0,
    weekly_percent: extras?.discounts?.weekly_percent ?? 0,
    monthly_percent: extras?.discounts?.monthly_percent ?? 0,
    special_offer: extras?.discounts?.special_offer ? { ...extras.discounts.special_offer } : null,
    custom_day_prices: { ...(extras?.custom_day_prices ?? {}) },
  };
}

/** The weekend multiplier stored for a surcharge percentage (1 = no weekend pricing). */
export const weekendMultiplier = (percent: number): number =>
  percent > 0 ? Number((1 + percent / 100).toFixed(2)) : 1;

/** The listing fields a draft sets; every other field of `extras` is kept. */
export function applyDraft(extras: ListingExtras, d: PricingDraft): ListingExtras {
  const offer = d.special_offer && d.special_offer.percent > 0 && d.special_offer.label.trim() ? d.special_offer : null;
  return {
    ...extras,
    nightly_price: toCents(d.nightly_price),
    cleaning_fee: toCents(d.cleaning_fee),
    weekend_multiplier: weekendMultiplier(d.weekend_percent),
    custom_day_prices: { ...d.custom_day_prices },
    discounts: {
      weekly_percent: d.weekly_percent > 0 ? d.weekly_percent : undefined,
      monthly_percent: d.monthly_percent > 0 ? d.monthly_percent : undefined,
      special_offer: offer
        ? {
            label: offer.label.trim(),
            percent: offer.percent,
            valid_from: offer.valid_from || undefined,
            valid_to: offer.valid_to || undefined,
          }
        : undefined,
    },
  };
}

/** The same validation as every other pricing form (and the coordinator's refusals). */
export function checkDraft(currency: string, d: PricingDraft): PricingCheck {
  const check = checkPricingConfig({
    currency,
    nightly_price: d.nightly_price,
    cleaning_fee: d.cleaning_fee,
    weekend_multiplier: weekendMultiplier(d.weekend_percent),
    custom_day_prices: d.custom_day_prices,
    discounts: {
      weekly_percent: d.weekly_percent || undefined,
      monthly_percent: d.monthly_percent || undefined,
      special_offer: d.special_offer ?? undefined,
    },
  });
  if (d.weekend_percent < 0 || d.weekend_percent > 400 || !Number.isInteger(d.weekend_percent)) {
    check.errors.push('The weekend surcharge must be a whole percentage from 0% to 400%.');
  }
  return check;
}

export function offerStatus(d: PricingDraft, paused: PausedOffers, kind: OfferKind, todayIso: string): OfferStatus {
  if (kind === 'weekly') return d.weekly_percent > 0 ? 'active' : paused.weekly ? 'paused' : 'none';
  if (kind === 'monthly') return d.monthly_percent > 0 ? 'active' : paused.monthly ? 'paused' : 'none';
  const o = d.special_offer;
  if (!o || o.percent <= 0) return paused.special ? 'paused' : 'none';
  if (o.valid_to && o.valid_to < todayIso) return 'expired';
  if (o.valid_from && o.valid_from > todayIso) return 'scheduled';
  return 'active';
}

/** Takes an offer off the listing and keeps it to resume. */
export function pauseOffer(d: PricingDraft, paused: PausedOffers, kind: OfferKind): { draft: PricingDraft; paused: PausedOffers } {
  if (kind === 'weekly' && d.weekly_percent > 0) return { draft: { ...d, weekly_percent: 0 }, paused: { ...paused, weekly: d.weekly_percent } };
  if (kind === 'monthly' && d.monthly_percent > 0) return { draft: { ...d, monthly_percent: 0 }, paused: { ...paused, monthly: d.monthly_percent } };
  if (kind === 'special' && d.special_offer) return { draft: { ...d, special_offer: null }, paused: { ...paused, special: d.special_offer } };
  return { draft: d, paused };
}

/** Puts a paused offer back on the listing. */
export function resumeOffer(d: PricingDraft, paused: PausedOffers, kind: OfferKind): { draft: PricingDraft; paused: PausedOffers } {
  const rest = { ...paused };
  delete rest[kind];
  if (kind === 'weekly' && paused.weekly) return { draft: { ...d, weekly_percent: paused.weekly }, paused: rest };
  if (kind === 'monthly' && paused.monthly) return { draft: { ...d, monthly_percent: paused.monthly }, paused: rest };
  if (kind === 'special' && paused.special) return { draft: { ...d, special_offer: paused.special }, paused: rest };
  return { draft: d, paused };
}

/** Removes an offer from the listing and from the paused offers. */
export function removeOffer(d: PricingDraft, paused: PausedOffers, kind: OfferKind): { draft: PricingDraft; paused: PausedOffers } {
  const rest = { ...paused };
  delete rest[kind];
  if (kind === 'weekly') return { draft: { ...d, weekly_percent: 0 }, paused: rest };
  if (kind === 'monthly') return { draft: { ...d, monthly_percent: 0 }, paused: rest };
  return { draft: { ...d, special_offer: null }, paused: rest };
}

/** The escrow service's charges added to a stay: deposit nights and flat fee (none without escrow). */
export type EscrowCharges = { depositNights: number; serviceFee: string };

export type StayPreview =
  | { ok: true; checkInIso: string; checkOutIso: string; breakdown: PriceBreakdown }
  | { ok: false; checkInIso: string; checkOutIso: string; error: string };

/**
 * What a guest would be quoted for `nights` nights from `checkInIso` under the draft, by the
 * canonical hh-pricing-v2 rules. `breakdown.total` is the guest's payment (with escrow charges
 * when given); `breakdown.host_accommodation` is the host's entitlement when the stay settles.
 */
export function previewStay(d: PricingDraft, checkInIso: string, nights: number, escrow: EscrowCharges | null): StayPreview {
  const checkOutIso = addDaysIso(checkInIso, nights);
  try {
    const breakdown = priceStay(
      {
        nightly_price: d.nightly_price,
        weekend_multiplier: weekendMultiplier(d.weekend_percent),
        custom_day_prices: d.custom_day_prices,
        cleaning_fee: d.cleaning_fee,
        discounts: {
          weekly_percent: d.weekly_percent || null,
          monthly_percent: d.monthly_percent || null,
          special_offer: d.special_offer && d.special_offer.label.trim() ? d.special_offer : null,
        },
      },
      {
        checkInUs: isoDateToUnixUs(checkInIso),
        checkOutUs: isoDateToUnixUs(checkOutIso),
        depositNights: escrow?.depositNights ?? 0,
        serviceFee: escrow?.serviceFee ?? '0',
        lateCancelHostBps: 0,
      },
    );
    return { ok: true, checkInIso, checkOutIso, breakdown };
  } catch (e) {
    return { ok: false, checkInIso, checkOutIso, error: e instanceof Error ? e.message : String(e) };
  }
}

const STORAGE_KEY = 'holohomes.pausedOffers.v1';
type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;
const browserStorage = (): StorageLike | null => (typeof window !== 'undefined' && window.localStorage ? window.localStorage : null);

/** Paused offers for one host's listing, kept on this device. */
export function loadPausedOffers(owner: string, listingHash: string, storage: StorageLike | null = browserStorage()): PausedOffers {
  try {
    const all = JSON.parse(storage?.getItem(STORAGE_KEY) ?? '{}') as Record<string, PausedOffers>;
    return all[`${owner}|${listingHash}`] ?? {};
  } catch {
    return {};
  }
}

export function savePausedOffers(owner: string, listingHash: string, paused: PausedOffers, storage: StorageLike | null = browserStorage()): void {
  if (!storage) return;
  let all: Record<string, PausedOffers> = {};
  try {
    all = JSON.parse(storage.getItem(STORAGE_KEY) ?? '{}') as Record<string, PausedOffers>;
  } catch {
    all = {};
  }
  const key = `${owner}|${listingHash}`;
  if (Object.keys(paused).length === 0) delete all[key];
  else all[key] = paused;
  storage.setItem(STORAGE_KEY, JSON.stringify(all));
}
