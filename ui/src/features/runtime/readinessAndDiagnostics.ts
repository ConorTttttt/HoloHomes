/**
 * Pure derivation functions separating all seven launcher and participant setup responsibilities:
 *
 * 1. HoloHomes application connection
 * 2. Participant identity
 * 3. Unyt wallet connection
 * 4. Optional media service connection
 * 5. Network membership
 * 6. Application readiness
 * 7. Component diagnostics
 */
import type {
  ConnectionDiagnosticsSnapshot,
  WalletConnectionState,
  WalletConnectionStatusSnapshot,
} from '../wallet/walletConnectionTypes';
import type { WalletSnapshot } from '../wallet/walletTypes';
import {
  formatTransportKindLabel,
  type ApplicationReadinessOverall,
  type ApplicationReadinessState,
  type ComponentDiagnosticItem,
  type ServiceComponentState,
  type ServiceStatusRecord,
} from './serviceTypes';

export interface SeparatedDiagnosticsParams {
  connection: WalletConnectionStatusSnapshot;
  walletSnapshot: WalletSnapshot | null;
  adapterError: string | null;
  isStale: boolean;
  onboardingInterrupted: boolean;
  services?: ServiceStatusRecord[];
  flowstaVerified?: boolean;
}

export function deriveHoloHomesConnection(params: {
  isMock: boolean;
  adapterError: string | null;
  connection: WalletConnectionStatusSnapshot;
  walletState: WalletConnectionState;
}): { status: ConnectionDiagnosticsSnapshot['holohomesStatus']; label: string } {
  const { isMock, adapterError, connection, walletState } = params;
  const status: ConnectionDiagnosticsSnapshot['holohomesStatus'] = isMock
    ? 'preview'
    : adapterError
      ? 'disconnected'
      : connection.runtime === 'browser_preview'
        ? 'preview'
        : walletState === 'Disconnected'
          ? 'disconnected'
          : walletState === 'Connecting' || walletState === 'DetectingWallet'
            ? 'connecting'
            : 'connected';

  const label =
    status === 'preview'
      ? 'Browser preview (local sample stays)'
      : status === 'disconnected'
        ? 'Disconnected from local HoloHomes node'
        : status === 'connecting'
          ? 'Connecting to HoloHomes…'
          : 'Connected to local HoloHomes cell';

  return { status, label };
}

export function deriveParticipantIdentity(params: {
  connection: WalletConnectionStatusSnapshot;
  walletSnapshot: WalletSnapshot | null;
  flowstaVerified?: boolean;
}): {
  status: ConnectionDiagnosticsSnapshot['identityStatus'];
  label: string;
  agentSummary: string;
} {
  const { connection, walletSnapshot, flowstaVerified } = params;
  const key = connection.agentPubKey ?? walletSnapshot?.agentKey ?? null;
  const shortKey = key ? `${key.slice(0, 10)}…${key.slice(-6)}` : 'Not established';
  const agentSummary = connection.participantHandle
    ? `${connection.participantHandle} (${shortKey})`
    : shortKey;

  const isPreview = connection.runtime === 'browser_preview' && !connection.agentPubKey;
  if (isPreview) {
    return {
      status: 'preview',
      label: flowstaVerified ? 'Preview profile (Flowsta demo linked)' : 'Preview profile (no local keystore)',
      agentSummary,
    };
  }
  if (connection.agentPubKey) {
    return {
      status: 'persisted',
      label: flowstaVerified
        ? `${connection.participantHandle ?? 'Participant'} (keystore + Flowsta)`
        : `${connection.participantHandle ?? 'Participant'} (persisted in keystore)`,
      agentSummary,
    };
  }
  if (connection.participantHandle) {
    return {
      status: 'pending',
      label: `${connection.participantHandle} (pending setup)`,
      agentSummary,
    };
  }
  return {
    status: 'unset',
    label: 'Not established yet',
    agentSummary,
  };
}

export function deriveNetworkMembership(params: {
  isMock: boolean;
  walletState: WalletConnectionState;
  connection: WalletConnectionStatusSnapshot;
}): { status: ConnectionDiagnosticsSnapshot['communityStatus']; label: string } {
  const { isMock, walletState, connection } = params;
  const status: ConnectionDiagnosticsSnapshot['communityStatus'] = isMock
    ? 'preview'
    : walletState === 'IncompatibleNetwork'
      ? 'incompatible'
      : connection.networkName
        ? 'joined'
        : 'not_joined';

  const verifiedText = connection.expectedDna.experimental
    ? `experimental DNA: ${connection.expectedDna.dnaVersion}`
    : 'canonical verified';
  const label =
    status === 'preview'
      ? 'Simulated preview network'
      : status === 'incompatible'
        ? 'Incompatible community network'
        : status === 'joined'
          ? `${connection.networkName} (${connection.canonicalVerified ? verifiedText : 'test community'})`
          : 'No community joined yet';

  return { status, label };
}

