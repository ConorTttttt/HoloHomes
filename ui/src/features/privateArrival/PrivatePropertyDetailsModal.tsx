import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  MapPin,
  ShieldCheck,
  X,
} from 'lucide-react';
import { MockHolochainAdapter } from '../../adapters/MockHolochainAdapter';
import type { GeoPoint, HoloHomesAdapter, ListingView } from '../../adapters/HoloHomesAdapter';
import {
  EMPTY_PRIVATE_DETAILS,
  type HostAccessDetails,
  type HostPrivateDetails,
  type PrivateDetailsInput,
  type PublicAreaResolution,
  type ReleaseRule,
} from '../../adapters/privateLocation';
import { PropertyAreaMap } from '../../components/PropertyAreaMap';
import { isWithinPublicArea, publicAreaOfCell } from '../../lib/publicArea';
import {
  ACCESS_RELEASE_PRESETS,
  ADDRESS_RELEASE_PRESETS,
  DEFAULT_ACCESS_RELEASE_HOURS,
  EMPTY_STRUCTURED_ACCESS,
  MAX_ADDRESS_FIELD_CHARS,
  MAX_INSTRUCTION_CHARS,
  MAX_RELEASE_HOURS,
  describeReleaseRule,
  encodeStructuredAccess,
  formatFullPrivateAddress,
  parseStructuredAccess,
  sanitizePrivateError,
  validateAccessDetailsForm,
  validatePrivateDetailsForm,
  type StructuredAccessDetails,
} from './arrivalHelpers';
import { getPublicPrivacyLevel } from './publicPrivacy';

type PrivatePropertyDetailsModalProps = {
  adapter: HoloHomesAdapter;
  listingView: ListingView;
  onClose: () => void;
  onRelocate: (listingView: ListingView) => void;
  onSaved: (message: string) => Promise<void>;
  onError: (message: string) => void;
};

