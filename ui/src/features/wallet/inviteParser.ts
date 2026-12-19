import type { InviteValidationReport, NetworkInvitation } from './walletConnectionTypes';

export interface ExpectedDnaIdentityMeta {
  dnaHash: string;
  dnaVersion: string;
  experimental: boolean;
  sourceLabel: string;
}

const FALLBACK_EMPTY_DNA_IDENTITY: ExpectedDnaIdentityMeta = {
  dnaHash: '',
  dnaVersion: 'unknown',
  experimental: false,
  sourceLabel: 'unconfigured',
};

/**
 * Resolves the trusted expected DNA identity injected at build time by `ui/vite.config.ts`
 * from `scripts/dna-identity.mjs` (never hardcoded).
 * Callers running outside Vite (e.g. Node unit tests) should pass an explicit hash or configure
 * `globalThis.__HH_EXPECTED_DNA_IDENTITY__`.
 */
export function getExpectedDnaIdentity(): ExpectedDnaIdentityMeta {
  const injected = (globalThis as { __HH_EXPECTED_DNA_IDENTITY__?: ExpectedDnaIdentityMeta })
    .__HH_EXPECTED_DNA_IDENTITY__;
  if (injected && typeof injected.dnaHash === 'string' && injected.dnaHash.trim()) {
    return injected;
  }
  return FALLBACK_EMPTY_DNA_IDENTITY;
}

/** Convenience accessor kept for backward compatibility; returns empty string if unset. */
export const CANONICAL_HOLOHOMES_DNA_HASH = getExpectedDnaIdentity().dnaHash;

export const INVITE_URI_PREFIX = 'holohomes-invite:v1:';

const RESERVED_HANDLES = new Set([
  'holohomes-ops',
  'admin',
  'unyt-admin',
  'operator',
  'executor',
  'system',
  'ops',
]);

function base64UrlToUtf8(b64url: string): string {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/') +
    '==='.slice((b64url.length + 3) % 4);
  const bin = atob(padded);
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function utf8ToBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function encodeInvitationUri(descriptor: NetworkInvitation): string {
  return `${INVITE_URI_PREFIX}${utf8ToBase64Url(JSON.stringify(descriptor))}`;
}

export function validateParticipantHandleClient(rawHandle: string): {
  ok: true;
  handle: string;
} | {
  ok: false;
  message: string;
} {
  const handle = rawHandle.trim().toLowerCase();
  if (!handle) {
    return { ok: false, message: 'Enter a participant handle (for example: maya-traveller).' };
  }
  if (handle.length < 2 || handle.length > 32) {
    return { ok: false, message: 'Handle must be between 2 and 32 characters.' };
  }
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(handle)) {
    return {
      ok: false,
      message: 'Use lowercase letters, numbers, and hyphens only (cannot start or end with a hyphen).',
    };
  }
  if (RESERVED_HANDLES.has(handle)) {
    return { ok: false, message: `"${handle}" is a reserved network role name. Choose another handle.` };
  }
  return { ok: true, handle };
}

export function parseInvitationText(rawInput: string): {
  ok: true;
  source: 'json' | 'uri';
  descriptor: NetworkInvitation;
} | {
  ok: false;
  message: string;
} {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, message: 'Upload a network.json file or paste a HoloHomes invitation.' };
  }

  let jsonText = trimmed;
  let source: 'json' | 'uri' = 'json';
  if (trimmed.startsWith(INVITE_URI_PREFIX)) {
    source = 'uri';
    const encoded = trimmed.slice(INVITE_URI_PREFIX.length).trim();
    if (!encoded) {
      return { ok: false, message: 'The invitation code has no payload.' };
    }
    try {
      jsonText = base64UrlToUtf8(encoded);
    } catch {
      return { ok: false, message: 'Could not decode the HoloHomes QR / URI invitation.' };
    }
  }

  try {
    const parsed = JSON.parse(jsonText) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, message: 'Invitation must be a valid HoloHomes network descriptor.' };
    }
    return { ok: true, source, descriptor: parsed as NetworkInvitation };
  } catch {
    return {
      ok: false,
      message:
        source === 'uri'
          ? 'The invitation URI does not contain valid network JSON.'
          : 'Could not read network.json. Check that you chose a valid HoloHomes community file.',
    };
  }
}

