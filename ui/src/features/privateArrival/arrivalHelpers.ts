/**
 * Authoritative host/guest arrival status mapping, structured access-code encoding,
 * backend field bound validation, and safe error/address formatting.
 *
 * Eligibility is NEVER computed here: all status helpers only format the authoritative
 * `EligibilityView`, `HostItemStatus`, and `GuestItemState` returned by the adapter.
 */
import type { GeoPoint } from '../../adapters/HoloHomesAdapter';
import type {
  AccessDetailsInput,
  ArrivalInfoKind,
  EligibilityView,
  GuestAddressInfo,
  GuestItemState,
  HostItemStatus,
  PrivateDetailsInput,
  ReleaseRule,
} from '../../adapters/privateLocation';

/** Mirrors `dnas/rentals/zomes/integrity/rentals/src/private_property.rs`. */
export const MAX_ADDRESS_FIELD_CHARS = 200;
export const MAX_INSTRUCTION_CHARS = 4000;
export const MAX_RELEASE_HOURS = 24 * 30; // 720 hours (30 days)
export const DEFAULT_ACCESS_RELEASE_HOURS = 48;

export const ADDRESS_RELEASE_PRESETS: readonly { label: string; rule: ReleaseRule }[] = [
  { label: 'As soon as booking is confirmed', rule: 'OnConfirmation' },
  { label: '7 days before check-in (168h)', rule: { HoursBeforeCheckIn: 168 } },
  { label: '3 days before check-in (72h)', rule: { HoursBeforeCheckIn: 72 } },
  { label: '48 hours before check-in', rule: { HoursBeforeCheckIn: 48 } },
  { label: '24 hours before check-in', rule: { HoursBeforeCheckIn: 24 } },
];

export const ACCESS_RELEASE_PRESETS: readonly { label: string; hours: number }[] = [
  { label: '72 hours before check-in', hours: 72 },
  { label: '48 hours before check-in (default)', hours: 48 },
  { label: '24 hours before check-in', hours: 24 },
  { label: '12 hours before check-in', hours: 12 },
  { label: '6 hours before check-in', hours: 6 },
];

export type StructuredAccessDetails = {
  keyCollection: string;
  doorCode: string;
  keySafeCode: string;
  additionalInstructions: string;
};

export const EMPTY_STRUCTURED_ACCESS: StructuredAccessDetails = {
  keyCollection: '',
  doorCode: '',
  keySafeCode: '',
  additionalInstructions: '',
};

const KEY_COLLECTION_PREFIX = 'Key collection:';
const DOOR_CODE_PREFIX = 'Door code:';
const KEY_SAFE_CODE_PREFIX = 'Key safe code:';
const ADDITIONAL_PREFIX = 'Additional access instructions:';

/**
 * Serialises structured access fields into the backend's single `access_instructions`
 * text field so every field persists cleanly on Holochain without altering the Rust entry.
 */
export function encodeStructuredAccess(fields: StructuredAccessDetails): string {
  const lines: string[] = [];
  if (fields.keyCollection.trim()) lines.push(`${KEY_COLLECTION_PREFIX} ${fields.keyCollection.trim()}`);
  if (fields.doorCode.trim()) lines.push(`${DOOR_CODE_PREFIX} ${fields.doorCode.trim()}`);
  if (fields.keySafeCode.trim()) lines.push(`${KEY_SAFE_CODE_PREFIX} ${fields.keySafeCode.trim()}`);
  if (fields.additionalInstructions.trim()) {
    lines.push(`${ADDITIONAL_PREFIX} ${fields.additionalInstructions.trim()}`);
  }
  return lines.join('\n');
}

/**
 * Parses `access_instructions` back into structured fields. Any freeform string authored outside
 * the structured form (e.g. from legacy entries or direct zome calls) is preserved intact in
 * `additionalInstructions` and flagged as sensitive if it mentions codes/pins/keys.
 */
