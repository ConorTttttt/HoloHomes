/**
 * Transport-agnostic optional service discovery and health evaluation for HoloHomes Standalone.
 *
 * Supports future optional application services (such as shared media distribution) regardless of
 * architecture:
 * - `holochain_cell`: additional Holochain app/role on the participant's conductor
 * - `native_service`: local or remote sidecar daemon (HTTP, WS, MoQ, QUIC, IPC)
 * - `external_provider`: one or more independent external provider endpoints
 * - `hybrid`: combination of multiple transport strategies
 * - `none`: explicitly unconfigured
 *
 * Does NOT implement media storage or assume any specific media architecture.
 */
import type { AppInfo } from '@holochain/client';
import { b64 } from '../../unyt/lib/transactor.ts';
import type {
  ExternalProviderTransport,
  HolochainCellTransport,
  NativeServiceTransport,
  NetworkDescriptorV2,
  ServiceMetadataValue,
  ServiceTransport,
} from './invite.ts';
import { readLocalServicesConfig } from './participant-store.ts';

export type ServiceCapability = 'media' | string;

export type ServiceComponentState =
  | 'not_configured'
  | 'discovering'
  | 'available'
  | 'connecting'
  | 'connected'
  | 'degraded'
  | 'disconnected'
  | 'incompatible'
  | 'unavailable';

export type ServiceSource =
  | 'network_descriptor'
  | 'local_config'
  | 'conductor_discovery'
  | 'runtime_registration'
  | 'none';

export interface OptionalServiceConfig {
  serviceId: string;
  capability: ServiceCapability;
  displayName?: string;
  required?: boolean;
  source: ServiceSource;
  transport: ServiceTransport;
  metadata?: Record<string, ServiceMetadataValue>;
}

export interface ServiceStatusRecord {
  serviceId: string;
  capability: ServiceCapability;
  displayName: string;
  required: boolean;
  source: ServiceSource;
  transport: ServiceTransport;
  state: ServiceComponentState;
  healthy: boolean;
  message: string;
  checkedAt: number;
  metadata?: Record<string, ServiceMetadataValue>;
}

export interface ServiceAppCredentialPayload {
  appId: string;
  token: number[];
  cells: Array<{
    role: string;
    cellId: [string, string];
    capSecret: number[];
    signingKey: number[];
    keyPair: { publicKey: number[]; privateKey: number[] };
  }>;
}

export interface ServiceConnectionDescriptor extends ServiceStatusRecord {
  holochainApp?: ServiceAppCredentialPayload;
  endpoints?: string[];
}

export interface ServiceDiscoveryContext {
  dataDir: string;
  servicesConfigPath?: string;
  network: NetworkDescriptorV2 | null;
  agentPubKey: string | null;
  installedApps: AppInfo[];
  /** The participant's own HoloHomes app, when provisioned. */
  participantAppId?: string | null;
  /** The media cell DNA hash the joined network expects (network.json `media.dnaHash`). */
  expectedMediaDnaHash?: string | null;
}

export interface ServiceDiscoveryAdapter {
  readonly id: string;
  discover(ctx: ServiceDiscoveryContext): Promise<OptionalServiceConfig[]>;
}

const SOURCE_PRECEDENCE: Record<ServiceSource, number> = {
  runtime_registration: 4,
  local_config: 3,
  conductor_discovery: 2,
  network_descriptor: 1,
  none: 0,
};

const HTTP_PROTOCOLS = new Set(['http:', 'https:']);
const ALLOWED_ENDPOINT_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:', 'moq:', 'quic:', 'ipc:', 'unix:']);

function defaultDisplayName(serviceId: string, capability: string): string {
  if (capability === 'media') return 'Optional media service';
  return serviceId;
}

function isValidUrlWithProtocols(raw: string, allowed: Set<string>): URL | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw);
    return allowed.has(parsed.protocol) ? parsed : null;
  } catch {
    return null;
  }
}

function hasProvisionedRole(app: AppInfo, roleName: string): boolean {
  const cells = app.cell_info?.[roleName];
  if (!Array.isArray(cells)) return false;
  return cells.some(c => c.type === 'provisioned');
}

function extractEndpoints(transport: ServiceTransport): string[] {
  if (transport.kind === 'native_service') {
    return transport.endpoint ? [transport.endpoint] : [];
  }
  if (transport.kind === 'external_provider') {
    return Array.isArray(transport.endpoints) ? transport.endpoints.filter(Boolean) : [];
  }
  if (transport.kind === 'hybrid') {
    const out: string[] = [];
    for (const sub of transport.transports) {
      out.push(...extractEndpoints(sub));
    }
    return out;
  }
  return [];
}

