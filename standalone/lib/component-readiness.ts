/**
 * Separated launcher readiness and component diagnostics model.
 *
 * Explicitly separates:
 * 1. HoloHomes application connection
 * 2. Participant identity
 * 3. Unyt wallet connection
 * 4. Optional media service connection
 * 5. Network membership
 * 6. Application readiness
 * 7. Component diagnostics
 *
 * Invariant: unconfigured or degraded optional services (`required: false`) never block core
 * HoloHomes readiness, standalone wallet provisioning, or verified Unyt settlement.
 */
import type { BridgeConnectionState, CreditOnboardingStatus } from './bridge-controller.ts';
import type { NetworkDescriptorV2 } from './invite.ts';
import type { ParticipantProfile } from './participant-store.ts';
import type { ServiceComponentState, ServiceStatusRecord } from './service-registry.ts';

export interface HoloHomesAppConnectionStatus {
  state: 'connected' | 'available' | 'starting' | 'disconnected' | 'unavailable';
  appId: string | null;
  dnaHash: string | null;
  label: string;
}

export interface ParticipantIdentityStatus {
  hasIdentity: boolean;
  persistedInKeystore: boolean;
  handle: string | null;
  displayName: string | null;
  agentPubKey: string | null;
  label: string;
}

export interface UnytWalletConnectionStatus {
  state: BridgeConnectionState;
  hasProvisionedWallet: boolean;
  appId: string | null;
  creditStatus: CreditOnboardingStatus;
  appliedCreditLimits: Record<string, string>;
  label: string;
}

export interface OptionalMediaServiceStatus {
  serviceId: string;
  installed: boolean;
  ready: boolean;
  state: ServiceComponentState;
  transportKind: string;
  required: boolean;
  healthy: boolean;
  label: string;
  message: string;
}

export interface NetworkMembershipStatus {
  status: 'joined' | 'not_joined' | 'incompatible';
  networkName: string | null;
  networkSeed: string | null;
  canonicalVerified: boolean;
  bootstrapUrl: string | null;
  label: string;
}

export type ApplicationReadinessOverall =
  | 'ready'
  | 'ready_with_degraded_optional_services'
  | 'synchronising'
  | 'setup_required'
  | 'blocked';

