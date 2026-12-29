import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import {
  StandaloneBridgeController,
  type BridgeStatusResponse,
  type CreditOnboardingStatus,
  type StartupStageEvent,
} from '../../../standalone/lib/bridge-controller.ts';
import type { CredentialStoreStatus, DesktopCredentialStore } from './credential-store.ts';
import type { DependencyProgress, DependencyStatus, UnytDependencyManager } from './dependency-manager.ts';
import type { DesktopPaths } from './paths.ts';
import type { ResolvedAppBundles, ResolvedHolochainBinary } from './runtime-resolver.ts';

export type DesktopLifecyclePhase =
  | 'starting_app'
  | 'checking_dependencies'
  | 'downloading_dependencies'
  | 'unlocking_account'
  | 'keyring_action_required'
  | 'starting_runtime'
  | 'ready'
  | 'degraded'
  | 'error'
  | 'shutting_down';

/**
 * The startup screen's steps, in order. Each one changes only when the runtime reports that it has
 * actually started, finished or failed (no timers, no estimated percentages).
 */
export const STARTUP_STAGES = [
  { id: 'app', label: 'Starting HoloHomes' },
  { id: 'identity', label: 'Opening your identity' },
  { id: 'node', label: 'Starting your local node' },
  { id: 'community', label: 'Connecting to your community' },
  { id: 'sync', label: 'Synchronising listings' },
  { id: 'wallet', label: 'Connecting your wallet' },
  { id: 'ready', label: 'Ready' },
] as const;

export type StartupStageId = (typeof STARTUP_STAGES)[number]['id'];
export type StartupStageStatus = 'pending' | 'active' | 'done' | 'degraded' | 'error' | 'skipped';

export interface DesktopLifecycleStage {
  id: StartupStageId;
  label: string;
  status: StartupStageStatus;
  detail?: string;
}

const WALLET_DETAIL: Record<CreditOnboardingStatus, { status: StartupStageStatus; detail: string }> = {
  active: { status: 'done', detail: 'Wallet connected. Your HHT test credits are active (test credits have no monetary value).' },
  pending_approval: {
    status: 'degraded',
    detail: 'Wallet connected. Your test credit is still being confirmed by the community ledger.',
  },
  not_requested: { status: 'degraded', detail: 'Wallet connected. Test credit has not been requested yet.' },
  unavailable: {
    status: 'degraded',
    detail: 'The wallet ledger has not answered yet. Balances will appear as soon as it does.',
  },
};

export interface DesktopLifecycleSnapshot {
  phase: DesktopLifecyclePhase;
  message: string;
  error: string | null;
  dependencyProgress: DependencyProgress | null;
  dependencyStatus: DependencyStatus | null;
  credentials: CredentialStoreStatus;
  runtimeVersion: string | null;
  runtimeSource: string | null;
  mediaStatusLabel: string;
  stages: DesktopLifecycleStage[];
  canRetry: boolean;
  canRestartService: boolean;
  updatedAt: number;
}

export interface LifecycleManagerDeps {
  paths: DesktopPaths;
  bundles: ResolvedAppBundles;
  resolveRuntime: () => ResolvedHolochainBinary;
  dependencyManager: UnytDependencyManager;
  credentialStore: DesktopCredentialStore;
  invitePath?: string;
  noMedia?: boolean;
  onSnapshot?: (snapshot: DesktopLifecycleSnapshot) => void;
  controllerFactory?: (opts: ConstructorParameters<typeof StandaloneBridgeController>[0]) => StandaloneBridgeController;
}

export class DesktopLifecycleManager {
  private readonly deps: LifecycleManagerDeps;
  private controller: StandaloneBridgeController | null = null;
  private runtime: ResolvedHolochainBinary | null = null;
  private dependencyStatus: DependencyStatus | null = null;
  private dependencyProgress: DependencyProgress | null = null;
  private phase: DesktopLifecyclePhase = 'starting_app';
  private message = 'Starting HoloHomes…';
  private error: string | null = null;
  private startupPromise: Promise<DesktopLifecycleSnapshot> | null = null;
  private shutdownPromise: Promise<void> | null = null;
  private isShuttingDown = false;
  private lastLauncherStatus: BridgeStatusResponse | null = null;
  private stageState = new Map<StartupStageId, { status: StartupStageStatus; detail?: string }>();