function isHttpUrl(val: unknown): boolean {
  if (typeof val !== 'string' || !val.trim()) return false;
  try {
    const u = new URL(val);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function validateInvitationClient(
  descriptor: NetworkInvitation,
  expectedDna?: string | ExpectedDnaIdentityMeta,
): InviteValidationReport {
  const expectedMeta: ExpectedDnaIdentityMeta =
    typeof expectedDna === 'string'
      ? {
          dnaHash: expectedDna,
          dnaVersion: 'configured',
          experimental: false,
          sourceLabel: 'configured',
        }
      : expectedDna ?? getExpectedDnaIdentity();
  const expectedHash = expectedMeta.dnaHash;
  if (!descriptor.holohomes || (descriptor.schema ?? 1) < 2) {
    return {
      valid: false,
      code: 'PRE_CANONICAL',
      message:
        'This invitation was created before canonical HoloHomes builds. Ask the community operator for a current network.json.',
      descriptor,
      canonicalVerified: false,
    };
  }

  if (!isHttpUrl(descriptor.bootstrapUrl)) {
    return {
      valid: false,
      code: 'INVALID_DESCRIPTOR',
      message: 'Invitation is missing a valid bootstrap server URL.',
      descriptor,
      canonicalVerified: false,
    };
  }

  if (
    !descriptor.name?.trim() ||
    !descriptor.networkSeed?.trim() ||
    !descriptor.holohomesDnaHash?.trim() ||
    !descriptor.executor?.trim() ||
    !descriptor.unyt?.dnaHash?.trim() ||
    !descriptor.unyt?.progenitor?.trim() ||
    !descriptor.unyt?.globalDefinition?.trim() ||
    !descriptor.unyt?.codeTemplate?.trim()
  ) {
    return {
      valid: false,
      code: 'INVALID_DESCRIPTOR',
      message: 'Invitation is incomplete (missing network seed, DNA hashes, or Unyt configuration).',
      descriptor,
      canonicalVerified: false,
    };
  }

  if (!Array.isArray(descriptor.currencies) || descriptor.currencies.length === 0) {
    return {
      valid: false,
      code: 'INVALID_DESCRIPTOR',
      message: 'This community network does not list any supported HHT currencies.',
      descriptor,
      canonicalVerified: false,
    };
  }

  if (!expectedHash) {
    return {
      valid: false,
      code: 'DNA_MISMATCH',
      message:
        'This frontend build has no configured trusted DNA identity. Launch through the HoloHomes Standalone Launcher or rebuild with Vite.',
      descriptor,
      canonicalVerified: false,
    };
  }

  if (descriptor.holohomes.dnaIdentity !== expectedHash) {
    const kindLabel = expectedMeta.experimental
      ? `experimental DNA (${expectedMeta.dnaVersion})`
      : `canonical DNA (${expectedMeta.dnaVersion})`;
    return {
      valid: false,
      code: 'DNA_MISMATCH',
      message: `This community uses a different HoloHomes application version (${descriptor.holohomes.version ?? 'unknown'}). This installation expects ${kindLabel}. Your existing identity and data were left untouched.`,
      descriptor,
      canonicalVerified: false,
    };
  }

  return {
    valid: true,
    descriptor,
    canonicalVerified: true,
  };
}

/**
 * Decodes a QR code image file using the browser's `BarcodeDetector` API when available.
 * Returns a helpful non-throwing fallback message when unsupported in the current browser.
 */
export async function decodeQrFromImageFile(file: File): Promise<{
  ok: true;
  rawText: string;
} | {
  ok: false;
  message: string;
}> {
  const DetectorCtor = (
    globalThis as unknown as {
      BarcodeDetector?: new (opts: { formats: string[] }) => {
        detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
      };
    }
  ).BarcodeDetector;

  if (!DetectorCtor || typeof createImageBitmap !== 'function') {
    return {
      ok: false,
      message:
        'QR image scanning is not supported in this browser. Upload network.json or paste the invite code instead.',
    };
  }

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    const detector = new DetectorCtor({ formats: ['qr_code'] });
    const codes = await detector.detect(bitmap);
    const rawValue = codes.find(c => typeof c.rawValue === 'string' && c.rawValue.trim())?.rawValue;
    if (!rawValue) {
      return {
        ok: false,
        message: 'No QR code was detected in that image. Upload network.json or paste the invite code.',
      };
    }
    return { ok: true, rawText: rawValue.trim() };
  } catch {
    return {
      ok: false,
      message: 'Could not read that QR image. Upload network.json or paste the invite code instead.',
    };
  } finally {
    bitmap?.close();
  }
}
