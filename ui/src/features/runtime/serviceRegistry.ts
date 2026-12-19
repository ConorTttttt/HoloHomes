/**
 * Frontend registry for discovering, tracking, and connecting optional application services.
 *
 * Isolates optional service failures so they never throw into core HoloHomes browsing,
 * participant identity, standalone wallet provisioning, or Unyt escrow settlement.
 */
import type {
  OptionalServiceClientHandle,
  OptionalServiceConnectContext,
  OptionalServiceConnector,
  ServiceAppCredentialPayload,
  ServiceCapability,
  ServiceConnectionDescriptor,
  ServiceStatusRecord,
} from './serviceTypes';

export interface ServiceDiscoveryBridge {
  listServices?(): Promise<ServiceStatusRecord[]>;
  refreshServices?(): Promise<ServiceStatusRecord[]>;
  connectService?(serviceId: string): Promise<ServiceConnectionDescriptor>;
}

export interface ApplicationServiceRegistryOptions {
  authoriseHolochainApp?: (app: ServiceAppCredentialPayload) => void;
  getAppPort?: () => number | undefined;
  getAgentPubKey?: () => string | null;
}

export class ApplicationServiceRegistry {
  private readonly services = new Map<string, ServiceConnectionDescriptor>();
  private readonly connectors = new Map<ServiceCapability, OptionalServiceConnector[]>();
  private readonly handles = new Map<string, OptionalServiceClientHandle>();
  private readonly listeners = new Set<(services: ServiceStatusRecord[]) => void>();
  private readonly options: ApplicationServiceRegistryOptions;

  constructor(options: ApplicationServiceRegistryOptions = {}) {
    this.options = options;
  }

