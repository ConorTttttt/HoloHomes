import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Car,
  Check,
  CheckCircle2,
  Clock,
  Compass,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  MapPin,
  MessageSquare,
  Navigation,
  RefreshCw,
  ShieldAlert,
  WifiOff,
  X,
} from 'lucide-react';
import { MockHolochainAdapter } from '../../adapters/MockHolochainAdapter';
import type {
  BookingView,
  HomesDemoAdapter,
  Listing,
  ListingPhoto,
} from '../../adapters/HomesDemoAdapter';
import type { AskHostResult, GuestArrivalInfo } from '../../adapters/privateLocation';
import { PropertyAreaMap } from '../../components/PropertyAreaMap';
import { PhotoImg } from '../../components/PhotoImg';
import { LifecycleBadge } from '../../components/LifecycleBadge';
import { lifecycleOf } from '../../lib/bookingLifecycle';
import { countNights, formatRangeShort, formatUnixUsDate } from '../../lib/dates';
import {
  buildExternalDirectionsUrl,
  describeGuestItemStatus,
  extractPrimaryAccessCode,
  formatFullPrivateAddress,
  parseStructuredAccess,
  sanitizePrivateError,
  type ExternalMapProvider,
  type StatusTone,
} from './arrivalHelpers';

const TONE_BADGE: Record<StatusTone, string> = {
  success: 'border-[#C5E5D4] bg-[#F3FAF6] text-[#1F6E4A]',
  warning: 'border-[#F59E0B]/40 bg-[#FFFBEB] text-[#92400E]',
  danger: 'border-[#C83E37]/30 bg-[#FDF2F1] text-[#C83E37]',
  info: 'border-[#C7D2FE] bg-[#EEF2FF] text-[#3730A3]',
  neutral: 'border-[#E8E2D9] bg-[#FAF9F6] text-[#6B625C]',
};

type GuestArrivalGuideModalProps = {
  adapter: HomesDemoAdapter;
  booking: BookingView;
  listing?: Listing;
  coverPhoto?: ListingPhoto;
  onClose: () => void;
  onContactHost: () => void;
  onChanged?: () => Promise<void>;
  onToast: (message: string, isError?: boolean) => void;
};

