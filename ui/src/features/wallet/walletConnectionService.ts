import { isHolochainLauncherEnv } from '../../adapters';
import {
  activateStandaloneSession,
  authoriseRuntimeAppPayload,
  currentDevnet,
  currentStandaloneSession,
  getEscrowSession,
  resetEscrowSession,
  type EscrowSession,
} from '../../unyt/session';
import { deriveComponentDiagnosticsSnapshot } from '../runtime/readinessAndDiagnostics';
import { ApplicationServiceRegistry } from '../runtime/serviceRegistry';
import {
  getExpectedDnaIdentity,
  parseInvitationText,
  validateInvitationClient,
  validateParticipantHandleClient,
} from './inviteParser';
import { detectLauncherBridge } from './launcherBridge';
import { sanitizeWalletError } from './walletMath';
import type {
  ConnectionDiagnosticsSnapshot,
  CreditCheckOutcome,
  CreditOnboardingStatus,
  InviteValidationReport,
  ServiceStatusRecord,
  StandaloneLauncherBridge,
  StandaloneRuntimeSession,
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
    expectedDna: getExpectedDnaIdentity(),
    networkTuning: null,
    isTestNetwork: true,
    currencies: [],
    creditStatus: 'not_requested',
    appliedCreditLimits: {},
    provisioningProgress: null,
    preloadedInvite: null,
    services: [],
    errorMessage: null,
    incompatibilityReason: null,
  };
}

export class WalletConnectionService {
  private snapshot: WalletConnectionStatusSnapshot;
  private listeners = new Set<(snap: WalletConnectionStatusSnapshot) => void>();
  private readonly deps: WalletConnectionDeps;
  private readonly serviceRegistry: ApplicationServiceRegistry;

  constructor(deps: WalletConnectionDeps = {}) {
    this.deps = deps;
    this.snapshot = initialSnapshot(deps);
    this.serviceRegistry = new ApplicationServiceRegistry({
      authoriseHolochainApp: authoriseRuntimeAppPayload,
      getAppPort: () => (this.deps.getStandaloneSession ?? currentStandaloneSession)()?.appPort,
      getAgentPubKey: () => this.snapshot.agentPubKey,
    });
  }

  getServiceRegistry(): ApplicationServiceRegistry {
    return this.serviceRegistry;
  }

  async refreshServices(): Promise<ServiceStatusRecord[]> {
    const bridge = this.getBridge();
    const services = await this.serviceRegistry.discoverFromBridge(bridge, true);
    this.setSnapshot({ services });
    return services;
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
        const services = status.services
          ? this.serviceRegistry.syncStatuses(status.services)
          : await this.serviceRegistry.discoverFromBridge(bridge);
        const nextBase: Partial<WalletConnectionStatusSnapshot> = {
          runtime: status.runtime,
          bridgeAvailable: true,
          participantHandle: status.participant.handle,
          displayName: status.participant.displayName,
          agentPubKey: status.participant.agentPubKey,
          networkName: status.network?.name ?? null,
          canonicalVerified: Boolean(status.network?.canonicalVerified),
          expectedDna: status.expectedDna ?? this.snapshot.expectedDna,
          networkTuning: status.networkTuning ?? this.snapshot.networkTuning,
          isTestNetwork: status.network?.currencies.some(c => c.testOnly) ?? true,
          currencies: status.network?.currencies ?? [],
          creditStatus: status.creditStatus,
          appliedCreditLimits: status.appliedCreditLimits ?? {},
          provisioningProgress: status.provisioningProgress,
          preloadedInvite: status.preloadedInvite ?? null,
          services,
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

    const clientValidation = validateInvitationClient(parsed.descriptor, this.snapshot.expectedDna);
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

    const clientValidation = validateInvitationClient(parsed.descriptor, this.snapshot.expectedDna);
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
      const services = runtime.services
        ? this.serviceRegistry.syncConnectionDescriptors(runtime.services)
        : this.serviceRegistry.listServices();

      const session = await this.fetchSession({ forceReconnect: true });
      if (!session) {
        return this.setSnapshot({
          state: expectSynchronising ? 'Synchronising' : 'Disconnected',
          participantHandle: runtime.agentName,
          displayName: runtime.displayName,
          agentPubKey: runtime.me,
          networkName: runtime.network.name,
          currencies: runtime.network.currencies,
          services,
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
        services,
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
  services?: ServiceStatusRecord[];
  flowstaVerified?: boolean;
}): ConnectionDiagnosticsSnapshot {
  return deriveComponentDiagnosticsSnapshot(params);
}