export function deriveUnytWalletConnection(params: {
  isMock: boolean;
  connection: WalletConnectionStatusSnapshot;
  walletSnapshot: WalletSnapshot | null;
}): { state: WalletConnectionState; label: string } {
  const { isMock, connection, walletSnapshot } = params;
  const state: WalletConnectionState = isMock
    ? 'Connected'
    : walletSnapshot?.status === 'disconnected'
      ? 'Disconnected'
      : walletSnapshot?.status === 'unsupported_network'
        ? 'IncompatibleNetwork'
        : walletSnapshot?.status === 'error' && connection.state === 'Connected'
          ? 'Disconnected'
          : walletSnapshot?.status === 'connected' &&
              (connection.state === 'DetectingWallet' || connection.state === 'Connecting')
            ? 'Connected'
            : connection.state;

  const labelMap: Record<WalletConnectionState, string> = {
    NoWallet: 'No wallet cell in this session',
    DetectingWallet: 'Checking for an existing wallet…',
    WalletAvailable: 'Existing wallet detected',
    NetworkRequired: 'Community invitation needed',
    Provisioning: 'Setting up community wallet…',
    Connecting: 'Connecting to Unyt ledger…',
    Connected: isMock ? 'Simulated preview active' : 'Connected to Unyt ledger',
    Synchronising: 'Synchronising with test community',
    Disconnected: 'Node offline (saved identity retained)',
    IncompatibleNetwork: 'Incompatible network detected',
    SetupFailed: 'Wallet setup incomplete',
  };

  return { state, label: labelMap[state] };
}

export function formatUserConnectionState(state: WalletConnectionState): string {
  switch (state) {
    case 'DetectingWallet':
      return 'Starting application services';
    case 'NetworkRequired':
    case 'NoWallet':
      return 'Joining community';
    case 'Provisioning':
      return 'Preparing wallet';
    case 'Connecting':
    case 'WalletAvailable':
      return 'Connecting';
    case 'Synchronising':
      return 'Synchronising';
    case 'Connected':
      return 'Ready';
    case 'Disconnected':
      return 'Temporarily offline';
    case 'IncompatibleNetwork':
    case 'SetupFailed':
      return 'Action required';
  }
}

export function deriveOptionalMediaConnection(services: ServiceStatusRecord[]): {
  installed: boolean;
  ready: boolean;
  status: ServiceComponentState;
  label: string;
  transportLabel: string;
  record: ServiceStatusRecord | null;
} {
  const media = services.find(s => s.capability === 'media') ?? null;
  if (!media || media.state === 'not_configured') {
    return {
      installed: false,
      ready: false,
      status: 'not_configured',
      label: 'Not configured (optional)',
      transportLabel: 'None',
      record: media,
    };
  }

  const labelMap: Record<ServiceComponentState, string> = {
    not_configured: 'Not configured (optional)',
    discovering: 'Discovering media service…',
    available: 'Media service available',
    connecting: 'Connecting to media service…',
    connected: 'Media service connected',
    degraded: 'Media service degraded (core unaffected)',
    disconnected: 'Media service disconnected (core unaffected)',
    incompatible: 'Media service incompatible (core unaffected)',
    unavailable: 'Media service unavailable (core unaffected)',
  };

  return {
    installed: true,
    ready: media.state === 'available' || media.state === 'connected',
    status: media.state,
    label: labelMap[media.state],
    transportLabel: formatTransportKindLabel(media.transport),
    record: media,
  };
}

