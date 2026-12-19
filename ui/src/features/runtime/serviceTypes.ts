/**
 * Frontend transport-agnostic types for optional application services and separated
 * launcher/participant component readiness.
 *
 * Designed so future optional services (such as shared media distribution) can plug in
 * regardless of whether the chosen architecture uses a Holochain cell, a native service,
 * independent external providers, or a hybrid of these—without rewriting onboarding.
 */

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
  capability: ServiceCapability;
  displayName?: string;
  required?: boolean;
  transport: Exclude<ServiceTransport, NoneServiceTransport>;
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

export interface ServiceConnectionDescriptor extends ServiceStatusRecord {
  holochainApp?: ServiceAppCredentialPayload;
  endpoints?: string[];
}

export type ApplicationReadinessOverall =
  | 'ready'
  | 'ready_with_degraded_optional_services'
  | 'synchronising'
  | 'setup_required'
  | 'blocked';

export interface ApplicationReadinessState {
  overall: ApplicationReadinessOverall;
  coreAppReady: boolean;
  identityReady: boolean;
  networkJoined: boolean;
  walletReady: boolean;
  settlementReady: boolean;
  optionalServicesReady: boolean;
  degradedOptionalServices: string[];
  summary: string;
}

export interface ComponentDiagnosticItem {
  component: 'holohomes' | 'identity' | 'wallet' | 'media' | 'network' | 'optional_service';
  id: string;
  label: string;
  status: string;
  tone: 'ok' | 'warn' | 'error' | 'neutral';
  required: boolean;
  message: string;
}

export interface OptionalServiceClientHandle<TClient = unknown> {
  readonly serviceId: string;
  readonly capability: ServiceCapability;
  readonly client: TClient;
  readonly transport: ServiceTransport;
  disconnect(): Promise<void> | void;
}

export interface OptionalServiceConnectContext {
  appPort?: number;
  agentPubKey?: string | null;
  authoriseHolochainApp?: (app: ServiceAppCredentialPayload) => void;
}

/**
 * Plug-in connector interface implemented by future optional service integrations
 * (e.g. shared media distribution). Registered on `ApplicationServiceRegistry` by capability.
 */
export interface OptionalServiceConnector<TClient = unknown> {
  readonly capability: ServiceCapability;
  supports(transport: ServiceTransport): boolean;
  connect(
    descriptor: ServiceConnectionDescriptor,
    ctx: OptionalServiceConnectContext,
  ): Promise<OptionalServiceClientHandle<TClient>>;
}

export function formatTransportKindLabel(transport: ServiceTransport): string {
  switch (transport.kind) {
    case 'holochain_cell':
      return `Holochain cell (${transport.roleName})`;
    case 'native_service':
      return `Native service (${transport.protocol})`;
    case 'external_provider':
      return transport.providerName
        ? `External provider (${transport.providerName})`
        : `External provider (${transport.protocol})`;
    case 'hybrid':
      return `Hybrid (${transport.transports.map(t => t.kind.replace(/_/g, ' ')).join(' + ')})`;
    case 'none':
      return 'Not configured';
  }
}
