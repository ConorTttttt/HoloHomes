import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import type { CredentialStoreStatus } from './credential-store.ts';
import type { DependencyStatus } from './dependency-manager.ts';
import type { DesktopPaths, StorageCategoryUsage } from './paths.ts';
import type { ResolvedAppBundles, ResolvedHolochainBinary } from './runtime-resolver.ts';

const SENSITIVE_KEY_PATTERN =
  /passphrase|password|secret|private.?key|signing.?key|cap.?secret|key.?pair|token|nonce|authorization|cookie|door.?code|access.?code|lockbox|pin.?code|arrival.?detail|arrival.?instruction|wifi.?password|exact.?address|street.?address|message.?body|plaintext|content|tx.?memo/i;

const EXACT_COORD_KEYS = new Set(['lat', 'lng', 'latitude', 'longitude', 'exact_lat', 'exact_lng']);

export function redactText(input: string, homeDir: string = os.homedir()): string {
  let out = input;
  if (homeDir && homeDir !== '/') {
    out = out.split(homeDir).join('<home>');
  }
  out = out
    .replace(/\/home\/[A-Za-z0-9._-]+/g, '/home/<user>')
    .replace(/\/Users\/[A-Za-z0-9._-]+/g, '/Users/<user>')
    .replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, 'C:\\Users\\<user>')
    .replace(/BEGIN [A-Z0-9 ]*PRIVATE KEY[\s\S]*?END [A-Z0-9 ]*PRIVATE KEY/g, '[REDACTED_PRIVATE_KEY]')
    .replace(/(passphrase|password|capSecret|signingKey|privateKey|token|nonce)\s*([=:])\s*["']?[^\s,"'}\]]+/gi, '$1$2[REDACTED]')
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
    .replace(/\buhC[A-Za-z0-9_-]{35,}/g, m => `${m.slice(0, 10)}…${m.slice(-6)}`)
    .replace(/\buhCAk[A-Za-z0-9_-]{35,}/g, m => `${m.slice(0, 10)}…${m.slice(-6)}`)
    .replace(/\b(-?\d{1,3}\.\d{4,})\s*,\s*(-?\d{1,3}\.\d{4,})\b/g, '[REDACTED_COORDS]');
  return out;
}

export function redactValue(value: unknown, homeDir: string = os.homedir(), depth = 0): unknown {
  if (depth > 8) return '[TRUNCATED]';
  if (typeof value === 'string') return redactText(value, homeDir);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null || value === undefined) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 100).map(item => redactValue(item, homeDir, depth + 1));
  }
  if (typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        result[key] = '[REDACTED]';
      } else if (EXACT_COORD_KEYS.has(key.toLowerCase())) {
        result[key] = '[REDACTED_COORD]';
      } else {
        result[key] = redactValue(val, homeDir, depth + 1);
      }
    }
    return result;
  }
  return '[UNSUPPORTED]';
}

function readLogTail(filePath: string, maxLines: number, homeDir: string): string[] {
  if (!existsSync(filePath)) return [];
  try {
    const raw = readFileSync(filePath, 'utf8');
    const lines = raw.split(/\r?\n/).filter(Boolean);
    return lines.slice(-maxLines).map(line => redactText(line, homeDir).slice(0, 400));
  } catch {
    return ['[log unreadable]'];
  }
}

export interface DiagnosticReportInput {
  appVersion: string;
  electronVersion: string;
  chromeVersion: string;
  nodeVersion: string;
  paths: DesktopPaths;
  storage: StorageCategoryUsage[];
  credentials: CredentialStoreStatus;
  runtime: ResolvedHolochainBinary | null;
  bundles: ResolvedAppBundles | null;
  unytDependency: DependencyStatus | null;
  launcherStatus: unknown | null;
  lifecyclePhase: string;
  lifecycleMessage: string;
  homeDir?: string;
}

export interface PrivacyDiagnosticReport {
  schema: 'holohomes-desktop-diagnostics/1';
  generatedAt: string;
  privacyNotice: string;
  redactedFields: string[];
  application: {
    version: string;
    mode: string;
    profile: string;
    electronVersion: string;
    chromeVersion: string;
    nodeVersion: string;
    platform: string;
    arch: string;
    osRelease: string;
  };
  lifecycle: {
    phase: string;
    message: string;
  };
  credentials: {
    state: string;
    backendLabel: string;
    osKeyringAvailable: boolean;
    hasExistingKeystore: boolean;
    backupSupported: boolean;
  };
  runtime: {
    version: string | null;
    source: string | null;
  };
  compatibility: {
    rentalsDnaVersion: string | null;
    rentalsDnaExperimental: boolean | null;
    rentalsDnaHash: string | null;
    mediaBundlePresent: boolean;
    mediaDnaHash: string | null;
    unytTag: string | null;
    unytVerified: boolean;
    unytLicence: string | null;
  };
  storage: Array<{ id: string; label: string; bytes: number; clearable: boolean }>;
  launcherSummary: unknown | null;
  recentLogs: {
    desktop: string[];
    conductor: string[];
  };
}