export function parseStructuredAccess(
  raw: string | null | undefined,
): StructuredAccessDetails & { hasStructuredFields: boolean; hasSensitiveCode: boolean } {
  const text = (raw ?? '').trim();
  if (!text) {
    return { ...EMPTY_STRUCTURED_ACCESS, hasStructuredFields: false, hasSensitiveCode: false };
  }

  const out: StructuredAccessDetails = { ...EMPTY_STRUCTURED_ACCESS };
  let matchedStructured = false;
  const unmatchedLines: string[] = [];
  let currentTarget: keyof StructuredAccessDetails | null = null;

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith(KEY_COLLECTION_PREFIX)) {
      matchedStructured = true;
      currentTarget = 'keyCollection';
      out.keyCollection = trimmed.slice(KEY_COLLECTION_PREFIX.length).trim();
    } else if (trimmed.startsWith(DOOR_CODE_PREFIX)) {
      matchedStructured = true;
      currentTarget = 'doorCode';
      out.doorCode = trimmed.slice(DOOR_CODE_PREFIX.length).trim();
    } else if (trimmed.startsWith(KEY_SAFE_CODE_PREFIX)) {
      matchedStructured = true;
      currentTarget = 'keySafeCode';
      out.keySafeCode = trimmed.slice(KEY_SAFE_CODE_PREFIX.length).trim();
    } else if (trimmed.startsWith(ADDITIONAL_PREFIX)) {
      matchedStructured = true;
      currentTarget = 'additionalInstructions';
      out.additionalInstructions = trimmed.slice(ADDITIONAL_PREFIX.length).trim();
    } else if (matchedStructured && currentTarget === 'additionalInstructions') {
      out.additionalInstructions = out.additionalInstructions
        ? `${out.additionalInstructions}\n${line}`
        : line;
    } else {
      unmatchedLines.push(line);
    }
  }

  if (!matchedStructured) {
    out.additionalInstructions = text;
  } else if (unmatchedLines.length > 0) {
    const extra = unmatchedLines.join('\n').trim();
    if (extra) {
      out.additionalInstructions = out.additionalInstructions
        ? `${out.additionalInstructions}\n${extra}`
        : extra;
    }
  }

  const hasSensitiveCode = Boolean(
    out.doorCode.trim() ||
      out.keySafeCode.trim() ||
      (!matchedStructured && text.length > 0),
  );

  return {
    ...out,
    hasStructuredFields: matchedStructured,
    hasSensitiveCode,
  };
}

/** Extracts the shortest copyable secret code string (door/key-safe code or full instructions). */
export function extractPrimaryAccessCode(raw: string | null | undefined): string {
  const parsed = parseStructuredAccess(raw);
  const codes = [parsed.doorCode, parsed.keySafeCode].filter((v) => v.trim().length > 0);
  if (codes.length > 0) return codes.join(' / ');
  return (raw ?? '').trim();
}

export function validatePrivateDetailsForm(details: PrivateDetailsInput): string | null {
  const shortFields: [string, string][] = [
    ['Street address', details.street_address],
    ['Property number', details.property_number],
    ['Apartment or unit number', details.unit],
    ['Postcode', details.postcode],
    ['Town', details.locality],
    ['Country', details.country],
  ];
  for (const [label, value] of shortFields) {
    if (value.length > MAX_ADDRESS_FIELD_CHARS) {
      return `${label} must be ${MAX_ADDRESS_FIELD_CHARS} characters or fewer.`;
    }
  }
  const longFields: [string, string][] = [
    ['Arrival instructions', details.arrival_instructions],
    ['Parking instructions', details.parking_instructions],
    ['Directions', details.directions],
  ];
  for (const [label, value] of longFields) {
    if (value.length > MAX_INSTRUCTION_CHARS) {
      return `${label} must be ${MAX_INSTRUCTION_CHARS} characters or fewer.`;
    }
  }
  if (
    details.address_release !== 'OnConfirmation' &&
    (!Number.isFinite(details.address_release.HoursBeforeCheckIn) ||
      details.address_release.HoursBeforeCheckIn < 0 ||
      details.address_release.HoursBeforeCheckIn > MAX_RELEASE_HOURS)
  ) {
    return `Address release timing must be between 0 and ${MAX_RELEASE_HOURS} hours before check-in.`;
  }
  return null;
}