  subscribe(listener: (services: ServiceStatusRecord[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snapshot = this.listServices();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  listServices(): ServiceStatusRecord[] {
    return Array.from(this.services.values())
      .map(({ holochainApp: _app, endpoints: _eps, ...status }) => ({ ...status }))
      .sort((a, b) => a.serviceId.localeCompare(b.serviceId));
  }

  getService(serviceId: string): ServiceStatusRecord | null {
    const entry = this.services.get(serviceId);
    if (!entry) return null;
    const { holochainApp: _app, endpoints: _eps, ...status } = entry;
    return { ...status };
  }

  getServicesByCapability(capability: ServiceCapability): ServiceStatusRecord[] {
    return this.listServices().filter(s => s.capability === capability);
  }

  getActiveHandle<TClient = unknown>(serviceId: string): OptionalServiceClientHandle<TClient> | null {
    return (this.handles.get(serviceId) as OptionalServiceClientHandle<TClient> | undefined) ?? null;
  }

  syncStatuses(records: ServiceStatusRecord[] | undefined | null): ServiceStatusRecord[] {
    if (!Array.isArray(records)) return this.listServices();
    const incomingIds = new Set<string>();
    for (const record of records) {
      incomingIds.add(record.serviceId);
      const prev = this.services.get(record.serviceId);
      // Preserve active connected state if the service already has an open client handle and
      // backend still reports it healthy/available.
      const keepConnected =
        this.handles.has(record.serviceId) && record.healthy && record.state === 'available';
      this.services.set(record.serviceId, {
        ...prev,
        ...record,
        state: keepConnected ? 'connected' : record.state,
      });
    }
    for (const [id] of this.services) {
      const existing = this.services.get(id);
      if (existing && existing.source !== 'runtime_registration' && !incomingIds.has(id)) {
        this.services.delete(id);
      }
    }
    this.emit();
    return this.listServices();
  }

  syncConnectionDescriptors(descriptors: ServiceConnectionDescriptor[] | undefined | null): ServiceStatusRecord[] {
    if (!Array.isArray(descriptors)) return this.listServices();
    for (const desc of descriptors) {
      this.services.set(desc.serviceId, { ...desc });
    }
    this.emit();
    return this.listServices();
  }

  registerService(record: ServiceStatusRecord | ServiceConnectionDescriptor): ServiceStatusRecord {
    this.services.set(record.serviceId, { ...record });
    this.emit();
    return this.getService(record.serviceId)!;
  }

  registerConnector<TClient = unknown>(connector: OptionalServiceConnector<TClient>): () => void {
    const list = this.connectors.get(connector.capability) ?? [];
    list.push(connector as OptionalServiceConnector);
    this.connectors.set(connector.capability, list);
    return () => {
      const current = this.connectors.get(connector.capability);
      if (!current) return;
      const next = current.filter(c => c !== connector);
      if (next.length === 0) {
        this.connectors.delete(connector.capability);
      } else {
        this.connectors.set(connector.capability, next);
      }
    };
  }

  async discoverFromBridge(bridge: ServiceDiscoveryBridge | null, refresh = false): Promise<ServiceStatusRecord[]> {
    if (!bridge) return this.listServices();
    const fn = refresh && bridge.refreshServices ? bridge.refreshServices : bridge.listServices;
    if (!fn) return this.listServices();
    try {
      const discovered = await fn.call(bridge);
      return this.syncStatuses(discovered);
    } catch {
      return this.listServices();
    }
  }

  async connectService<TClient = unknown>(
    serviceId: string,
    bridge?: ServiceDiscoveryBridge | null,
  ): Promise<OptionalServiceClientHandle<TClient> | null> {
    const existingHandle = this.handles.get(serviceId);
    if (existingHandle) {
      return existingHandle as OptionalServiceClientHandle<TClient>;
    }

    let descriptor = this.services.get(serviceId);
    if (!descriptor && bridge?.connectService) {
      try {
        descriptor = await bridge.connectService(serviceId);
        this.services.set(serviceId, descriptor);
      } catch (err) {
        this.services.set(serviceId, {
          serviceId,
          capability: 'unknown',
          displayName: serviceId,
          required: false,
          source: 'none',
          transport: { kind: 'none' },
          state: 'unavailable',
          healthy: false,
          message: err instanceof Error ? err.message : String(err),
          checkedAt: Date.now(),
        });
        this.emit();
        return null;
      }
    }

    if (!descriptor) return null;

    if (bridge?.connectService && descriptor.transport.kind !== 'none' && !descriptor.holochainApp) {
      try {
        const refreshed = await bridge.connectService(serviceId);
        descriptor = { ...descriptor, ...refreshed };
        this.services.set(serviceId, descriptor);
      } catch (err) {
        this.services.set(serviceId, {
          ...descriptor,
          state: 'unavailable',
          healthy: false,
          message: err instanceof Error ? err.message : String(err),
          checkedAt: Date.now(),
        });
        this.emit();
        return null;
      }
    }

    const candidates = this.connectors.get(descriptor.capability) ?? [];
    const connector = candidates.find(c => c.supports(descriptor!.transport));
    if (!connector) {
      return null;
    }

    this.services.set(serviceId, {
      ...descriptor,
      state: 'connecting',
      checkedAt: Date.now(),
    });
    this.emit();

    const ctx: OptionalServiceConnectContext = {
      appPort: this.options.getAppPort?.(),
      agentPubKey: this.options.getAgentPubKey?.() ?? null,
      authoriseHolochainApp: this.options.authoriseHolochainApp,
    };

    try {
      if (descriptor.holochainApp && ctx.authoriseHolochainApp) {
        ctx.authoriseHolochainApp(descriptor.holochainApp);
      }
      const handle = await connector.connect(descriptor, ctx);
      this.handles.set(serviceId, handle);
      this.services.set(serviceId, {
        ...descriptor,
        state: 'connected',
        healthy: true,
        message: `${descriptor.displayName} connected.`,
        checkedAt: Date.now(),
      });
      this.emit();
      return handle as OptionalServiceClientHandle<TClient>;
    } catch (err) {
      this.services.set(serviceId, {
        ...descriptor,
        state: descriptor.transport.kind === 'hybrid' ? 'degraded' : 'unavailable',
        healthy: descriptor.transport.kind === 'hybrid',
        message: `Optional service failed to connect: ${err instanceof Error ? err.message : String(err)}`,
        checkedAt: Date.now(),
      });
      this.emit();
      return null;
    }
  }

  async connectCapability<TClient = unknown>(
    capability: ServiceCapability,
    bridge?: ServiceDiscoveryBridge | null,
  ): Promise<OptionalServiceClientHandle<TClient> | null> {
    const matches = this.getServicesByCapability(capability);
    for (const svc of matches) {
      const handle = await this.connectService<TClient>(svc.serviceId, bridge);
      if (handle) return handle;
    }
    return null;
  }

  async disconnectService(serviceId: string): Promise<void> {
    const handle = this.handles.get(serviceId);
    if (handle) {
      this.handles.delete(serviceId);
      try {
        await handle.disconnect();
      } catch {
        /* ignore disconnect errors from optional services */
      }
    }
    const existing = this.services.get(serviceId);
    if (existing && existing.state === 'connected') {
      this.services.set(serviceId, {
        ...existing,
        state: 'disconnected',
        healthy: false,
        message: `${existing.displayName} disconnected (core app unaffected).`,
        checkedAt: Date.now(),
      });
      this.emit();
    }
  }

  async disconnectAll(): Promise<void> {
    const ids = Array.from(this.handles.keys());
    for (const id of ids) {
      await this.disconnectService(id);
    }
  }
}