export interface ApplicationReadinessSummary {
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

export interface ComponentDiagnosticEntry {
  component: 'holohomes' | 'identity' | 'wallet' | 'media' | 'network' | 'optional_service';
  id: string;
  label: string;
  status: string;
  tone: 'ok' | 'warn' | 'error' | 'neutral';
  required: boolean;
  message: string;
}

export interface LauncherArchitectureSnapshot {
  holohomes: HoloHomesAppConnectionStatus;
  identity: ParticipantIdentityStatus;
  wallet: UnytWalletConnectionStatus;
  media: OptionalMediaServiceStatus;
  network: NetworkMembershipStatus;
  readiness: ApplicationReadinessSummary;
  diagnostics: ComponentDiagnosticEntry[];
}

export function buildLauncherArchitectureSnapshot(params: {
  state: BridgeConnectionState;
  profile: ParticipantProfile | null;
  pendingIdentity: { handle: string; displayName: string } | null;
  network: NetworkDescriptorV2 | null;
  canonicalDnaHash: string;
  expectedDnaVersion?: string;
  expectedDnaExperimental?: boolean;
  holohomesAppReady: boolean;
  creditStatus: CreditOnboardingStatus;
  appliedCreditLimits: Record<string, string>;
  services: ServiceStatusRecord[];
  mediaService: ServiceStatusRecord;
  errorMessage: string | null;
  incompatibilityReason: string | null;
}): LauncherArchitectureSnapshot {
  const {
    state,
    profile,
    pendingIdentity,
    network,
    canonicalDnaHash,
    expectedDnaVersion,
    expectedDnaExperimental,
    holohomesAppReady,
    creditStatus,
    appliedCreditLimits,
    services,
    mediaService,
    errorMessage,
    incompatibilityReason,
  } = params;

  const hasProvisionedWallet = Boolean(
    profile?.agentPubKey &&
      (state === 'WalletAvailable' ||
        state === 'Connected' ||
        state === 'Synchronising' ||
        state === 'Disconnected'),
  );

  // 1. HoloHomes application connection
  const holohomesState: HoloHomesAppConnectionStatus['state'] =
    state === 'Connected' && holohomesAppReady
      ? 'connected'
      : holohomesAppReady && (state === 'WalletAvailable' || state === 'Synchronising')
        ? 'available'
        : state === 'Provisioning' || state === 'DetectingWallet' || state === 'Connecting'
          ? 'starting'
          : state === 'Disconnected'
            ? 'disconnected'
            : 'unavailable';

  const holohomesLabel =
    holohomesState === 'connected'
      ? 'Connected to local HoloHomes cell'
      : holohomesState === 'available'
        ? 'Local HoloHomes cell ready'
        : holohomesState === 'starting'
          ? 'Starting HoloHomes cell…'
          : holohomesState === 'disconnected'
            ? 'Disconnected from local HoloHomes cell'
            : 'HoloHomes cell not provisioned yet';

  const holohomes: HoloHomesAppConnectionStatus = {
    state: holohomesState,
    appId: profile?.holohomesAppId ?? null,
    dnaHash: network?.holohomesDnaHash ?? null,
    label: holohomesLabel,
  };

  // 2. Participant identity
  const handle = profile?.handle ?? pendingIdentity?.handle ?? null;
  const displayName = profile?.displayName ?? pendingIdentity?.displayName ?? null;
  const persistedInKeystore = Boolean(profile?.agentPubKey);
  const identity: ParticipantIdentityStatus = {
    hasIdentity: Boolean(persistedInKeystore || handle),
    persistedInKeystore,
    handle,
    displayName,
    agentPubKey: profile?.agentPubKey ?? null,
    label: persistedInKeystore
      ? `${handle ?? 'participant'} (persisted in local keystore)`
      : handle
        ? `${handle} (pending wallet provisioning)`
        : 'Not established yet',
  };

  // 3. Unyt wallet connection
  const walletLabelMap: Record<BridgeConnectionState, string> = {
    NoWallet: 'No wallet cell in this session',
    DetectingWallet: 'Checking for an existing wallet…',
    WalletAvailable: 'Existing wallet detected',
    NetworkRequired: 'Community invitation needed',
    Provisioning: 'Setting up community wallet…',
    Connecting: 'Connecting to Unyt ledger…',
    Connected: 'Connected to Unyt ledger',
    Synchronising: 'Synchronising with test community',
    Disconnected: 'Node offline (saved identity retained)',
    IncompatibleNetwork: 'Incompatible network detected',
    SetupFailed: 'Wallet setup incomplete',
  };
  const wallet: UnytWalletConnectionStatus = {
    state,
    hasProvisionedWallet,
    appId: profile?.unytAppId ?? null,
    creditStatus,
    appliedCreditLimits,
    label: walletLabelMap[state],
  };

  // 4. Optional media service connection
  const mediaLabelMap: Record<ServiceComponentState, string> = {
    not_configured: 'Not configured (optional)',
    discovering: 'Discovering optional media service…',
    available: 'Media service available',
    connecting: 'Connecting to media service…',
    connected: 'Media service connected',
    degraded: 'Media service degraded (core unaffected)',
    disconnected: 'Media service disconnected (core unaffected)',
    incompatible: 'Media service incompatible (core unaffected)',
    unavailable: 'Media service unavailable (core unaffected)',
  };
  const media: OptionalMediaServiceStatus = {
    serviceId: mediaService.serviceId,
    // Installed means the media role exists in this participant's app: a network that offers media to an
    // app installed without it reports `role_absent`, not an installed-but-broken service.
    installed: mediaService.state !== 'not_configured' && mediaService.metadata?.mediaCondition !== 'role_absent',
    ready: mediaService.state === 'available' || mediaService.state === 'connected',
    state: mediaService.state,
    transportKind: mediaService.transport.kind,
    required: mediaService.required,
    healthy: mediaService.healthy,
    label: mediaLabelMap[mediaService.state],
    message: mediaService.message,
  };

  // 5. Network membership
  const canonicalVerified = Boolean(network?.holohomes?.dnaIdentity === canonicalDnaHash);
  const networkStatus: NetworkMembershipStatus['status'] =
    state === 'IncompatibleNetwork'
      ? 'incompatible'
      : network
        ? 'joined'
        : 'not_joined';
  const verifiedLabel = expectedDnaExperimental
    ? `experimental DNA verified${expectedDnaVersion ? `: ${expectedDnaVersion}` : ''}`
    : 'canonical verified';
  const networkInfo: NetworkMembershipStatus = {
    status: networkStatus,
    networkName: network?.name ?? null,
    networkSeed: network?.networkSeed ?? null,
    canonicalVerified,
    bootstrapUrl: network?.bootstrapUrl ?? null,
    label:
      networkStatus === 'incompatible'
        ? incompatibilityReason ?? 'Incompatible community network'
        : networkStatus === 'joined'
          ? `${network!.name} (${canonicalVerified ? verifiedLabel : 'test community'})`
          : 'No community joined yet',
  };

  // 6. Application readiness (optional services NEVER block core/wallet/settlement readiness)
  const coreAppReady = holohomesState === 'connected' || holohomesState === 'available';
  const identityReady = persistedInKeystore;
  const networkJoined = networkStatus === 'joined' && canonicalVerified;
  const walletReady =
    hasProvisionedWallet && (state === 'WalletAvailable' || state === 'Connected' || state === 'Synchronising');
  const settlementReady = walletReady && state !== 'Synchronising' && creditStatus === 'active';

  const degradedOptionalServices = services
    .filter(s => !s.required && s.state !== 'not_configured' && (!s.healthy || s.state === 'degraded'))
    .map(s => s.serviceId);

  const optionalServicesReady = degradedOptionalServices.length === 0;

  let overall: ApplicationReadinessOverall;
  let summary: string;

  if (state === 'IncompatibleNetwork' || state === 'SetupFailed' || state === 'Disconnected') {
    overall = 'blocked';
    summary =
      incompatibilityReason ??
      errorMessage ??
      'Core node or network requires attention before wallet settlement is ready.';
  } else if (state === 'NetworkRequired' || state === 'NoWallet' || state === 'Provisioning') {
    overall = 'setup_required';
    summary =
      state === 'Provisioning'
        ? 'Provisioning core HoloHomes and Unyt wallet services…'
        : 'Complete participant setup to join a community and activate your Travel Wallet.';
  } else if (state === 'Synchronising' || state === 'DetectingWallet' || state === 'Connecting') {
    overall = 'synchronising';
    summary = 'Core services are starting and synchronising with the community network.';
  } else if (!optionalServicesReady) {
    overall = 'ready_with_degraded_optional_services';
    summary = `Core HoloHomes and Travel Wallet are ready. Optional service unavailable: ${degradedOptionalServices.join(', ')}.`;
  } else {
    overall = 'ready';
    summary = 'Core HoloHomes and Travel Wallet are ready.';
  }

  const readiness: ApplicationReadinessSummary = {
    overall,
    coreAppReady,
    identityReady,
    networkJoined,
    walletReady,
    settlementReady,
    optionalServicesReady,
    degradedOptionalServices,
    summary,
  };

  // 7. Component diagnostics
  const diagnostics: ComponentDiagnosticEntry[] = [
    {
      component: 'holohomes',
      id: 'holohomes',
      label: 'HoloHomes application',
      status: holohomesState,
      tone:
        holohomesState === 'connected' || holohomesState === 'available'
          ? 'ok'
          : holohomesState === 'starting'
            ? 'warn'
            : holohomesState === 'disconnected'
              ? 'error'
              : 'neutral',
      required: true,
      message: holohomesLabel,
    },
    {
      component: 'identity',
      id: 'identity',
      label: 'Participant identity',
      status: persistedInKeystore ? 'persisted' : handle ? 'pending' : 'unset',
      tone: persistedInKeystore ? 'ok' : handle ? 'warn' : 'neutral',
      required: true,
      message: identity.label,
    },
    {
      component: 'network',
      id: 'network',
      label: 'Network membership',
      status: networkStatus,
      tone: networkStatus === 'joined' ? 'ok' : networkStatus === 'incompatible' ? 'error' : 'neutral',
      required: true,
      message: networkInfo.label,
    },
    {
      component: 'wallet',
      id: 'wallet',
      label: 'Unyt wallet',
      status: state,
      tone:
        state === 'Connected' || state === 'WalletAvailable'
          ? 'ok'
          : state === 'Synchronising' || state === 'Connecting' || state === 'Provisioning' || state === 'DetectingWallet'
            ? 'warn'
            : state === 'Disconnected' || state === 'IncompatibleNetwork' || state === 'SetupFailed'
              ? 'error'
              : 'neutral',
      required: true,
      message: walletLabelMap[state],
    },
    {
      component: 'media',
      id: media.serviceId,
      label: 'Optional media service',
      status: media.state,
      tone:
        media.state === 'connected' || media.state === 'available'
          ? 'ok'
          : media.state === 'degraded' || media.state === 'unavailable' || media.state === 'disconnected'
            ? 'warn'
            : 'neutral',
      required: media.required,
      message: media.message,
    },
  ];

  for (const svc of services) {
    if (svc.capability === 'media' && svc.serviceId === media.serviceId) continue;
    diagnostics.push({
      component: 'optional_service',
      id: svc.serviceId,
      label: svc.displayName,
      status: svc.state,
      tone:
        svc.state === 'connected' || svc.state === 'available'
          ? 'ok'
          : svc.state === 'not_configured'
            ? 'neutral'
            : 'warn',
      required: svc.required,
      message: svc.message,
    });
  }

  return {
    holohomes,
    identity,
    wallet,
    media,
    network: networkInfo,
    readiness,
    diagnostics,
  };
}
