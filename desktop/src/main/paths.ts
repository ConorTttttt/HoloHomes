import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const APP_DIR_NAME = 'holohomes';
export const DEFAULT_PROFILE_NAME = 'default';

export interface DesktopCliArgs {
  profile: string;
  explicitDataDir?: string;
  invitePath?: string;
  noMedia: boolean;
  unytDownloadUrl?: string;
  softwareWebgl: boolean;
  /** Optional label shown in the window title (e.g. "Demo host"), to tell side-by-side profiles apart. */
  windowLabel?: string;
}

export interface DesktopPaths {
  profile: string;
  dataRoot: string;
  participantDir: string;
  conductorDataDir: string;
  keystoreDir: string;
  bundlesDir: string;
  configRoot: string;
  credentialsDir: string;
  electronUserDataDir: string;
  cacheRoot: string;
  mediaCacheDir: string;
  downloadsDir: string;
  stateRoot: string;
  logsDir: string;
  desktopLogFile: string;
  conductorLogFile: string;
  lockFile: string;
  settingsFile: string;
}

export interface StorageCategoryUsage {
  id: 'participant' | 'keystore' | 'bundles' | 'media_cache' | 'logs' | 'downloads' | 'config';
  label: string;
  bytes: number;
  clearable: boolean;
  description: string;
}

export function sanitizeProfileName(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim().toLowerCase();
  if (!trimmed) return DEFAULT_PROFILE_NAME;
  if (!/^[a-z0-9][a-z0-9_-]{0,47}$/.test(trimmed)) {
    throw new Error(
      `Invalid profile name "${raw}". Use 1-48 lowercase letters, numbers, hyphens, or underscores.`,
    );
  }
  return trimmed;
}

export function parseDesktopCliArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): DesktopCliArgs {
  const readFlag = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    if (idx >= 0 && idx + 1 < argv.length) return argv[idx + 1];
    const prefix = `${flag}=`;
    const eq = argv.find(a => a.startsWith(prefix));
    return eq ? eq.slice(prefix.length) : undefined;
  };

  // The HOLOHOMES_ names still work here, so an existing setup never opens the wrong data directory.
  const profile = sanitizeProfileName(readFlag('--profile') ?? env.HOMESDEMO_DESKTOP_PROFILE ?? env.HOLOHOMES_DESKTOP_PROFILE);
  const explicitDataDir = readFlag('--data-dir') ?? env.HOMESDEMO_DESKTOP_DATA_DIR ?? env.HOLOHOMES_DESKTOP_DATA_DIR;
  const invitePath = readFlag('--invite') ?? env.HOMESDEMO_INVITE_FILE;
  const noMedia = argv.includes('--no-media') || env.HOMESDEMO_NO_MEDIA === '1';
  const unytDownloadUrl = readFlag('--unyt-url') ?? env.HOMESDEMO_UNYT_DOWNLOAD_URL;
  const softwareWebgl =
    argv.includes('--software-webgl') ||
    env.HOMESDEMO_SOFTWARE_WEBGL === '1' ||
    !argv.includes('--no-software-webgl');

  const rawLabel = readFlag('--label') ?? env.HOMESDEMO_DESKTOP_LABEL;
  const windowLabel = rawLabel?.replace(/[^\p{L}\p{N} ._()-]/gu, '').trim().slice(0, 40) || undefined;

  return {
    profile,
    windowLabel,
    explicitDataDir: explicitDataDir ? path.resolve(explicitDataDir) : undefined,
    invitePath: invitePath ? path.resolve(invitePath) : undefined,
    noMedia,
    unytDownloadUrl: unytDownloadUrl?.trim() || undefined,
    softwareWebgl,
  };
}

function isAbsoluteDirUnderTmp(dir: string): boolean {
  const normalized = path.resolve(dir);
  return normalized === '/tmp' || normalized.startsWith('/tmp/');
}