export function buildPrivacyDiagnosticReport(input: DiagnosticReportInput): PrivacyDiagnosticReport {
  const home = input.homeDir ?? os.homedir();
  const rawLauncher = input.launcherStatus && typeof input.launcherStatus === 'object'
    ? (input.launcherStatus as Record<string, unknown>)
    : null;

  // Strip sensitive wallet balance maps, participant identifiers, and personal paths before redaction.
  const sanitizedLauncher = rawLauncher
    ? redactValue(
        {
          state: rawLauncher.state,
          runtime: rawLauncher.runtime,
          hasPersistedIdentity: rawLauncher.hasPersistedIdentity,
          hasProvisionedWallet: rawLauncher.hasProvisionedWallet,
          creditStatus: rawLauncher.creditStatus,
          network: rawLauncher.network
            ? {
                name: (rawLauncher.network as Record<string, unknown>).name,
                canonicalVerified: (rawLauncher.network as Record<string, unknown>).canonicalVerified,
                currencies: (rawLauncher.network as Record<string, unknown>).currencies,
              }
            : null,
          expectedDna: rawLauncher.expectedDna,
          media: rawLauncher.media,
          services: rawLauncher.services,
          components: rawLauncher.components,
          errorMessage: rawLauncher.errorMessage,
          incompatibilityReason: rawLauncher.incompatibilityReason,
        },
        home,
      )
    : null;

  return {
    schema: 'holohomes-desktop-diagnostics/1',
    generatedAt: new Date().toISOString(),
    privacyNotice:
      'Review this report before sharing. Private keys, passphrases, auth tokens, message bodies, exact locations, private arrival details, door codes, wallet balances, and personal filesystem paths have been excluded or redacted.',
    redactedFields: [
      'Private signing keys & keystore passphrases',
      'Authentication tokens & capability secrets',
      'Private message contents',
      'Exact property locations & coordinates',
      'Private arrival instructions & door codes',
      'Wallet balances & transaction memos',
      'Personal home directory paths',
    ],
    application: {
      version: input.appVersion,
      mode: input.bundles?.mode ?? 'unknown',
      profile: input.paths.profile,
      electronVersion: input.electronVersion,
      chromeVersion: input.chromeVersion,
      nodeVersion: input.nodeVersion,
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
    },
    lifecycle: {
      phase: input.lifecyclePhase,
      message: redactText(input.lifecycleMessage, home),
    },
    credentials: {
      state: input.credentials.state,
      backendLabel: input.credentials.backendLabel,
      osKeyringAvailable: input.credentials.osKeyringAvailable,
      hasExistingKeystore: input.credentials.hasExistingKeystore,
      backupSupported: input.credentials.backupSupported,
    },
    runtime: {
      version: input.runtime?.version ?? null,
      source: input.runtime?.source ?? null,
    },
    compatibility: {
      rentalsDnaVersion: input.bundles?.dnaVersion ?? null,
      rentalsDnaExperimental: input.bundles?.experimental ?? null,
      rentalsDnaHash: input.bundles?.dnaIdentityHash ? redactText(input.bundles.dnaIdentityHash, home) : null,
      mediaBundlePresent: Boolean(input.bundles?.mediaHappPath),
      mediaDnaHash: input.bundles?.mediaIdentityHash ? redactText(input.bundles.mediaIdentityHash, home) : null,
      unytTag: input.unytDependency?.tag ?? null,
      unytVerified: Boolean(input.unytDependency?.verified),
      unytLicence: input.unytDependency?.licence ?? null,
    },
    storage: input.storage.map(s => ({
      id: s.id,
      label: s.label,
      bytes: s.bytes,
      clearable: s.clearable,
    })),
    launcherSummary: sanitizedLauncher,
    recentLogs: {
      desktop: readLogTail(input.paths.desktopLogFile, 60, home),
      conductor: readLogTail(input.paths.conductorLogFile, 60, home),
    },
  };
}
