import { isHolochainLauncherEnv } from '../../adapters';
import {
  activateStandaloneSession,
  currentDevnet,
  currentStandaloneSession,
  getEscrowSession,
  resetEscrowSession,
  type EscrowSession,
} from '../../unyt/session';
import { parseInvitationText, validateInvitationClient, validateParticipantHandleClient } from './inviteParser';
import { detectLauncherBridge } from './launcherBridge';
import { sanitizeWalletError } from './walletMath';
import type {
  ConnectionDiagnosticsSnapshot,
  CreditCheckOutcome,
  CreditOnboardingStatus,
  InviteValidationReport,
  StandaloneLauncherBridge,
  StandaloneRuntimeSession,
  WalletConnectionState,
  WalletConnectionStatusSnapshot,
} from './walletConnectionTypes';
import type { WalletSnapshot } from './walletTypes';

export interface WalletConnectionDeps {
  detectBridge?: () => StandaloneLauncherBridge | null;
  getEscrowSession?: (opts?: { forceReconnect?: boolean }) => Promise<EscrowSession | null>;
  resetEscrowSession?: () => void;
  activateStandalone?: (runtime: StandaloneRuntimeSession) => void;
  isLauncherEnv?: () => boolean;
  isDevnetActive?: () => boolean;
  getStandaloneSession?: () => StandaloneRuntimeSession | null;
}

function initialSnapshot(deps?: WalletConnectionDeps): WalletConnectionStatusSnapshot {
  const bridge = (deps?.detectBridge ?? detectLauncherBridge)();
  const devnet = (deps?.isDevnetActive ?? (() => Boolean(currentDevnet())))();
  const launcher = (deps?.isLauncherEnv ?? isHolochainLauncherEnv)();
  return {
    state: bridge || devnet || launcher ? 'DetectingWallet' : 'NoWallet',
    runtime: bridge
      ? 'standalone_launcher'
      : devnet
        ? 'devnet'
        : launcher
          ? 'holochain_launcher'
          : 'browser_preview',
    bridgeAvailable: Boolean(bridge),
    participantHandle: null,
    displayName: null,
    agentPubKey: null,
    networkName: null,
    canonicalVerified: false,
    isTestNetwork: true,
    currencies: [],
    creditStatus: 'not_requested',
    appliedCreditLimits: {},
    provisioningProgress: null,
    preloadedInvite: null,
    errorMessage: null,
    incompatibilityReason: null,
  };
}

export class WalletConnectionService {
  private snapshot: WalletConnectionStatusSnapshot;
  private listeners = new Set<(snap: WalletConnectionStatusSnapshot) => void>();
  private readonly deps: WalletConnectionDeps;

  constructor(deps: WalletConnectionDeps = {}) {
    this.deps = deps;
    this.snapshot = initialSnapshot(deps);
  }

  getSnapshot(): WalletConnectionStatusSnapshot {
    return this.snapshot;
  }