function extractHolochainCellTargets(transport: ServiceTransport): HolochainCellTransport[] {
  if (transport.kind === 'holochain_cell') return [transport];
  if (transport.kind === 'hybrid') {
    return transport.transports.filter(
      (t): t is HolochainCellTransport => t.kind === 'holochain_cell',
    );
  }
  return [];
}

/**
 * Discovers optional services advertised in the validated `network.json` descriptor.
 */
export class NetworkDescriptorServiceAdapter implements ServiceDiscoveryAdapter {
  readonly id = 'network_descriptor';

  async discover(ctx: ServiceDiscoveryContext): Promise<OptionalServiceConfig[]> {
    const advertised = ctx.network?.services;
    if (!advertised || typeof advertised !== 'object' || Array.isArray(advertised)) {
      return [];
    }
    const configs: OptionalServiceConfig[] = [];
    for (const [serviceId, entry] of Object.entries(advertised)) {
      if (!entry || typeof entry !== 'object' || !entry.capability || !entry.transport) continue;
      configs.push({
        serviceId,
        capability: entry.capability,
        displayName: entry.displayName,
        required: Boolean(entry.required),
        source: 'network_descriptor',
        transport: entry.transport,
        metadata: entry.metadata,
      });
    }
    return configs;
  }
}

/**
 * Discovers optional services configured locally via `<dataDir>/services.json` or `--services-config`.
 */
export class LocalServiceConfigAdapter implements ServiceDiscoveryAdapter {
  readonly id = 'local_config';

  async discover(ctx: ServiceDiscoveryContext): Promise<OptionalServiceConfig[]> {
    const res = readLocalServicesConfig(ctx.dataDir, ctx.servicesConfigPath);
    if (!res.ok) {
      throw new Error(res.error);
    }
    return res.services
      .filter(s => Boolean(s && typeof s.serviceId === 'string' && s.serviceId.trim() && s.capability && s.transport))
      .map(s => ({
        serviceId: s.serviceId.trim(),
        capability: s.capability,
        displayName: s.displayName,
        required: Boolean(s.required),
        source: 'local_config',
        transport: s.transport,
        metadata: s.metadata,
      }));
  }
}

/**
 * Checks installed Holochain conductor apps for optional service cells (never treats them as foreign
 * core apps) when advertised via `holochain_cell` or matching conventional non-core media app names.
 */
export class ConductorOptionalCellAdapter implements ServiceDiscoveryAdapter {
  readonly id = 'conductor_discovery';

