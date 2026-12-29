/**
 * The optional shared-media part of a HoloHomes network (docs/MEDIA_PROVIDER_GUIDE.md,
 * docs/MEDIA_LAUNCHER_INTERFACE.md): reading verified media artefacts, installing a media-only
 * availability provider, and reporting its readiness and storage.
 *
 * Media is never needed for bookings or payments: none of this touches the rentals or Unyt cells,
 * and the provider bundle has no rentals role at all, so a provider holds no listings, bookings,
 * private messages or arrival information, and holds no escrow key.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { AdminWebsocket, AppInfo, AppWebsocket } from '@holochain/client';
import { cellIdForRole, connectApp, installApp } from './conductor.ts';
import { b64, type B64 } from './transactor.ts';

export const MEDIA_ROLE = 'media';

/** The `media` block of network.json (schema 2, optional: absent on networks without shared media). */
export interface NetworkMediaDescriptor {
  schema: 1;
  roleName: typeof MEDIA_ROLE;
  required: false;
  experimental: true;
  /** The media DNA identity (no seed), from the verified media manifest. */
  dnaIdentity: B64;
  /** The media cell DNA hash on this network: the identity modified by the network seed. */
  dnaHash: B64;
  /** sha256 of the combined rentals+media hApp participants install. */
  happSha256: string;
  /** sha256 of the media-only provider hApp. */
  providerHappSha256: string;
}

export interface MediaArtefacts {
  dir: string;
  combinedHapp: string;
  providerHapp: string;
  combinedSha256: string;
  providerSha256: string;
  dnaIdentity: B64;
  rentalsDnaIdentity: B64;
}

const sha256File = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

/**
 * Reads a build directory's media artefacts (scripts/media-release.mjs stage) and checks every
 * checksum against its media manifest. The manifest's role hashes were computed from the bundles
 * at build time and checked against the experimental identity by `media-release.mjs verify`.
 */
export function readMediaArtefacts(dir: string): MediaArtefacts {
  const manifestFile = path.join(dir, 'media-manifest.json');
  if (!existsSync(manifestFile)) throw new Error(`no media manifest at ${manifestFile}: build with npm run build:canonical`);
  const m = JSON.parse(readFileSync(manifestFile, 'utf8'));
  const combinedHapp = path.join(dir, m.combinedHapp?.file ?? 'holo_airbnb_media.happ');
  const providerHapp = path.join(dir, m.providerHapp?.file ?? 'holo_airbnb_media_provider.happ');
  for (const f of [combinedHapp, providerHapp]) if (!existsSync(f)) throw new Error(`missing ${f}`);
  const combinedSha256 = sha256File(combinedHapp);
  const providerSha256 = sha256File(providerHapp);
  if (combinedSha256 !== m.combinedHapp.sha256) throw new Error(`${combinedHapp} (sha256 ${combinedSha256}) is not the one its media manifest describes (${m.combinedHapp.sha256})`);
  if (providerSha256 !== m.providerHapp?.sha256) throw new Error(`${providerHapp} (sha256 ${providerSha256}) is not the one its media manifest describes (${m.providerHapp?.sha256})`);
  const roles = m.combinedHapp.roles as { role: string; dnaHash: B64 }[];
  const rentals = roles.find(r => r.role === 'rentals');
  const media = roles.find(r => r.role === MEDIA_ROLE);
  if (!rentals || !media || roles.length !== 2) throw new Error(`the combined hApp must have exactly the roles rentals and media (has ${roles.map(r => r.role).join(', ')})`);
  if (media.dnaHash !== m.dna.hash) throw new Error(`combined hApp media role ${media.dnaHash} is not the media DNA ${m.dna.hash}`);
  return { dir, combinedHapp, providerHapp, combinedSha256, providerSha256, dnaIdentity: m.dna.hash, rentalsDnaIdentity: rentals.dnaHash };
}