function pickBaseDir(
  envValue: string | undefined,
  fallback: string,
  allowTmpOverride = false,
): string {
  const candidate = envValue && path.isAbsolute(envValue) ? path.resolve(envValue) : path.resolve(fallback);
  if (!allowTmpOverride && isAbsoluteDirUnderTmp(candidate)) {
    return path.resolve(fallback);
  }
  return candidate;
}

export function resolveDesktopPaths(options?: {
  profile?: string;
  explicitDataDir?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}): DesktopPaths {
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  const home = options?.homeDir ? path.resolve(options.homeDir) : os.homedir();
  const profile = sanitizeProfileName(options?.profile ?? env.HOMESDEMO_DESKTOP_PROFILE ?? env.HOLOHOMES_DESKTOP_PROFILE);

  const profileSuffix = profile === DEFAULT_PROFILE_NAME ? '' : path.join('profiles', profile);
  const joinProfile = (base: string) => (profileSuffix ? path.join(base, profileSuffix) : base);

  let dataBase: string;
  let configBase: string;
  let cacheBase: string;
  let stateBase: string;

  if (platform === 'darwin') {
    dataBase = path.join(home, 'Library', 'Application Support', 'HoloHomes');
    configBase = path.join(home, 'Library', 'Application Support', 'HoloHomes', 'config');
    cacheBase = path.join(home, 'Library', 'Caches', 'HoloHomes');
    stateBase = path.join(home, 'Library', 'Logs', 'HoloHomes');
  } else if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    dataBase = path.join(localAppData, 'HoloHomes', 'Data');
    configBase = path.join(appData, 'HoloHomes', 'Config');
    cacheBase = path.join(localAppData, 'HoloHomes', 'Cache');
    stateBase = path.join(localAppData, 'HoloHomes', 'State');
  } else {
    // Linux XDG Base Directory Specification
    const xdgData = pickBaseDir(env.XDG_DATA_HOME, path.join(home, '.local', 'share'));
    const xdgConfig = pickBaseDir(env.XDG_CONFIG_HOME, path.join(home, '.config'));
    const xdgCache = pickBaseDir(env.XDG_CACHE_HOME, path.join(home, '.cache'));
    const xdgState = pickBaseDir(env.XDG_STATE_HOME, path.join(home, '.local', 'state'));
    dataBase = path.join(xdgData, APP_DIR_NAME);
    configBase = path.join(xdgConfig, APP_DIR_NAME);
    cacheBase = path.join(xdgCache, APP_DIR_NAME);
    stateBase = path.join(xdgState, APP_DIR_NAME);
  }

  let dataRoot = joinProfile(dataBase);
  let configRoot = joinProfile(configBase);
  let cacheRoot = joinProfile(cacheBase);
  let stateRoot = joinProfile(stateBase);

  if (options?.explicitDataDir) {
    const root = path.resolve(options.explicitDataDir);
    dataRoot = path.join(root, 'data');
    configRoot = path.join(root, 'config');
    cacheRoot = path.join(root, 'cache');
    stateRoot = path.join(root, 'state');
  }

  const participantDir = path.join(dataRoot, 'participant');
  const conductorDataDir = path.join(participantDir, 'conductor-data');
  const keystoreDir = path.join(dataRoot, 'keystore');
  const bundlesDir = path.join(dataRoot, 'bundles');
  const credentialsDir = path.join(configRoot, 'credentials');
  const electronUserDataDir = path.join(configRoot, 'shell-profile');
  const mediaCacheDir = path.join(cacheRoot, 'media');
  const downloadsDir = path.join(cacheRoot, 'downloads');
  const logsDir = path.join(stateRoot, 'logs');

  return {
    profile,
    dataRoot,
    participantDir,
    conductorDataDir,
    keystoreDir,
    bundlesDir,
    configRoot,
    credentialsDir,
    electronUserDataDir,
    cacheRoot,
    mediaCacheDir,
    downloadsDir,
    stateRoot,
    logsDir,
    desktopLogFile: path.join(logsDir, 'desktop.log'),
    conductorLogFile: path.join(logsDir, 'conductor.log'),
    lockFile: path.join(dataRoot, 'holohomes-desktop.lock'),
    settingsFile: path.join(configRoot, 'desktop-settings.json'),
  };
}