  subscribe(listener: (snap: WalletConnectionStatusSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setSnapshot(patch: Partial<WalletConnectionStatusSnapshot>): WalletConnectionStatusSnapshot {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
    return this.snapshot;
  }

  private getBridge(): StandaloneLauncherBridge | null {
    return (this.deps.detectBridge ?? detectLauncherBridge)();
  }

  private async fetchSession(opts?: { forceReconnect?: boolean }): Promise<EscrowSession | null> {
    return (this.deps.getEscrowSession ?? getEscrowSession)(opts);
  }

  async detect(): Promise<WalletConnectionStatusSnapshot> {
    const bridge = this.getBridge();
    const devnetActive = (this.deps.isDevnetActive ?? (() => Boolean(currentDevnet())))();
    const launcherEnv = (this.deps.isLauncherEnv ?? isHolochainLauncherEnv)();

    this.setSnapshot({
      state: 'DetectingWallet',
      runtime: bridge
        ? 'standalone_launcher'
        : devnetActive
          ? 'devnet'
          : launcherEnv
            ? 'holochain_launcher'
            : 'browser_preview',
      bridgeAvailable: Boolean(bridge),
      errorMessage: null,
      incompatibilityReason: null,
    });

    if (devnetActive) {
      try {
        const session = await this.fetchSession();
        if (session) {
          const limits = await session.unyt.getMyCurrentAppliedCreditLimit().catch(() => ({}));
          const hasCredits = Object.values(limits ?? {}).some(v => Number(v) > 0);
          return this.setSnapshot({
            state: 'Connected',
            runtime: 'devnet',
            participantHandle: session.agentName,
            displayName: session.agentName,
            agentPubKey: session.me,
            networkName: session.devnet.network.name,
            canonicalVerified: true,
            isTestNetwork: session.devnet.network.currencies.some(c => c.testOnly),
            currencies: session.devnet.network.currencies,
            creditStatus: hasCredits ? 'active' : 'pending_approval',
            appliedCreditLimits: limits ?? {},
          });
        }
        return this.setSnapshot({
          state: 'Disconnected',
          runtime: 'devnet',
          errorMessage: 'The local test network conductor is offline.',
        });
      } catch (err) {
        return this.setSnapshot({
          state: 'Disconnected',
          runtime: 'devnet',
          errorMessage: sanitizeWalletError(err),
        });
      }
    }

    if (bridge) {
      try {
        const status = await bridge.getStatus();
        const nextBase: Partial<WalletConnectionStatusSnapshot> = {
          runtime: status.runtime,
          bridgeAvailable: true,
          participantHandle: status.participant.handle,
          displayName: status.participant.displayName,
          agentPubKey: status.participant.agentPubKey,
          networkName: status.network?.name ?? null,
          canonicalVerified: Boolean(status.network?.canonicalVerified),
          isTestNetwork: status.network?.currencies.some(c => c.testOnly) ?? true,
          currencies: status.network?.currencies ?? [],
          creditStatus: status.creditStatus,
          appliedCreditLimits: status.appliedCreditLimits ?? {},
          provisioningProgress: status.provisioningProgress,
          preloadedInvite: status.preloadedInvite ?? null,
          errorMessage: status.errorMessage ? sanitizeWalletError(new Error(status.errorMessage)) : null,
          incompatibilityReason: status.incompatibilityReason ?? null,
        };

        if (status.state === 'IncompatibleNetwork') {
          return this.setSnapshot({ ...nextBase, state: 'IncompatibleNetwork' });
        }
        if (status.state === 'SetupFailed') {
          return this.setSnapshot({ ...nextBase, state: 'SetupFailed' });
        }
        if (status.state === 'Disconnected') {
          return this.setSnapshot({ ...nextBase, state: 'Disconnected' });
        }
        if (!status.hasProvisionedWallet) {
          return this.setSnapshot({
            ...nextBase,
            state: status.state === 'NetworkRequired' ? 'NetworkRequired' : 'NoWallet',
          });
        }

        // Compatible wallet exists; check if runtime session is already active or connect now.
        const currentRuntime = (this.deps.getStandaloneSession ?? currentStandaloneSession)();
        if (currentRuntime && currentRuntime.me === status.participant.agentPubKey) {
          this.setSnapshot({ ...nextBase, state: 'Connecting' });
          const session = await this.fetchSession();
          if (session) {
            return this.setSnapshot({
              ...nextBase,
              state: status.state === 'Synchronising' ? 'Synchronising' : 'Connected',
            });
          }
        }

        this.setSnapshot({ ...nextBase, state: 'WalletAvailable' });
        return await this.connectExisting();
      } catch (err) {
        return this.setSnapshot({
          state: 'Disconnected',
          errorMessage: sanitizeWalletError(err),
        });
      }
    }

    if (launcherEnv) {
      const session = await this.fetchSession().catch(() => null);
      if (session) {
        return this.setSnapshot({
          state: 'Connected',
          runtime: 'holochain_launcher',
          participantHandle: session.agentName,
          agentPubKey: session.me,
          networkName: session.devnet.network.name,
          currencies: session.devnet.network.currencies,
          isTestNetwork: session.devnet.network.currencies.some(c => c.testOnly),
        });
      }
      return this.setSnapshot({
        state: 'NoWallet',
        runtime: 'holochain_launcher',
      });
    }

    return this.setSnapshot({
      state: 'NoWallet',
      runtime: 'browser_preview',
    });
  }

  async setParticipantIdentity(handle: string, displayName?: string): Promise<WalletConnectionStatusSnapshot> {
    const check = validateParticipantHandleClient(handle);
    if (!check.ok) {
      throw new Error(check.message);
    }
    const bridge = this.getBridge();
    if (!bridge) {
      return this.setSnapshot({
        participantHandle: check.handle,
        displayName: displayName?.trim() || check.handle,
      });
    }
    const status = await bridge.setIdentity({
      handle: check.handle,
      displayName: displayName?.trim() || check.handle,
    });
    return this.setSnapshot({
      participantHandle: status.participant.handle,
      displayName: status.participant.displayName,
      agentPubKey: status.participant.agentPubKey,
      errorMessage: null,
    });
  }

  async validateInvitation(rawInvite: string): Promise<InviteValidationReport> {
    const parsed = parseInvitationText(rawInvite);
    if (!parsed.ok) {
      return {
        valid: false,
        code: 'INVALID_FORMAT',
        message: parsed.message,
        canonicalVerified: false,
      };
    }

    const clientValidation = validateInvitationClient(parsed.descriptor);
    if (!clientValidation.valid) {
      return clientValidation;
    }

    const bridge = this.getBridge();
    if (bridge) {
      return bridge.validateInvite(rawInvite);
    }
    return clientValidation;
  }

  async provisionAndConnect(input: {
    rawInvite: string;
    handle?: string;
    displayName?: string;
  }): Promise<WalletConnectionStatusSnapshot> {
    const bridge = this.getBridge();
    if (!bridge) {
      return this.setSnapshot({
        state: 'SetupFailed',
        errorMessage:
          'Automatic wallet setup requires the HoloHomes Standalone Launcher or a Unyt-enabled Holochain Launcher.',
      });
    }

    const parsed = parseInvitationText(input.rawInvite);
    if (!parsed.ok) {
      return this.setSnapshot({
        state: 'SetupFailed',
        errorMessage: parsed.message,
      });
    }

    const clientValidation = validateInvitationClient(parsed.descriptor);
    if (!clientValidation.valid) {
      return this.setSnapshot({
        state: 'IncompatibleNetwork',
        incompatibilityReason: clientValidation.message ?? 'Incompatible community invitation.',
        errorMessage: clientValidation.message ?? 'Incompatible community invitation.',
      });
    }

    // Prevent duplicate installation when the same participant & network is already provisioned.
    const existing = await bridge.getStatus().catch(() => null);
    if (
      existing?.hasProvisionedWallet &&
      existing.network?.networkSeed === parsed.descriptor.networkSeed &&
      (!input.handle || existing.participant.handle === input.handle.trim().toLowerCase())
    ) {
      this.setSnapshot({
        state: 'WalletAvailable',
        participantHandle: existing.participant.handle,
        displayName: existing.participant.displayName,
        agentPubKey: existing.participant.agentPubKey,
        networkName: existing.network?.name ?? null,
        canonicalVerified: Boolean(existing.network?.canonicalVerified),
        currencies: existing.network?.currencies ?? [],
        creditStatus: existing.creditStatus,
        appliedCreditLimits: existing.appliedCreditLimits ?? {},
      });
      return this.connectExisting();
    }

    this.setSnapshot({
      state: 'Provisioning',
      errorMessage: null,
      incompatibilityReason: null,
      provisioningProgress: {
        phase: 'starting_conductor',
        stepNumber: 1,
        totalSteps: 8,
        message: 'Preparing your local Holochain node and paired Unyt wallet…',
      },
    });

    try {
      const result = await bridge.provision(input);
      if (result.state === 'IncompatibleNetwork') {
        return this.setSnapshot({
          state: 'IncompatibleNetwork',
          incompatibilityReason: result.incompatibilityReason ?? result.errorMessage ?? 'Incompatible network.',
          errorMessage: result.errorMessage ? sanitizeWalletError(new Error(result.errorMessage)) : null,
          provisioningProgress: null,
        });
      }
      if (result.state === 'SetupFailed') {
        return this.setSnapshot({
          state: 'SetupFailed',
          errorMessage: result.errorMessage
            ? sanitizeWalletError(new Error(result.errorMessage))
            : 'Wallet setup could not complete. Retry setup.',
          provisioningProgress: null,
        });
      }

      this.setSnapshot({
        state: 'WalletAvailable',
        participantHandle: result.participant.handle,
        displayName: result.participant.displayName,
        agentPubKey: result.participant.agentPubKey,
        networkName: result.network?.name ?? null,
        canonicalVerified: Boolean(result.network?.canonicalVerified),
        currencies: result.network?.currencies ?? [],
        creditStatus: result.creditStatus,
        appliedCreditLimits: result.appliedCreditLimits ?? {},
        provisioningProgress: result.provisioningProgress,
      });

      return await this.connectExisting(result.state === 'Synchronising');
    } catch (err) {
      return this.setSnapshot({
        state: 'SetupFailed',
        errorMessage: sanitizeWalletError(err),
        provisioningProgress: null,
      });
    }
  }

  async connectExisting(expectSynchronising = false): Promise<WalletConnectionStatusSnapshot> {
    const bridge = this.getBridge();
    if (!bridge) {
      return this.detect();
    }

    this.setSnapshot({ state: 'Connecting', errorMessage: null });
    try {
      const runtime = await bridge.issueRuntimeSession();
      (this.deps.activateStandalone ?? activateStandaloneSession)(runtime);

      const session = await this.fetchSession({ forceReconnect: true });
      if (!session) {
        return this.setSnapshot({
          state: expectSynchronising ? 'Synchronising' : 'Disconnected',
          participantHandle: runtime.agentName,
          displayName: runtime.displayName,
          agentPubKey: runtime.me,
          networkName: runtime.network.name,
          currencies: runtime.network.currencies,
          errorMessage: expectSynchronising
            ? null
            : 'Wallet cells are installed, but the escrow service could not be reached yet.',
        });
      }

      const limits = await session.unyt.getMyCurrentAppliedCreditLimit().catch(() => ({}));
      const hasCredits = Object.values(limits ?? {}).some(v => Number(v) > 0);
      return this.setSnapshot({
        state: expectSynchronising ? 'Synchronising' : 'Connected',
        participantHandle: runtime.agentName,
        displayName: runtime.displayName,
        agentPubKey: session.me,
        networkName: runtime.network.name,
        canonicalVerified: true,
        isTestNetwork: runtime.network.currencies.some(c => c.testOnly),
        currencies: runtime.network.currencies,
        creditStatus: hasCredits ? 'active' : 'pending_approval',
        appliedCreditLimits: limits ?? {},
        provisioningProgress: null,
        errorMessage: null,
      });
    } catch (err) {
      return this.setSnapshot({
        state: 'Disconnected',
        errorMessage: sanitizeWalletError(err),
      });
    }
  }

  async requestTestCredits(): Promise<CreditCheckOutcome> {
    const bridge = this.getBridge();
    if (bridge) {
      const outcome = await bridge.runCreditCheck();
      this.setSnapshot({
        creditStatus: outcome.creditStatus,
        appliedCreditLimits: outcome.appliedCreditLimits,
      });
      return outcome;
    }

    const session = await this.fetchSession();
    if (!session) {
      const outcome: CreditCheckOutcome = {
        creditStatus: 'unavailable',
        appliedCreditLimits: {},
        ledgerBalances: {},
        message: 'Connect a community wallet before requesting test credits.',
      };
      this.setSnapshot({ creditStatus: 'unavailable' });
      return outcome;
    }

    try {
      await session.unyt.initiateCreditCheck();
    } catch {
      // Check current applied credit limits even if check was already queued or completed.
    }
    const [limits, ledger] = await Promise.all([
      session.unyt.getMyCurrentAppliedCreditLimit().catch(() => ({})),
      session.unyt.getLedger().catch(() => ({ balance: {} })),
    ]);
    const active = Object.values(limits ?? {}).some(v => Number(v) > 0);
    const creditStatus: CreditOnboardingStatus = active ? 'active' : 'pending_approval';
    this.setSnapshot({
      creditStatus,
      appliedCreditLimits: limits ?? {},
    });
    return {
      creditStatus,
      appliedCreditLimits: limits ?? {},
      ledgerBalances: ledger?.balance ?? {},
      message: active
        ? 'Authorised HHT test credit limits are active on your account.'
        : 'Test credit activation is awaiting network confirmation or operator approval.',
    };
  }

  async reconnect(): Promise<WalletConnectionStatusSnapshot> {
    (this.deps.resetEscrowSession ?? resetEscrowSession)();
    const bridge = this.getBridge();
    if (bridge) {
      this.setSnapshot({ state: 'Connecting', errorMessage: null });
      try {
        const status = await bridge.reconnect();
        if (status.state === 'IncompatibleNetwork') {
          return this.setSnapshot({
            state: 'IncompatibleNetwork',
            incompatibilityReason: status.incompatibilityReason,
            errorMessage: status.errorMessage ? sanitizeWalletError(new Error(status.errorMessage)) : null,
          });
        }
        if (status.hasProvisionedWallet) {
          return await this.connectExisting(status.state === 'Synchronising');
        }
        return await this.detect();
      } catch (err) {
        return this.setSnapshot({
          state: 'Disconnected',
          errorMessage: sanitizeWalletError(err),
        });
      }
    }
    return this.detect();
  }
}

export function deriveConnectionDiagnostics(params: {
  connection: WalletConnectionStatusSnapshot;
  walletSnapshot: WalletSnapshot | null;
  adapterError: string | null;
  isStale: boolean;
  onboardingInterrupted: boolean;
}): ConnectionDiagnosticsSnapshot {
  const { connection, walletSnapshot, adapterError, isStale, onboardingInterrupted } = params;

  const isMock = Boolean(walletSnapshot?.isMockPreview);
  const walletState: WalletConnectionState = isMock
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

  const holohomesStatus: ConnectionDiagnosticsSnapshot['holohomesStatus'] = isMock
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

  const holohomesLabel =
    holohomesStatus === 'preview'
      ? 'Browser preview (local sample stays)'
      : holohomesStatus === 'disconnected'
        ? 'Disconnected from local HoloHomes node'
        : holohomesStatus === 'connecting'
          ? 'Connecting to HoloHomes…'
          : 'Connected to local HoloHomes cell';

  const communityStatus: ConnectionDiagnosticsSnapshot['communityStatus'] = isMock
    ? 'preview'
    : walletState === 'IncompatibleNetwork'
      ? 'incompatible'
      : connection.networkName
        ? 'joined'
        : 'not_joined';

  const communityLabel =
    communityStatus === 'preview'
      ? 'Simulated preview network'
      : communityStatus === 'incompatible'
        ? 'Incompatible community network'
        : communityStatus === 'joined'
          ? `${connection.networkName} (${connection.canonicalVerified ? 'canonical verified' : 'test community'})`
          : 'No community joined yet';

  const walletLabelMap: Record<WalletConnectionState, string> = {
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

  const syncStatus: ConnectionDiagnosticsSnapshot['syncStatus'] = isMock
    ? 'synced'
    : walletState === 'Synchronising'
      ? 'synchronising'
      : isStale
        ? 'stale'
        : walletState === 'Connected'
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

  const shortKey = connection.agentPubKey
    ? `${connection.agentPubKey.slice(0, 10)}…${connection.agentPubKey.slice(-6)}`
    : walletSnapshot?.agentKey
      ? `${walletSnapshot.agentKey.slice(0, 10)}…${walletSnapshot.agentKey.slice(-6)}`
      : 'Not established';

  const recoveryHint =
    walletState === 'IncompatibleNetwork'
      ? connection.incompatibilityReason ||
        'This network does not match the canonical HoloHomes build. Ask your community operator for an updated invitation.'
      : walletState === 'SetupFailed'
        ? connection.errorMessage || 'Setup could not finish cleanly. Retry setup without creating a duplicate identity.'
        : walletState === 'Disconnected'
          ? connection.errorMessage || 'Your local node went offline. Reconnect to restore your persisted identity and balances.'
          : walletState === 'NetworkRequired'
            ? 'Join an authorised HoloHomes test community with your network.json or invite link to set up your wallet.'
            : walletState === 'NoWallet' && connection.runtime === 'browser_preview'
              ? 'Launch HoloHomes with the Standalone Launcher to join a test community and activate a real Unyt wallet.'
              : null;

  return {
    holohomesStatus,
    holohomesLabel,
    communityStatus,
    communityLabel,
    walletState,
    walletLegacyStatus: walletSnapshot?.status ?? null,
    walletLabel: walletLabelMap[walletState],
    syncStatus,
    syncLabel,
    lastRefreshedAt: walletSnapshot?.lastRefreshedAt ?? null,
    runtimeEnvironmentLabel: runtimeEnvironmentLabelMap[connection.runtime],
    networkName: connection.networkName ?? walletSnapshot?.networkName ?? null,
    canonicalDnaLabel: connection.canonicalVerified
      ? 'Verified Alpha 1.1 canonical DNA'
      : 'Unverified / preview environment',
    agentSummary: connection.participantHandle
      ? `${connection.participantHandle} (${shortKey})`
      : shortKey,
    recoveryHint,
    canReconnect: walletState === 'Disconnected' || walletState === 'WalletAvailable',
    canRetrySetup: walletState === 'SetupFailed',
    canResumeOnboarding:
      (onboardingInterrupted && walletState !== 'Connected') ||
      walletState === 'NetworkRequired' ||
      walletState === 'SetupFailed' ||
      (connection.bridgeAvailable && walletState === 'NoWallet'),
    canRefreshWallet: walletState === 'Connected' || walletState === 'Synchronising',
  };
}