  async discover(ctx: ServiceDiscoveryContext): Promise<OptionalServiceConfig[]> {
    const configs: OptionalServiceConfig[] = [];
    const seenIds = new Set<string>();

    const checkApp = (
      serviceId: string,
      capability: string,
      displayName: string | undefined,
      appId: string,
      roleName: string,
      dnaHash: string | undefined,
      sameAgentKey: boolean | undefined,
      required: boolean | undefined,
      metadata: Record<string, ServiceMetadataValue> | undefined,
    ) => {
      if (seenIds.has(serviceId)) return;
      const app = ctx.installedApps.find(a => a.installed_app_id === appId);
      if (!app || !hasProvisionedRole(app, roleName)) return;
      seenIds.add(serviceId);
      configs.push({
        serviceId,
        capability,
        displayName,
        required: Boolean(required),
        source: 'conductor_discovery',
        transport: {
          kind: 'holochain_cell',
          appId,
          roleName,
          ...(dnaHash ? { dnaHash } : {}),
          ...(sameAgentKey !== undefined ? { sameAgentKey } : {}),
        },
        metadata,
      });
    };

    const advertised = ctx.network?.services;
    if (advertised && typeof advertised === 'object' && !Array.isArray(advertised)) {
      for (const [serviceId, entry] of Object.entries(advertised)) {
        if (!entry?.transport) continue;
        for (const target of extractHolochainCellTargets(entry.transport)) {
          checkApp(
            serviceId,
            entry.capability,
            entry.displayName,
            target.appId,
            target.roleName,
            target.dnaHash,
            target.sameAgentKey,
            entry.required,
            entry.metadata,
          );
        }
      }
    }

    // Read local configs too so installed optional cells show up under conductor_discovery if needed.
    const local = readLocalServicesConfig(ctx.dataDir, ctx.servicesConfigPath);
    if (local.ok) {
      for (const entry of local.services) {
        for (const target of extractHolochainCellTargets(entry.transport)) {
          checkApp(
            entry.serviceId,
            entry.capability,
            entry.displayName,
            target.appId,
            target.roleName,
            target.dnaHash,
            target.sameAgentKey,
            entry.required,
            entry.metadata,
          );
        }
      }
    }

    // Reconcile with docs/MEDIA_LAUNCHER_INTERFACE.md: auto-discover an optional provisioned
    // `media` role on any installed HoloHomes app without hardcoding a media DNA hash.
    // The expected media DNA hash comes from the joined network's descriptor, so another media version is
    // reported as incompatible rather than used.
    for (const app of ctx.installedApps) {
      if (!app.installed_app_id.startsWith('holohomes-')) continue;
      if (!hasProvisionedRole(app, 'media')) continue;
      checkApp(
        'holohomes-media-role',
        'media',
        'Shared media cell',
        app.installed_app_id,
        'media',
        ctx.expectedMediaDnaHash ?? undefined,
        true,
        false,
        { role: 'media', writeLaneIsolated: true },
      );
    }
    // The network offers shared media but this participant's app was installed without the media role
    // (before media, or from the rentals-only bundle). Reported, never "repaired" by reinstalling.
    const own = ctx.participantAppId ? ctx.installedApps.find(a => a.installed_app_id === ctx.participantAppId) : undefined;
    if (ctx.expectedMediaDnaHash && own && !hasProvisionedRole(own, 'media') && !seenIds.has('holohomes-media-role')) {
      seenIds.add('holohomes-media-role');
      configs.push({
        serviceId: 'holohomes-media-role',
        capability: 'media',
        displayName: 'Shared media cell',
        required: false,
        source: 'conductor_discovery',
        transport: { kind: 'holochain_cell', appId: own.installed_app_id, roleName: 'media', dnaHash: ctx.expectedMediaDnaHash, sameAgentKey: true },
        metadata: { role: 'media', writeLaneIsolated: true, mediaCondition: 'role_absent' },
      });
    }

    return configs;
  }
}

interface TransportProbeResult {
  state: ServiceComponentState;
  healthy: boolean;
  message: string;
}

