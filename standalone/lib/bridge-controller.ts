import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  encodeHashToBase64,
  getSigningCredentials,
  type AgentPubKey,
  type AppInfo,
  type CellId,
} from '@holochain/client';
import {
  agentInfoRefresh,
  bootstrapPollMaxMs,
  cellIdForRole,
  connectApp,
  firstAnswer,
  installApp,
  minPublishIntervalMs,
  requestTimeoutS,
  startLocalConductor,
  type LocalConductor,
} from '../../unyt/lib/conductor.ts';
import {
  identityFile as resolveIdentityFile,
  identityLabel as resolveIdentityLabel,
  isExperimental as resolveIsExperimental,
  readIdentity as resolveReadIdentity,
} from '../../scripts/dna-identity.mjs';
import { HH_ROLE, HoloHomesClient } from '../../unyt/lib/escrow.ts';
import { UNYT_HAPP } from '../../unyt/lib/library.ts';
import { HHT_UNITS } from '../../unyt/lib/network.ts';
import { HOLOHOMES_HAPP, retry } from '../../unyt/lib/stack.ts';
import { b64, UNYT_ROLE, UnytClient } from '../../unyt/lib/transactor.ts';
import {
  parseInviteInput,
  validateNetworkDescriptor,
  validateParticipantHandle,
  type InviteValidationResult,
  type NetworkDescriptorV2,
  planMediaInstall,
  type MediaInstallPlan,
} from './invite.ts';
import {
  buildLauncherArchitectureSnapshot,
  type LauncherArchitectureSnapshot,
} from './component-readiness.ts';
import {
  checkDirectoryBinding,
  inspectDataDir,
  persistJoinedParticipant,
  savePendingIdentity,
  type ParticipantProfile,
  type PersistedServiceSummary,
} from './participant-store.ts';
import {
  OptionalServiceRegistry,
  type OptionalServiceConfig,
  type ServiceAppCredentialPayload,
  type ServiceConnectionDescriptor,
  type ServiceDiscoveryAdapter,
  type ServiceDiscoveryContext,
  type ServiceStatusRecord,
} from './service-registry.ts';
import { collectNetworkFacts, describeNetworkHealth, NetworkHealthMonitor, type NetworkHealth } from './network-health.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const MEDIA_ROLE = 'media';
/** The trusted local record of the experimental media DNA (scripts/media-release.mjs verifies builds against it). */
const MEDIA_IDENTITY_FILE = path.join(REPO_ROOT, 'release', 'experimental', 'shared-media-dna-identity.json');

export type BridgeConnectionState =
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
    /** The media cell DNA hash this community expects, when it offers shared photographs. */
    media?: { dnaHash: string; dnaIdentity: string } | null;
  };
  holohomes: RuntimeAppPayload;
  unyt: RuntimeAppPayload;
  services?: ServiceConnectionDescriptor[];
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

export interface BridgeStatusResponse {
  state: BridgeConnectionState;
  runtime: 'standalone_launcher';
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
  expectedDna: ExpectedDnaIdentityInfo;
  networkTuning: NetworkTuningSummary;
  localHappSha256: string;
  /** The optional shared-media bundle on this installation and what the last setup did with it. */
  media: {
    localBundleSha256: string | null;
    bundleProblem: string | null;
    expectedDnaIdentity: string | null;
    lastPlan: MediaInstallPlan | null;
  };
  creditStatus: CreditOnboardingStatus;
  appliedCreditLimits: Record<string, string>;
  provisioningProgress: ProvisioningProgress | null;
  preloadedInvite?: {
    rawJson: string;
    validation: InviteValidationResult;
  } | null;
  services: ServiceStatusRecord[];
  components: LauncherArchitectureSnapshot;
  errorMessage: string | null;
  incompatibilityReason: string | null;
}

/**
 * A start-up milestone the controller has actually reached (docs/RESTART_RECOVERY.md). The desktop
 * startup screen shows these as they happen; nothing is estimated or timed in advance.
 *
 * - `identity`: the participant's saved data was read (returning or new participant).
 * - `node`: the local Holochain conductor process is up and its admin interface answers.
 * - `community`: the conductor's transport knows its own relay address (registered with the community).
 * - `sync`: the first network answer arrived, then this node declared its full arc again.
 */
export interface StartupStageEvent {
  stage: 'identity' | 'node' | 'community' | 'sync';
  status: 'active' | 'done' | 'degraded';
  detail: string;
  /** Milliseconds the step took, when it has finished. */
  ms?: number;
}

export interface BridgeControllerOptions {
  dataDir: string;
  happPath?: string;
  /** Optional explicit path to the verified Unyt hApp (defaults to unyt/vendor/unyt.happ). */
  unytHappPath?: string;
  /** When true, allows constructing before unyt.happ is downloaded; provision() still requires it. */
  allowDeferredUnyt?: boolean;
  /** Optional explicit DNA identity JSON path (overrides scripts/dna-identity.mjs discovery). */
  dnaIdentityPath?: string;
  /** Optional explicit media DNA identity JSON path. */
  mediaIdentityPath?: string;
  /** Optional explicit Holochain 0.7.1+ executable path. */
  holochainBin?: string;
  /** Optional separate keystore directory for desktop XDG layout. */
  keystoreDir?: string;
  /** Optional separate conductor data directory for desktop XDG layout. */
  conductorDataDir?: string;
  /** Optional explicit conductor log file path. */
  conductorLogFile?: string;
  /** Optional async passphrase provider invoked immediately before starting the conductor. */
  getKeystorePassphrase?: () => Promise<string>;
  /** Optional exit notification fired if the managed conductor terminates. */
  onConductorExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
  /** Optional start-up milestones (StartupStageEvent), emitted as they are reached. */
  onStartupStage?: (event: StartupStageEvent) => void;
  /** The combined rentals+media hApp (default dist/holo_airbnb_media.happ when present); null disables media. */
  mediaHappPath?: string | null;
  manifestPath?: string;
  preloadedInvitePath?: string;
  servicesConfigPath?: string;
  serviceAdapters?: ServiceDiscoveryAdapter[];
  log?: (msg: string) => void;
}

function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function loadExpectedDnaIdentity(explicitPath?: string): ExpectedDnaIdentityInfo {
  const file = explicitPath ? path.resolve(explicitPath) : resolveIdentityFile();
  const parsed = resolveReadIdentity(file);
  const dnaHash = typeof parsed.dnaHash === 'string' ? parsed.dnaHash : '';
  if (!dnaHash) {
    throw new Error(`Trusted DNA identity file (${file}) is missing dnaHash.`);
  }
  const experimental = explicitPath ? Boolean(parsed.experimental) : resolveIsExperimental(file);
  const sourceLabel = explicitPath
    ? experimental
      ? `EXPERIMENTAL (${path.basename(file)})`
      : `canonical (${path.basename(file)})`
    : resolveIdentityLabel(file);
  return {
    dnaHash,
    dnaVersion: typeof parsed.dnaVersion === 'string' ? parsed.dnaVersion : 'unknown',
    experimental,
    sourceLabel,
  };
}

/**
 * The optional combined rentals+media hApp: an explicit path (or HOLOHOMES_MEDIA_HAPP), else
 * holo_airbnb_media.happ beside the rentals hApp or in dist/. When a media-manifest.json is beside it,
 * its checksum and rentals DNA must match; any problem disables media for new installs only.
 */
