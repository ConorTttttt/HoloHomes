/**
 * Standalone invitation parsing and canonical network validation for HoloHomes participants.
 * Supports schema-2 `network.json` descriptors and `holohomes-invite:v1:<base64url>` QR URIs.
 */

export const CANONICAL_DESCRIPTOR_SCHEMA = 2;
export const INVITE_URI_PREFIX = 'holohomes-invite:v1:';

export const RESERVED_HANDLES = new Set([
  'holohomes-ops',
  'admin',
  'unyt-admin',
  'operator',
  'executor',
  'system',
  'ops',
]);

export interface NetworkCurrencyDescriptor {
  symbol: string;
  fiat: string;
  index: string;
  name?: string;
  testOnly: boolean;
}

export interface HolochainCellTransport {
  kind: 'holochain_cell';
  appId: string;
  roleName: string;
  dnaHash?: string;
  sameAgentKey?: boolean;
}

export interface NativeServiceTransport {
  kind: 'native_service';
  endpoint: string;
  protocol: string;
  healthPath?: string;
  localOnly?: boolean;
}

export interface ExternalProviderTransport {
  kind: 'external_provider';
  endpoints: string[];
  protocol: string;
  providerName?: string;
}

export interface HybridServiceTransport {
  kind: 'hybrid';
  transports: Array<HolochainCellTransport | NativeServiceTransport | ExternalProviderTransport>;
}

export interface NoneServiceTransport {
  kind: 'none';
}

export type ServiceTransport =
  | HolochainCellTransport
  | NativeServiceTransport
  | ExternalProviderTransport
  | HybridServiceTransport
  | NoneServiceTransport;

export type ServiceMetadataValue = string | number | boolean | null;

export interface AdvertisedServiceDescriptor {
  capability: string;
  displayName?: string;
  required?: boolean;
  transport: Exclude<ServiceTransport, NoneServiceTransport>;
  metadata?: Record<string, ServiceMetadataValue>;
}

export interface NetworkDescriptorV2 {
  schema?: number;
  name: string;
  warning: string;
  bootstrapUrl: string;
  networkSeed: string;
  holohomesDnaHash: string;
  holohomes?: {
    happSha256: string;
    dnaIdentity: string | null;
    version: string | null;
    buildConfig: string | null;
    verified: boolean;
  };
  unyt: {
    dnaHash: string;
    progenitor: string;
    globalDefinition: string;
    codeTemplate: string;
  };
  escrowServices: Record<string, string>;
  executor: string;
  creditLimit: string;
  currencies: NetworkCurrencyDescriptor[];
  services?: Record<string, AdvertisedServiceDescriptor>;
  /** Optional shared photographs (unyt/lib/media-network.ts NetworkMediaDescriptor). */
  media?: NetworkMediaDescriptorV2;
}

/** The `media` block an operator writes when it runs with --media-dist (docs/MEDIA_PROVIDER_GUIDE.md). */
export interface NetworkMediaDescriptorV2 {
  schema?: number;
  roleName: 'media';
  required?: boolean;
  experimental?: boolean;
  /** Media DNA identity, no seed. */
  dnaIdentity: string;
  /** Media cell DNA hash on this network (identity + network seed). */
  dnaHash: string;
  /** sha256 of the combined rentals+media hApp. */
  happSha256: string;
  providerHappSha256?: string;
}

/**
 * Which HoloHomes bundle a NEW participant installs. Media is optional: every reason other than
 * `combined` installs the rentals-only hApp, and bookings, messages and payments are unaffected.
 */
export type MediaInstallPlan =
  | { kind: 'combined'; message: string }
  | {
      kind: 'rentals_only';
      reason: 'not_advertised' | 'malformed' | 'no_local_bundle' | 'identity_mismatch' | 'bundle_mismatch';
      message: string;
    };