export function ensureDesktopDirs(paths: DesktopPaths): void {
  const privateDirs = [
    paths.dataRoot,
    paths.participantDir,
    paths.conductorDataDir,
    paths.keystoreDir,
    paths.configRoot,
    paths.credentialsDir,
    paths.electronUserDataDir,
    paths.stateRoot,
    paths.logsDir,
  ];
  const sharedDirs = [paths.bundlesDir, paths.cacheRoot, paths.mediaCacheDir, paths.downloadsDir];

  for (const dir of privateDirs) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  for (const dir of sharedDirs) {
    mkdirSync(dir, { recursive: true, mode: 0o755 });
  }
}

export function directorySizeBytes(dir: string): number {
  if (!existsSync(dir)) return 0;
  let total = 0;
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    try {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        total += directorySizeBytes(full);
      } else if (entry.isFile()) {
        total += statSync(full).size;
      }
    } catch {
      /* ignore vanishing files */
    }
  }
  return total;
}

export function inspectStorageUsage(paths: DesktopPaths): StorageCategoryUsage[] {
  return [
    {
      id: 'participant',
      label: 'Participant data & history',
      bytes: directorySizeBytes(paths.participantDir),
      clearable: false,
      description: 'Your identity record, community membership, listings, bookings, and private messages.',
    },
    {
      id: 'keystore',
      label: 'Local signing keystore',
      bytes: directorySizeBytes(paths.keystoreDir),
      clearable: false,
      description: 'Encrypted cryptographic keys for your HomesDemo account. Never cleared automatically.',
    },
    {
      id: 'bundles',
      label: 'Verified application bundles',
      bytes: directorySizeBytes(paths.bundlesDir),
      clearable: false,
      description: 'Downloaded, checksum-verified runtime components such as Unyt.',
    },
    {
      id: 'media_cache',
      label: 'Cached property photos',
      bytes: directorySizeBytes(paths.mediaCacheDir),
      clearable: true,
      description: 'Temporary local copies of property photos. Safe to clear; photos re-fetch when available.',
    },
    {
      id: 'downloads',
      label: 'Temporary downloads',
      bytes: directorySizeBytes(paths.downloadsDir),
      clearable: false,
      description: 'Staging directory for component downloads.',
    },
    {
      id: 'logs',
      label: 'Diagnostic logs',
      bytes: directorySizeBytes(paths.logsDir),
      clearable: false,
      description: 'Local troubleshooting logs for this device.',
    },
    {
      id: 'config',
      label: 'Desktop settings & profile',
      bytes: directorySizeBytes(paths.configRoot),
      clearable: false,
      description: 'Window preferences, credential metadata, and application configuration.',
    },
  ];
}

/**
 * Safely clears ONLY the disposable property photo cache directory.
 * Never touches participant data, keystores, verified bundles, settings, or financial records.
 */
export function clearMediaCache(paths: DesktopPaths): { clearedBytes: number } {
  const target = path.resolve(paths.mediaCacheDir);
  const expectedParent = path.resolve(paths.cacheRoot);
  if (target === expectedParent || !target.startsWith(expectedParent + path.sep)) {
    throw new Error('Refusing to clear media cache outside the desktop cache directory.');
  }
  const before = directorySizeBytes(target);
  if (existsSync(target)) {
    for (const entry of readdirSync(target)) {
      rmSync(path.join(target, entry), { recursive: true, force: true });
    }
  } else {
    mkdirSync(target, { recursive: true });
  }
  return { clearedBytes: before };
}