function resolveMediaBundle(
  explicit: string | null | undefined,
  rentalsHappPath: string,
  mediaIdentityPath?: string,
): { path: string | null; sha256: string | null; problem: string | null; expectedDnaIdentity: string | null } {
  let expectedDnaIdentity: string | null = null;
  try {
    const identity = JSON.parse(
      readFileSync(mediaIdentityPath ?? process.env.HOLOHOMES_MEDIA_IDENTITY_FILE ?? MEDIA_IDENTITY_FILE, 'utf8'),
    );
    if (identity.experimental === true && typeof identity.dnaHash === 'string') expectedDnaIdentity = identity.dnaHash;
  } catch {
    expectedDnaIdentity = null;
  }
  if (explicit === null) return { path: null, sha256: null, problem: 'media disabled by configuration', expectedDnaIdentity };
  const requested = explicit ?? process.env.HOLOHOMES_MEDIA_HAPP;
  const candidates = requested
    ? [path.resolve(requested)]
    : [path.join(path.dirname(rentalsHappPath), 'holo_airbnb_media.happ'), path.join(REPO_ROOT, 'dist', 'holo_airbnb_media.happ')];
  const file = candidates.find(f => existsSync(f));
  if (!file) return { path: null, sha256: null, problem: requested ? `no media hApp at ${requested}` : null, expectedDnaIdentity };
  const sha256 = sha256File(file);
  const manifestFile = path.join(path.dirname(file), 'media-manifest.json');
  if (existsSync(manifestFile)) {
    try {
      const m = JSON.parse(readFileSync(manifestFile, 'utf8'));
      if (m.combinedHapp?.sha256 !== sha256) {
        return { path: null, sha256: null, problem: `${file} is not the hApp its media manifest describes`, expectedDnaIdentity };
      }
      if (expectedDnaIdentity && m.dna?.hash !== expectedDnaIdentity) {
        return { path: null, sha256: null, problem: `media DNA ${m.dna?.hash} is not the expected ${expectedDnaIdentity}`, expectedDnaIdentity };
      }
    } catch (err) {
      return { path: null, sha256: null, problem: `unreadable media manifest: ${err instanceof Error ? err.message : String(err)}`, expectedDnaIdentity };
    }
  }
  return { path: file, sha256, problem: null, expectedDnaIdentity };
}

function readNetworkTuning(): NetworkTuningSummary {
  const refresh = agentInfoRefresh();
  return {
    bootstrapPollMaxMs: bootstrapPollMaxMs(),
    agentInfoRefreshMs: refresh ? refresh.reSignFreqMs * 4 : null,
    minPublishIntervalMs: minPublishIntervalMs(),
    requestTimeoutS: requestTimeoutS(),
  };
}

function verifyBuildManifestIfPresent(
  manifestPath: string | undefined,
  happPath: string,
  localHappSha256: string,
  expectedDna: ExpectedDnaIdentityInfo,
): void {
  const candidate = manifestPath
    ? path.resolve(manifestPath)
    : path.join(path.dirname(happPath), 'holohomes-manifest.json');
  if (!existsSync(candidate)) return;
  const manifest = JSON.parse(readFileSync(candidate, 'utf8')) as {
    happ?: { sha256?: string };
    dna?: { hash?: string };
    application?: { version?: string };
  };
  if (manifest.dna?.hash && manifest.dna.hash !== expectedDna.dnaHash) {
    throw new Error(
      `Build manifest (${candidate}) DNA ${manifest.dna.hash} does not match expected ${expectedDna.sourceLabel} (${expectedDna.dnaHash}).`,
    );
  }
  if (manifest.happ?.sha256 && manifest.happ.sha256 !== localHappSha256) {
    throw new Error(
      `Local hApp (${happPath}) sha256 ${localHappSha256.slice(0, 12)}… does not match build manifest (${candidate}) sha256 ${manifest.happ.sha256.slice(0, 12)}….`,
    );
  }
}

async function closeWs(ws: { client: unknown }): Promise<void> {
  try {
    const fn = (ws.client as { close?: () => Promise<void> | void }).close;
    if (typeof fn === 'function') {
      await fn.call(ws.client);
    }
  } catch {
    /* ignore close errors */
  }
}

async function checkBootstrapReachable(bootstrapUrl: string): Promise<{ reachable: boolean; detail: string }> {
  const base = bootstrapUrl.replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(`${base}/health`, { signal: controller.signal });
    if (res.ok) {
      return { reachable: true, detail: 'Bootstrap & relay server responded cleanly.' };
    }
    return { reachable: false, detail: `Bootstrap server responded with status ${res.status}.` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { reachable: false, detail: `Could not reach bootstrap server (${msg}).` };
  } finally {
    clearTimeout(timer);
  }
}

export class StandaloneBridgeController {
  readonly dataDir: string;
  readonly happPath: string;
  readonly unytHappPath: string;
  readonly expectedDna: ExpectedDnaIdentityInfo;
  readonly canonicalDnaHash: string;
  readonly localHappSha256: string;
  readonly networkTuning: NetworkTuningSummary;
  private readonly log: (msg: string) => void;
  private readonly holochainBin?: string;
  private readonly keystoreDir?: string;
  private readonly conductorDataDir?: string;
  private readonly conductorLogFile?: string;
  private readonly getKeystorePassphrase?: () => Promise<string>;
  private readonly onConductorExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
  private readonly onStartupStage?: (event: StartupStageEvent) => void;
  private readonly preloadedInvitePath?: string;
  private readonly servicesConfigPath?: string;
  private readonly serviceRegistry: OptionalServiceRegistry;
  /** The combined rentals+media bundle, or null (media unavailable for new installs). */
  readonly mediaHappPath: string | null;
  readonly localMediaHappSha256: string | null;
  private readonly expectedMediaDnaIdentity: string | null;
  private mediaBundleProblem: string | null = null;
  private lastMediaPlan: MediaInstallPlan | null = null;

  private conductor: LocalConductor | null = null;
  private installedAppsCache: AppInfo[] = [];
  private holohomesAppReady = false;
  private state: BridgeConnectionState = 'DetectingWallet';
  private profile: ParticipantProfile | null = null;
  private pendingIdentity: { handle: string; displayName: string } | null = null;
  private network: NetworkDescriptorV2 | null = null;
  private creditStatus: CreditOnboardingStatus = 'not_requested';
  private appliedCreditLimits: Record<string, string> = {};
  private progress: ProvisioningProgress | null = null;
  private errorMessage: string | null = null;
  private incompatibilityReason: string | null = null;
  private preloadedInvite: { rawJson: string; validation: InviteValidationResult } | null = null;
  private operationLock: Promise<unknown> = Promise.resolve();
  private creditRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  /** Network readiness checks: one at a time, reused for 3 s (see network-health.ts). */
  private readonly networkHealthMonitor = new NetworkHealthMonitor(() => this.checkNetworkHealth());