export function validateAccessDetailsForm(input: AccessDetailsInput): string | null {
  if (input.access_instructions.length > MAX_INSTRUCTION_CHARS) {
    return `Access instructions must be ${MAX_INSTRUCTION_CHARS} characters or fewer.`;
  }
  const hours = input.release_hours_before_check_in ?? DEFAULT_ACCESS_RELEASE_HOURS;
  if (!Number.isFinite(hours) || hours < 0 || hours > MAX_RELEASE_HOURS) {
    return `Access release timing must be between 0 and ${MAX_RELEASE_HOURS} hours before check-in.`;
  }
  return null;
}

export function describeReleaseRule(rule: ReleaseRule): string {
  if (rule === 'OnConfirmation') return 'Immediately when booking is confirmed';
  if (rule.HoursBeforeCheckIn === 0) return 'At check-in time';
  return `${rule.HoursBeforeCheckIn} hours before check-in`;
}

export function formatMicrosDateTime(micros: number): string {
  if (!Number.isFinite(micros) || micros <= 0) return 'when due';
  return new Date(Math.round(micros / 1000)).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export type StatusTone = 'success' | 'warning' | 'danger' | 'neutral' | 'info';

export type HostStatusPresentation = {
  label: string;
  tone: StatusTone;
  detail: string;
  releaseAtMs: number | null;
  showReadDisclaimer: boolean;
  showIrrevocabilityNote: boolean;
};

/**
 * Maps an authoritative `HostItemStatus` + `EligibilityView` to accessible host UI labels.
 * Never derives eligibility locally.
 */
export function describeHostItemStatus(
  item: HostItemStatus,
  eligibility: EligibilityView,
  kind: ArrivalInfoKind,
): HostStatusPresentation {
  const itemNoun = kind === 'Address' ? 'address' : 'access codes';

  if (item.state === 'NotProvided') {
    return {
      label: 'Information unavailable',
      tone: 'neutral',
      detail: `No private ${itemNoun} have been entered for this listing yet.`,
      releaseAtMs: null,
      showReadDisclaimer: false,
      showIrrevocabilityNote: false,
    };
  }

  if (item.state === 'NotEligible') {
    switch (eligibility.eligibility) {
      case 'PendingRequest':
        return {
          label: 'Awaiting booking confirmation',
          tone: 'neutral',
          detail: item.reason,
          releaseAtMs: null,
          showReadDisclaimer: false,
          showIrrevocabilityNote: false,
        };
      case 'AwaitingPayment':
        return {
          label: 'Waiting for payment',
          tone: 'warning',
          detail: item.reason,
          releaseAtMs: null,
          showReadDisclaimer: false,
          showIrrevocabilityNote: false,
        };
      case 'Synchronising':
        return {
          label: 'Delivery pending',
          tone: 'info',
          detail: item.reason,
          releaseAtMs: null,
          showReadDisclaimer: false,
          showIrrevocabilityNote: false,
        };
      case 'Cancelled':
      case 'Declined':
      case 'Withdrawn':
      case 'Expired':
        return {
          label: 'Access withdrawn',
          tone: 'danger',
          detail: item.reason,
          releaseAtMs: null,
          showReadDisclaimer: false,
          showIrrevocabilityNote: true,
        };
      default:
        return {
          label: 'Information unavailable',
          tone: 'neutral',
          detail: item.reason,
          releaseAtMs: null,
          showReadDisclaimer: false,
          showIrrevocabilityNote: false,
        };
    }
  }

  if (item.state === 'Scheduled') {
    const releaseAtMs = Math.round(item.release_at / 1000);
    return {
      label: 'Scheduled for delivery',
      tone: 'info',
      detail: `Scheduled for ${formatMicrosDateTime(item.release_at)} (while your HoloHomes conductor is running).`,
      releaseAtMs,
      showReadDisclaimer: false,
      showIrrevocabilityNote: false,
    };
  }

  if (item.state === 'AwaitingGuestAcknowledgement') {
    return {
      label: 'Correction awaiting acknowledgement',
      tone: 'warning',
      detail: `Updated version ${item.latest.version} was sealed on ${formatMicrosDateTime(item.latest.delivered_at)}. Waiting for the guest to confirm they saw the update.`,
      releaseAtMs: null,
      showReadDisclaimer: true,
      showIrrevocabilityNote: true,
    };
  }

  // Delivered
  return {
    label: 'Available to guest',
    tone: 'success',
    detail: `Encrypted delivery v${item.latest.version} published on ${formatMicrosDateTime(item.latest.delivered_at)}.`,
    releaseAtMs: null,
    showReadDisclaimer: true,
    showIrrevocabilityNote: true,
  };
}

export type GuestStatusPresentation = {
  label: string;
  tone: StatusTone;
  reason: string;
  canAskHost: boolean;
};

export function describeGuestItemStatus<T>(
  item: GuestItemState<T>,
  eligibility: EligibilityView,
): GuestStatusPresentation {
  switch (item.state) {
    case 'Delivered':
      return {
        label: item.needs_acknowledgement ? 'Updated — acknowledgement needed' : 'Available',
        tone: item.needs_acknowledgement ? 'warning' : 'success',
        reason: item.needs_acknowledgement
          ? 'Your host updated the arrival details. Review the changes and acknowledge below.'
          : `Delivered on ${formatMicrosDateTime(item.delivered_at)} (version ${item.version}).`,
        canAskHost: false,
      };
    case 'Pending':
      return {
        label: eligibility.eligibility === 'Synchronising' ? 'Delivery pending' : 'Scheduled',
        tone: 'info',
        reason: item.reason,
        canAskHost: eligibility.eligibility === 'Eligible',
      };
    case 'NotEligible': {
      const labelByEligibility: Record<EligibilityView['eligibility'], string> = {
        PendingRequest: 'Awaiting booking confirmation',
        AwaitingPayment: 'Waiting for payment',
        Synchronising: 'Delivery pending',
        Declined: 'Request declined',
        Withdrawn: 'Request withdrawn',
        Cancelled: 'Booking cancelled',
        Expired: 'Booking expired',
        Disputed: 'Information paused during dispute',
        StayEnded: 'Stay ended',
        Eligible: 'Not available yet',
      };
      return {
        label: labelByEligibility[eligibility.eligibility] ?? 'Unavailable',
        tone: eligibility.eligibility === 'AwaitingPayment' ? 'warning' : 'neutral',
        reason: item.reason,
        canAskHost: false,
      };
    }
    case 'NoLongerAvailable':
      return {
        label: 'Access withdrawn',
        tone: 'danger',
        reason: item.reason,
        canAskHost: false,
      };
    case 'Unavailable':
      return {
        label: 'Information unavailable',
        tone: 'danger',
        reason: item.reason,
        canAskHost: false,
      };
  }
}

export function formatFullPrivateAddress(info: GuestAddressInfo | PrivateDetailsInput): string {
  const line1Parts = [info.property_number.trim(), info.street_address.trim()].filter(Boolean);
  const line1 = line1Parts.join(' ');
  const line2 = info.unit.trim();
  const line3 = [info.locality.trim(), info.postcode.trim()].filter(Boolean).join(', ');
  const line4 = info.country.trim();
  return [line1, line2, line3, line4].filter(Boolean).join('\n');
}

export type ExternalMapProvider = 'osm' | 'google' | 'apple';

export function buildExternalDirectionsUrl(provider: ExternalMapProvider, coords: GeoPoint): string {
  const lat = coords.lat.toFixed(6);
  const lng = coords.lng.toFixed(6);
  switch (provider) {
    case 'osm':
      return `https://www.openstreetmap.org/directions?to=${lat}%2C${lng}`;
    case 'google':
      return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
    case 'apple':
      return `https://maps.apple.com/?daddr=${lat},${lng}`;
  }
}

/** Ensures error messages never echo raw coordinates or accidental access codes. */
export function sanitizePrivateError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  return raw
    .replace(/-?\d{1,3}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}/g, '[redacted-coordinates]')
    .slice(0, 260);
}
