import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CalendarDays, Loader2, Pause, Pencil, Play, Plus, Tag, Trash2, X } from 'lucide-react';
import type { BookingView, HoloHomesAdapter, ListingView, SpecialOffer } from '../adapters/HoloHomesAdapter';
import { escrowServiceFor } from '../../../unyt/lib/escrow.ts';
import { useEscrowSession } from '../unyt/EscrowPanel';
import { getCurrencyOption, type PriceCurrency } from '../lib/currency';
import { addDaysIso, relativeIsoDate } from '../lib/dates';
import {
  applyDraft,
  checkDraft,
  draftFromExtras,
  loadPausedOffers,
  offerStatus,
  pauseOffer,
  previewStay,
  removeOffer,
  resumeOffer,
  savePausedOffers,
  type EscrowCharges,
  type OfferKind,
  type OfferStatus,
  type PausedOffers,
  type PricingDraft,
  type StayPreview,
} from '../lib/offers';
import { settlementUnit } from '../features/payment/SettlementNotice';
import { formatExactAmount } from '../features/payment/paymentMath';
import { lifecycleOf } from '../lib/bookingLifecycle';

type PricingOffersManagerProps = {
  adapter: HoloHomesAdapter;
  listing: ListingView;
  /** This listing's booking requests, to say which prices change and which are already signed. */
  requests: BookingView[];
  onClose: () => void;
  onSaved: (message: string) => Promise<void> | void;
  onError: (message: string) => void;
};

const OFFER_TITLES: Record<OfferKind, { title: string; rule: string }> = {
  weekly: { title: 'Weekly discount', rule: 'Stays of 7 nights or more' },
  monthly: { title: 'Monthly discount', rule: 'Stays of 28 nights or more' },
  special: { title: 'Special offer', rule: 'Nights inside its dates' },
};

const STATUS_STYLE: Record<OfferStatus, { label: string; className: string }> = {
  active: { label: 'Active', className: 'border-[#C5E5D4] bg-[#E7F4ED] text-[#1F6E4A]' },
  scheduled: { label: 'Scheduled', className: 'border-[#C7D2FE] bg-[#EEF2FF] text-[#4338CA]' },
  expired: { label: 'Ended', className: 'border-[#E8E2D9] bg-[#FAF9F6] text-[#6B625C]' },
  paused: { label: 'Paused', className: 'border-[#B86B21]/35 bg-[#F4EDE4] text-[#9A5718]' },
  none: { label: 'Not set', className: 'border-[#E8E2D9] bg-white text-[#6B625C]' },
};

/** The next Friday at least two days away: a stay with weekend nights, for the preview. */
function nextFridayIso(): string {
  for (let i = 2; i < 10; i++) {
    const iso = relativeIsoDate(i);
    if (new Date(`${iso}T00:00:00Z`).getUTCDay() === 5) return iso;
  }
  return relativeIsoDate(2);
}

const sameDraft = (a: PricingDraft, b: PricingDraft) => JSON.stringify(a) === JSON.stringify(b);