export function PrivatePropertyDetailsModal({
  adapter,
  listingView,
  onClose,
  onRelocate,
  onSaved,
  onError,
}: PrivatePropertyDetailsModalProps) {
  const isMock = adapter instanceof MockHolochainAdapter;
  const listing = listingView.listing;
  const listingHash = listingView.listing_hash;
  const defaultLat = listing.location.lat;
  const defaultLng = listing.location.lng;
  const area = useMemo(() => publicAreaOfCell(listing.h3_cell), [listing.h3_cell]);
  const privacyLevel = getPublicPrivacyLevel(
    (listing.public_area_resolution as PublicAreaResolution | undefined) ?? area?.resolution,
  );

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadedPrivate, setLoadedPrivate] = useState<HostPrivateDetails | null>(null);
  const [loadedAccess, setLoadedAccess] = useState<HostAccessDetails | null>(null);

  // Private address + ordinary arrival fields (stored in PropertyPrivateDetails)
  const [exactPin, setExactPin] = useState<GeoPoint>(listing.location);
  const [details, setDetails] = useState<PrivateDetailsInput>({ ...EMPTY_PRIVATE_DETAILS });
  const [releaseMode, setReleaseMode] = useState<'OnConfirmation' | 'HoursBeforeCheckIn'>('OnConfirmation');
  const [addressReleaseHours, setAddressReleaseHours] = useState<number>(72);

  // Sensitive access fields (stored separately in PropertyAccessDetails)
  const [accessFields, setAccessFields] = useState<StructuredAccessDetails>({
    ...EMPTY_STRUCTURED_ACCESS,
  });
  const [accessReleaseHours, setAccessReleaseHours] = useState<number>(DEFAULT_ACCESS_RELEASE_HOURS);
  const [doorCodeRevealed, setDoorCodeRevealed] = useState(false);
  const [keySafeRevealed, setKeySafeRevealed] = useState(false);
  const [previewCodeRevealed, setPreviewCodeRevealed] = useState(false);

  const [previewTab, setPreviewTab] = useState<'public' | 'guest'>('public');
  const [savingPrivate, setSavingPrivate] = useState(false);
  const [savingAccess, setSavingAccess] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  // Load private details from the host's conductor; clear immediately on unmount or identity change
  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    setLoadedPrivate(null);
    setLoadedAccess(null);
    setDoorCodeRevealed(false);
    setKeySafeRevealed(false);
    setPreviewCodeRevealed(false);

    Promise.all([
      adapter.getMyPrivatePropertyDetails?.(listingHash) ?? Promise.resolve(null),
      adapter.getMyAccessDetails?.(listingHash) ?? Promise.resolve(null),
    ])
      .then(([priv, acc]) => {
        if (!active) return;
        setLoadedPrivate(priv);
        setLoadedAccess(acc);
        if (priv) {
          setExactPin(priv.exact_location);
          setDetails({
            street_address: priv.street_address,
            property_number: priv.property_number,
            unit: priv.unit,
            postcode: priv.postcode,
            locality: priv.locality,
            country: priv.country,
            arrival_instructions: priv.arrival_instructions,
            parking_instructions: priv.parking_instructions,
            directions: priv.directions,
            address_release: priv.address_release,
          });
          if (priv.address_release === 'OnConfirmation') {
            setReleaseMode('OnConfirmation');
          } else {
            setReleaseMode('HoursBeforeCheckIn');
            setAddressReleaseHours(priv.address_release.HoursBeforeCheckIn);
          }
        } else {
          setExactPin({ lat: defaultLat, lng: defaultLng });
          setDetails({ ...EMPTY_PRIVATE_DETAILS });
          setReleaseMode('OnConfirmation');
        }

        if (acc) {
          const parsed = parseStructuredAccess(acc.access_instructions);
          setAccessFields({
            keyCollection: parsed.keyCollection,
            doorCode: parsed.doorCode,
            keySafeCode: parsed.keySafeCode,
            additionalInstructions: parsed.additionalInstructions,
          });
          setAccessReleaseHours(acc.release_hours_before_check_in);
        } else {
          setAccessFields({ ...EMPTY_STRUCTURED_ACCESS });
          setAccessReleaseHours(DEFAULT_ACCESS_RELEASE_HOURS);
        }
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(sanitizePrivateError(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      // Clear sensitive codes from component state on close/unmount
      setAccessFields({ ...EMPTY_STRUCTURED_ACCESS });
      setLoadedAccess(null);
      setLoadedPrivate(null);
    };
  }, [adapter, adapter.myAgent, listingHash, defaultLat, defaultLng]);

  const effectiveAddressRelease: ReleaseRule =
    releaseMode === 'OnConfirmation'
      ? 'OnConfirmation'
      : { HoursBeforeCheckIn: Math.max(0, Math.min(MAX_RELEASE_HOURS, Math.round(addressReleaseHours || 0))) };

  const pinInsidePublicArea = useMemo(
    () => (listing.h3_cell ? isWithinPublicArea(exactPin, listing.h3_cell) : true),
    [exactPin, listing.h3_cell],
  );

  const composedPrivateInput: PrivateDetailsInput = {
    ...details,
    address_release: effectiveAddressRelease,
  };

  const encodedAccessString = useMemo(() => encodeStructuredAccess(accessFields), [accessFields]);

  const handleSavePrivateDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSaveNotice(null);

    if (!adapter.setPrivatePropertyDetails) {
      setFormError('Private property details are not supported by the active adapter.');
      return;
    }
    if (!pinInsidePublicArea) {
      setFormError(
        'This pin sits outside the listing’s published public area. Keep corrections inside the shaded area, or move the listing by creating a replacement listing.',
      );
      return;
    }
    const validationError = validatePrivateDetailsForm(composedPrivateInput);
    if (validationError) {
      setFormError(validationError);
      return;
    }

    setSavingPrivate(true);
    try {
      const saved = await adapter.setPrivatePropertyDetails({
        listing_hash: listingHash,
        exact_location: exactPin,
        details: composedPrivateInput,
      });
      setLoadedPrivate(saved);
      const deliveries = (await adapter.deliverDueArrivalInfo?.()) ?? [];
      const awaitingAck = deliveries.filter(
        (d) =>
          d.listing_hash === listingHash && d.address.state === 'AwaitingGuestAcknowledgement',
      ).length;
      const msg =
        awaitingAck > 0
          ? `Private address saved. ${awaitingAck} confirmed ${awaitingAck === 1 ? 'booking' : 'bookings'} received the updated address and will be asked to acknowledge it.`
          : 'Private address and arrival details saved on your device.';
      setSaveNotice(msg);
      await onSaved(msg);
    } catch (err) {
      const safe = sanitizePrivateError(err);
      setFormError(safe);
      onError(safe);
    } finally {
      setSavingPrivate(false);
    }
  };

  const handleSaveAccessDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    setAccessError(null);
    setSaveNotice(null);

    if (!adapter.setAccessDetails) {
      setAccessError('Access details are not supported by the active adapter.');
      return;
    }
    const hours = Math.round(accessReleaseHours);
    const validationError = validateAccessDetailsForm({
      access_instructions: encodedAccessString,
      release_hours_before_check_in: hours,
    });
    if (validationError) {
      setAccessError(validationError);
      return;
    }

    setSavingAccess(true);
    try {
      const saved = await adapter.setAccessDetails({
        listing_hash: listingHash,
        details: {
          access_instructions: encodedAccessString,
          release_hours_before_check_in: hours,
        },
      });
      setLoadedAccess(saved);
      await adapter.deliverDueArrivalInfo?.();
      const msg = 'Check-in access codes and release schedule saved privately.';
      setSaveNotice(msg);
      await onSaved(msg);
    } catch (err) {
      const safe = sanitizePrivateError(err);
      setAccessError(safe);
      onError(safe);
    } finally {
      setSavingAccess(false);
    }
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="private-details-modal-title"
      data-testid="private-property-details-modal"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#2B2320]/45 backdrop-blur-[2px] sm:p-5"
    >
      <div className="flex max-h-[94dvh] w-full max-w-4xl flex-col overflow-hidden rounded-t-3xl sm:rounded-2xl border border-[#E8E2D9] bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#E8E2D9] px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-[#F3FAF6] px-2.5 py-0.5 text-[11px] font-semibold text-[#1F6E4A]">
                <Lock className="h-3 w-3" aria-hidden="true" />
                Private host storage
              </span>
              {isMock && (
                <span className="rounded-full bg-[#FEF3C7] px-2.5 py-0.5 text-[11px] font-semibold text-[#92400E]">
                  Mock preview data
                </span>
              )}
            </div>
            <h2
              id="private-details-modal-title"
              className="mt-1 truncate font-editorial text-xl font-semibold text-[#231D1A]"
            >
              Private address &amp; check-in — {listing.title}
            </h2>
            <p className="mt-0.5 text-xs text-[#6B625C]">
              Nothing entered here is published to your public listing. Confirmed guests receive sealed copies encrypted
              to their agent key when their schedule opens.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close private property details"
            className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5 sm:px-6">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-[#6B625C]">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Loading private property details from your conductor…</span>
            </div>
          ) : loadError ? (
            <div role="alert" className="rounded-xl border border-[#C83E37]/30 bg-[#FDF2F1] p-4 text-xs text-[#C83E37]">
              {loadError}
            </div>
          ) : (
            <>
              {/* Public vs Private summary banner */}
              <div className="grid grid-cols-1 gap-3 rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-4 sm:grid-cols-2">
                <div className="space-y-1">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[#231D1A]">
                    <Eye className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
                    Public listing (visible to anyone)
                  </div>
                  <p className="text-xs text-[#6B625C]">
                    Area label: <strong className="text-[#231D1A]">{listing.extras?.neighborhood || 'Not named'}</strong>
                    <br />
                    Privacy area: <strong className="text-[#231D1A]">{privacyLevel.label}</strong>
                  </p>
                </div>
                <div className="space-y-1">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[#1F6E4A]">
                    <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                    Private details (device-only until confirmed)
                  </div>
                  <p className="text-xs text-[#6B625C]">
                    Address release: <strong className="text-[#231D1A]">{describeReleaseRule(effectiveAddressRelease)}</strong>
                    <br />
                    Access codes release:{' '}
                    <strong className="text-[#231D1A]">{accessReleaseHours} hours before check-in</strong>
                  </p>
                </div>
              </div>

              {saveNotice && (
                <div
                  role="status"
                  data-testid="private-details-save-notice"
                  className="flex items-start gap-2 rounded-xl border border-[#C5E5D4] bg-[#F3FAF6] px-4 py-3 text-xs font-medium text-[#1F6E4A]"
                >
                  <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{saveNotice}</span>
                </div>
              )}

              {/* Section 1: Private address, exact pin, and ordinary arrival instructions */}
              <form onSubmit={handleSavePrivateDetails} className="space-y-5 rounded-2xl border border-[#E8E2D9] bg-white p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#F0EAE1] pb-3">
                  <div>
                    <h3 className="font-editorial text-base font-semibold text-[#231D1A]">
                      Private property location &amp; address
                    </h3>
                    <p className="mt-0.5 text-xs text-[#6B625C]">
                      Corrections to the street, number, unit, postcode, town, country, or pin moves over 30 m will ask
                      already-confirmed guests to acknowledge the update.
                    </p>
                  </div>
                  {loadedPrivate && (
                    <span className="rounded-lg bg-[#FAF9F6] px-2.5 py-1 text-[11px] font-medium text-[#6B625C]">
                      Saved on chain
                    </span>
                  )}
                </div>

                {/* Exact pin inside public cell */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#231D1A]">
                      Exact property pin (drag inside the shaded public area to adjust)
                    </span>
                    <button
                      type="button"
                      onClick={() => onRelocate(listingView)}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#B86B21] hover:underline cursor-pointer"
                    >
                      <MapPin className="h-3 w-3" aria-hidden="true" />
                      Move to a different area (replacement listing)
                    </button>
                  </div>
                  <div className="overflow-hidden rounded-xl border border-[#E8E2D9]">
                    <PropertyAreaMap
                      location={exactPin}
                      publicCell={listing.h3_cell}
                      mode="host-preview"
                      onExactLocationChange={(next) => {
                        setFormError(null);
                        setExactPin(next);
                      }}
                      className="h-52 w-full"
                      testId="private-details-exact-map"
                    />
                  </div>
                  {!pinInsidePublicArea && (
                    <div
                      role="alert"
                      data-testid="out-of-area-warning"
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#C83E37]/35 bg-[#FDF2F1] px-3.5 py-2.5 text-xs text-[#C83E37]"
                    >
                      <span className="flex items-center gap-2 font-medium">
                        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                        That pin lies outside the listing’s published public area. Reset the pin or create a replacement
                        listing for a different geographical area.
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setExactPin(loadedPrivate?.exact_location ?? listing.location)}
                          className="rounded-lg border border-[#C83E37]/30 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#C83E37] hover:bg-[#FDF2F1] cursor-pointer"
                        >
                          Reset pin
                        </button>
                        <button
                          type="button"
                          onClick={() => onRelocate(listingView)}
                          className="rounded-lg bg-[#2B2320] px-2.5 py-1 text-[11px] font-semibold text-white cursor-pointer"
                        >
                          Create replacement listing
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Address fields */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-6">
                  <label className="sm:col-span-4">
                    <span className="mb-1 block text-xs font-semibold text-[#231D1A]">Street address</span>
                    <input
                      type="text"
                      maxLength={MAX_ADDRESS_FIELD_CHARS}
                      value={details.street_address}
                      onChange={(e) => setDetails((d) => ({ ...d, street_address: e.target.value }))}
                      placeholder="e.g. Rua Exemplo da Colina"
                      className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                    />
                  </label>
                  <label className="sm:col-span-2">
                    <span className="mb-1 block text-xs font-semibold text-[#231D1A]">Property number</span>
                    <input
                      type="text"
                      maxLength={MAX_ADDRESS_FIELD_CHARS}
                      value={details.property_number}
                      onChange={(e) => setDetails((d) => ({ ...d, property_number: e.target.value }))}
                      placeholder="e.g. 14"
                      className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                    />
                  </label>
                  <label className="sm:col-span-2">
                    <span className="mb-1 block text-xs font-semibold text-[#231D1A]">Apartment or unit number</span>
                    <input
                      type="text"
                      maxLength={MAX_ADDRESS_FIELD_CHARS}
                      value={details.unit}
                      onChange={(e) => setDetails((d) => ({ ...d, unit: e.target.value }))}
                      placeholder="e.g. Flat 3B"
                      className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                    />
                  </label>
                  <label className="sm:col-span-2">
                    <span className="mb-1 block text-xs font-semibold text-[#231D1A]">Town</span>
                    <input
                      type="text"
                      maxLength={MAX_ADDRESS_FIELD_CHARS}
                      value={details.locality}
                      onChange={(e) => setDetails((d) => ({ ...d, locality: e.target.value }))}
                      placeholder="e.g. Lisbon"
                      className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                    />
                  </label>
                  <label className="sm:col-span-1">
                    <span className="mb-1 block text-xs font-semibold text-[#231D1A]">Postcode</span>
                    <input
                      type="text"
                      maxLength={MAX_ADDRESS_FIELD_CHARS}
                      value={details.postcode}
                      onChange={(e) => setDetails((d) => ({ ...d, postcode: e.target.value }))}
                      placeholder="e.g. 1100-000"
                      className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                    />
                  </label>
                  <label className="sm:col-span-1">
                    <span className="mb-1 block text-xs font-semibold text-[#231D1A]">Country</span>
                    <input
                      type="text"
                      maxLength={MAX_ADDRESS_FIELD_CHARS}
                      value={details.country}
                      onChange={(e) => setDetails((d) => ({ ...d, country: e.target.value }))}
                      placeholder="e.g. Portugal"
                      className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                    />
                  </label>
                </div>

                {/* Ordinary arrival information inside Check-in and arrival */}
                <div className="space-y-3 border-t border-[#F0EAE1] pt-4">
                  <div>
                    <h4 className="text-xs font-bold uppercase tracking-wide text-[#231D1A]">
                      Ordinary arrival instructions
                    </h4>
                    <p className="mt-0.5 text-[11px] text-[#6B625C]">
                      Shared with confirmed guests on your address release schedule. Keep door codes and key safe codes
                      in the separate access-codes section below.
                    </p>
                  </div>

                  <label className="block">
                    <span className="mb-1 block text-xs font-semibold text-[#231D1A]">Check-in instructions</span>
                    <textarea
                      rows={2}
                      maxLength={MAX_INSTRUCTION_CHARS}
                      value={details.arrival_instructions}
                      onChange={(e) => setDetails((d) => ({ ...d, arrival_instructions: e.target.value }))}
                      placeholder="Check-in window, greeting or self check-in overview, doorbell notes…"
                      className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                    />
                  </label>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="block">
                      <span className="mb-1 block text-xs font-semibold text-[#231D1A]">Parking instructions</span>
                      <textarea
                        rows={2}
                        maxLength={MAX_INSTRUCTION_CHARS}
                        value={details.parking_instructions}
                        onChange={(e) => setDetails((d) => ({ ...d, parking_instructions: e.target.value }))}
                        placeholder="Driveway bay, resident permit, nearby public garage…"
                        className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-xs font-semibold text-[#231D1A]">
                        Finding the property (directions)
                      </span>
                      <textarea
                        rows={2}
                        maxLength={MAX_INSTRUCTION_CHARS}
                        value={details.directions}
                        onChange={(e) => setDetails((d) => ({ ...d, directions: e.target.value }))}
                        placeholder="Landmarks, transit stop, courtyard entrance…"
                        className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                      />
                    </label>
                  </div>
                </div>

                {/* Address release schedule */}
                <div className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#231D1A]">
                    <Clock className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
                    When confirmed guests receive the address &amp; directions
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {ADDRESS_RELEASE_PRESETS.map((preset) => {
                      const active =
                        preset.rule === 'OnConfirmation'
                          ? releaseMode === 'OnConfirmation'
                          : releaseMode === 'HoursBeforeCheckIn' &&
                            addressReleaseHours === preset.rule.HoursBeforeCheckIn;
                      return (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => {
                            if (preset.rule === 'OnConfirmation') {
                              setReleaseMode('OnConfirmation');
                            } else {
                              setReleaseMode('HoursBeforeCheckIn');
                              setAddressReleaseHours(preset.rule.HoursBeforeCheckIn);
                            }
                          }}
                          className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold cursor-pointer ${
                            active
                              ? 'border-[#2B2320] bg-[#2B2320] text-white'
                              : 'border-[#E8E2D9] bg-white text-[#231D1A] hover:bg-[#F4EDE4]'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                  {releaseMode === 'HoursBeforeCheckIn' && (
                    <label className="mt-2.5 flex items-center gap-2 text-xs text-[#231D1A]">
                      <span>Custom hours before check-in (0–{MAX_RELEASE_HOURS}):</span>
                      <input
                        type="number"
                        min={0}
                        max={MAX_RELEASE_HOURS}
                        value={addressReleaseHours}
                        onChange={(e) => setAddressReleaseHours(Number(e.target.value))}
                        className="w-24 rounded-lg border border-[#E8E2D9] bg-white px-2.5 py-1 text-xs font-semibold tabular-nums"
                      />
                    </label>
                  )}
                </div>

                {formError && (
                  <p role="alert" className="text-xs font-semibold text-[#C83E37]">
                    {formError}
                  </p>
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingPrivate || !pinInsidePublicArea}
                    data-testid="save-private-details-btn"
                    className="inline-flex items-center gap-2 rounded-xl bg-[#2B2320] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#1A1513] disabled:opacity-50 cursor-pointer"
                  >
                    {savingPrivate && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                    <span>Save private address &amp; arrival</span>
                  </button>
                </div>
              </form>

              {/* Section 2: Dedicated Check-in and arrival (Sensitive Access Codes) */}
              <form
                onSubmit={handleSaveAccessDetails}
                data-testid="host-checkin-arrival-section"
                className="space-y-4 rounded-2xl border border-[#E8E2D9] bg-white p-4 sm:p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#F0EAE1] pb-3">
                  <div>
                    <h3 className="flex items-center gap-1.5 font-editorial text-base font-semibold text-[#231D1A]">
                      <KeyRound className="h-4 w-4 text-[#B86B21]" aria-hidden="true" />
                      Check-in and arrival
                    </h3>
                    <p className="mt-0.5 text-xs text-[#6B625C]">
                      Sensitive access information is stored separately from your address and released closer to
                      check-in (48 hours before check-in by default). Codes are concealed by default and never written to
                      browser storage or public records.
                    </p>
                  </div>
                  {loadedAccess && (
                    <span className="rounded-lg bg-[#F3FAF6] px-2.5 py-1 text-[11px] font-semibold text-[#1F6E4A]">
                      Access saved
                    </span>
                  )}
                </div>

                {!loadedPrivate && (
                  <p className="rounded-xl border border-[#F59E0B]/40 bg-[#FFFBEB] px-3.5 py-2.5 text-xs text-[#92400E]">
                    Save your private property address above before saving sensitive access codes.
                  </p>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block sm:col-span-2">
                    <span className="mb-1 block text-xs font-semibold text-[#231D1A]">Key collection</span>
                    <input
                      type="text"
                      value={accessFields.keyCollection}
                      onChange={(e) => setAccessFields((f) => ({ ...f, keyCollection: e.target.value }))}
                      placeholder="e.g. Brass key safe to the left of the garden gate"
                      className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                    />
                  </label>

                  <div>
                    <label htmlFor="host-door-code" className="mb-1 block text-xs font-semibold text-[#231D1A]">
                      Door codes
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        id="host-door-code"
                        type={doorCodeRevealed ? 'text' : 'password'}
                        autoComplete="off"
                        value={accessFields.doorCode}
                        onChange={(e) => setAccessFields((f) => ({ ...f, doorCode: e.target.value }))}
                        placeholder="Concealed until revealed"
                        className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 font-mono text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                      />
                      <button
                        type="button"
                        data-testid="toggle-host-door-code"
                        onClick={() => setDoorCodeRevealed((v) => !v)}
                        aria-label={doorCodeRevealed ? 'Hide door code' : 'Reveal door code'}
                        className="inline-flex h-10 shrink-0 items-center gap-1 rounded-xl border border-[#E8E2D9] bg-white px-3 text-xs font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                      >
                        {doorCodeRevealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        <span>{doorCodeRevealed ? 'Hide' : 'Reveal'}</span>
                      </button>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="host-keysafe-code" className="mb-1 block text-xs font-semibold text-[#231D1A]">
                      Key safe codes
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        id="host-keysafe-code"
                        type={keySafeRevealed ? 'text' : 'password'}
                        autoComplete="off"
                        value={accessFields.keySafeCode}
                        onChange={(e) => setAccessFields((f) => ({ ...f, keySafeCode: e.target.value }))}
                        placeholder="Concealed until revealed"
                        className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 font-mono text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                      />
                      <button
                        type="button"
                        data-testid="toggle-host-keysafe-code"
                        onClick={() => setKeySafeRevealed((v) => !v)}
                        aria-label={keySafeRevealed ? 'Hide key safe code' : 'Reveal key safe code'}
                        className="inline-flex h-10 shrink-0 items-center gap-1 rounded-xl border border-[#E8E2D9] bg-white px-3 text-xs font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                      >
                        {keySafeRevealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        <span>{keySafeRevealed ? 'Hide' : 'Reveal'}</span>
                      </button>
                    </div>
                  </div>

                  <label className="block sm:col-span-2">
                    <span className="mb-1 block text-xs font-semibold text-[#231D1A]">
                      Additional access instructions
                    </span>
                    <textarea
                      rows={2}
                      value={accessFields.additionalInstructions}
                      onChange={(e) =>
                        setAccessFields((f) => ({ ...f, additionalInstructions: e.target.value }))
                      }
                      placeholder="Smart-lock tips, intercom sequence, alarm notes…"
                      className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                    />
                  </label>
                </div>

                {/* Access release schedule */}
                <div className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3.5 space-y-2">
                  <div className="text-xs font-semibold text-[#231D1A]">
                    Access-code release timing (default: 48 hours before check-in)
                  </div>
                  <p className="text-[11px] text-[#6B625C]">
                    By default, HomesDemo holds door and key-safe codes until 48 hours before check-in so guests receive
                    codes right before travel while reducing exposure if a booking is cancelled early.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {ACCESS_RELEASE_PRESETS.map((preset) => (
                      <button
                        key={preset.hours}
                        type="button"
                        onClick={() => setAccessReleaseHours(preset.hours)}
                        className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold cursor-pointer ${
                          accessReleaseHours === preset.hours
                            ? 'border-[#2B2320] bg-[#2B2320] text-white'
                            : 'border-[#E8E2D9] bg-white text-[#231D1A] hover:bg-[#F4EDE4]'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                  <label className="flex items-center gap-2 text-xs text-[#231D1A] pt-1">
                    <span>Hours before check-in (0–{MAX_RELEASE_HOURS}):</span>
                    <input
                      type="number"
                      min={0}
                      max={MAX_RELEASE_HOURS}
                      value={accessReleaseHours}
                      onChange={(e) => setAccessReleaseHours(Number(e.target.value))}
                      className="w-24 rounded-lg border border-[#E8E2D9] bg-white px-2.5 py-1 text-xs font-semibold tabular-nums"
                    />
                  </label>
                </div>

                <p className="flex items-start gap-2 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3.5 py-2.5 text-[11px] leading-relaxed text-[#6B625C]">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#B86B21]" aria-hidden="true" />
                  <span>
                    Previously disclosed addresses or access codes cannot be withdrawn from a guest’s possession once
                    opened. Change reusable door or key-safe codes after each stay.
                  </span>
                </p>

                {accessError && (
                  <p role="alert" className="text-xs font-semibold text-[#C83E37]">
                    {accessError}
                  </p>
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingAccess || !loadedPrivate}
                    data-testid="save-access-details-btn"
                    className="inline-flex items-center gap-2 rounded-xl bg-[#2B2320] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#1A1513] disabled:opacity-50 cursor-pointer"
                  >
                    {savingAccess && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                    <span>Save access codes &amp; schedule</span>
                  </button>
                </div>
              </form>

              {/* Section 3: Public Preview vs Confirmed Guest Preview */}
              <section className="space-y-3 rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-editorial text-base font-semibold text-[#231D1A]">
                      Guest visibility previews
                    </h3>
                    <p className="text-xs text-[#6B625C]">
                      Compare what anyone sees on the public listing against what an eligible confirmed guest receives.
                    </p>
                  </div>
                  <div role="tablist" aria-label="Visibility previews" className="inline-flex rounded-xl border border-[#E8E2D9] bg-white p-1">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={previewTab === 'public'}
                      data-testid="preview-tab-public"
                      onClick={() => setPreviewTab('public')}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                        previewTab === 'public' ? 'bg-[#2B2320] text-white' : 'text-[#6B625C]'
                      }`}
                    >
                      Public preview
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={previewTab === 'guest'}
                      data-testid="preview-tab-guest"
                      onClick={() => setPreviewTab('guest')}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                        previewTab === 'guest' ? 'bg-[#2B2320] text-white' : 'text-[#6B625C]'
                      }`}
                    >
                      Confirmed guest preview
                    </button>
                  </div>
                </div>

                {previewTab === 'public' ? (
                  <div data-testid="host-public-preview" className="grid grid-cols-1 gap-4 rounded-xl border border-[#E8E2D9] bg-white p-4 sm:grid-cols-2">
                    <PropertyAreaMap
                      location={listing.location}
                      publicCell={listing.h3_cell}
                      mode="approximate"
                      className="h-44 w-full overflow-hidden rounded-xl border border-[#E8E2D9]"
                      testId="host-public-preview-map"
                    />
                    <div className="space-y-2 text-xs">
                      <span className="inline-flex rounded-full bg-[#F4EDE4] px-2.5 py-0.5 text-[11px] font-semibold text-[#6B625C]">
                        Visible to anyone before booking
                      </span>
                      <p className="font-semibold text-[#231D1A]">
                        {listing.extras?.neighborhood || 'Area not named'}
                      </p>
                      <p className="text-[#6B625C]">
                        Privacy area: <strong className="text-[#231D1A]">{privacyLevel.label}</strong>
                      </p>
                      <p className="leading-relaxed text-[#6B625C]">
                        No street name, property number, postcode, exact coordinates, parking instructions or access
                        codes appear anywhere on the public listing or Explore map.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div data-testid="host-guest-preview" className="grid grid-cols-1 gap-4 rounded-xl border border-[#E8E2D9] bg-white p-4 sm:grid-cols-2">
                    <PropertyAreaMap
                      location={exactPin}
                      mode="exact"
                      className="h-44 w-full overflow-hidden rounded-xl border border-[#E8E2D9]"
                      testId="host-guest-preview-map"
                    />
                    <div className="space-y-2.5 text-xs">
                      <span className="inline-flex rounded-full bg-[#F3FAF6] px-2.5 py-0.5 text-[11px] font-semibold text-[#1F6E4A]">
                        Delivered privately to confirmed guests
                      </span>
                      <div>
                        <div className="text-[11px] font-semibold text-[#6B625C]">Exact address ({describeReleaseRule(effectiveAddressRelease)})</div>
                        <p className="mt-0.5 whitespace-pre-line font-medium text-[#231D1A]">
                          {formatFullPrivateAddress(details) || 'No street address entered yet.'}
                        </p>
                      </div>
                      {details.parking_instructions && (
                        <div>
                          <div className="text-[11px] font-semibold text-[#6B625C]">Parking</div>
                          <p className="text-[#231D1A]">{details.parking_instructions}</p>
                        </div>
                      )}
                      {details.directions && (
                        <div>
                          <div className="text-[11px] font-semibold text-[#6B625C]">Directions</div>
                          <p className="text-[#231D1A]">{details.directions}</p>
                        </div>
                      )}
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-[#6B625C]">
                            Access ({accessReleaseHours}h before check-in)
                          </span>
                          {encodedAccessString && (
                            <button
                              type="button"
                              onClick={() => setPreviewCodeRevealed((v) => !v)}
                              className="text-[11px] font-semibold text-[#B86B21] hover:underline cursor-pointer"
                            >
                              {previewCodeRevealed ? 'Conceal codes' : 'Reveal codes'}
                            </button>
                          )}
                        </div>
                        <p className="mt-0.5 font-mono text-[11px] text-[#231D1A]">
                          {!encodedAccessString
                            ? 'No access codes entered yet.'
                            : previewCodeRevealed
                              ? encodedAccessString
                              : '•••••••••••••••• (concealed by default)'}
                        </p>
                      </div>
                    </div>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