  constructor(deps: LifecycleManagerDeps) {
    this.deps = deps;
    this.resetStages();
  }

  private resetStages(): void {
    this.stageState = new Map(STARTUP_STAGES.map(s => [s.id, { status: 'pending' as StartupStageStatus }]));
  }

  private setStage(id: StartupStageId, status: StartupStageStatus, detail?: string): void {
    const prev = this.stageState.get(id);
    this.stageState.set(id, { status, detail: detail ?? prev?.detail });
  }

  /** Marks the step that was running when start-up stopped (or `fallback`) as failed. */
  private failActiveStage(detail: string | null, fallback: StartupStageId): void {
    const active = STARTUP_STAGES.find(s => this.stageState.get(s.id)?.status === 'active');
    this.setStage(active?.id ?? fallback, 'error', detail ?? undefined);
  }

  /** A milestone reported by the bridge controller: update its step and tell the window. */
  private onControllerStage(event: StartupStageEvent): void {
    this.setStage(event.stage, event.status, event.detail);
    this.log(`startup ${event.stage} ${event.status}${event.ms !== undefined ? ` after ${event.ms} ms` : ''}`);
    this.deps.onSnapshot?.(this.getSnapshot());
  }

  get activeController(): StandaloneBridgeController | null {
    return this.controller;
  }

  get resolvedRuntime(): ResolvedHolochainBinary | null {
    return this.runtime;
  }

  get lastDependencyStatus(): DependencyStatus | null {
    return this.dependencyStatus;
  }

  get cachedLauncherStatus(): BridgeStatusResponse | null {
    return this.lastLauncherStatus;
  }

  log(message: string): void {
    try {
      mkdirSync(this.deps.paths.logsDir, { recursive: true });
      const line = `${new Date().toISOString()} [desktop] ${message}\n`;
      appendFileSync(this.deps.paths.desktopLogFile, line, 'utf8');
    } catch {
      /* never fail runtime due to logging */
    }
  }

  getSnapshot(): DesktopLifecycleSnapshot {
    const credentials = this.deps.credentialStore.inspect();
    const mediaStatusLabel = this.deriveMediaLabel();
    const stages: DesktopLifecycleStage[] = STARTUP_STAGES.map(s => ({
      id: s.id,
      label: s.label,
      status: this.stageState.get(s.id)?.status ?? 'pending',
      detail: this.stageState.get(s.id)?.detail,
    }));

    return {
      phase: this.phase,
      message: this.message,
      error: this.error,
      dependencyProgress: this.dependencyProgress,
      dependencyStatus: this.dependencyStatus,
      credentials,
      runtimeVersion: this.runtime?.version ?? null,
      runtimeSource: this.runtime?.source ?? null,
      mediaStatusLabel,
      stages,
      canRetry: this.phase === 'error' || this.phase === 'degraded' || this.phase === 'keyring_action_required',
      canRestartService: Boolean(this.controller) && !this.isShuttingDown,
      updatedAt: Date.now(),
    };
  }

  private deriveMediaLabel(): string {
    if (!this.deps.bundles.mediaHappPath) {
      return 'Not bundled (optional — photos stay local)';
    }
    const mediaSvc = this.lastLauncherStatus?.services?.find(s => s.serviceId === 'holohomes-media-role');
    if (!mediaSvc) {
      return 'Ready for community setup (optional)';
    }
    if (mediaSvc.state === 'available') return 'Available (distributed photos active)';
    if (mediaSvc.state === 'connecting') return 'Synchronising (optional — bookings unaffected)';
    if (mediaSvc.state === 'incompatible') return 'Incompatible version (disabled — data untouched)';
    if (mediaSvc.state === 'not_configured') return 'Not configured (optional)';
    return 'Temporarily unavailable (optional — bookings unaffected)';
  }

  private emit(phase: DesktopLifecyclePhase, message: string, error: string | null = null): DesktopLifecycleSnapshot {
    this.phase = phase;
    this.message = message;
    this.error = error;
    const snap = this.getSnapshot();
    this.deps.onSnapshot?.(snap);
    return snap;
  }