  constructor(opts: BridgeControllerOptions) {
    this.dataDir = path.resolve(opts.dataDir);
    this.happPath = path.resolve(
      opts.happPath ??
        (existsSync(path.join(REPO_ROOT, 'dist', 'holo_airbnb.happ'))
          ? path.join(REPO_ROOT, 'dist', 'holo_airbnb.happ')
          : HOLOHOMES_HAPP),
    );
    if (!existsSync(this.happPath)) {
      throw new Error(`HoloHomes hApp not found at ${this.happPath}. Run npm run build:canonical or pass --happ.`);
    }
    this.unytHappPath = path.resolve(opts.unytHappPath ?? UNYT_HAPP);
    if (!opts.allowDeferredUnyt && !existsSync(this.unytHappPath)) {
      throw new Error(`Unyt hApp not found at ${this.unytHappPath}. Run npm run fetch -w unyt.`);
    }
    this.holochainBin = opts.holochainBin;
    this.keystoreDir = opts.keystoreDir ? path.resolve(opts.keystoreDir) : undefined;
    this.conductorDataDir = opts.conductorDataDir ? path.resolve(opts.conductorDataDir) : undefined;
    this.conductorLogFile = opts.conductorLogFile ? path.resolve(opts.conductorLogFile) : undefined;
    this.getKeystorePassphrase = opts.getKeystorePassphrase;
    this.onConductorExit = opts.onConductorExit;
    this.onStartupStage = opts.onStartupStage;
    this.expectedDna = loadExpectedDnaIdentity(opts.dnaIdentityPath);
    this.canonicalDnaHash = this.expectedDna.dnaHash;
    this.localHappSha256 = sha256File(this.happPath);
    this.networkTuning = readNetworkTuning();
    verifyBuildManifestIfPresent(opts.manifestPath, this.happPath, this.localHappSha256, this.expectedDna);
    // Optional media bundle: problems disable media for new installs and never stop the launcher.
    const media = resolveMediaBundle(opts.mediaHappPath, this.happPath, opts.mediaIdentityPath);
    this.mediaHappPath = media.path;
    this.localMediaHappSha256 = media.sha256;
    this.mediaBundleProblem = media.problem;
    this.expectedMediaDnaIdentity = media.expectedDnaIdentity;
    this.preloadedInvitePath = opts.preloadedInvitePath;
    this.servicesConfigPath = opts.servicesConfigPath ? path.resolve(opts.servicesConfigPath) : undefined;
    this.serviceRegistry = new OptionalServiceRegistry(opts.serviceAdapters);
    this.log = opts.log ?? (m => console.log(`[standalone] ${m}`));
  }

  private getServiceDiscoveryContext(): ServiceDiscoveryContext {
    return {
      dataDir: this.dataDir,
      servicesConfigPath: this.servicesConfigPath,
      network: this.network,
      agentPubKey: this.profile?.agentPubKey ?? null,
      installedApps: this.installedAppsCache,
      participantAppId: this.profile?.holohomesAppId ?? null,
      expectedMediaDnaHash: this.network?.media?.dnaHash ?? null,
    };
  }

  private async refreshOptionalServicesInternal(): Promise<ServiceStatusRecord[]> {
    try {
      await this.serviceRegistry.discoverAll(this.getServiceDiscoveryContext());
      await this.annotateMediaStatus();
      return this.serviceRegistry.listServices();
    } catch (err) {
      this.log(`optional service discovery skipped: ${err instanceof Error ? err.message : String(err)}`);
      return this.serviceRegistry.listServices();
    }
  }

  /**
   * Plain-language media states (docs/STANDALONE_MEDIA_VERIFICATION.md): available, synchronising (cell
   * installed, no other media peer known yet), unavailable, role absent, incompatible version. Never
   * reinstalls anything: an app installed without media, or with another media DNA, is left as it is.
   */
  private async annotateMediaStatus(): Promise<void> {
    const rec = this.serviceRegistry.listServices().find(s => s.serviceId === 'holohomes-media-role');
    if (!rec) return;
    if (rec.metadata?.mediaCondition === 'role_absent') {
      this.serviceRegistry.annotate(rec.serviceId, {
        state: 'unavailable',
        healthy: false,
        message:
          'This community offers shared photos, but this wallet was installed without them. Photos stay on this device; bookings, messages and payments are unaffected. Nothing was reinstalled.',
      });
      return;
    }
    if (rec.state === 'incompatible') {
      this.serviceRegistry.annotate(rec.serviceId, {
        healthy: false,
        message: `${rec.message} Shared photos are disabled; your identity and data were left untouched.`,
        metadata: { mediaCondition: 'incompatible' },
      });
      return;
    }
    if (rec.state !== 'available' || !this.conductor || rec.transport.kind !== 'holochain_cell') return;
    const transport = rec.transport;
    const app = this.installedAppsCache.find(a => a.installed_app_id === transport.appId);
    if (!app) return;
    try {
      const dna = cellIdForRole(app, MEDIA_ROLE)[0];
      const peers = (await this.conductor.admin.agentInfo({ dna_hashes: [dna] })).length;
      if (peers <= 1) {
        this.serviceRegistry.annotate(rec.serviceId, {
          state: 'connecting',
          healthy: true,
          message: 'Shared photos are installed; looking for other photo holders on the network. Your own photos and bookings work meanwhile.',
          metadata: { mediaCondition: 'synchronising', knownMediaPeers: peers },
        });
      } else {
        this.serviceRegistry.annotate(rec.serviceId, { metadata: { mediaCondition: 'available', knownMediaPeers: peers } });
      }
    } catch {
      /* peer count unknown: keep the probe's verdict */
    }
  }

  private summarizePersistedServices(services: ServiceStatusRecord[]): Record<string, PersistedServiceSummary> | undefined {
    if (services.length === 0) return undefined;
    const summary: Record<string, PersistedServiceSummary> = {};
    for (const svc of services) {
      summary[svc.serviceId] = {
        serviceId: svc.serviceId,
        capability: svc.capability,
        transportKind: svc.transport.kind,
        ...(svc.transport.kind === 'holochain_cell' ? { appId: svc.transport.appId } : {}),
      };
    }
    return summary;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.operationLock.then(task, task);
    this.operationLock = next.catch(() => {});
    return next;
  }

  private setProgress(phase: ProvisioningPhase, stepNumber: number, totalSteps: number, message: string) {
    this.progress = { phase, stepNumber, totalSteps, message };
  }

  private stage(event: StartupStageEvent): void {
    try {
      this.onStartupStage?.(event);
    } catch {
      /* an observer must never break start-up */
    }
  }

  async initialize(): Promise<BridgeStatusResponse> {
    return this.enqueue(async () => {
      if (this.preloadedInvitePath && existsSync(this.preloadedInvitePath)) {
        try {
          const rawJson = readFileSync(this.preloadedInvitePath, 'utf8');
          const parsed = parseInviteInput(rawJson);
          if (parsed.ok) {
            const validation = validateNetworkDescriptor(parsed.descriptor, {
              expectedCanonicalDna: this.expectedDna.dnaHash,
              localHappSha256: this.localHappSha256,
              expectedDnaVersion: this.expectedDna.dnaVersion,
              expectedExperimental: this.expectedDna.experimental,
            });
            this.preloadedInvite = { rawJson, validation };
          }
        } catch {
          this.preloadedInvite = null;
        }
      }

      await this.detectInternal();
      return this.getStatus();
    });
  }