export function PricingOffersManager({ adapter, listing, requests, onClose, onSaved, onError }: PricingOffersManagerProps) {
  const extras = listing.listing.extras;
  const currency: PriceCurrency = extras?.price_currency ?? 'GBP';
  const symbol = getCurrencyOption(currency).symbol;
  const unit = settlementUnit(currency);
  const owner = adapter.myAgent ?? 'me';
  const todayIso = relativeIsoDate(0);

  const saved = useMemo(() => draftFromExtras(extras), [extras]);
  const savedPaused = useMemo(() => loadPausedOffers(owner, listing.listing_hash), [owner, listing.listing_hash]);
  const [draft, setDraft] = useState<PricingDraft>(saved);
  const [paused, setPaused] = useState<PausedOffers>(savedPaused);
  const [editing, setEditing] = useState<OfferKind | null>(null);
  const [saving, setSaving] = useState(false);

  // Inline editor values (offers and custom dates).
  const [percentInput, setPercentInput] = useState('');
  const [offerDraft, setOfferDraft] = useState<SpecialOffer>({ label: '', percent: 10 });
  const [newDate, setNewDate] = useState(relativeIsoDate(7));
  const [newDatePrice, setNewDatePrice] = useState('');

  // Example dates for the preview.
  const [exampleCheckIn, setExampleCheckIn] = useState(nextFridayIso);
  const [exampleNights, setExampleNights] = useState(3);

  const session = useEscrowSession();
  const escrow: EscrowCharges | null = useMemo(() => {
    const view = session ? escrowServiceFor(session.services, currency) : null;
    return view ? { depositNights: view.service.deposit_nights, serviceFee: view.service.service_fee } : null;
  }, [session, currency]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !saving && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, saving]);

  const check = checkDraft(currency, draft);
  const dirty = !sameDraft(draft, saved) || JSON.stringify(paused) !== JSON.stringify(savedPaused);
  const preview = previewStay(draft, exampleCheckIn, exampleNights, escrow);
  const before = previewStay(saved, exampleCheckIn, exampleNights, escrow);

  const pendingCount = requests.filter((r) => r.response === null).length;
  const signedCount = requests.filter((r) => r.response?.decision === 'Accepted' && lifecycleOf(r).holds_dates).length;

  const money = (v: string | number) =>
    `${symbol}${Number(v).toLocaleString('en-GB', { minimumFractionDigits: Number.isInteger(Number(v)) ? 0 : 2, maximumFractionDigits: 6 })}`;

  const startEdit = (kind: OfferKind) => {
    setEditing(kind);
    if (kind === 'special') {
      setOfferDraft(draft.special_offer ?? paused.special ?? { label: '', percent: 10, valid_from: todayIso, valid_to: addDaysIso(todayIso, 30) });
    } else {
      const current = kind === 'weekly' ? draft.weekly_percent || paused.weekly : draft.monthly_percent || paused.monthly;
      setPercentInput(String(current || (kind === 'weekly' ? 10 : 20)));
    }
  };

  const applyEdit = () => {
    if (!editing) return;
    const rest = { ...paused };
    delete rest[editing];
    if (editing === 'special') {
      setDraft({ ...draft, special_offer: { ...offerDraft, label: offerDraft.label.trim(), valid_from: offerDraft.valid_from || undefined, valid_to: offerDraft.valid_to || undefined } });
    } else {
      const pct = Number(percentInput);
      setDraft({ ...draft, [editing === 'weekly' ? 'weekly_percent' : 'monthly_percent']: Number.isFinite(pct) ? pct : 0 });
    }
    setPaused(rest);
    setEditing(null);
  };

  const act = (fn: typeof pauseOffer, kind: OfferKind) => {
    const next = fn(draft, paused, kind);
    setDraft(next.draft);
    setPaused(next.paused);
    if (editing === kind) setEditing(null);
  };

  const handleSave = async () => {
    if (!extras || check.errors.length) return;
    setSaving(true);
    try {
      await adapter.updateListing({
        original_listing_hash: listing.listing_hash,
        previous_listing_hash: listing.record.signed_action.hashed.hash,
        title: listing.listing.title,
        description: listing.listing.description,
        max_guests: listing.listing.max_guests,
        status: listing.listing.status,
        extras: applyDraft(extras, draft),
      });
      savePausedOffers(owner, listing.listing_hash, paused);
      await onSaved(['Pricing and offers saved.', ...check.warnings].join(' '));
      onClose();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not save pricing and offers.');
    } finally {
      setSaving(false);
    }
  };

  const customDates = Object.entries(draft.custom_day_prices).sort(([a], [b]) => a.localeCompare(b));

  const offerValue = (kind: OfferKind): string | null => {
    if (kind === 'weekly') return draft.weekly_percent ? `${draft.weekly_percent}% off` : paused.weekly ? `${paused.weekly}% off (paused)` : null;
    if (kind === 'monthly') return draft.monthly_percent ? `${draft.monthly_percent}% off` : paused.monthly ? `${paused.monthly}% off (paused)` : null;
    const o = draft.special_offer ?? paused.special;
    if (!o) return null;
    const dates = o.valid_from || o.valid_to ? ` · ${o.valid_from ?? 'now'} → ${o.valid_to ?? 'no end'}` : ' · no end date';
    return `${o.label}: ${o.percent}% off${dates}`;
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="pricing-offers-title"
      data-testid="pricing-offers-manager"
      className="fixed inset-0 z-[60] flex items-end justify-center bg-[#2B2320]/45 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div className="flex max-h-[94dvh] w-full max-w-4xl flex-col overflow-hidden rounded-t-3xl border border-[#E8E2D9] bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-[#E8E2D9] px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <h2 id="pricing-offers-title" className="font-editorial text-xl font-semibold text-[#231D1A]">
              Pricing &amp; offers
            </h2>
            <p className="mt-0.5 truncate text-xs text-[#6B625C]">
              {listing.listing.title} · prices in {currency}, paid in {unit} test credits
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close pricing and offers"
            className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="grid flex-1 grid-cols-1 gap-6 overflow-y-auto px-5 py-5 sm:px-6 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="space-y-6">
            {/* Rates */}
            <section aria-labelledby="rates-heading" className="space-y-3">
              <h3 id="rates-heading" className="text-xs font-bold uppercase tracking-wide text-[#231D1A]">
                Rates
              </h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="block text-xs font-semibold text-[#231D1A]">
                  Nightly rate ({symbol})
                  <input
                    type="number"
                    min={1}
                    step="0.01"
                    value={draft.nightly_price}
                    onChange={(e) => setDraft({ ...draft, nightly_price: Number(e.target.value) })}
                    className="mt-1 w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm tabular-nums focus:border-[#B86B21] focus:outline-none"
                  />
                </label>
                <label className="block text-xs font-semibold text-[#231D1A]">
                  Weekend surcharge (%)
                  <input
                    type="number"
                    min={0}
                    max={400}
                    value={draft.weekend_percent}
                    onChange={(e) => setDraft({ ...draft, weekend_percent: Math.max(0, Number(e.target.value)) })}
                    className="mt-1 w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm tabular-nums focus:border-[#B86B21] focus:outline-none"
                  />
                  <span data-testid="weekend-rate-result" className="mt-1 block text-[11px] font-normal text-[#6B625C]">
                    {draft.weekend_percent > 0 && preview.ok
                      ? `Fri & Sat nights: ${money(preview.breakdown.weekend_rate)}`
                      : 'Same rate every night'}
                  </span>
                </label>
                <label className="block text-xs font-semibold text-[#231D1A]">
                  Cleaning fee ({symbol})
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={draft.cleaning_fee}
                    onChange={(e) => setDraft({ ...draft, cleaning_fee: Math.max(0, Number(e.target.value)) })}
                    className="mt-1 w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm tabular-nums focus:border-[#B86B21] focus:outline-none"
                  />
                  <span className="mt-1 block text-[11px] font-normal text-[#6B625C]">Once per stay, yours</span>
                </label>
              </div>
            </section>

            {/* Offers */}
            <section aria-labelledby="offers-heading" className="space-y-3">
              <div className="flex items-center gap-1.5">
                <Tag className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
                <h3 id="offers-heading" className="text-xs font-bold uppercase tracking-wide text-[#231D1A]">
                  Offers
                </h3>
              </div>
              <p className="text-[11px] text-[#6B625C]">
                Each stay gets the single largest discount that applies; discounts never reduce the cleaning fee.
              </p>
              <ul className="space-y-2.5">
                {(['weekly', 'monthly', 'special'] as OfferKind[]).map((kind) => {
                  const status = offerStatus(draft, paused, kind, todayIso);
                  const value = offerValue(kind);
                  const style = STATUS_STYLE[status];
                  return (
                    <li
                      key={kind}
                      data-testid={`offer-${kind}`}
                      data-offer-status={status}
                      className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-[#231D1A]">{OFFER_TITLES[kind].title}</span>
                            <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${style.className}`}>
                              {style.label}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[11px] text-[#6B625C]">
                            {OFFER_TITLES[kind].rule}
                            {value ? ` · ${value}` : ''}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {status === 'none' ? (
                            <button type="button" onClick={() => startEdit(kind)} className={btn} aria-label={`Add ${OFFER_TITLES[kind].title}`}>
                              <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add
                            </button>
                          ) : (
                            <>
                              <button type="button" onClick={() => startEdit(kind)} className={btn} aria-label={`Edit ${OFFER_TITLES[kind].title}`}>
                                <Pencil className="h-3.5 w-3.5" aria-hidden="true" /> Edit
                              </button>
                              {status === 'paused' ? (
                                <button type="button" onClick={() => act(resumeOffer, kind)} className={btn} aria-label={`Resume ${OFFER_TITLES[kind].title}`}>
                                  <Play className="h-3.5 w-3.5" aria-hidden="true" /> Resume
                                </button>
                              ) : (
                                <button type="button" onClick={() => act(pauseOffer, kind)} className={btn} aria-label={`Pause ${OFFER_TITLES[kind].title}`}>
                                  <Pause className="h-3.5 w-3.5" aria-hidden="true" /> Pause
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => act(removeOffer, kind)}
                                className={`${btn} text-[#C83E37]`}
                                aria-label={`Remove ${OFFER_TITLES[kind].title}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Remove
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {editing === kind && (
                        <div className="mt-3 space-y-2.5 border-t border-[#E8E2D9] pt-3">
                          {kind === 'special' ? (
                            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                              <label className="col-span-2 block text-[11px] font-semibold text-[#231D1A]">
                                Name shown to guests
                                <input
                                  type="text"
                                  value={offerDraft.label}
                                  onChange={(e) => setOfferDraft({ ...offerDraft, label: e.target.value })}
                                  placeholder="e.g. Spring escape"
                                  className={field}
                                />
                              </label>
                              <label className="block text-[11px] font-semibold text-[#231D1A]">
                                Discount (%)
                                <input
                                  type="number"
                                  min={1}
                                  max={90}
                                  value={offerDraft.percent}
                                  onChange={(e) => setOfferDraft({ ...offerDraft, percent: Number(e.target.value) })}
                                  aria-label="Special offer discount (%)"
                                  className={field}
                                />
                              </label>
                              <span className="hidden sm:block" />
                              <label className="block text-[11px] font-semibold text-[#231D1A]">
                                From
                                <input
                                  type="date"
                                  value={offerDraft.valid_from ?? ''}
                                  onChange={(e) => setOfferDraft({ ...offerDraft, valid_from: e.target.value || undefined })}
                                  aria-label="Special offer from"
                                  className={field}
                                />
                              </label>
                              <label className="block text-[11px] font-semibold text-[#231D1A]">
                                To (last night)
                                <input
                                  type="date"
                                  value={offerDraft.valid_to ?? ''}
                                  onChange={(e) => setOfferDraft({ ...offerDraft, valid_to: e.target.value || undefined })}
                                  aria-label="Special offer to"
                                  className={field}
                                />
                              </label>
                            </div>
                          ) : (
                            <label className="block max-w-[160px] text-[11px] font-semibold text-[#231D1A]">
                              Discount (%)
                              <input
                                type="number"
                                min={1}
                                max={90}
                                value={percentInput}
                                onChange={(e) => setPercentInput(e.target.value)}
                                aria-label={`${OFFER_TITLES[kind].title} (%)`}
                                className={field}
                              />
                            </label>
                          )}
                          <div className="flex gap-2">
                            <button type="button" onClick={applyEdit} className={`${btn} bg-[#2B2320] text-white hover:bg-[#1A1513]`}>
                              Apply
                            </button>
                            <button type="button" onClick={() => setEditing(null)} className={btn}>
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>

            {/* Custom date pricing */}
            <section aria-labelledby="custom-dates-heading" className="space-y-3">
              <div className="flex items-center gap-1.5">
                <CalendarDays className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
                <h3 id="custom-dates-heading" className="text-xs font-bold uppercase tracking-wide text-[#231D1A]">
                  Custom date pricing
                </h3>
              </div>
              <p className="text-[11px] text-[#6B625C]">
                A date’s own price replaces the nightly and weekend rate for that night. Offers still apply to it.
              </p>
              {customDates.length > 0 && (
                <ul data-testid="custom-date-list" className="divide-y divide-[#E8E2D9] rounded-xl border border-[#E8E2D9] bg-white">
                  {customDates.map(([iso, price]) => (
                    <li key={iso} className="flex items-center justify-between gap-2 px-3.5 py-2 text-xs tabular-nums">
                      <span className={iso < todayIso ? 'text-[#9A9387] line-through' : 'text-[#231D1A]'}>
                        {iso}
                        {iso < todayIso ? ' (past)' : ''}
                      </span>
                      <span className="flex items-center gap-3">
                        <span className="font-semibold text-[#231D1A]">{money(price)}</span>
                        <button
                          type="button"
                          aria-label={`Remove the custom price for ${iso}`}
                          onClick={() => {
                            const next = { ...draft.custom_day_prices };
                            delete next[iso];
                            setDraft({ ...draft, custom_day_prices: next });
                          }}
                          className="rounded-lg p-1 text-[#6B625C] hover:bg-[#FDF2F1] hover:text-[#C83E37] cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex flex-wrap items-end gap-2">
                <label className="block text-[11px] font-semibold text-[#231D1A]">
                  Date
                  <input type="date" value={newDate} min={todayIso} onChange={(e) => setNewDate(e.target.value)} aria-label="Custom price date" className={field} />
                </label>
                <label className="block w-28 text-[11px] font-semibold text-[#231D1A]">
                  Price ({symbol})
                  <input
                    type="number"
                    min={1}
                    step="0.01"
                    value={newDatePrice}
                    onChange={(e) => setNewDatePrice(e.target.value)}
                    aria-label="Custom date price"
                    className={field}
                  />
                </label>
                <button
                  type="button"
                  disabled={!newDate || !(Number(newDatePrice) > 0)}
                  onClick={() => {
                    setDraft({ ...draft, custom_day_prices: { ...draft.custom_day_prices, [newDate]: Number(newDatePrice) } });
                    setNewDatePrice('');
                  }}
                  className={`${btn} disabled:opacity-50`}
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Set price
                </button>
              </div>
            </section>
          </div>

          {/* Preview */}
          <aside aria-labelledby="preview-heading" className="space-y-3 lg:sticky lg:top-0 lg:self-start">
            <div className="rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-4">
              <h3 id="preview-heading" className="text-xs font-bold uppercase tracking-wide text-[#231D1A]">
                Preview a stay
              </h3>
              <div className="mt-2.5 grid grid-cols-[1fr_88px] gap-2">
                <label className="block text-[11px] font-semibold text-[#231D1A]">
                  Check-in
                  <input type="date" value={exampleCheckIn} onChange={(e) => e.target.value && setExampleCheckIn(e.target.value)} aria-label="Preview check-in" className={field} />
                </label>
                <label className="block text-[11px] font-semibold text-[#231D1A]">
                  Nights
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={exampleNights}
                    onChange={(e) => setExampleNights(Math.min(60, Math.max(1, Number(e.target.value) || 1)))}
                    aria-label="Preview nights"
                    className={field}
                  />
                </label>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {[
                  ['Weekend', 2],
                  ['Week', 7],
                  ['Month', 28],
                ].map(([label, n]) => (
                  <button key={label} type="button" onClick={() => setExampleNights(n as number)} className={`${btn} py-1`}>
                    {label}
                  </button>
                ))}
              </div>
              <PreviewLines preview={preview} before={dirty ? before : null} currency={currency} unit={unit} escrow={escrow} />
            </div>
            <div className="rounded-xl border border-[#E8E2D9] bg-white p-3 text-[11px] leading-relaxed text-[#6B625C]" data-testid="booking-terms-note">
              <strong className="font-semibold text-[#231D1A]">Existing bookings keep their price.</strong>{' '}
              {signedCount > 0
                ? `${signedCount} accepted ${signedCount === 1 ? 'booking keeps' : 'bookings keep'} the amounts in ${signedCount === 1 ? 'its' : 'their'} signed terms. `
                : 'Accepted bookings keep the amounts in their signed terms. '}
              {pendingCount > 0
                ? `${pendingCount} pending ${pendingCount === 1 ? 'request is' : 'requests are'} priced when you accept, at the prices saved then; a guest is shown any change before paying.`
                : 'Pending requests are priced when you accept them; a guest is shown any change before paying.'}
            </div>
          </aside>
        </div>

        <div className="space-y-2 border-t border-[#E8E2D9] px-5 py-3.5 sm:px-6">
          {(check.errors.length > 0 || check.warnings.length > 0) && (
            <div className="space-y-1 text-[11px]">
              {check.errors.map((m) => (
                <p key={m} role="alert" className="flex items-start gap-1.5 font-semibold text-[#C83E37]">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  {m}
                </p>
              ))}
              {check.warnings.map((m) => (
                <p key={m} className="text-[#9A5718]">
                  {m}
                </p>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-[#6B625C]" data-testid="pricing-dirty-state">
              {dirty ? 'Unsaved changes' : 'No changes'}
              {Object.keys(paused).length > 0 && ' · paused offers are kept on this device until you resume or remove them'}
            </span>
            <div className="flex gap-2">
              <button type="button" onClick={onClose} disabled={saving} className={`${btn} px-4 py-2`}>
                Cancel
              </button>
              <button
                type="button"
                data-testid="save-pricing-offers"
                disabled={!dirty || saving || check.errors.length > 0}
                onClick={handleSave}
                className="inline-flex items-center gap-2 rounded-xl bg-[#2B2320] px-5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#1A1513] disabled:opacity-45 cursor-pointer"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                Save changes
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

const btn =
  'inline-flex items-center gap-1 rounded-lg border border-[#E8E2D9] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer';
const field =
  'mt-1 w-full rounded-lg border border-[#E8E2D9] bg-white px-2.5 py-1.5 text-xs font-normal text-[#231D1A] tabular-nums focus:border-[#B86B21] focus:outline-none';

const DISCOUNT_NAMES = { Weekly: 'Weekly discount', Monthly: 'Monthly discount', Promotion: 'Special offer' } as const;

function PreviewLines({
  preview,
  before,
  currency,
  unit,
  escrow,
}: {
  preview: StayPreview;
  before: StayPreview | null;
  currency: PriceCurrency;
  unit: string;
  escrow: EscrowCharges | null;
}) {
  if (!preview.ok) {
    return (
      <p role="alert" className="mt-3 text-xs font-semibold text-[#C83E37]">
        These prices cannot be quoted: {preview.error}
      </p>
    );
  }
  const b = preview.breakdown;
  const amt = (v: string) => formatExactAmount(v, currency, { minFractionDigits: 2 });
  const nights = (n: number) => `${n} ${n === 1 ? 'night' : 'nights'}`;
  const row = (label: string, value: string, testid?: string, strong = false) => (
    <div key={label} data-testid={testid} className={`flex justify-between gap-3 ${strong ? 'border-t border-[#E8E2D9] pt-1.5 font-bold text-[#231D1A]' : ''}`}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
  return (
    <div data-testid="pricing-preview" className="mt-3 space-y-1 text-xs text-[#4A423D]">
      <p className="text-[11px] text-[#6B625C]">
        {preview.checkInIso} → {preview.checkOutIso}
      </p>
      {b.standard_nights > 0 && row(`${nights(b.standard_nights)} × ${amt(b.base_rate)}`, amt(b.standard_amount))}
      {b.weekend_nights > 0 && row(`${nights(b.weekend_nights)} (Fri/Sat) × ${amt(b.weekend_rate)}`, amt(b.weekend_amount))}
      {b.custom_nights > 0 && row(`${nights(b.custom_nights)} at date prices`, amt(b.custom_amount))}
      {b.discount && row(`${DISCOUNT_NAMES[b.discount.kind]} (${b.discount.percent}%)`, `−${amt(b.discount.amount)}`, 'preview-discount')}
      {b.cleaning_fee !== '0' && row('Cleaning fee', amt(b.cleaning_fee))}
      {row('Stay price', amt(b.host_accommodation), 'preview-stay-price', true)}
      {escrow ? (
        <>
          {row('Escrow service fee', amt(b.service_fee))}
          {row('Refundable deposit', amt(b.deposit))}
          {row(`Guest pays (in ${unit})`, formatExactAmount(b.total, unit, { minFractionDigits: 2 }), 'preview-guest-total', true)}
        </>
      ) : (
        <p className="pt-1 text-[11px] text-[#6B625C]">
          On the test network, escrow adds its service fee and a refundable deposit to what the guest pays, in {unit}.
        </p>
      )}
      <div
        data-testid="preview-host-entitlement"
        className="mt-2 rounded-lg border border-[#C5E5D4] bg-[#F3FAF6] px-2.5 py-2 font-semibold text-[#1F6E4A]"
      >
        You receive {formatExactAmount(b.host_accommodation, escrow ? unit : currency, { minFractionDigits: 2 })} when the stay settles
      </div>
      {before && before.ok && before.breakdown.host_accommodation !== b.host_accommodation && (
        <p data-testid="preview-before" className="text-[11px] text-[#6B625C]">
          Saved prices today: stay price {amt(before.breakdown.host_accommodation)}.
        </p>
      )}
    </div>
  );
}