  start(): Promise<DesktopLifecycleSnapshot> {
    if (this.isShuttingDown) {
      return Promise.resolve(this.getSnapshot());
    }
    if (this.startupPromise) {
      return this.startupPromise;
    }
    this.startupPromise = this.runStartup().finally(() => {
      this.startupPromise = null;
    });
    return this.startupPromise;
  }

  private async runStartup(): Promise<DesktopLifecycleSnapshot> {
    this.log('Starting HoloHomes desktop lifecycle');
    this.resetStages();
    this.setStage('app', 'active', 'Checking the bundled Holochain runtime…');
    this.emit('checking_dependencies', 'Checking local Holochain runtime and wallet components…');

    try {
      this.runtime = this.deps.resolveRuntime();
      this.log(`Resolved runtime ${this.runtime.version} (${this.runtime.source})`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`Runtime resolution failed: ${msg}`);
      this.setStage('app', 'error', 'The bundled Holochain runtime is missing or not compatible.');
      return this.emit('error', 'A compatible Holochain runtime is missing.', msg);
    }

    try {
      this.dependencyStatus = await this.deps.dependencyManager.ensureVerified(progress => {
        this.dependencyProgress = progress;
        const phase: DesktopLifecyclePhase =
          progress.phase === 'downloading' || progress.phase === 'verifying'
            ? 'downloading_dependencies'
            : 'checking_dependencies';
        this.setStage('app', 'active', progress.message);
        this.emit(phase, progress.message);
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.dependencyStatus = await this.deps.dependencyManager.inspect().catch(() => null);
      this.log(`Dependency verification failed: ${msg}`);
      this.setStage('app', 'error', 'The Unyt wallet component could not be downloaded or verified.');
      return this.emit('error', 'Unable to download or verify the Unyt wallet component.', msg);
    }
    this.setStage('app', 'done', `Holochain ${this.runtime.version} · Unyt ${this.dependencyStatus.tag} verified`);

    this.setStage('identity', 'active', 'Unlocking your keystore…');
    this.emit('unlocking_account', 'Checking operating-system credential storage…');
    try {
      // Resolves (or provisions on first run) the keystore passphrase via OS keyring only.
      this.deps.credentialStore.resolvePassphrase();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`Credential store requires user action: ${msg}`);
      this.setStage('identity', 'error', 'Your keystore needs to be unlocked.');
      return this.emit('keyring_action_required', 'Local account unlock required.', msg);
    }
    this.setStage('identity', 'active', `Keystore unlocked (${this.deps.credentialStore.inspect().backendLabel}). Reading your saved data…`);

    this.emit('starting_runtime', 'Initialising your local HoloHomes account services…');
    try {
      if (this.controller) {
        await this.controller.stop().catch(() => {});
        this.controller = null;
      }

      const createController =
        this.deps.controllerFactory ?? (opts => new StandaloneBridgeController(opts));

      this.controller = createController({
        dataDir: this.deps.paths.participantDir,
        happPath: this.deps.bundles.rentalsHappPath,
        unytHappPath: this.dependencyStatus.path,
        manifestPath: this.deps.bundles.rentalsManifestPath ?? undefined,
        mediaHappPath: this.deps.noMedia ? null : this.deps.bundles.mediaHappPath,
        dnaIdentityPath: this.deps.bundles.dnaIdentityPath,
        mediaIdentityPath: this.deps.bundles.mediaIdentityPath ?? undefined,
        holochainBin: this.runtime.path,
        keystoreDir: this.deps.paths.keystoreDir,
        conductorDataDir: this.deps.paths.conductorDataDir,
        conductorLogFile: this.deps.paths.conductorLogFile,
        preloadedInvitePath:
          this.deps.invitePath && existsSync(this.deps.invitePath) ? this.deps.invitePath : undefined,
        getKeystorePassphrase: async () => this.deps.credentialStore.resolvePassphrase(),
        onStartupStage: event => this.onControllerStage(event),
        onConductorExit: (code, signal) => {
          if (this.isShuttingDown) return;
          const detail = `Local Holochain service exited unexpectedly (code ${code ?? 'unknown'}${signal ? `, signal ${signal}` : ''}).`;
          this.log(detail);
          this.setStage('node', 'error', 'Your local node stopped unexpectedly. Restart it below; your data is kept.');
          this.emit('degraded', 'Local network service stopped unexpectedly.', detail);
        },
        log: msg => this.log(msg),
      });

      const status = await this.controller.initialize();
      this.lastLauncherStatus = status;

      if (status.state === 'NetworkRequired') {
        // First run (or identity saved without a community): the node starts when the participant
        // joins a community in onboarding, so these steps have not happened yet.
        const later = 'Starts when you join a community in the next step.';
        for (const id of ['node', 'community', 'sync', 'wallet'] as const) this.setStage(id, 'skipped', later);
        if (this.stageState.get('identity')?.status !== 'done') this.setStage('identity', 'done');
        this.setStage('ready', 'done', 'Ready to set up your account.');
        return this.emit('ready', 'Welcome to HoloHomes. Ready to set up your account.');
      }
      if (status.state === 'Disconnected' || status.state === 'SetupFailed') {
        this.failActiveStage(status.errorMessage, 'node');
        return this.emit(
          'degraded',
          'HoloHomes opened in degraded mode. Retry connection or inspect diagnostics.',
          status.errorMessage,
        );
      }
      if (status.state === 'IncompatibleNetwork') {
        this.failActiveStage(status.incompatibilityReason, 'identity');
        return this.emit(
          'degraded',
          'Your existing installation belongs to a different network or build.',
          status.incompatibilityReason,
        );
      }

      this.setStage('wallet', 'active', 'Reading your HHT test-credit wallet…');
      this.emit('starting_runtime', 'Connecting your wallet…');
      const ctrl = this.controller;
      const credit: CreditOnboardingStatus =
        typeof ctrl.checkWalletNow === 'function' ? await ctrl.checkWalletNow(15_000) : status.creditStatus;
      if (ctrl !== this.controller || this.isShuttingDown) return this.getSnapshot();
      this.lastLauncherStatus = ctrl.getStatus?.() ?? status;
      this.setStage('wallet', WALLET_DETAIL[credit].status, WALLET_DETAIL[credit].detail);
      this.setStage('ready', 'done', 'Your local HoloHomes account is ready.');
      return this.emit('ready', 'Your local HoloHomes account is ready.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`Bridge initialization failed: ${msg}`);
      this.failActiveStage(msg, 'node');
      return this.emit('error', 'Failed to start local HoloHomes services.', msg);
    }
  }

  async unlockWithManualPassphrase(passphrase: string): Promise<DesktopLifecycleSnapshot> {
    this.deps.credentialStore.unlockWithManualPassphrase(passphrase);
    return this.start();
  }

  async restartLocalService(): Promise<DesktopLifecycleSnapshot> {
    this.log('User requested restart of local service');
    if (this.controller) {
      await this.controller.stop().catch(() => {});
      this.controller = null;
    }
    return this.start();
  }

  requireController(): StandaloneBridgeController {
    if (!this.controller) {
      throw new Error('HoloHomes local service is not ready yet.');
    }
    return this.controller;
  }

  updateCachedStatus(status: BridgeStatusResponse): BridgeStatusResponse {
    this.lastLauncherStatus = status;
    return status;
  }

  async shutdown(): Promise<void> {
    if (this.shutdownPromise) {
      return this.shutdownPromise;
    }
    this.isShuttingDown = true;
    this.emit('shutting_down', 'Shutting down HoloHomes and local services…');
    this.shutdownPromise = (async () => {
      this.log('Graceful shutdown initiated');
      if (this.controller) {
        const ctrl = this.controller;
        this.controller = null;
        await ctrl.stop().catch(err => {
          this.log(`Error during conductor stop: ${err instanceof Error ? err.message : String(err)}`);
        });
      }
      this.deps.credentialStore.clearSessionPassphrase();
      this.log('Graceful shutdown complete');
    })();
    return this.shutdownPromise;
  }
}