  private async detectInternal(): Promise<void> {
    this.state = 'DetectingWallet';
    this.errorMessage = null;
    this.incompatibilityReason = null;

    const inspection = inspectDataDir(this.dataDir);
    if (inspection.corruptedError) {
      this.state = 'SetupFailed';
      this.errorMessage = inspection.corruptedError;
      return;
    }

    if (inspection.pendingIdentity) {
      this.pendingIdentity = {
        handle: inspection.pendingIdentity.handle,
        displayName: inspection.pendingIdentity.displayName,
      };
    }

    if (!inspection.marker && inspection.hasConductor) {
      this.state = 'IncompatibleNetwork';
      this.incompatibilityReason =
        'This data directory holds a conductor created before canonical builds (no holohomes-node.json). Use a fresh data directory.';
      return;
    }

    if (!inspection.marker || !inspection.network) {
      this.stage({
        stage: 'identity',
        status: 'done',
        detail: inspection.pendingIdentity
          ? `Saved identity @${inspection.pendingIdentity.handle} found; join a community to finish setting up.`
          : 'No identity on this device yet: you will create one next.',
      });
      this.profile = inspection.profile;
      this.network = null;
      this.holohomesAppReady = false;
      this.installedAppsCache = [];
      await this.refreshOptionalServicesInternal();
      this.state = 'NetworkRequired';
      return;
    }

    // Validate persisted network descriptor against canonical DNA & local hApp BEFORE starting conductor.
    const validation = validateNetworkDescriptor(inspection.network, {
      expectedCanonicalDna: this.expectedDna.dnaHash,
      localHappSha256: this.localHappSha256,
      expectedDnaVersion: this.expectedDna.dnaVersion,
      expectedExperimental: this.expectedDna.experimental,
    });
    if (!validation.valid) {
      this.network = inspection.network;
      this.profile = inspection.profile;
      this.state = 'IncompatibleNetwork';
      this.incompatibilityReason = validation.message ?? 'Persisted network is incompatible with this HoloHomes build.';
      return;
    }

    const binding = checkDirectoryBinding(this.dataDir, inspection.network, inspection.marker.name);
    if (!binding.ok) {
      this.state = 'IncompatibleNetwork';
      this.incompatibilityReason = binding.message;
      return;
    }

    this.network = inspection.network;
    const handle = inspection.marker.name;
    this.stage({
      stage: 'identity',
      status: 'done',
      detail: `Returning participant @${handle} on ${inspection.network.name}.`,
    });
    const hhAppId = `holohomes-${handle}`;
    const unytAppId = `unyt-${handle}`;

    try {
      const conductor = await this.ensureConductorRunning(inspection.network.bootstrapUrl);
      const apps = await conductor.admin.listApps({});
      this.installedAppsCache = apps;
      const hhApp = apps.find(a => a.installed_app_id === hhAppId);
      const unytApp = apps.find(a => a.installed_app_id === unytAppId);
      this.holohomesAppReady = Boolean(hhApp);

      if (!hhApp || !unytApp) {
        // Partial/incomplete state on disk: never silently invent a replacement key.
        this.state = 'SetupFailed';
        this.errorMessage = hhApp || unytApp
          ? 'Detected an incomplete setup where only one of HoloHomes or Unyt was installed. Retry setup to finish pairing.'
          : 'Persisted network configuration found, but no installed cells exist in the conductor yet.';
        return;
      }

      const hhKey = b64(hhApp.agent_pub_key);
      const unytKey = b64(unytApp.agent_pub_key);
      if (hhKey !== unytKey) {
        this.state = 'IncompatibleNetwork';
        this.incompatibilityReason =
          'HoloHomes and Unyt cells are running under different agent keys; escrow requires one shared identity.';
        return;
      }
      if (hhKey === inspection.network.executor || hhKey === inspection.network.unyt.progenitor) {
        this.state = 'IncompatibleNetwork';
        this.incompatibilityReason =
          'Refusing to run a participant wallet with the network executor or progenitor identity.';
        return;
      }

      const hhDna = b64(cellIdForRole(hhApp, HH_ROLE)[0]);
      const unytDna = b64(cellIdForRole(unytApp, UNYT_ROLE)[0]);
      if (hhDna !== inspection.network.holohomesDnaHash || unytDna !== inspection.network.unyt.dnaHash) {
        this.state = 'IncompatibleNetwork';
        this.incompatibilityReason = 'Installed cell DNA hashes do not match the joined community descriptor.';
        return;
      }

      const foreign = this.findForeignApps(apps, inspection.network, hhAppId, unytAppId);
      if (foreign.length > 0) {
        this.state = 'IncompatibleNetwork';
        this.incompatibilityReason = `Conductor contains apps from another network (${foreign.join(', ')}).`;
        return;
      }

      const services = await this.refreshOptionalServicesInternal();
      const displayName = inspection.profile?.displayName ?? handle;
      const persisted = persistJoinedParticipant(this.dataDir, {
        handle,
        displayName,
        agentPubKey: hhKey,
        holohomesAppId: hhAppId,
        unytAppId,
        descriptor: inspection.network,
        services: this.summarizePersistedServices(services),
      });
      this.profile = persisted.profile;

      await this.warmUpNetwork(conductor, hhAppId);
      this.state = 'WalletAvailable';
      this.log(`detected persisted wallet for ${handle} (${hhKey.slice(0, 10)}…) on ${inspection.network.name}`);
      this.scheduleCreditSnapshotRefresh(conductor, unytAppId);
    } catch (err) {
      this.state = 'Disconnected';
      this.errorMessage = err instanceof Error ? err.message : String(err);
    }
  }

  /**
   * Bounded network warm-up before the page's first reads (docs/RESTART_RECOVERY.md, "Warm-up"):
   * a cheap HoloHomes read, repeated every 3 s without waiting for a lost one, until one answers,
   * then until this node declares its full arc again; at most 30 s in all. Read-only; on timeout
   * the launcher carries on and the network status says so.
   */
  private async warmUpNetwork(conductor: LocalConductor, hhAppId: string): Promise<void> {
    let ws: Awaited<ReturnType<typeof connectApp>> | null = null;
    try {
      ws = await connectApp(conductor.admin, conductor.appPort, hhAppId);
      const hh = new HoloHomesClient(ws);
      const t0 = Date.now();
      this.stage({ stage: 'sync', status: 'active', detail: 'Waiting for the first answer from the community network…' });
      const r = await firstAnswer(() => hh.getEscrowServices(), { everyMs: 3_000, maxMs: 30_000 });
      this.stage({
        stage: 'sync',
        status: 'active',
        detail: r.answered
          ? `The network answered after ${(r.ms / 1000).toFixed(1)} s; catching up on listings and messages…`
          : `No answer from the network after ${(r.ms / 1000).toFixed(1)} s; still trying…`,
      });
      // Then until this node is an authority again (its reads stay local), within the same 30 s.
      const arc = await conductor.awaitOwnFullArc({ timeoutMs: Math.max(0, 30_000 - (Date.now() - t0)) });
      const ms = Date.now() - t0;
      this.stage(
        arc !== null && r.answered
          ? { stage: 'sync', status: 'done', detail: `Up to date with the community after ${(ms / 1000).toFixed(1)} s.`, ms }
          : {
              stage: 'sync',
              status: 'degraded',
              detail: 'Still synchronising: new listings and messages may take a moment to appear. You can use HoloHomes meanwhile.',
              ms,
            },
      );
      this.log(
        (r.answered
          ? `network warm-up: first answer after ${r.ms} ms (${r.attempts} probe(s), ${r.unanswered} unanswered)`
          : `network warm-up: no answer within ${r.ms} ms`) +
          (arc !== null ? `; full arc after ${Date.now() - t0} ms` : '; full arc not declared yet; continuing'),
      );
    } catch (err) {
      this.log(`network warm-up skipped: ${err instanceof Error ? err.message : String(err)}`);
      this.stage({ stage: 'sync', status: 'degraded', detail: 'Could not check the network yet; HoloHomes will keep synchronising in the background.' });
    } finally {
      if (ws) await closeWs(ws);
    }
  }

  private findForeignApps(apps: AppInfo[], network: NetworkDescriptorV2, hhAppId: string, unytAppId: string): string[] {
    const foreign: string[] = [];
    for (const app of apps) {
      if (app.installed_app_id === hhAppId || app.installed_app_id === unytAppId) continue;
      const role = app.installed_app_id.startsWith('holohomes-')
        ? HH_ROLE
        : app.installed_app_id.startsWith('unyt-')
          ? UNYT_ROLE
          : null;
      if (!role || !app.cell_info[role]) continue;
      const expected = role === HH_ROLE ? network.holohomesDnaHash : network.unyt.dnaHash;
      try {
        if (b64(cellIdForRole(app, role)[0]) !== expected) {
          foreign.push(app.installed_app_id);
        }
      } catch {
        foreign.push(app.installed_app_id);
      }
    }
    return foreign;
  }