export function planMediaInstall(
  descriptor: NetworkDescriptorV2,
  opts: { localMediaHappSha256: string | null; expectedMediaDnaIdentity: string | null },
): MediaInstallPlan {
  const m = descriptor.media;
  if (!m) {
    return { kind: 'rentals_only', reason: 'not_advertised', message: 'This community does not offer shared photographs; photos stay on each device.' };
  }
  if (m.roleName !== 'media' || typeof m.dnaHash !== 'string' || !m.dnaHash || typeof m.dnaIdentity !== 'string' || typeof m.happSha256 !== 'string') {
    return { kind: 'rentals_only', reason: 'malformed', message: 'The invitation’s shared-photo section is incomplete, so shared photos are not installed.' };
  }
  if (!opts.localMediaHappSha256) {
    return { kind: 'rentals_only', reason: 'no_local_bundle', message: 'This installation has no shared-photo bundle; photos stay on this device.' };
  }
  if (opts.expectedMediaDnaIdentity && m.dnaIdentity !== opts.expectedMediaDnaIdentity) {
    return {
      kind: 'rentals_only',
      reason: 'identity_mismatch',
      message: `The community runs another shared-photo version (media DNA ${m.dnaIdentity}); this installation expects ${opts.expectedMediaDnaIdentity}. Shared photos are not installed.`,
    };
  }
  if (m.happSha256 !== opts.localMediaHappSha256) {
    return {
      kind: 'rentals_only',
      reason: 'bundle_mismatch',
      message: `The community’s shared-photo bundle (sha256 ${m.happSha256.slice(0, 12)}…) is not this installation’s (${opts.localMediaHappSha256.slice(0, 12)}…). Shared photos are not installed.`,
    };
  }
  return { kind: 'combined', message: 'Installing HoloHomes with shared photographs.' };
}

export type InviteErrorCode =
  | 'INVALID_FORMAT'
  | 'PRE_CANONICAL'
  | 'DNA_MISMATCH'
  | 'HAPP_MISMATCH'
  | 'INVALID_DESCRIPTOR';

export interface InviteValidationResult {
  valid: boolean;
  code?: InviteErrorCode;
  message?: string;
  descriptor?: NetworkDescriptorV2;
  canonicalVerified: boolean;
  happMatchesLocal: boolean;
}

export function encodeInviteUri(descriptor: NetworkDescriptorV2): string {
  const json = JSON.stringify(descriptor);
  const encoded = Buffer.from(json, 'utf8').toString('base64url');
  return `${INVITE_URI_PREFIX}${encoded}`;
}

export function parseInviteInput(rawInput: string): {
  ok: true;
  source: 'json' | 'uri';
  descriptor: NetworkDescriptorV2;
} | {
  ok: false;
  message: string;
} {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, message: 'Invitation input is empty. Upload network.json or paste an invite code.' };
  }

  let jsonText = trimmed;
  let source: 'json' | 'uri' = 'json';
  if (trimmed.startsWith(INVITE_URI_PREFIX)) {
    source = 'uri';
    const encoded = trimmed.slice(INVITE_URI_PREFIX.length).trim();
    if (!encoded) {
      return { ok: false, message: 'The invitation URI has no payload.' };
    }
    try {
      jsonText = Buffer.from(encoded, 'base64url').toString('utf8');
    } catch {
      return { ok: false, message: 'Could not decode the HoloHomes invitation URI.' };
    }
  }

  try {
    const parsed = JSON.parse(jsonText) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, message: 'Invitation must be a valid HoloHomes network descriptor object.' };
    }
    return { ok: true, source, descriptor: parsed as NetworkDescriptorV2 };
  } catch {
    return {
      ok: false,
      message: source === 'uri'
        ? 'The invitation URI does not contain valid network JSON.'
        : 'Could not parse network.json. Check that you selected a valid HoloHomes community file.',
    };
  }
}

export function validateParticipantHandle(rawHandle: string): {
  ok: true;
  handle: string;
} | {
  ok: false;
  message: string;
} {
  const handle = rawHandle.trim().toLowerCase();
  if (!handle) {
    return { ok: false, message: 'Enter a participant handle (letters, numbers, and hyphens).' };
  }
  if (handle.length < 2 || handle.length > 32) {
    return { ok: false, message: 'Participant handle must be between 2 and 32 characters.' };
  }
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(handle)) {
    return { ok: false, message: 'Use lowercase letters, numbers, and hyphens only (cannot start or end with a hyphen).' };
  }
  if (RESERVED_HANDLES.has(handle)) {
    return { ok: false, message: `"${handle}" is a reserved network role name. Choose a personal handle.` };
  }
  return { ok: true, handle };
}

