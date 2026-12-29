import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { NetworkDescriptorV2, ServiceMetadataValue, ServiceTransport } from './invite.ts';

export interface NodeMarker {
  schema: 1;
  name: string;
  networkSeed: string;
  bootstrapUrl: string;
  happSha256: string;
  dnaIdentity: string | null;
}

export interface PersistedServiceSummary {
  serviceId: string;
  capability: string;
  transportKind: string;
  appId?: string;
}

export interface ParticipantProfile {
  schema: 1;
  handle: string;
  displayName: string;
  agentPubKey: string;
  holohomesAppId: string;
  unytAppId: string;
  networkName: string;
  networkSeed: string;
  services?: Record<string, PersistedServiceSummary>;
  createdAt: number;
  updatedAt: number;
}

export interface LocalServiceConfigEntry {
  serviceId: string;
  capability: string;
  displayName?: string;
  required?: boolean;
  transport: ServiceTransport;
  metadata?: Record<string, ServiceMetadataValue>;
}

export interface LocalServicesConfigFile {
  schema: 1;
  services: LocalServiceConfigEntry[];
}

export interface PendingIdentity {
  schema: 1;
  handle: string;
  displayName: string;
  updatedAt: number;
}

export interface DataDirInspection {
  hasConductor: boolean;
  marker: NodeMarker | null;
  network: NetworkDescriptorV2 | null;
  profile: ParticipantProfile | null;
  pendingIdentity: PendingIdentity | null;
  corruptedError?: string;
}

const MARKER_FILE = 'holohomes-node.json';
const NETWORK_FILE = 'network.json';
const PROFILE_FILE = 'participant-profile.json';
const PENDING_ID_FILE = 'pending-identity.json';
const LOCAL_SERVICES_FILE = 'services.json';