  private async ensureConductorRunning(bootstrapUrl: string): Promise<LocalConductor> {
    if (this.conductor) {
      const existing = this.conductor;
      try {
        await existing.admin.listApps({});
        return existing;
      } catch {
        this.conductor = null;
        await existing.stop().catch(() => {});
      }
    }
    const keystorePassphrase = this.getKeystorePassphrase ? await this.getKeystorePassphrase() : undefined;
    const nodeT0 = Date.now();
    this.stage({ stage: 'node', status: 'active', detail: 'Opening your local databases and keystore…' });
    const conductor = await startLocalConductor({
      dataDir: path.join(this.dataDir, 'conductor'),
      bootstrapUrl,
      logFile: this.conductorLogFile ?? path.join(this.dataDir, 'conductor.log'),
      holochainBin: this.holochainBin,
      keystoreDir: this.keystoreDir,
      conductorDataDir: this.conductorDataDir,
      keystorePassphrase,
      onExit: (code, signal) => {
        if (this.conductor?.pid === conductor.pid) {
          this.conductor = null;
          this.state = 'Disconnected';
          this.errorMessage = `Local Holochain service exited unexpectedly (code ${code ?? 'unknown'}${signal ? `, signal ${signal}` : ''}).`;
          this.onConductorExit?.(code, signal);
        }
      },
    });
    this.conductor = conductor;
    this.stage({
      stage: 'node',
      status: 'done',
      detail: `Local node running (${((Date.now() - nodeT0) / 1000).toFixed(1)} s).`,
      ms: Date.now() - nodeT0,
    });
    this.stage({ stage: 'community', status: 'active', detail: 'Registering with the community relay…' });
    // The first network reads (credit snapshot, the UI's first page) wait until the transport
    // knows its own address; earlier requests are dropped and stall for the 60 s request timeout
    // (docs/RESTART_RECOVERY.md). Bounded: after 15 s the launcher carries on and the network
    // status shows "Joining the network".
    const own = await conductor.awaitOwnTransportUrl({ timeoutMs: 15_000 });
    this.log(own.url ? `network address known ${own.ms} ms after start-up` : `network address not known after ${own.ms} ms; continuing`);
    this.stage(
      own.url
        ? { stage: 'community', status: 'done', detail: `Connected to the community relay (${(own.ms / 1000).toFixed(1)} s).`, ms: own.ms }
        : {
            stage: 'community',
            status: 'degraded',
            detail: `The community relay has not answered after ${(own.ms / 1000).toFixed(0)} s. Check your network connection; HoloHomes keeps trying.`,
            ms: own.ms,
          },
    );
    return conductor;
  }

  private scheduleCreditSnapshotRefresh(
    conductor: LocalConductor,
    unytAppId: string,
    delayMs = 2_000,
  ): void {
    if (this.creditRefreshTimer) {
      clearTimeout(this.creditRefreshTimer);
      this.creditRefreshTimer = null;
    }
    const timer = setTimeout(() => {
      if (this.creditRefreshTimer === timer) {
        this.creditRefreshTimer = null;
      }
      if (this.conductor !== conductor) return;
      void this.refreshCreditSnapshot(conductor, unytAppId, 15_000);
    }, delayMs);
    timer.unref();
    this.creditRefreshTimer = timer;
  }

