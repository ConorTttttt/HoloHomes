import type { WalletConnectionStatusType } from './walletTypes';
import type {
  AdvertisedServiceDescriptor,
  ApplicationReadinessState,
  ComponentDiagnosticItem,
  ServiceComponentState,
  ServiceConnectionDescriptor,
  ServiceStatusRecord,
} from '../runtime/serviceTypes';

export type {
  AdvertisedServiceDescriptor,
  ApplicationReadinessOverall,
  ApplicationReadinessState,
  ComponentDiagnosticItem,
  ExternalProviderTransport,
  HolochainCellTransport,
  HybridServiceTransport,
  NativeServiceTransport,
  NoneServiceTransport,
  OptionalServiceClientHandle,
  OptionalServiceConnectContext,
  OptionalServiceConnector,
  ServiceAppCredentialPayload,
  ServiceCapability,
  ServiceComponentState,
  ServiceConnectionDescriptor,
  ServiceMetadataValue,
  ServiceSource,
  ServiceStatusRecord,
  ServiceTransport,
} from '../runtime/serviceTypes';

export type WalletConnectionState =
  | 'NoWallet'
  | 'DetectingWallet'
  | 'WalletAvailable'
  | 'NetworkRequired'
  | 'Provisioning'
  | 'Connecting'
  | 'Connected'
  | 'Synchronising'
  | 'Disconnected'
  | 'IncompatibleNetwork'
  | 'SetupFailed';

export type RuntimeEnvironmentKind =
  | 'standalone_launcher'
  | 'holochain_launcher'
  | 'devnet'
  | 'browser_preview';

export type ProvisioningPhase =
  | 'idle'
  | 'validating_invite'
  | 'starting_conductor'
  | 'checking_existing_cells'
  | 'installing_apps'
  | 'verifying_dna'
  | 'initializing_unyt'
  | 'waiting_global_definition'
  | 'activating_test_credits'
  | 'waiting_escrow_services'
  | 'ready';

export interface ProvisioningProgress {
  phase: ProvisioningPhase;
  stepNumber: number;
  totalSteps: number;
  message: string;
}

export type CreditOnboardingStatus = 'active' | 'pending_approval' | 'not_requested' | 'unavailable';

export interface NetworkCurrencyInfo {
  symbol: string;
  fiat: string;
  index: string;
  name?: string;
  testOnly: boolean;
}

export interface NetworkInvitation {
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
  currencies: NetworkCurrencyInfo[];
  services?: Record<string, AdvertisedServiceDescriptor>;
}

export interface InviteValidationReport {
  valid: boolean;
  code?: 'INVALID_FORMAT' | 'PRE_CANONICAL' | 'DNA_MISMATCH' | 'HAPP_MISMATCH' | 'INVALID_DESCRIPTOR';
  message?: string;
  descriptor?: NetworkInvitation;
  canonicalVerified: boolean;
  happMatchesLocal?: boolean;
  bootstrapReachable?: boolean;
  bootstrapDetail?: string;
}

export interface RuntimeCellPayload {
  role: string;
  cellId: [string, string];
  capSecret: number[];
  signingKey: number[];
  keyPair: { publicKey: number[]; privateKey: number[] };
}

export interface RuntimeAppPayload {
  appId: string;
  token: number[];
  cells: RuntimeCellPayload[];
}

export interface StandaloneRuntimeSession {
  agentName: string;
  displayName: string;
  me: string;
  appPort: number;
  network: {
    name: string;
    currencies: Array<{ symbol: string; fiat: string; index: string; name: string; testOnly: boolean }>;
    unytDnaHash: string;
    globalDefinition: string;
    codeTemplate: string;
    escrowServices: Record<string, string>;
    executor: string;
    /** The media cell DNA hash the community expects (absent: no shared photographs). */
    media?: { dnaHash: string; dnaIdentity: string } | null;
  };
  holohomes: RuntimeAppPayload;
  unyt: RuntimeAppPayload;
  services?: ServiceConnectionDescriptor[];
}

export interface LauncherStatusSnapshot {
  state: WalletConnectionState;
  runtime: 'standalone_launcher' | 'holochain_launcher';
  hasPersistedIdentity: boolean;
  hasProvisionedWallet: boolean;
  participant: {
    handle: string | null;
    displayName: string | null;
    agentPubKey: string | null;
  };
  network: {
    name: string;
    bootstrapUrl: string;
    networkSeed: string;
    holohomesDnaHash: string;
    unytDnaHash: string;
    canonicalVerified: boolean;
    creditLimit: string;
    warning: string;
    currencies: Array<{ symbol: string; fiat: string; index: string; name: string; testOnly: boolean }>;
  } | null;
  canonicalDnaHash: string;
  expectedDna?: {
    dnaHash: string;
    dnaVersion: string;
    experimental: boolean;
    sourceLabel: string;
  };
  networkTuning?: {
    bootstrapPollMaxMs: number;
    agentInfoRefreshMs: number | null;
    minPublishIntervalMs: number | null;
    requestTimeoutS: number | null;
  };
  localHappSha256: string;
  creditStatus: CreditOnboardingStatus;
  appliedCreditLimits: Record<string, string>;
  provisioningProgress: ProvisioningProgress | null;
  preloadedInvite?: {
    rawJson: string;
    validation: InviteValidationReport;
  } | null;
  services?: ServiceStatusRecord[];
  components?: {
    readiness?: ApplicationReadinessState;
  };
  errorMessage: string | null;
  incompatibilityReason: string | null;
}