export function GuestArrivalGuideModal({
  adapter,
  booking,
  listing,
  coverPhoto,
  onClose,
  onContactHost,
  onChanged,
  onToast,
}: GuestArrivalGuideModalProps) {
  const isMock = adapter instanceof MockHolochainAdapter;
  const lc = lifecycleOf(booking);
  const nights = countNights(booking.request.check_in, booking.request.check_out);

  const [arrivalInfo, setArrivalInfo] = useState<GuestArrivalInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [askOutcomeNote, setAskOutcomeNote] = useState<string | null>(null);
  const [hostOffline, setHostOffline] = useState(false);
  const [acknowledging, setAcknowledging] = useState(false);
  const [codeRevealed, setCodeRevealed] = useState(false);
  const [directionsConsentOpen, setDirectionsConsentOpen] = useState(false);
  const [copiedAddress, setCopiedAddress] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  const loadArrival = useCallback(
    async (withAsk = false) => {
      if (!adapter.getArrivalInfo) {
        setError('Arrival details are not supported by this adapter.');
        setLoading(false);
        return;
      }
      if (withAsk) setRefreshing(true);
      else setLoading(true);
      setError(null);

      try {
        if (withAsk && adapter.askHostForArrivalInfo) {
          const ask: AskHostResult = await adapter.askHostForArrivalInfo(booking.request_hash);
          if (ask.result === 'HostUnreachable') {
            setHostOffline(true);
            setAskOutcomeNote(
              ask.reason ||
                'Your host is currently offline. Previously delivered information stays readable below, and any scheduled updates will arrive when they reconnect.',
            );
          } else {
            setHostOffline(false);
            setAskOutcomeNote(
              ask.outcome.delivered_now.length > 0
                ? 'Fresh arrival information was delivered from your host.'
                : null,
            );
          }
        }
        const info = await adapter.getArrivalInfo(booking.request_hash);
        setArrivalInfo(info);
      } catch (err) {
        setArrivalInfo(null);
        setError(sanitizePrivateError(err));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [adapter, booking.request_hash],
  );

  // Clear all private arrival state immediately on unmount, identity change, or booking change
  useEffect(() => {
    setArrivalInfo(null);
    setCodeRevealed(false);
    setDirectionsConsentOpen(false);
    setHostOffline(false);
    setAskOutcomeNote(null);
    void loadArrival(false);

    return () => {
      setArrivalInfo(null);
      setCodeRevealed(false);
      setDirectionsConsentOpen(false);
    };
  }, [loadArrival, adapter.myAgent, booking.request_hash]);

  const handleAcknowledgeCorrection = async () => {
    if (!adapter.acknowledgeArrivalInfo || arrivalInfo?.address.state !== 'Delivered') return;
    setAcknowledging(true);
    try {
      await adapter.acknowledgeArrivalInfo(arrivalInfo.address.delivery_hash);
      await loadArrival(false);
      await onChanged?.();
      onToast('Updated arrival address acknowledged.');
    } catch (err) {
      onToast(sanitizePrivateError(err), true);
    } finally {
      setAcknowledging(false);
    }
  };

  const handleCopy = async (text: string, kind: 'address' | 'code') => {
    if (!text.trim()) return;
    try {
      await navigator.clipboard.writeText(text);
      if (kind === 'address') {
        setCopiedAddress(true);
        setTimeout(() => setCopiedAddress(false), 2000);
      } else {
        setCopiedCode(true);
        setTimeout(() => setCopiedCode(false), 2000);
      }
      onToast(kind === 'address' ? 'Address copied to clipboard.' : 'Access code copied to clipboard.');
    } catch {
      onToast('Could not access clipboard in this browser.', true);
    }
  };

  const openExternalMap = (provider: ExternalMapProvider, lat: number, lng: number) => {
    const url = buildExternalDirectionsUrl(provider, { lat, lng });
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="arrival-guide-title"
      data-testid="guest-arrival-guide"
      data-agent={adapter.myAgent}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#2B2320]/45 backdrop-blur-[2px] sm:p-5"
    >
      <div className="flex max-h-[94dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-3xl sm:rounded-2xl border border-[#E8E2D9] bg-white shadow-2xl">
        {/* Travel Hero Header */}
        <div className="relative flex flex-col gap-3 border-b border-[#E8E2D9] bg-[#FAF9F6] p-4 sm:flex-row sm:items-center sm:p-5">
          <div className="h-24 w-full shrink-0 overflow-hidden rounded-xl border border-[#E8E2D9] bg-[#EFECE5] sm:h-24 sm:w-36">
            <PhotoImg
              storageUrl={coverPhoto?.storage_url ?? ''}
              alt={listing?.title ?? 'Booked property'}
              className="h-full w-full object-cover"
            />
          </div>

          <div className="min-w-0 flex-1 pr-8">
            <div className="flex flex-wrap items-center gap-2">
              <LifecycleBadge lifecycle={lc} viewer="guest" />
              {isMock && (
                <span
                  data-testid="mock-arrival-badge"
                  className="rounded-full bg-[#FEF3C7] px-2.5 py-0.5 text-[10px] font-semibold text-[#92400E]"
                >
                  Mock preview data
                </span>
              )}
            </div>
            <h2
              id="arrival-guide-title"
              className="mt-1 truncate font-editorial text-xl font-semibold text-[#231D1A]"
            >
              Arrival Guide — {listing?.title ?? 'Your Stay'}
            </h2>
            <p className="mt-0.5 text-xs text-[#6B625C] tabular-nums">
              {formatUnixUsDate(booking.request.check_in)} → {formatUnixUsDate(booking.request.check_out)} (
              {formatRangeShort(booking.request.check_in, booking.request.check_out)} · {nights}{' '}
              {nights === 1 ? 'night' : 'nights'} · {booking.request.guests}{' '}
              {booking.request.guests === 1 ? 'guest' : 'guests'})
            </p>
            <p className="mt-0.5 text-[11px] text-[#6B625C]">
              Check-in / check-out times: see the host’s arrival instructions below when provided.
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close arrival guide"
            className="absolute right-3 top-3 rounded-lg p-1.5 text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-4 sm:p-6">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-[#6B625C]">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Decrypting your arrival information…</span>
            </div>
          ) : error ? (
            <div
              role="alert"
              data-testid="arrival-guide-error"
              className="space-y-3 rounded-2xl border border-[#C83E37]/30 bg-[#FDF2F1] p-4 text-xs text-[#C83E37]"
            >
              <div className="flex items-start gap-2 font-semibold">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{error}</span>
              </div>
              <p className="text-[#4A423D]">
                Only the guest identity that created this booking can decrypt private arrival information.
              </p>
            </div>
          ) : arrivalInfo ? (
            <>
              {/* Host offline / ask outcome notice */}
              {(hostOffline || askOutcomeNote) && (
                <div
                  role="status"
                  data-testid="arrival-host-status-note"
                  className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs ${
                    hostOffline
                      ? 'border-[#F59E0B]/40 bg-[#FFFBEB] text-[#92400E]'
                      : 'border-[#C5E5D4] bg-[#F3FAF6] text-[#1F6E4A]'
                  }`}
                >
                  {hostOffline ? (
                    <WifiOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  ) : (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  )}
                  <span>{askOutcomeNote}</span>
                </div>
              )}

              {/* Material Address Correction Banner */}
              {arrivalInfo.address.state === 'Delivered' && arrivalInfo.address.needs_acknowledgement && (
                <div
                  role="alert"
                  data-testid="arrival-correction-banner"
                  className="space-y-2.5 rounded-2xl border border-[#F59E0B]/50 bg-[#FFFBEB] p-4 text-xs text-[#92400E]"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#D97706]" aria-hidden="true" />
                    <div className="space-y-1">
                      <p className="text-sm font-bold text-[#231D1A]">
                        Your host updated the arrival address (version {arrivalInfo.address.version})
                      </p>
                      <p className="leading-relaxed text-[#4A3A2C]">
                        This correction stays within the booked public area. (Moving a listing to a different
                        geographical area is not permitted on an existing booking and would require cancelling and
                        rebooking.)
                      </p>
                    </div>
                  </div>
                  {arrivalInfo.address.changes.length > 0 && (
                    <ul
                      data-testid="arrival-correction-changes"
                      className="list-disc space-y-0.5 pl-6 text-[#231D1A]"
                    >
                      {arrivalInfo.address.changes.map((c, idx) => (
                        <li key={idx}>{c}</li>
                      ))}
                    </ul>
                  )}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={acknowledging}
                      data-testid="acknowledge-correction-btn"
                      onClick={() => void handleAcknowledgeCorrection()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#2B2320] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] disabled:opacity-50 cursor-pointer"
                    >
                      {acknowledging ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>Acknowledge updated address</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Address & Map Section */}
              {(() => {
                const addr = arrivalInfo.address;
                const addrStatus = describeGuestItemStatus(addr, arrivalInfo.eligibility);

                return (
                  <section
                    data-testid="arrival-address-section"
                    className="space-y-4 rounded-2xl border border-[#E8E2D9] bg-white p-4 sm:p-5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F0EAE1] pb-3">
                      <h3 className="flex items-center gap-1.5 font-editorial text-base font-semibold text-[#231D1A]">
                        <MapPin className="h-4 w-4 text-[#B86B21]" aria-hidden="true" />
                        Property address &amp; directions
                      </h3>
                      <span
                        data-testid="guest-address-status-badge"
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${TONE_BADGE[addrStatus.tone]}`}
                      >
                        {addrStatus.label}
                      </span>
                    </div>

                    {addr.state === 'Delivered' ? (
                      <>
                        {!addr.needs_acknowledgement && addr.version > 1 && (
                          <div
                            data-testid="arrival-correction-acknowledged"
                            className="flex items-center gap-2 rounded-xl border border-[#C5E5D4] bg-[#F3FAF6] px-3.5 py-2 text-xs font-medium text-[#1F6E4A]"
                          >
                            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                            <span>Updated arrival address (v{addr.version}) acknowledged.</span>
                          </div>
                        )}

                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                          <div className="space-y-3">
                            <div>
                              <div className="text-[11px] font-semibold uppercase tracking-wide text-[#6B625C]">
                                Exact address
                              </div>
                              <p
                                data-testid="arrival-exact-address"
                                className="mt-1 whitespace-pre-line text-sm font-semibold leading-relaxed text-[#231D1A]"
                              >
                                {formatFullPrivateAddress(addr.info) || 'Address details not filled by host yet.'}
                              </p>
                            </div>

                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                data-testid="copy-address-btn"
                                onClick={() => void handleCopy(formatFullPrivateAddress(addr.info), 'address')}
                                className="inline-flex items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-xs font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                              >
                                {copiedAddress ? (
                                  <Check className="h-3.5 w-3.5 text-[#1F6E4A]" aria-hidden="true" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                                <span>{copiedAddress ? 'Copied' : 'Copy address'}</span>
                              </button>

                              <button
                                type="button"
                                data-testid="open-directions-btn"
                                onClick={() => setDirectionsConsentOpen((v) => !v)}
                                className="inline-flex items-center gap-1.5 rounded-xl bg-[#2B2320] px-3 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] cursor-pointer"
                              >
                                <Navigation className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Open directions</span>
                              </button>
                            </div>

                            {directionsConsentOpen && (
                              <div
                                data-testid="external-directions-disclosure"
                                className="space-y-2 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3 text-xs"
                              >
                                <p className="font-semibold text-[#231D1A]">
                                  Third-party mapping provider disclosure
                                </p>
                                <p className="leading-relaxed text-[#6B625C]">
                                  Opening an external map link sends the property’s coordinates to that mapping
                                  provider. Choose a provider below only when you are ready:
                                </p>
                                <div className="flex flex-wrap gap-2">
                                  {(
                                    [
                                      ['osm', 'OpenStreetMap'],
                                      ['google', 'Google Maps'],
                                      ['apple', 'Apple Maps'],
                                    ] as const
                                  ).map(([provider, label]) => (
                                    <button
                                      key={provider}
                                      type="button"
                                      data-testid={`directions-provider-${provider}`}
                                      onClick={() =>
                                        openExternalMap(
                                          provider,
                                          addr.info.exact_location.lat,
                                          addr.info.exact_location.lng,
                                        )
                                      }
                                      className="inline-flex items-center gap-1 rounded-lg border border-[#E8E2D9] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                                    >
                                      <span>{label}</span>
                                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>

                          <div className="overflow-hidden rounded-xl border border-[#E8E2D9]">
                            <PropertyAreaMap
                              location={addr.info.exact_location}
                              mode="exact"
                              interactive
                              className="h-52 w-full"
                              testId="guest-arrival-exact-map"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-3 border-t border-[#F0EAE1] pt-3 sm:grid-cols-3">
                          <div className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3">
                            <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#231D1A]">
                              <Compass className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
                              Directions
                            </div>
                            <p className="mt-1 text-xs leading-relaxed text-[#4A423D]">
                              {addr.info.directions || 'No extra directions provided.'}
                            </p>
                          </div>
                          <div className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3">
                            <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#231D1A]">
                              <Car className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
                              Parking
                            </div>
                            <p className="mt-1 text-xs leading-relaxed text-[#4A423D]">
                              {addr.info.parking_instructions || 'No parking notes provided.'}
                            </p>
                          </div>
                          <div className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3">
                            <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#231D1A]">
                              <Clock className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
                              Arrival instructions
                            </div>
                            <p className="mt-1 text-xs leading-relaxed text-[#4A423D]">
                              {addr.info.arrival_instructions || 'No arrival instructions provided.'}
                            </p>
                          </div>
                        </div>
                      </>
                    ) : (
                      <div
                        data-testid="guest-address-unavailable"
                        className="space-y-2.5 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-4 text-xs"
                      >
                        <p className="font-medium text-[#231D1A]">{addrStatus.reason}</p>
                        {arrivalInfo.eligibility.eligibility === 'AwaitingPayment' && (
                          <p className="text-[#6B625C]">
                            To see the exact address, complete your escrow payment in Trips. Your host’s device then
                            sends it to you privately.
                          </p>
                        )}
                        {arrivalInfo.eligibility.eligibility === 'PendingRequest' && (
                          <p className="text-[#6B625C]">
                            Wait for your host to accept this stay request. Only the approximate public area is visible
                            before confirmation.
                          </p>
                        )}
                        {arrivalInfo.eligibility.eligibility === 'Synchronising' && (
                          <p className="text-[#6B625C]">
                            Payment or acceptance records are still syncing across the network. Refresh arrival
                            information in a moment.
                          </p>
                        )}
                        {addr.state === 'NoLongerAvailable' && (
                          <p className="text-[#6B625C]">
                            {addr.was_delivered
                              ? 'Previous deliveries for this closed booking were withdrawn on the network.'
                              : 'This booking is closed, so private address information is not available.'}
                          </p>
                        )}
                        {addrStatus.canAskHost && (
                          <button
                            type="button"
                            disabled={refreshing}
                            data-testid="ask-host-arrival-btn"
                            onClick={() => void loadArrival(true)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[#2B2320] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] disabled:opacity-50 cursor-pointer"
                          >
                            {refreshing ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span>Ask host / check now</span>
                          </button>
                        )}
                      </div>
                    )}
                  </section>
                );
              })()}

              {/* Access Codes & Key Collection Section */}
              {(() => {
                const access = arrivalInfo.access;
                const accessStatus = describeGuestItemStatus(access, arrivalInfo.eligibility);

                return (
                  <section
                    data-testid="arrival-access-section"
                    className="space-y-3 rounded-2xl border border-[#E8E2D9] bg-white p-4 sm:p-5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F0EAE1] pb-3">
                      <h3 className="flex items-center gap-1.5 font-editorial text-base font-semibold text-[#231D1A]">
                        <KeyRound className="h-4 w-4 text-[#B86B21]" aria-hidden="true" />
                        Key collection &amp; access codes
                      </h3>
                      <span
                        data-testid="guest-access-status-badge"
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${TONE_BADGE[accessStatus.tone]}`}
                      >
                        {accessStatus.label}
                      </span>
                    </div>

                    {access.state === 'Delivered' ? (() => {
                      const parsed = parseStructuredAccess(access.info.access_instructions);
                      const copyPayload = extractPrimaryAccessCode(access.info.access_instructions);
                      return (
                        <div className="space-y-3 text-xs">
                          {parsed.keyCollection && (
                            <div className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3">
                              <div className="text-[11px] font-semibold text-[#6B625C]">Key collection</div>
                              <p className="mt-1 text-sm font-medium text-[#231D1A]">{parsed.keyCollection}</p>
                            </div>
                          )}

                          <div className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3.5 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#231D1A]">
                                <Lock className="h-3.5 w-3.5 text-[#1F6E4A]" aria-hidden="true" />
                                <span>Access codes (concealed until revealed)</span>
                              </div>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  data-testid="reveal-access-code-btn"
                                  onClick={() => setCodeRevealed((v) => !v)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-[#E8E2D9] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                                >
                                  {codeRevealed ? (
                                    <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                                  ) : (
                                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                                  )}
                                  <span>{codeRevealed ? 'Hide access code' : 'Reveal access code'}</span>
                                </button>
                                <button
                                  type="button"
                                  data-testid="copy-access-code-btn"
                                  onClick={() => void handleCopy(copyPayload, 'code')}
                                  className="inline-flex items-center gap-1 rounded-lg border border-[#E8E2D9] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                                >
                                  {copiedCode ? (
                                    <Check className="h-3.5 w-3.5 text-[#1F6E4A]" aria-hidden="true" />
                                  ) : (
                                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                  )}
                                  <span>{copiedCode ? 'Copied' : 'Copy access code'}</span>
                                </button>
                              </div>
                            </div>

                            {codeRevealed ? (
                              <div data-testid="revealed-access-code" className="space-y-2 rounded-lg border border-[#E8E2D9] bg-white p-3">
                                {parsed.doorCode && (
                                  <div>
                                    <span className="text-[11px] font-semibold text-[#6B625C]">Door code: </span>
                                    <span className="font-mono text-sm font-bold text-[#231D1A]">{parsed.doorCode}</span>
                                  </div>
                                )}
                                {parsed.keySafeCode && (
                                  <div>
                                    <span className="text-[11px] font-semibold text-[#6B625C]">Key safe code: </span>
                                    <span className="font-mono text-sm font-bold text-[#231D1A]">{parsed.keySafeCode}</span>
                                  </div>
                                )}
                                {parsed.additionalInstructions && (
                                  <div>
                                    <span className="text-[11px] font-semibold text-[#6B625C]">Instructions: </span>
                                    <span className="whitespace-pre-line text-xs text-[#231D1A]">
                                      {parsed.additionalInstructions}
                                    </span>
                                  </div>
                                )}
                              </div>
                            ) : (
                              <p
                                data-testid="concealed-access-code"
                                className="rounded-lg border border-dashed border-[#D4CBC0] bg-white px-3 py-2 font-mono text-xs text-[#6B625C]"
                              >
                                •••••••••••• (select “Reveal access code” when you are ready to view)
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })() : (
                      <div
                        data-testid="guest-access-unavailable"
                        className="space-y-2 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-4 text-xs text-[#4A423D]"
                      >
                        <p className="font-medium text-[#231D1A]">{accessStatus.reason}</p>
                        <p className="text-[#6B625C]">
                          By default, access codes are released 48 hours before check-in (or on the host’s chosen
                          schedule) to protect the home before travel.
                        </p>
                      </div>
                    )}
                  </section>
                );
              })()}
            </>
          ) : null}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-[#E8E2D9] bg-[#FAF9F6] px-4 py-3.5 sm:px-6">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={refreshing}
              data-testid="refresh-arrival-btn"
              onClick={() => void loadArrival(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-white px-3.5 py-2 text-xs font-semibold text-[#231D1A] hover:bg-[#F4EDE4] disabled:opacity-50 cursor-pointer"
            >
              {refreshing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Refresh arrival information</span>
            </button>

            <button
              type="button"
              data-testid="arrival-contact-host-btn"
              onClick={onContactHost}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-white px-3.5 py-2 text-xs font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
            >
              <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Contact host</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-[#2B2320] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