function isValidHttpUrl(value: unknown): boolean {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function validateNetworkDescriptor(
  descriptor: NetworkDescriptorV2,
  opts: {
    expectedCanonicalDna: string;
    localHappSha256: string;
    expectedDnaVersion?: string;
    expectedExperimental?: boolean;
  },
): InviteValidationResult {
  if (!descriptor.holohomes || (descriptor.schema ?? 1) < CANONICAL_DESCRIPTOR_SCHEMA) {
    return {
      valid: false,
      code: 'PRE_CANONICAL',
      message: 'This invitation describes a network created before canonical builds. Ask the community operator for a current network.json.',
      descriptor,
      canonicalVerified: false,
      happMatchesLocal: false,
    };
  }

  if (!isValidHttpUrl(descriptor.bootstrapUrl)) {
    return {
      valid: false,
      code: 'INVALID_DESCRIPTOR',
      message: 'Invitation is missing a valid bootstrap server URL (http:// or https://).',
      descriptor,
      canonicalVerified: false,
      happMatchesLocal: false,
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
      message: 'Invitation is incomplete (missing network seed, DNA hashes, executor, or Unyt definition).',
      descriptor,
      canonicalVerified: false,
      happMatchesLocal: false,
    };
  }

  if (!Array.isArray(descriptor.currencies) || descriptor.currencies.length === 0) {
    return {
      valid: false,
      code: 'INVALID_DESCRIPTOR',
      message: 'This community network does not configure any supported currencies.',
      descriptor,
      canonicalVerified: false,
      happMatchesLocal: false,
    };
  }

  if (
    descriptor.services !== undefined &&
    (descriptor.services === null || typeof descriptor.services !== 'object' || Array.isArray(descriptor.services))
  ) {
    return {
      valid: false,
      code: 'INVALID_DESCRIPTOR',
      message: 'Invitation optional services section must be a JSON object when provided.',
      descriptor,
      canonicalVerified: false,
      happMatchesLocal: false,
    };
  }

  const canonicalMatch = descriptor.holohomes.dnaIdentity === opts.expectedCanonicalDna;
  if (!canonicalMatch) {
    const kindLabel = opts.expectedExperimental
      ? `experimental DNA${opts.expectedDnaVersion ? ` (${opts.expectedDnaVersion})` : ''}`
      : `canonical DNA${opts.expectedDnaVersion ? ` (${opts.expectedDnaVersion})` : ''}`;
    return {
      valid: false,
      code: 'DNA_MISMATCH',
      message: `This community uses a different HoloHomes application version (${descriptor.holohomes.version ?? 'unknown'}, DNA ${descriptor.holohomes.dnaIdentity ?? 'none'}). This installation expects ${kindLabel} (${opts.expectedCanonicalDna}). Your existing identity and data were left untouched—use a matching build or a separate data directory.`,
      descriptor,
      canonicalVerified: false,
      happMatchesLocal: descriptor.holohomes.happSha256 === opts.localHappSha256,
    };
  }

  const happMatchesLocal = descriptor.holohomes.happSha256 === opts.localHappSha256;
  if (!happMatchesLocal) {
    return {
      valid: false,
      code: 'HAPP_MISMATCH',
      message: `Incompatible HoloHomes application build: network expects sha256 ${descriptor.holohomes.happSha256.slice(0, 12)}…, this installation runs ${opts.localHappSha256.slice(0, 12)}…. Your existing identity and data were left untouched.`,
      descriptor,
      canonicalVerified: canonicalMatch,
      happMatchesLocal: false,
    };
  }

  return {
    valid: true,
    descriptor,
    canonicalVerified: true,
    happMatchesLocal: true,
  };
}
