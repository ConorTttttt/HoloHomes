import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { StandaloneBridgeController, type BridgeStatusResponse } from '../../../standalone/lib/bridge-controller.ts';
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

export interface DesktopLifecycleStage {
  id: string;
  label: string;
  status: 'pending' | 'active' | 'done' | 'degraded' | 'error';
  detail?: string;
}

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

  constructor(deps: LifecycleManagerDeps) {
    this.deps = deps;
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
    const depReady = Boolean(this.dependencyStatus?.verified);
    const credReady = credentials.state === 'ready' || credentials.state === 'unlocked_session';
    const mediaStatusLabel = this.deriveMediaLabel();
    const runtimeReady = this.phase === 'ready' || this.phase === 'degraded';

    const stages: DesktopLifecycleStage[] = [
      {
        id: 'app',
        label: 'Starting application',
        status: this.phase === 'starting_app' ? 'active' : 'done',
      },
      {
        id: 'components',
        label: 'Checking application components',
        status:
          this.phase === 'checking_dependencies' || this.phase === 'downloading_dependencies'
            ? 'active'
            : this.phase === 'error' && !depReady
              ? 'error'
              : depReady
                ? 'done'
                : 'pending',
        detail: this.dependencyProgress?.message ?? (depReady ? `Unyt ${this.dependencyStatus?.tag} verified` : undefined),
      },
      {
        id: 'account',
        label: 'Unlocking local account',
        status:
          this.phase === 'unlocking_account'
            ? 'active'
            : this.phase === 'keyring_action_required'
              ? 'error'
              : credReady && depReady
                ? 'done'
                : 'pending',
        detail: credentials.backendLabel,
      },
      {
        id: 'runtime',
        label: 'Starting local network services',
        status:
          this.phase === 'starting_runtime'
            ? 'active'
            : this.phase === 'error' && depReady && credReady
              ? 'error'
              : runtimeReady
                ? 'done'
                : 'pending',
        detail: this.runtime ? `${this.runtime.version}` : undefined,
      },
      {
        id: 'media',
        label: 'Optional photo service',
        status:
          mediaStatusLabel.startsWith('Available')
            ? 'done'
            : mediaStatusLabel.startsWith('Not bundled') ||
                mediaStatusLabel.startsWith('Not configured') ||
                mediaStatusLabel.startsWith('Ready for community')
              ? 'pending'
              : 'degraded',
        detail: mediaStatusLabel,
      },
    ];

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
    this.emit('checking_dependencies', 'Checking local Holochain runtime and wallet components…');

    try {
      this.runtime = this.deps.resolveRuntime();
      this.log(`Resolved runtime ${this.runtime.version} (${this.runtime.source})`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`Runtime resolution failed: ${msg}`);
      return this.emit('error', 'A compatible Holochain runtime is missing.', msg);
    }

    try {
      this.dependencyStatus = await this.deps.dependencyManager.ensureVerified(progress => {
        this.dependencyProgress = progress;
        const phase: DesktopLifecyclePhase =
          progress.phase === 'downloading' || progress.phase === 'verifying'
            ? 'downloading_dependencies'
            : 'checking_dependencies';
        this.emit(phase, progress.message);
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.dependencyStatus = await this.deps.dependencyManager.inspect().catch(() => null);
      this.log(`Dependency verification failed: ${msg}`);
      return this.emit('error', 'Unable to download or verify the Unyt wallet component.', msg);
    }

    this.emit('unlocking_account', 'Checking operating-system credential storage…');
    try {
      // Resolves (or provisions on first run) the keystore passphrase via OS keyring only.
      this.deps.credentialStore.resolvePassphrase();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`Credential store requires user action: ${msg}`);
      return this.emit('keyring_action_required', 'Local account unlock required.', msg);
    }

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
        onConductorExit: (code, signal) => {
          if (this.isShuttingDown) return;
          const detail = `Local Holochain service exited unexpectedly (code ${code ?? 'unknown'}${signal ? `, signal ${signal}` : ''}).`;
          this.log(detail);
          this.emit('degraded', 'Local network service stopped unexpectedly.', detail);
        },
        log: msg => this.log(msg),
      });

      const status = await this.controller.initialize();
      this.lastLauncherStatus = status;

      if (status.state === 'Disconnected' || status.state === 'SetupFailed') {
        return this.emit(
          'degraded',
          'HoloHomes opened in degraded mode. Retry connection or inspect diagnostics.',
          status.errorMessage,
        );
      }
      if (status.state === 'IncompatibleNetwork') {
        return this.emit(
          'degraded',
          'Your existing installation belongs to a different network or build.',
          status.incompatibilityReason,
        );
      }

      return this.emit(
        'ready',
        status.hasProvisionedWallet
          ? 'Your local HoloHomes account is ready.'
          : 'Welcome to HoloHomes. Ready to set up your account.',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`Bridge initialization failed: ${msg}`);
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