export interface CreditCheckOutcome {
  creditStatus: CreditOnboardingStatus;
  appliedCreditLimits: Record<string, string>;
  ledgerBalances: Record<string, string>;
  message: string;
}

/**
 * Contract between the HoloHomes frontend and a privileged local Holochain launcher runtime
 * (either `standalone/server.ts` over loopback nonce-authenticated HTTP or a future
 * Holochain Launcher preload hook `window.__HH_LAUNCHER_BRIDGE__`).
 */
/**
 * Distributed-network readiness reported by the standalone launcher (`GET /__hh_launcher/network`,
 * standalone/lib/network-health.ts). A connected local websocket alone is never "network ready".
 */
export type LauncherNetworkPhase =
  | 'offline'
  | 'process_running'
  | 'cell_ready'
  | 'websocket_connected'
  | 'joining'
  | 'discovering_peers'
  | 'synchronising'
  | 'operational'
  | 'degraded';
export interface LauncherNetworkHealth {
  phase: LauncherNetworkPhase;
  label: string;
  networkReady: boolean;
  conductorRunning: boolean;
  cellsReady: boolean;
  websocketConnected: boolean;
  ownUrl: string | null;
  peersKnown: number;
  fullArc: boolean;
  unresponsivePeers: number;
  checkedAt: number;
}

export interface StandaloneLauncherBridge {
  getStatus(): Promise<LauncherStatusSnapshot>;
  setIdentity(input: { handle: string; displayName?: string }): Promise<LauncherStatusSnapshot>;
  validateInvite(rawInvite: string): Promise<InviteValidationReport>;
  provision(input: {
    rawInvite: string;
    handle?: string;
    displayName?: string;
  }): Promise<LauncherStatusSnapshot>;
  issueRuntimeSession(): Promise<StandaloneRuntimeSession>;
  runCreditCheck(): Promise<CreditCheckOutcome>;
  reconnect(): Promise<LauncherStatusSnapshot>;
  listServices?(): Promise<ServiceStatusRecord[]>;
  refreshServices?(): Promise<ServiceStatusRecord[]>;
  connectService?(serviceId: string): Promise<ServiceConnectionDescriptor>;
  getNetworkHealth?(websocketConnected: boolean): Promise<LauncherNetworkHealth>;
}

export interface ExpectedDnaIdentityInfo {
  dnaHash: string;
  dnaVersion: string;
  experimental: boolean;
  sourceLabel: string;
}

export interface NetworkTuningSummary {
  bootstrapPollMaxMs: number;
  agentInfoRefreshMs: number | null;
  minPublishIntervalMs: number | null;
  requestTimeoutS: number | null;
}

export interface WalletConnectionStatusSnapshot {
  state: WalletConnectionState;
  runtime: RuntimeEnvironmentKind;
  bridgeAvailable: boolean;
  participantHandle: string | null;
  displayName: string | null;
  agentPubKey: string | null;
  networkName: string | null;
  canonicalVerified: boolean;
  expectedDna: ExpectedDnaIdentityInfo;
  networkTuning: NetworkTuningSummary | null;
  isTestNetwork: boolean;
  currencies: Array<{ symbol: string; fiat: string; index: string; name: string; testOnly: boolean }>;
  creditStatus: CreditOnboardingStatus;
  appliedCreditLimits: Record<string, string>;
  provisioningProgress: ProvisioningProgress | null;
  preloadedInvite: { rawJson: string; validation: InviteValidationReport } | null;
  services: ServiceStatusRecord[];
  errorMessage: string | null;
  incompatibilityReason: string | null;
}

export interface ConnectionDiagnosticsSnapshot {
  userStatusLabel: string;
  holohomesStatus: 'connected' | 'connecting' | 'disconnected' | 'preview';
  holohomesLabel: string;
  identityStatus: 'persisted' | 'pending' | 'preview' | 'unset';
  identityLabel: string;
  communityStatus: 'joined' | 'not_joined' | 'incompatible' | 'preview';
  communityLabel: string;
  walletState: WalletConnectionState;
  walletLegacyStatus: WalletConnectionStatusType | null;
  walletLabel: string;
  mediaInstalled: boolean;
  mediaReady: boolean;
  mediaServiceStatus: ServiceComponentState;
  mediaServiceLabel: string;
  mediaTransportLabel: string;
  syncStatus: 'synced' | 'synchronising' | 'stale' | 'unavailable';
  syncLabel: string;
  lastRefreshedAt: number | null;
  runtimeEnvironmentLabel: string;
  networkName: string | null;
  canonicalDnaLabel: string;
  expectedDna: ExpectedDnaIdentityInfo;
  networkTuning: NetworkTuningSummary | null;
  agentSummary: string;
  readiness: ApplicationReadinessState;
  components: ComponentDiagnosticItem[];
  optionalServices: ServiceStatusRecord[];
  recoveryHint: string | null;
  canReconnect: boolean;
  canRetrySetup: boolean;
  canResumeOnboarding: boolean;
  canRefreshWallet: boolean;
}