/** Installs (or finds) a media-only provider app on this conductor, on the network's seed. */
export async function installMediaProvider(
  admin: AdminWebsocket,
  opts: { appId: string; providerHapp: string; networkSeed: string; agentKey?: Uint8Array },
): Promise<{ info: AppInfo; dnaHash: B64 }> {
  const existing = (await admin.listApps({})).find(a => a.installed_app_id === opts.appId);
  const info =
    existing ??
    (await installApp(admin, {
      appId: opts.appId,
      happPath: opts.providerHapp,
      agentKey: (opts.agentKey ?? (await admin.generateAgentPubKey())) as never,
      networkSeed: opts.networkSeed,
      seedRoles: [MEDIA_ROLE],
    }));
  if (Object.keys(info.cell_info).join(',') !== MEDIA_ROLE) {
    throw new Error(`${opts.appId} is not a media-only provider app (roles ${Object.keys(info.cell_info).join(', ')}); it is left untouched`);
  }
  return { info, dnaHash: b64(cellIdForRole(info, MEDIA_ROLE)[0]) };
}

export interface MediaProviderStatus {
  schema: 1;
  checkedAt: string;
  appId: string;
  agent: B64;
  dnaHash: B64;
  /** The media cell answered a zome call (has_chunks([])). */
  cellReady: boolean;
  /** Peers this conductor currently knows on the media DNA (including itself). */
  knownPeers: number | null;
  /** The conductor's own storage report for the media DNA, in bytes. */
  storage: { dhtBytes: number; dhtBytesOnDisk: number; authoredBytes: number; cacheBytes: number } | null;
  /** Ready to serve: the cell answers and at least one other peer is known. */
  ready: boolean;
  limitations: string[];
}

export const PROVIDER_LIMITATIONS = [
  'Holds what this conductor has replicated under its storage arc; no replica count is enforced or guaranteed.',
  'A photograph is retrievable only while at least one peer holding it is online.',
  'Storage grows with every published photograph and is not reclaimed when a host removes a gallery reference.',
];

/** A point-in-time readiness and storage report for a provider app. */
export async function mediaProviderStatus(admin: AdminWebsocket, appPort: number, appId: string, client?: AppWebsocket): Promise<MediaProviderStatus> {
  const info = (await admin.listApps({})).find(a => a.installed_app_id === appId);
  if (!info) throw new Error(`no app ${appId}`);
  const cellId = cellIdForRole(info, MEDIA_ROLE);
  const dnaHash = b64(cellId[0]);
  const ws = client ?? (await connectApp(admin, appPort, appId));
  let cellReady = false;
  try {
    await ws.callZome({ role_name: MEDIA_ROLE, zome_name: 'media', fn_name: 'has_chunks', payload: [] });
    cellReady = true;
  } catch {
    cellReady = false;
  }
  let knownPeers: number | null = null;
  try {
    knownPeers = (await admin.agentInfo({ dna_hashes: [cellId[0]] })).length;
  } catch {
    knownPeers = null;
  }
  let storage: MediaProviderStatus['storage'] = null;
  try {
    // Storage blobs name the apps using a DNA, not the DNA: a media-only provider app uses exactly one.
    const blob = (await admin.storageInfo()).blobs.find(b => b.type === 'dna' && b.value.used_by.length === 1 && b.value.used_by[0] === appId);
    if (blob) {
      const v = blob.value;
      storage = { dhtBytes: v.dht_data_size, dhtBytesOnDisk: v.dht_data_size_on_disk, authoredBytes: v.authored_data_size, cacheBytes: v.cache_data_size };
    }
  } catch {
    storage = null;
  }
  return {
    schema: 1,
    checkedAt: new Date().toISOString(),
    appId,
    agent: b64(info.agent_pub_key),
    dnaHash,
    cellReady,
    knownPeers,
    storage,
    ready: cellReady && (knownPeers ?? 0) > 1,
    limitations: PROVIDER_LIMITATIONS,
  };
}
