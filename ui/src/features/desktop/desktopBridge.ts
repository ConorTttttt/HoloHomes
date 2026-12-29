export interface DesktopCredentialStatus {
  state: 'ready' | 'unlocked_session' | 'locked' | 'unavailable';
  backend: string;
  backendLabel: string;
  osKeyringAvailable: boolean;
  hasStoredPassphrase: boolean;
  hasExistingKeystore: boolean;
  reason: string | null;
  backupSupported: false;
  recoveryNotice: string;
}

export interface DesktopDependencyProgress {
  component: 'unyt';
  phase: 'checking' | 'downloading' | 'verifying' | 'ready' | 'error';
  downloadedBytes: number;
  totalBytes: number | null;
  message: string;
}

export interface DesktopDependencyStatus {
  component: 'unyt';
  tag: string;
  licence: string;
  installed: boolean;
  verified: boolean;
  expectedSha256: string;
  actualSha256: string | null;
  error: string | null;
}

export interface DesktopLifecycleStage {
  id: string;
  label: string;
  status: 'pending' | 'active' | 'done' | 'degraded' | 'error' | 'skipped';
  detail?: string;
}

/** The startup steps in order (desktop/src/main/lifecycle-manager.ts STARTUP_STAGES). */
export const DESKTOP_STARTUP_STAGES: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'app', label: 'Starting HoloHomes' },
  { id: 'identity', label: 'Opening your identity' },
  { id: 'node', label: 'Starting your local node' },
  { id: 'community', label: 'Connecting to your community' },
  { id: 'sync', label: 'Synchronising listings' },
  { id: 'wallet', label: 'Connecting your wallet' },
  { id: 'ready', label: 'Ready' },
];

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

export interface DesktopLifecycleSnapshot {
  phase: DesktopLifecyclePhase;
  message: string;
  error: string | null;
  dependencyProgress: DesktopDependencyProgress | null;
  dependencyStatus: DesktopDependencyStatus | null;
  credentials: DesktopCredentialStatus;
  runtimeVersion: string | null;
  runtimeSource: string | null;
  mediaStatusLabel: string;
  stages: DesktopLifecycleStage[];
  canRetry: boolean;
  canRestartService: boolean;
  updatedAt: number;
}

export interface DesktopStorageCategory {
  id: 'participant' | 'keystore' | 'bundles' | 'media_cache' | 'logs' | 'downloads' | 'config';
  label: string;
  bytes: number;
  clearable: boolean;
  description: string;
}

export interface DesktopInfo {
  appName: string;
  appVersion: string;
  mode: 'packaged' | 'development';
  profile: string;
  platform: string;
  arch: string;
  electronVersion: string;
  chromeVersion: string;
  nodeVersion: string;
  runtime: { version: string; source: string } | null;
  compatibility: {
    rentalsDnaVersion: string | null;
    rentalsDnaHash: string | null;
    rentalsDnaExperimental: boolean;
    mediaBundlePresent: boolean;
    mediaDnaHash: string | null;
    unytTag: string;
    unytVerified: boolean;
    unytLicence: string;
    autoUpdatesEnabled: boolean;
  };
  credentials: DesktopCredentialStatus | null;
  storageSummary: {
    dataRootRedacted: string;
    cacheRootRedacted: string;
  };
}

export type DesktopMenuAction = 'import-invite' | 'open-settings' | 'open-diagnostics' | 'open-about';

export interface DesktopBridge {
  isDesktop: true;
  getInfo(): Promise<DesktopInfo>;
  getLifecycle(): Promise<DesktopLifecycleSnapshot>;
  retryStartup(): Promise<DesktopLifecycleSnapshot>;
  restartLocalService(): Promise<DesktopLifecycleSnapshot>;
  unlockManualPassphrase(passphrase: string): Promise<DesktopLifecycleSnapshot>;
  pickInviteFile(): Promise<{ selected: false } | { selected: true; fileName: string; rawContent: string }>;
  getStorageUsage(): Promise<DesktopStorageCategory[]>;
  clearMediaCache(): Promise<{ clearedBytes: number; usage: DesktopStorageCategory[] }>;
  previewDiagnostics(): Promise<{
    schema: string;
    generatedAt: string;
    privacyNotice: string;
    redactedFields: string[];
    [key: string]: unknown;
  }>;
  exportDiagnostics(): Promise<{ saved: boolean; filePath?: string; cancelled?: boolean }>;
  onLifecycleChange(callback: (snapshot: DesktopLifecycleSnapshot) => void): () => void;
  onMenuAction(callback: (action: DesktopMenuAction) => void): () => void;
}

declare global {
  interface Window {
    __HH_DESKTOP__?: DesktopBridge;
  }
}

export function detectDesktopBridge(): DesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const candidate = window.__HH_DESKTOP__;
  return candidate && candidate.isDesktop === true ? candidate : null;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}