function readJsonSafe<T>(filePath: string): { ok: true; value: T } | { ok: false; missing: boolean; error?: string } {
  if (!existsSync(filePath)) return { ok: false, missing: true };
  try {
    return { ok: true, value: JSON.parse(readFileSync(filePath, 'utf8')) as T };
  } catch (err) {
    return {
      ok: false,
      missing: false,
      error: `Failed to parse ${path.basename(filePath)}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function inspectDataDir(dataDir: string): DataDirInspection {
  const hasConductor = existsSync(path.join(dataDir, 'conductor'));
  const markerRes = readJsonSafe<NodeMarker>(path.join(dataDir, MARKER_FILE));
  const networkRes = readJsonSafe<NetworkDescriptorV2>(path.join(dataDir, NETWORK_FILE));
  const profileRes = readJsonSafe<ParticipantProfile>(path.join(dataDir, PROFILE_FILE));
  const pendingRes = readJsonSafe<PendingIdentity>(path.join(dataDir, PENDING_ID_FILE));

  const corruptedError =
    (!markerRes.ok && !markerRes.missing ? markerRes.error : undefined) ??
    (!networkRes.ok && !networkRes.missing ? networkRes.error : undefined) ??
    (!profileRes.ok && !profileRes.missing ? profileRes.error : undefined);

  return {
    hasConductor,
    marker: markerRes.ok ? markerRes.value : null,
    network: networkRes.ok ? networkRes.value : null,
    profile: profileRes.ok ? profileRes.value : null,
    pendingIdentity: pendingRes.ok ? pendingRes.value : null,
    corruptedError,
  };
}

/**
 * Checks whether `dataDir` is safe to bind to `descriptor` and `handle` BEFORE opening any conductor.
 * Mirrors `unyt/devnet/network-node.ts` directory-binding semantics so pre-canonical or cross-network
 * directories are left untouched.
 */
export function checkDirectoryBinding(
  dataDir: string,
  descriptor: NetworkDescriptorV2,
  handle?: string,
): { ok: true } | { ok: false; message: string } {
  const inspection = inspectDataDir(dataDir);
  if (inspection.corruptedError) {
    return { ok: false, message: inspection.corruptedError };
  }

  if (inspection.marker) {
    const m = inspection.marker;
    const expectedSha = descriptor.holohomes?.happSha256 ?? '';
    if (m.networkSeed !== descriptor.networkSeed || m.happSha256 !== expectedSha) {
      return {
        ok: false,
        message: `This data directory belongs to ${m.name} on another network or build (seed ${m.networkSeed}). Start with a new data directory to join ${descriptor.name}.`,
      };
    }
    if (handle && m.name !== handle) {
      return {
        ok: false,
        message: `This data directory is already bound to participant "${m.name}". Keep "${m.name}" or choose a new data directory.`,
      };
    }
    return { ok: true };
  }

  if (inspection.hasConductor) {
    return {
      ok: false,
      message: 'This data directory holds a conductor created before canonical builds (missing holohomes-node.json). Use a fresh data directory.',
    };
  }

  return { ok: true };
}

export function savePendingIdentity(dataDir: string, handle: string, displayName: string): PendingIdentity {
  mkdirSync(dataDir, { recursive: true });
  const record: PendingIdentity = {
    schema: 1,
    handle,
    displayName: displayName.trim() || handle,
    updatedAt: Date.now(),
  };
  writeFileSync(path.join(dataDir, PENDING_ID_FILE), JSON.stringify(record, null, 2), { mode: 0o600 });
  return record;
}

export function readLocalServicesConfig(
  dataDir: string,
  explicitPath?: string,
): { ok: true; services: LocalServiceConfigEntry[]; sourcePath: string | null } | { ok: false; error: string } {
  const targetPath = explicitPath ? path.resolve(explicitPath) : path.join(dataDir, LOCAL_SERVICES_FILE);
  if (!existsSync(targetPath)) {
    return { ok: true, services: [], sourcePath: null };
  }
  const res = readJsonSafe<LocalServicesConfigFile>(targetPath);
  if (!res.ok) {
    return { ok: false, error: res.error ?? `Failed to read ${path.basename(targetPath)}.` };
  }
  if (!res.value || typeof res.value !== 'object' || !Array.isArray(res.value.services)) {
    return { ok: false, error: `${path.basename(targetPath)} must contain a "services" array.` };
  }
  return { ok: true, services: res.value.services, sourcePath: targetPath };
}

export function persistJoinedParticipant(
  dataDir: string,
  params: {
    handle: string;
    displayName: string;
    agentPubKey: string;
    holohomesAppId: string;
    unytAppId: string;
    descriptor: NetworkDescriptorV2;
    services?: Record<string, PersistedServiceSummary>;
  },
): { marker: NodeMarker; profile: ParticipantProfile } {
  mkdirSync(dataDir, { recursive: true });
  const marker: NodeMarker = {
    schema: 1,
    name: params.handle,
    networkSeed: params.descriptor.networkSeed,
    bootstrapUrl: params.descriptor.bootstrapUrl,
    happSha256: params.descriptor.holohomes?.happSha256 ?? '',
    dnaIdentity: params.descriptor.holohomes?.dnaIdentity ?? null,
  };
  const existingProfile = readJsonSafe<ParticipantProfile>(path.join(dataDir, PROFILE_FILE));
  const now = Date.now();
  const profile: ParticipantProfile = {
    schema: 1,
    handle: params.handle,
    displayName: params.displayName.trim() || params.handle,
    agentPubKey: params.agentPubKey,
    holohomesAppId: params.holohomesAppId,
    unytAppId: params.unytAppId,
    networkName: params.descriptor.name,
    networkSeed: params.descriptor.networkSeed,
    ...(params.services
      ? { services: params.services }
      : existingProfile.ok && existingProfile.value.services
        ? { services: existingProfile.value.services }
        : {}),
    createdAt: existingProfile.ok ? existingProfile.value.createdAt : now,
    updatedAt: now,
  };

  writeFileSync(path.join(dataDir, MARKER_FILE), JSON.stringify(marker, null, 2));
  writeFileSync(path.join(dataDir, NETWORK_FILE), JSON.stringify(params.descriptor, null, 2));
  writeFileSync(path.join(dataDir, PROFILE_FILE), JSON.stringify(profile, null, 2), { mode: 0o600 });
  const pendingPath = path.join(dataDir, PENDING_ID_FILE);
  if (existsSync(pendingPath)) {
    try {
      unlinkSync(pendingPath);
    } catch {
      /* ignore cleanup errors */
    }
  }
  return { marker, profile };
}