async function probeNativeService(transport: NativeServiceTransport): Promise<TransportProbeResult> {
  const parsed = isValidUrlWithProtocols(transport.endpoint, ALLOWED_ENDPOINT_PROTOCOLS);
  if (!parsed) {
    return {
      state: 'incompatible',
      healthy: false,
      message: `Invalid native service endpoint (${transport.endpoint || 'empty'}).`,
    };
  }

  if (!HTTP_PROTOCOLS.has(parsed.protocol)) {
    return {
      state: 'available',
      healthy: true,
      message: `Native service endpoint configured (${transport.protocol}).`,
    };
  }

  const healthPath = transport.healthPath ?? '/health';
  const normalizedPath = healthPath.startsWith('/') ? healthPath : `/${healthPath}`;
  const healthUrl = `${transport.endpoint.replace(/\/+$/, '')}${normalizedPath}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    const res = await fetch(healthUrl, { signal: controller.signal });
    if (res.ok) {
      return {
        state: 'available',
        healthy: true,
        message: 'Native service responded to health check.',
      };
    }
    return {
      state: 'unavailable',
      healthy: false,
      message: `Native service health check returned HTTP ${res.status}.`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      state: 'unavailable',
      healthy: false,
      message: `Native service is currently unreachable (${msg}).`,
    };
  } finally {
    clearTimeout(timer);
  }
}

function probeExternalProvider(transport: ExternalProviderTransport): TransportProbeResult {
  const endpoints = Array.isArray(transport.endpoints) ? transport.endpoints : [];
  if (endpoints.length === 0) {
    return {
      state: 'unavailable',
      healthy: false,
      message: 'External provider has no configured endpoints.',
    };
  }
  const valid = endpoints.filter(ep => isValidUrlWithProtocols(ep, ALLOWED_ENDPOINT_PROTOCOLS) !== null);
  if (valid.length === 0) {
    return {
      state: 'incompatible',
      healthy: false,
      message: 'External provider endpoints are not valid URLs.',
    };
  }
  if (valid.length < endpoints.length) {
    return {
      state: 'degraded',
      healthy: true,
      message: `${valid.length} of ${endpoints.length} provider endpoints are valid.`,
    };
  }
  return {
    state: 'available',
    healthy: true,
    message: `${valid.length} external provider endpoint${valid.length === 1 ? '' : 's'} configured.`,
  };
}

function probeHolochainCell(
  transport: HolochainCellTransport,
  ctx: ServiceDiscoveryContext,
): TransportProbeResult {
  const app = ctx.installedApps.find(a => a.installed_app_id === transport.appId);
  if (!app) {
    return {
      state: 'unavailable',
      healthy: false,
      message: `Optional Holochain app "${transport.appId}" is not installed on this conductor.`,
    };
  }
  if (!hasProvisionedRole(app, transport.roleName)) {
    return {
      state: 'unavailable',
      healthy: false,
      message: `Role "${transport.roleName}" is not provisioned in "${transport.appId}".`,
    };
  }
  if (transport.sameAgentKey !== false && ctx.agentPubKey) {
    const appKey = b64(app.agent_pub_key);
    if (appKey !== ctx.agentPubKey) {
      return {
        state: 'incompatible',
        healthy: false,
        message: `Optional app "${transport.appId}" uses a different agent key than this participant.`,
      };
    }
  }
  if (transport.dnaHash) {
    const provisioned = app.cell_info[transport.roleName].find(c => c.type === 'provisioned');
    if (provisioned && provisioned.type === 'provisioned') {
      const actualDna = b64(provisioned.value.cell_id[0]);
      if (actualDna !== transport.dnaHash) {
        return {
          state: 'incompatible',
          healthy: false,
          message: `Optional app "${transport.appId}" DNA hash does not match the advertised hash.`,
        };
      }
    }
  }
  return {
    state: 'available',
    healthy: true,
    message: `Holochain cell "${transport.appId}/${transport.roleName}" is installed and ready.`,
  };
}

async function probeSingleTransport(
  transport: HolochainCellTransport | NativeServiceTransport | ExternalProviderTransport,
  ctx: ServiceDiscoveryContext,
): Promise<TransportProbeResult> {
  if (transport.kind === 'holochain_cell') {
    return probeHolochainCell(transport, ctx);
  }
  if (transport.kind === 'native_service') {
    return probeNativeService(transport);
  }
  return probeExternalProvider(transport);
}

async function probeService(config: OptionalServiceConfig, ctx: ServiceDiscoveryContext): Promise<TransportProbeResult> {
  if (config.transport.kind === 'none') {
    return {
      state: 'not_configured',
      healthy: true,
      message: 'Service is explicitly disabled / not configured.',
    };
  }
  if (config.transport.kind === 'hybrid') {
    const subTransports = config.transport.transports;
    if (!Array.isArray(subTransports) || subTransports.length === 0) {
      return {
        state: 'unavailable',
        healthy: false,
        message: 'Hybrid service configuration has no transports.',
      };
    }
    const results = await Promise.all(subTransports.map(t => probeSingleTransport(t, ctx)));
    const healthyCount = results.filter(r => r.healthy).length;
    if (healthyCount === results.length) {
      return {
        state: 'available',
        healthy: true,
        message: `All ${results.length} configured transports are available.`,
      };
    }
    if (healthyCount > 0) {
      return {
        state: 'degraded',
        healthy: true,
        message: `${healthyCount} of ${results.length} transports are available.`,
      };
    }
    return {
      state: 'unavailable',
      healthy: false,
      message: results[0]?.message ?? 'No hybrid service transports are currently available.',
    };
  }
  return probeSingleTransport(config.transport, ctx);
}

export class OptionalServiceRegistry {
  private readonly adapters: ServiceDiscoveryAdapter[];
  private readonly runtimeServices = new Map<string, OptionalServiceConfig>();
  private lastStatuses: ServiceStatusRecord[] = [];
  private lastErrors: string[] = [];

  constructor(customAdapters?: ServiceDiscoveryAdapter[]) {
    this.adapters = customAdapters ?? [
      new NetworkDescriptorServiceAdapter(),
      new LocalServiceConfigAdapter(),
      new ConductorOptionalCellAdapter(),
    ];
  }

  registerRuntimeService(config: Omit<OptionalServiceConfig, 'source'>): void {
    if (!config.serviceId?.trim()) {
      throw new Error('serviceId is required to register a runtime service.');
    }
    this.runtimeServices.set(config.serviceId.trim(), {
      ...config,
      serviceId: config.serviceId.trim(),
      required: Boolean(config.required),
      source: 'runtime_registration',
    });
  }

  unregisterRuntimeService(serviceId: string): boolean {
    return this.runtimeServices.delete(serviceId);
  }

  getDiscoveryErrors(): string[] {
    return [...this.lastErrors];
  }

  async discoverAll(ctx: ServiceDiscoveryContext): Promise<ServiceStatusRecord[]> {
    const merged = new Map<string, OptionalServiceConfig>();
    const errors: string[] = [];

    const consider = (cfg: OptionalServiceConfig) => {
      const existing = merged.get(cfg.serviceId);
      if (!existing || SOURCE_PRECEDENCE[cfg.source] >= SOURCE_PRECEDENCE[existing.source]) {
        merged.set(cfg.serviceId, cfg);
      }
    };

    for (const adapter of this.adapters) {
      try {
        const discovered = await adapter.discover(ctx);
        for (const cfg of discovered) {
          consider(cfg);
        }
      } catch (err) {
        errors.push(`Adapter "${adapter.id}" failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    for (const cfg of this.runtimeServices.values()) {
      consider(cfg);
    }

    const now = Date.now();
    const statuses: ServiceStatusRecord[] = [];
    for (const cfg of merged.values()) {
      let probe: TransportProbeResult;
      try {
        probe = await probeService(cfg, ctx);
      } catch (err) {
        probe = {
          state: 'unavailable',
          healthy: false,
          message: err instanceof Error ? err.message : String(err),
        };
      }
      statuses.push({
        serviceId: cfg.serviceId,
        capability: cfg.capability,
        displayName: cfg.displayName ?? defaultDisplayName(cfg.serviceId, cfg.capability),
        required: Boolean(cfg.required),
        source: cfg.source,
        transport: cfg.transport,
        state: probe.state,
        healthy: probe.healthy,
        message: probe.message,
        checkedAt: now,
        metadata: cfg.metadata,
      });
    }

    statuses.sort((a, b) => a.serviceId.localeCompare(b.serviceId));
    this.lastStatuses = statuses;
    this.lastErrors = errors;
    return this.listServices();
  }

  listServices(): ServiceStatusRecord[] {
    return this.lastStatuses.map(s => ({ ...s }));
  }

  /** Refines a discovered service's status with facts only the launcher has (e.g. media peers). */
  annotate(serviceId: string, patch: Partial<Pick<ServiceStatusRecord, 'state' | 'healthy' | 'message' | 'metadata'>>): void {
    const i = this.lastStatuses.findIndex(s => s.serviceId === serviceId);
    if (i < 0) return;
    const prev = this.lastStatuses[i];
    this.lastStatuses[i] = { ...prev, ...patch, metadata: { ...(prev.metadata ?? {}), ...(patch.metadata ?? {}) } };
  }

  getMediaStatus(): ServiceStatusRecord {
    const media = this.lastStatuses.find(s => s.capability === 'media');
    if (media) return { ...media };
    return {
      serviceId: 'media',
      capability: 'media',
      displayName: 'Optional media service',
      required: false,
      source: 'none',
      transport: { kind: 'none' },
      state: 'not_configured',
      healthy: true,
      message: 'No optional media service configured. Core stays and Travel Wallet work independently.',
      checkedAt: Date.now(),
    };
  }

  async buildServiceConnection(
    serviceId: string,
    ctx: ServiceDiscoveryContext,
    issueAppPayload: (app: AppInfo) => Promise<ServiceAppCredentialPayload>,
  ): Promise<ServiceConnectionDescriptor> {
    const record = this.lastStatuses.find(s => s.serviceId === serviceId);
    if (!record) {
      throw new Error(`Optional service "${serviceId}" is not registered or discovered.`);
    }

    const endpoints = extractEndpoints(record.transport);
    const descriptor: ServiceConnectionDescriptor = {
      ...record,
      ...(endpoints.length > 0 ? { endpoints } : {}),
    };

    const cellTargets = extractHolochainCellTargets(record.transport);
    for (const target of cellTargets) {
      const app = ctx.installedApps.find(a => a.installed_app_id === target.appId);
      if (!app || !hasProvisionedRole(app, target.roleName)) continue;
      if (target.sameAgentKey !== false && ctx.agentPubKey && b64(app.agent_pub_key) !== ctx.agentPubKey) {
        descriptor.state = 'incompatible';
        descriptor.healthy = false;
        descriptor.message = `Optional app "${target.appId}" uses a different agent key than this participant.`;
        break;
      }
      try {
        descriptor.holochainApp = await issueAppPayload(app);
        break;
      } catch (err) {
        descriptor.state = descriptor.endpoints && descriptor.endpoints.length > 0 ? 'degraded' : 'unavailable';
        descriptor.healthy = descriptor.state === 'degraded';
        descriptor.message = `Could not issue session credentials for "${target.appId}": ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    return descriptor;
  }
}