export function deriveApplicationReadiness(params: {
  isMock: boolean;
  holohomesStatus: ConnectionDiagnosticsSnapshot['holohomesStatus'];
  identityStatus: ConnectionDiagnosticsSnapshot['identityStatus'];
  communityStatus: ConnectionDiagnosticsSnapshot['communityStatus'];
  walletState: WalletConnectionState;
  creditStatus: WalletConnectionStatusSnapshot['creditStatus'];
  services: ServiceStatusRecord[];
  incompatibilityReason: string | null;
  errorMessage: string | null;
}): ApplicationReadinessState {
  const {
    isMock,
    holohomesStatus,
    identityStatus,
    communityStatus,
    walletState,
    creditStatus,
    services,
    incompatibilityReason,
    errorMessage,
  } = params;

  const coreAppReady = holohomesStatus === 'connected' || holohomesStatus === 'preview';
  const identityReady = identityStatus === 'persisted' || isMock;
  const networkJoined = communityStatus === 'joined' || communityStatus === 'preview';
  const walletReady =
    walletState === 'Connected' || walletState === 'WalletAvailable' || walletState === 'Synchronising';
  const settlementReady =
    !isMock && walletState === 'Connected' && creditStatus === 'active';

  const degradedOptionalServices = services
    .filter(s => !s.required && s.state !== 'not_configured' && (!s.healthy || s.state === 'degraded'))
    .map(s => s.serviceId);
  const optionalServicesReady = degradedOptionalServices.length === 0;

  let overall: ApplicationReadinessOverall;
  let summary: string;

  if (walletState === 'IncompatibleNetwork' || walletState === 'SetupFailed' || walletState === 'Disconnected') {
    overall = 'blocked';
    summary =
      incompatibilityReason ??
      errorMessage ??
      'Core node or network needs attention before wallet settlement is ready.';
  } else if (walletState === 'NetworkRequired' || walletState === 'NoWallet' || walletState === 'Provisioning') {
    overall = 'setup_required';
    summary =
      holohomesStatus === 'preview'
        ? 'Browser preview ready. Use the Standalone Launcher to activate a live Travel Wallet.'
        : walletState === 'Provisioning'
          ? 'Setting up your core HoloHomes and Unyt wallet services…'
          : 'Join a community to activate your Travel Wallet.';
  } else if (walletState === 'Synchronising' || walletState === 'Connecting' || walletState === 'DetectingWallet') {
    overall = 'synchronising';
    summary = 'Core services are connecting and synchronising with your community.';
  } else if (!optionalServicesReady) {
    overall = 'ready_with_degraded_optional_services';
    summary = `Core HoloHomes and Travel Wallet are ready. Optional service unavailable: ${degradedOptionalServices.join(', ')}.`;
  } else {
    overall = 'ready';
    summary = isMock
      ? 'Simulated preview ready.'
      : 'Core HoloHomes and Travel Wallet are ready.';
  }

  return {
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
}

export function deriveComponentDiagnosticsSnapshot(
  params: SeparatedDiagnosticsParams,
): ConnectionDiagnosticsSnapshot {
  const { connection, walletSnapshot, adapterError, isStale, onboardingInterrupted, flowstaVerified } = params;
  const services = params.services ?? connection.services ?? [];
  const isMock = Boolean(walletSnapshot?.isMockPreview);

  const wallet = deriveUnytWalletConnection({ isMock, connection, walletSnapshot });
  const holohomes = deriveHoloHomesConnection({
    isMock,
    adapterError,
    connection,
    walletState: wallet.state,
  });
  const identity = deriveParticipantIdentity({ connection, walletSnapshot, flowstaVerified });
  const network = deriveNetworkMembership({ isMock, walletState: wallet.state, connection });
  const media = deriveOptionalMediaConnection(services);
  const readiness = deriveApplicationReadiness({
    isMock,
    holohomesStatus: holohomes.status,
    identityStatus: identity.status,
    communityStatus: network.status,
    walletState: wallet.state,
    creditStatus: connection.creditStatus,
    services,
    incompatibilityReason: connection.incompatibilityReason,
    errorMessage: connection.errorMessage,
  });

  const syncStatus: ConnectionDiagnosticsSnapshot['syncStatus'] = isMock
    ? 'synced'
    : wallet.state === 'Synchronising'
      ? 'synchronising'
      : isStale
        ? 'stale'
        : wallet.state === 'Connected'
          ? 'synced'
          : 'unavailable';

  const syncLabel =
    syncStatus === 'synced'
      ? 'Up to date with community ledger'
      : syncStatus === 'synchronising'
        ? 'Waiting for community records to arrive'
        : syncStatus === 'stale'
          ? 'Balance data may be out of date'
          : 'Waiting for live wallet connection';

  const runtimeEnvironmentLabelMap = {
    standalone_launcher: 'HoloHomes Standalone Launcher',
    holochain_launcher: 'Holochain Launcher',
    devnet: 'Local Test Devnet',
    browser_preview: 'Standard Browser Preview',
  } as const;

  const recoveryHint =
    wallet.state === 'IncompatibleNetwork'
      ? connection.incompatibilityReason ||
        'This network does not match the canonical HoloHomes build. Ask your community operator for an updated invitation.'
      : wallet.state === 'SetupFailed'
        ? connection.errorMessage || 'Setup could not finish cleanly. Retry setup without creating a duplicate identity.'
        : wallet.state === 'Disconnected'
          ? connection.errorMessage || 'Your local node went offline. Reconnect to restore your persisted identity and balances.'
          : wallet.state === 'NetworkRequired'
            ? 'Join an authorised HoloHomes test community with your network.json or invite link to set up your wallet.'
            : wallet.state === 'NoWallet' && connection.runtime === 'browser_preview'
              ? 'Launch HoloHomes with the Standalone Launcher to join a test community and activate a real Unyt wallet.'
              : null;

  const components: ComponentDiagnosticItem[] = [
    {
      component: 'holohomes',
      id: 'holohomes',
      label: 'HoloHomes connection',
      status: holohomes.status,
      tone:
        holohomes.status === 'connected'
          ? 'ok'
          : holohomes.status === 'connecting'
            ? 'warn'
            : holohomes.status === 'disconnected'
              ? 'error'
              : 'neutral',
      required: true,
      message: holohomes.label,
    },
    {
      component: 'identity',
      id: 'identity',
      label: 'Participant identity',
      status: identity.status,
      tone: identity.status === 'persisted' ? 'ok' : identity.status === 'pending' ? 'warn' : 'neutral',
      required: true,
      message: identity.label,
    },
    {
      component: 'network',
      id: 'network',
      label: 'Test community membership',
      status: network.status,
      tone: network.status === 'joined' ? 'ok' : network.status === 'incompatible' ? 'error' : 'neutral',
      required: true,
      message: network.label,
    },
    {
      component: 'wallet',
      id: 'wallet',
      label: 'Wallet connection',
      status: wallet.state,
      tone:
        wallet.state === 'Connected'
          ? 'ok'
          : wallet.state === 'Synchronising' ||
              wallet.state === 'DetectingWallet' ||
              wallet.state === 'Connecting' ||
              wallet.state === 'Provisioning' ||
              wallet.state === 'WalletAvailable'
            ? 'warn'
            : wallet.state === 'Disconnected' ||
                wallet.state === 'IncompatibleNetwork' ||
                wallet.state === 'SetupFailed'
              ? 'error'
              : 'neutral',
      required: true,
      message: wallet.label,
    },
    {
      component: 'media',
      id: media.record?.serviceId ?? 'media',
      label: 'Optional media service',
      status: media.status,
      tone:
        media.status === 'connected' || media.status === 'available'
          ? 'ok'
          : media.status === 'degraded' ||
              media.status === 'unavailable' ||
              media.status === 'disconnected' ||
              media.status === 'incompatible'
            ? 'warn'
            : 'neutral',
      required: Boolean(media.record?.required),
      message: media.record?.message ?? 'No optional media service configured.',
    },
  ];

  for (const svc of services) {
    if (svc.capability === 'media' && svc.serviceId === (media.record?.serviceId ?? 'media')) continue;
    components.push({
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

  const canonicalDnaLabel = connection.canonicalVerified
    ? connection.expectedDna.experimental
      ? `Verified experimental DNA (${connection.expectedDna.dnaVersion})`
      : `Verified canonical DNA (${connection.expectedDna.dnaVersion})`
    : 'Unverified / preview environment';

  return {
    userStatusLabel: formatUserConnectionState(wallet.state),
    holohomesStatus: holohomes.status,
    holohomesLabel: holohomes.label,
    identityStatus: identity.status,
    identityLabel: identity.label,
    communityStatus: network.status,
    communityLabel: network.label,
    walletState: wallet.state,
    walletLegacyStatus: walletSnapshot?.status ?? null,
    walletLabel: wallet.label,
    mediaInstalled: media.installed,
    mediaReady: media.ready,
    mediaServiceStatus: media.status,
    mediaServiceLabel: media.label,
    mediaTransportLabel: media.transportLabel,
    syncStatus,
    syncLabel,
    lastRefreshedAt: walletSnapshot?.lastRefreshedAt ?? null,
    runtimeEnvironmentLabel: runtimeEnvironmentLabelMap[connection.runtime],
    networkName: connection.networkName ?? walletSnapshot?.networkName ?? null,
    canonicalDnaLabel,
    expectedDna: connection.expectedDna,
    networkTuning: connection.networkTuning,
    agentSummary: identity.agentSummary,
    readiness,
    components,
    optionalServices: services,
    recoveryHint,
    canReconnect: wallet.state === 'Disconnected' || wallet.state === 'WalletAvailable',
    canRetrySetup: wallet.state === 'SetupFailed',
    canResumeOnboarding:
      (onboardingInterrupted && wallet.state !== 'Connected') ||
      wallet.state === 'NetworkRequired' ||
      wallet.state === 'SetupFailed' ||
      (connection.bridgeAvailable && wallet.state === 'NoWallet'),
    canRefreshWallet: wallet.state === 'Connected' || wallet.state === 'Synchronising',
  };
}