  private async refreshCreditSnapshot(
    conductor: LocalConductor,
    unytAppId: string,
    timeoutMs = 15_000,
  ): Promise<void> {
    try {
      const unytWs = await connectApp(conductor.admin, conductor.appPort, unytAppId);
      try {
        const unyt = new UnytClient(unytWs);
        const limitsCall = unyt.getMyCurrentAppliedCreditLimit();
        limitsCall.catch(() => {});
        let timer: ReturnType<typeof setTimeout> | null = null;
        const limits = await Promise.race([
          limitsCall,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`credit snapshot timed out after ${timeoutMs}ms`)), timeoutMs);
            timer.unref();
          }),
        ]).finally(() => {
          if (timer) clearTimeout(timer);
        });
        if (this.conductor !== conductor) return;
        this.appliedCreditLimits = limits ?? {};
        const hasAnyLimit = Object.values(this.appliedCreditLimits).some(v => Number(v) > 0);
        this.creditStatus = hasAnyLimit ? 'active' : 'pending_approval';
      } finally {
        await closeWs(unytWs);
      }
    } catch {
      if (this.conductor === conductor) {
        this.creditStatus = 'unavailable';
      }
    }
  }

  getStatus(): BridgeStatusResponse {
    const net = this.network;
    const handle = this.profile?.handle ?? this.pendingIdentity?.handle ?? null;
    const displayName = this.profile?.displayName ?? this.pendingIdentity?.displayName ?? null;
    const services = this.serviceRegistry.listServices();
    const mediaService = this.serviceRegistry.getMediaStatus();
    const components = buildLauncherArchitectureSnapshot({
      state: this.state,
      profile: this.profile,
      pendingIdentity: this.pendingIdentity,
      network: net,
      canonicalDnaHash: this.expectedDna.dnaHash,
      expectedDnaVersion: this.expectedDna.dnaVersion,
      expectedDnaExperimental: this.expectedDna.experimental,
      holohomesAppReady: this.holohomesAppReady,
      creditStatus: this.creditStatus,
      appliedCreditLimits: this.appliedCreditLimits,
      services,
      mediaService,
      errorMessage: this.errorMessage,
      incompatibilityReason: this.incompatibilityReason,
    });
    return {
      state: this.state,
      runtime: 'standalone_launcher',
      hasPersistedIdentity: Boolean(this.profile?.agentPubKey || this.pendingIdentity?.handle),
      hasProvisionedWallet: Boolean(
        this.profile?.agentPubKey &&
          (this.state === 'WalletAvailable' ||
            this.state === 'Connected' ||
            this.state === 'Synchronising' ||
            this.state === 'Disconnected'),
      ),
      participant: {
        handle,
        displayName,
        agentPubKey: this.profile?.agentPubKey ?? null,
      },
      network: net
        ? {
            name: net.name,
            bootstrapUrl: net.bootstrapUrl,
            networkSeed: net.networkSeed,
            holohomesDnaHash: net.holohomesDnaHash,
            unytDnaHash: net.unyt.dnaHash,
            canonicalVerified: net.holohomes?.dnaIdentity === this.canonicalDnaHash,
            creditLimit: net.creditLimit,
            warning: net.warning,
            currencies: net.currencies.map(c => ({
              symbol: c.symbol,
              fiat: c.fiat,
              index: c.index,
              name: c.name ?? `HoloHomes Test Credits (${c.fiat})`,
              testOnly: Boolean(c.testOnly),
            })),
          }
        : null,
      canonicalDnaHash: this.canonicalDnaHash,
      expectedDna: this.expectedDna,
      networkTuning: this.networkTuning,
      localHappSha256: this.localHappSha256,
      media: {
        localBundleSha256: this.localMediaHappSha256,
        bundleProblem: this.mediaBundleProblem,
        expectedDnaIdentity: this.expectedMediaDnaIdentity,
        lastPlan: this.lastMediaPlan,
      },
      creditStatus: this.creditStatus,
      appliedCreditLimits: this.appliedCreditLimits,
      provisioningProgress: this.progress,
      preloadedInvite: this.preloadedInvite,
      services,
      components,
      errorMessage: this.errorMessage,
      incompatibilityReason: this.incompatibilityReason,
    };
  }

  async listServices(): Promise<ServiceStatusRecord[]> {
    return this.serviceRegistry.listServices();
  }

  async refreshServices(): Promise<ServiceStatusRecord[]> {
    return this.enqueue(async () => {
      if (this.conductor) {
        try {
          this.installedAppsCache = await this.conductor.admin.listApps({});
        } catch {
          /* keep cached app list; optional discovery must not throw */
        }
      }
      return this.refreshOptionalServicesInternal();
    });
  }

  async registerService(config: Omit<OptionalServiceConfig, 'source'>): Promise<ServiceStatusRecord> {
    return this.enqueue(async () => {
      this.serviceRegistry.registerRuntimeService(config);
      const all = await this.refreshOptionalServicesInternal();
      const found = all.find(s => s.serviceId === config.serviceId);
      if (!found) {
        throw new Error(`Registered service "${config.serviceId}" was not found after discovery.`);
      }
      return found;
    });
  }

  async getServiceConnection(serviceId: string): Promise<ServiceConnectionDescriptor> {
    return this.enqueue(async () => {
      if (!serviceId.trim()) {
        throw new Error('serviceId is required.');
      }
      if (this.conductor) {
        try {
          this.installedAppsCache = await this.conductor.admin.listApps({});
        } catch {
          /* keep cached apps */
        }
      }
      return this.serviceRegistry.buildServiceConnection(
        serviceId.trim(),
        this.getServiceDiscoveryContext(),
        async app => {
          if (!this.conductor) {
            throw new Error('Conductor is not running.');
          }
          return this.buildAppCredentialPayload(this.conductor.admin, app);
        },
      );
    });
  }

  async setIdentity(input: { handle: string; displayName?: string }): Promise<BridgeStatusResponse> {
    return this.enqueue(async () => {
      const check = validateParticipantHandle(input.handle);
      if (!check.ok) {
        throw new Error(check.message);
      }
      const displayName = (input.displayName ?? '').trim() || check.handle;
      if (this.profile?.agentPubKey) {
        if (this.profile.handle !== check.handle) {
          throw new Error(
            `This node already has a persisted identity "${this.profile.handle}". Switching handle requires a separate participant data directory.`,
          );
        }
        if (this.network) {
          const updated = persistJoinedParticipant(this.dataDir, {
            handle: this.profile.handle,
            displayName,
            agentPubKey: this.profile.agentPubKey,
            holohomesAppId: this.profile.holohomesAppId,
            unytAppId: this.profile.unytAppId,
            descriptor: this.network,
          });
          this.profile = updated.profile;
        }
        return this.getStatus();
      }
      savePendingIdentity(this.dataDir, check.handle, displayName);
      this.pendingIdentity = { handle: check.handle, displayName };
      return this.getStatus();
    });
  }

  async validateInvite(rawInvite: string): Promise<
    InviteValidationResult & {
      bootstrapReachable: boolean;
      bootstrapDetail: string;
    }
  > {
    const parsed = parseInviteInput(rawInvite);
    if (!parsed.ok) {
      return {
        valid: false,
        code: 'INVALID_FORMAT',
        message: parsed.message,
        canonicalVerified: false,
        happMatchesLocal: false,
        bootstrapReachable: false,
        bootstrapDetail: 'Invitation could not be parsed.',
      };
    }

    const validation = validateNetworkDescriptor(parsed.descriptor, {
      expectedCanonicalDna: this.expectedDna.dnaHash,
      localHappSha256: this.localHappSha256,
      expectedDnaVersion: this.expectedDna.dnaVersion,
      expectedExperimental: this.expectedDna.experimental,
    });
    if (!validation.valid) {
      return {
        ...validation,
        bootstrapReachable: false,
        bootstrapDetail: 'Skipped reachability check because the network descriptor is incompatible.',
      };
    }

    const binding = checkDirectoryBinding(this.dataDir, parsed.descriptor);
    if (!binding.ok) {
      return {
        valid: false,
        code: 'DNA_MISMATCH',
        message: binding.message,
        descriptor: parsed.descriptor,
        canonicalVerified: validation.canonicalVerified,
        happMatchesLocal: validation.happMatchesLocal,
        bootstrapReachable: false,
        bootstrapDetail: 'Existing data directory belongs to another network.',
      };
    }

    const health = await checkBootstrapReachable(parsed.descriptor.bootstrapUrl);
    return {
      ...validation,
      bootstrapReachable: health.reachable,
      bootstrapDetail: health.detail,
    };
  }

  async provision(input: {
    rawInvite: string;
    handle?: string;
    displayName?: string;
  }): Promise<BridgeStatusResponse> {
    return this.enqueue(async () => {
      const totalSteps = 8;
      this.errorMessage = null;
      this.incompatibilityReason = null;

      try {
        this.setProgress('validating_invite', 1, totalSteps, 'Validating community invitation and canonical DNA…');
        const parsed = parseInviteInput(input.rawInvite);
        if (!parsed.ok) {
          this.state = 'SetupFailed';
          this.errorMessage = parsed.message;
          return this.getStatus();
        }

        const validation = validateNetworkDescriptor(parsed.descriptor, {
          expectedCanonicalDna: this.expectedDna.dnaHash,
          localHappSha256: this.localHappSha256,
          expectedDnaVersion: this.expectedDna.dnaVersion,
          expectedExperimental: this.expectedDna.experimental,
        });
        if (!validation.valid || !validation.descriptor) {
          this.state = 'IncompatibleNetwork';
          this.incompatibilityReason = validation.message ?? 'Incompatible community invitation.';
          this.errorMessage = this.incompatibilityReason;
          return this.getStatus();
        }

        const descriptor = validation.descriptor;
        const mediaPlan = planMediaInstall(descriptor, {
          localMediaHappSha256: this.localMediaHappSha256,
          expectedMediaDnaIdentity: this.expectedMediaDnaIdentity,
        });
        this.lastMediaPlan = mediaPlan;
        const resolvedHandleInput = input.handle ?? this.profile?.handle ?? this.pendingIdentity?.handle ?? '';
        const handleCheck = validateParticipantHandle(resolvedHandleInput);
        if (!handleCheck.ok) {
          this.state = 'SetupFailed';
          this.errorMessage = handleCheck.message;
          return this.getStatus();
        }
        const handle = handleCheck.handle;
        const displayName =
          (input.displayName ?? this.profile?.displayName ?? this.pendingIdentity?.displayName ?? '').trim() || handle;

        const binding = checkDirectoryBinding(this.dataDir, descriptor, handle);
        if (!binding.ok) {
          this.state = 'IncompatibleNetwork';
          this.incompatibilityReason = binding.message;
          this.errorMessage = binding.message;
          return this.getStatus();
        }

        // Prevent duplicate installation if already provisioned on this exact network & handle.
        if (
          this.profile?.agentPubKey &&
          this.profile.handle === handle &&
          this.profile.networkSeed === descriptor.networkSeed &&
          (this.state === 'WalletAvailable' || this.state === 'Connected')
        ) {
          this.setProgress('ready', totalSteps, totalSteps, 'Existing compatible wallet detected.');
          return this.getStatus();
        }

        this.state = 'Provisioning';
        this.setProgress('starting_conductor', 2, totalSteps, 'Starting local Holochain conductor and keystore…');
        const conductor = await this.ensureConductorRunning(descriptor.bootstrapUrl);
        const admin = conductor.admin;

        const hhAppId = `holohomes-${handle}`;
        const unytAppId = `unyt-${handle}`;

        this.setProgress('checking_existing_cells', 3, totalSteps, 'Checking for existing compatible cells…');
        const existingApps = await admin.listApps({});
        const foreign = this.findForeignApps(existingApps, descriptor, hhAppId, unytAppId);
        if (foreign.length > 0) {
          this.state = 'IncompatibleNetwork';
          this.incompatibilityReason = `Conductor already contains apps from another network (${foreign.join(', ')}).`;
          this.errorMessage = this.incompatibilityReason;
          return this.getStatus();
        }

        const existingHh = existingApps.find(a => a.installed_app_id === hhAppId);
        const existingUnyt = existingApps.find(a => a.installed_app_id === unytAppId);

        let agentKey: AgentPubKey;
        if (existingHh && existingUnyt) {
          if (b64(existingHh.agent_pub_key) !== b64(existingUnyt.agent_pub_key)) {
            this.state = 'IncompatibleNetwork';
            this.incompatibilityReason =
              'Existing HoloHomes and Unyt installations use different agent keys; cannot pair them.';
            this.errorMessage = this.incompatibilityReason;
            return this.getStatus();
          }
          agentKey = existingHh.agent_pub_key;
        } else if (existingHh) {
          agentKey = existingHh.agent_pub_key;
        } else if (existingUnyt) {
          agentKey = existingUnyt.agent_pub_key;
        } else {
          agentKey = await admin.generateAgentPubKey();
        }

        const agentB64 = b64(agentKey);
        if (agentB64 === descriptor.executor || agentB64 === descriptor.unyt.progenitor) {
          this.state = 'IncompatibleNetwork';
          this.incompatibilityReason = 'Generated key matched a reserved network role. Retry setup.';
          this.errorMessage = this.incompatibilityReason;
          return this.getStatus();
        }

        this.setProgress('installing_apps', 4, totalSteps, 'Installing paired HoloHomes and Unyt wallet cells…');
        if (!existsSync(this.unytHappPath)) {
          throw new Error(
            `Verified Unyt wallet component not found at ${this.unytHappPath}. Complete component download before setting up your wallet.`,
          );
        }
        const unytProps = { [UNYT_ROLE]: { progenitor_pubkey: descriptor.unyt.progenitor } };
        const unytInfo = existingUnyt
          ? existingUnyt
          : await installApp(admin, {
              appId: unytAppId,
              happPath: this.unytHappPath,
              agentKey,
              roleProperties: unytProps,
              networkSeed: descriptor.networkSeed,
            });
        const hhInfo = existingHh
          ? existingHh
          : await installApp(admin, {
              appId: hhAppId,
              happPath: mediaPlan.kind === 'combined' && this.mediaHappPath ? this.mediaHappPath : this.happPath,
              agentKey,
              networkSeed: descriptor.networkSeed,
              // The media role (combined bundle) joins this community's media network: the same seed.
              seedRoles: mediaPlan.kind === 'combined' ? [HH_ROLE, MEDIA_ROLE] : [HH_ROLE],
            });

        this.setProgress('verifying_dna', 5, totalSteps, 'Verifying HoloHomes and Unyt DNA hashes…');
        const unytDna = b64(cellIdForRole(unytInfo, UNYT_ROLE)[0]);
        const hhDna = b64(cellIdForRole(hhInfo, HH_ROLE)[0]);
        if (unytDna !== descriptor.unyt.dnaHash || hhDna !== descriptor.holohomesDnaHash) {
          this.state = 'IncompatibleNetwork';
          this.incompatibilityReason = `Installed cell DNA hashes do not match ${descriptor.name} (HoloHomes ${hhDna}, Unyt ${unytDna}).`;
          this.errorMessage = this.incompatibilityReason;
          return this.getStatus();
        }
        if (hhInfo.cell_info[MEDIA_ROLE]) {
          // Optional: a media cell on another network is reported (incompatible), never fatal for the wallet.
          const mediaDna = b64(cellIdForRole(hhInfo, MEDIA_ROLE)[0]);
          if (descriptor.media?.dnaHash && mediaDna !== descriptor.media.dnaHash) {
            this.log(`media cell ${mediaDna} is not ${descriptor.name}'s media DNA ${descriptor.media.dnaHash}; shared photos disabled`);
          } else {
            this.log(`shared media cell ${mediaDna} installed on ${descriptor.name}'s seed`);
          }
        } else if (mediaPlan.kind !== 'combined') {
          this.log(`shared photos not installed: ${mediaPlan.message}`);
        }

        const persisted = persistJoinedParticipant(this.dataDir, {
          handle,
          displayName,
          agentPubKey: agentB64,
          holohomesAppId: hhAppId,
          unytAppId,
          descriptor,
        });
        this.network = descriptor;
        this.profile = persisted.profile;
        this.pendingIdentity = null;
        this.holohomesAppReady = true;
        this.installedAppsCache = await admin.listApps({}).catch(() => existingApps);
        await this.refreshOptionalServicesInternal();

        this.setProgress('initializing_unyt', 6, totalSteps, 'Registering Unyt account on the community ledger…');
        const unytWs = await connectApp(admin, conductor.appPort, unytAppId);
        const hhWs = await connectApp(admin, conductor.appPort, hhAppId);
        try {
          const unyt = new UnytClient(unytWs);
          const hh = new HoloHomesClient(hhWs);

          await retry('Unyt cell starts', () => unyt.init(), 60, 1000);

          this.setProgress(
            'waiting_global_definition',
            7,
            totalSteps,
            'Synchronising community currency definitions from peers…',
          );
          await retry('global definition arrives', () => unyt.getCurrentGlobalDefinition(), 120, 1000);

          this.setProgress(
            'activating_test_credits',
            8,
            totalSteps,
            'Requesting authorised HHT mutual-credit limit…',
          );
          try {
            await retry('credit check', () => unyt.initiateCreditCheck(), 30, 1000);
            const limits = await unyt.getMyCurrentAppliedCreditLimit();
            this.appliedCreditLimits = limits ?? {};
            const active = Object.values(this.appliedCreditLimits).some(v => Number(v) > 0);
            this.creditStatus = active ? 'active' : 'pending_approval';
          } catch {
            this.creditStatus = 'pending_approval';
            this.appliedCreditLimits = {};
          }

          let servicesReady = false;
          try {
            await retry(
              'escrow services arrive',
              async () => {
                const seen = (await hh.getEscrowServices()).filter(
                  s => s.service.code_template === descriptor.unyt.codeTemplate && b64(s.executor) === descriptor.executor,
                );
                if (seen.length < HHT_UNITS.length) {
                  throw new Error(`${seen.length} of ${HHT_UNITS.length} escrow services visible`);
                }
              },
              45,
              1000,
            );
            servicesReady = true;
          } catch {
            servicesReady = false;
          }

          this.state = servicesReady ? 'WalletAvailable' : 'Synchronising';
          this.setProgress(
            'ready',
            totalSteps,
            totalSteps,
            servicesReady
              ? 'Community wallet provisioned and ready.'
              : 'Wallet installed; waiting for community escrow services to finish synchronising.',
          );
          this.log(`provisioned ${handle} (${agentB64.slice(0, 10)}…) on ${descriptor.name}`);
          return this.getStatus();
        } finally {
          await closeWs(unytWs);
          await closeWs(hhWs);
        }
      } catch (err) {
        this.state = 'SetupFailed';
        this.errorMessage = err instanceof Error ? err.message : String(err);
        this.progress = null;
        return this.getStatus();
      }
    });
  }

  private async buildAppCredentialPayload(
    admin: LocalConductor['admin'],
    info: AppInfo,
  ): Promise<ServiceAppCredentialPayload> {
    const { token } = await admin.issueAppAuthenticationToken({
      installed_app_id: info.installed_app_id,
      single_use: false,
      expiry_seconds: 0,
    });
    const cells: RuntimeCellPayload[] = [];
    for (const [role, list] of Object.entries(info.cell_info)) {
      for (const cell of list) {
        if (cell.type !== 'provisioned') continue;
        const cellId: CellId = cell.value.cell_id;
        let creds = getSigningCredentials(cellId);
        if (!creds) {
          await admin.authorizeSigningCredentials(cellId);
          creds = getSigningCredentials(cellId);
        }
        if (!creds) {
          throw new Error(`Unable to authorise zome-call credentials for ${info.installed_app_id}/${role}`);
        }
        cells.push({
          role,
          cellId: [encodeHashToBase64(cellId[0]), encodeHashToBase64(cellId[1])],
          capSecret: Array.from(creds.capSecret),
          signingKey: Array.from(creds.signingKey),
          keyPair: {
            publicKey: Array.from(creds.keyPair.publicKey),
            privateKey: Array.from(creds.keyPair.privateKey),
          },
        });
      }
    }
    return { appId: info.installed_app_id, token, cells };
  }

  async issueRuntimeSession(): Promise<StandaloneRuntimeSession> {
    return this.enqueue(async () => {
      if (!this.profile || !this.network) {
        throw new Error('No community wallet is provisioned in this session yet.');
      }
      const conductor = await this.ensureConductorRunning(this.network.bootstrapUrl);
      const admin = conductor.admin;
      const apps = await admin.listApps({});
      this.installedAppsCache = apps;
      const hhInfo = apps.find(a => a.installed_app_id === this.profile!.holohomesAppId);
      const unytInfo = apps.find(a => a.installed_app_id === this.profile!.unytAppId);
      if (!hhInfo || !unytInfo) {
        this.holohomesAppReady = Boolean(hhInfo);
        this.state = 'SetupFailed';
        throw new Error('Persisted HoloHomes or Unyt app installation is missing from the conductor.');
      }
      this.holohomesAppReady = true;

      const [holohomes, unyt] = await Promise.all([
        this.buildAppCredentialPayload(admin, hhInfo),
        this.buildAppCredentialPayload(admin, unytInfo),
      ]);

      // Optional services are resolved independently and never block core HoloHomes + Unyt session issuance.
      const discoveredServices = await this.refreshOptionalServicesInternal();
      const ctx = this.getServiceDiscoveryContext();
      const services: ServiceConnectionDescriptor[] = [];
      for (const svc of discoveredServices) {
        try {
          const conn = await this.serviceRegistry.buildServiceConnection(
            svc.serviceId,
            ctx,
            app => this.buildAppCredentialPayload(admin, app),
          );
          services.push(conn);
        } catch (err) {
          services.push({
            ...svc,
            state: 'unavailable',
            healthy: false,
            message: `Optional service connection unavailable: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }

      this.state = 'Connected';
      return {
        agentName: this.profile.handle,
        displayName: this.profile.displayName,
        me: this.profile.agentPubKey,
        appPort: conductor.appPort,
        network: {
          name: this.network.name,
          currencies: this.network.currencies.map(c => ({
            symbol: c.symbol,
            fiat: c.fiat,
            index: c.index,
            name: c.name ?? `HoloHomes Test Credits (${c.fiat})`,
            testOnly: Boolean(c.testOnly),
          })),
          unytDnaHash: this.network.unyt.dnaHash,
          globalDefinition: this.network.unyt.globalDefinition,
          codeTemplate: this.network.unyt.codeTemplate,
          escrowServices: this.network.escrowServices,
          executor: this.network.executor,
          media: this.network.media ? { dnaHash: this.network.media.dnaHash, dnaIdentity: this.network.media.dnaIdentity } : null,
        },
        holohomes,
        unyt,
        services,
      };
    });
  }

  /**
   * Reads this participant's applied HHT credit limits now (bounded), for the desktop startup
   * screen's "Connecting your wallet" step. Read-only: it never requests credit or writes anything.
   */
  async checkWalletNow(timeoutMs = 15_000): Promise<CreditOnboardingStatus> {
    const conductor = this.conductor;
    if (!conductor || !this.profile) return this.creditStatus;
    if (this.creditRefreshTimer) {
      clearTimeout(this.creditRefreshTimer);
      this.creditRefreshTimer = null;
    }
    await this.refreshCreditSnapshot(conductor, this.profile.unytAppId, timeoutMs);
    return this.creditStatus;
  }

  async runCreditCheck(): Promise<{
    creditStatus: CreditOnboardingStatus;
    appliedCreditLimits: Record<string, string>;
    ledgerBalances: Record<string, string>;
    message: string;
  }> {
    return this.enqueue(async () => {
      if (!this.profile || !this.network) {
        throw new Error('Set up your community wallet before requesting test credits.');
      }
      const conductor = await this.ensureConductorRunning(this.network.bootstrapUrl);
      const unytWs = await connectApp(conductor.admin, conductor.appPort, this.profile.unytAppId);
      try {
        const unyt = new UnytClient(unytWs);
        try {
          await unyt.initiateCreditCheck();
        } catch {
          // May already be applied or awaiting global definition gossip; check current state below.
        }
        const [limits, ledger] = await Promise.all([
          unyt.getMyCurrentAppliedCreditLimit().catch(() => ({})),
          unyt.getLedger().catch(() => ({ balance: {} })),
        ]);
        this.appliedCreditLimits = limits ?? {};
        const active = Object.values(this.appliedCreditLimits).some(v => Number(v) > 0);
        this.creditStatus = active ? 'active' : 'pending_approval';
        return {
          creditStatus: this.creditStatus,
          appliedCreditLimits: this.appliedCreditLimits,
          ledgerBalances: ledger?.balance ?? {},
          message: active
            ? 'Authorised HHT test credit limits are active on your account.'
            : 'Test credit activation is pending network confirmation or operator approval.',
        };
      } finally {
        await closeWs(unytWs);
      }
    });
  }

  /**
   * Distributed-network readiness (docs/RESTART_RECOVERY.md): joined, peers discovered, own arc
   * synchronised, unresponsive peers. Read-only and outside the operation queue, so it answers
   * while provisioning or a reconnect is running. `websocketConnected` is the page's own view.
   */
  async getNetworkHealth(websocketConnected: boolean): Promise<NetworkHealth> {
    const h = await this.networkHealthMonitor.get();
    if (!h.conductorRunning || !h.cellsReady) return h;
    return describeNetworkHealth({ ...h, websocketConnected }, h.checkedAt);
  }

  private async checkNetworkHealth(): Promise<NetworkHealth> {
    const conductor = this.conductor;
    const cellsReady = this.state === 'Connected' || this.state === 'WalletAvailable' || this.state === 'Synchronising';
    const base = { conductorRunning: !!conductor, cellsReady: !!conductor && cellsReady, websocketConnected: true };
    if (!conductor || !this.profile || !base.cellsReady) {
      return describeNetworkHealth({ ...base, ownUrl: null, peersKnown: 0, fullArc: false, unresponsivePeers: 0 });
    }
    try {
      return describeNetworkHealth(await collectNetworkFacts(conductor.admin, this.profile.agentPubKey, base, conductor.spawnedAt));
    } catch {
      // The admin interface did not answer: the conductor is not usable right now.
      return describeNetworkHealth({ ...base, cellsReady: false, ownUrl: null, peersKnown: 0, fullArc: false, unresponsivePeers: 0 });
    }
  }

  async reconnect(): Promise<BridgeStatusResponse> {
    return this.enqueue(async () => {
      await this.detectInternal();
      return this.getStatus();
    });
  }

  async stop(): Promise<void> {
    if (this.creditRefreshTimer) {
      clearTimeout(this.creditRefreshTimer);
      this.creditRefreshTimer = null;
    }
    if (this.conductor) {
      const active = this.conductor;
      this.conductor = null;
      await active.stop().catch(() => {});
    }
  }
}
