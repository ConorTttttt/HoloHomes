import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ResolvedHolochainBinary {
  path: string;
  version: string;
  source: 'env' | 'bundled' | 'user_bundles' | 'dev_tools' | 'path';
}

export interface ResolvedAppBundles {
  mode: 'packaged' | 'development';
  bundlesDir: string;
  rentalsHappPath: string;
  rentalsHappSha256: string;
  rentalsManifestPath: string | null;
  mediaHappPath: string | null;
  mediaHappSha256: string | null;
  mediaManifestPath: string | null;
  dnaIdentityPath: string;
  dnaIdentityHash: string;
  dnaVersion: string;
  experimental: boolean;
  mediaIdentityPath: string | null;
  mediaIdentityHash: string | null;
  uiDistDir: string;
  appVersion: string;
}

export function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

export function parseHolochainVersion(output: string): { major: number; minor: number; patch: number; raw: string } | null {
  const match = /holochain\s+(\d+)\.(\d+)\.(\d+)/i.exec(output.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    raw: output.trim(),
  };
}

export function isCompatibleHolochainVersion(output: string): boolean {
  const parsed = parseHolochainVersion(output);
  if (!parsed) return false;
  return parsed.major === 0 && parsed.minor === 7 && parsed.patch >= 1;
}

function defaultProbeVersion(bin: string): string {
  return execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 5000 }).trim();
}

export function resolveHolochainRuntime(opts: {
  packagedResourcesDir?: string;
  userBundlesDir?: string;
  repoRoot?: string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  probeVersion?: (bin: string) => string;
}): ResolvedHolochainBinary {
  const env = opts.env ?? process.env;
  const home = opts.homeDir ?? os.homedir();
  const probe = opts.probeVersion ?? defaultProbeVersion;
  const exeName = process.platform === 'win32' ? 'holochain.exe' : 'holochain';

  const candidates: Array<{ path: string; source: ResolvedHolochainBinary['source'] }> = [];
  if (env.HOLOCHAIN_BIN?.trim()) {
    candidates.push({ path: env.HOLOCHAIN_BIN.trim(), source: 'env' });
  }
  if (opts.packagedResourcesDir) {
    candidates.push({
      path: path.join(opts.packagedResourcesDir, 'bin', exeName),
      source: 'bundled',
    });
  }
  if (opts.userBundlesDir) {
    candidates.push({
      path: path.join(opts.userBundlesDir, 'holochain-0.7.1', 'bin', exeName),
      source: 'user_bundles',
    });
  }
  if (opts.repoRoot) {
    candidates.push({
      path: path.join(opts.repoRoot, '.tools', 'holochain-0.7.1', 'bin', exeName),
      source: 'dev_tools',
    });
  }
  if (!opts.packagedResourcesDir) {
    candidates.push(
      { path: path.join(home, 'unyt-tools', 'holochain-0.7.1', 'bin', exeName), source: 'dev_tools' },
      { path: path.join(home, 'holochain-0.7.1', 'bin', exeName), source: 'dev_tools' },
    );
  }
  candidates.push({ path: exeName, source: 'path' });

  const rejected: string[] = [];
  for (const candidate of candidates) {
    if (candidate.source !== 'path' && !existsSync(candidate.path)) continue;
    try {
      const version = probe(candidate.path);
      if (isCompatibleHolochainVersion(version)) {
        return { path: candidate.path, version, source: candidate.source };
      }
      rejected.push(`${candidate.path} (${version})`);
    } catch {
      if (candidate.source === 'env') {
        rejected.push(`${candidate.path} (not executable)`);
      }
    }
  }

  const detail = rejected.length > 0 ? ` Found incompatible: ${rejected.join(', ')}.` : '';
  throw new Error(
    `No compatible Holochain 0.7.1+ runtime executable was found.${detail} ` +
      'Reinstall the HoloHomes desktop package or set HOLOCHAIN_BIN to a Holochain 0.7.1+ binary.',
  );
}

function readJson<T>(filePath: string): T {
  return JSON.parse(readFileSync(filePath, 'utf8')) as T;
}

function resolveDnaIdentityFromRepo(repoRoot: string): string {
  const activeFile = path.join(repoRoot, 'release', 'experimental', 'ACTIVE');
  if (existsSync(activeFile)) {
    const rel = readFileSync(activeFile, 'utf8').trim();
    if (rel && !rel.startsWith('#')) {
      const candidate = path.resolve(repoRoot, rel);
      if (existsSync(candidate)) return candidate;
    }
  }
  return path.join(repoRoot, 'release', 'dna-identity.json');
}

/**
 * Resolves and verifies HoloHomes application bundles (`holo_airbnb.happ`, optional
 * `holo_airbnb_media.happ`), DNA identity records, and the production `ui/dist` directory.
 * Never depends on repository-relative paths when running as a packaged desktop app.
 */
export function resolveAppBundles(opts: {
  packagedResourcesDir?: string;
  repoRoot?: string;
  noMedia?: boolean;
}): ResolvedAppBundles {
  const isPackaged = Boolean(opts.packagedResourcesDir);
  if (isPackaged) {
    const res = path.resolve(opts.packagedResourcesDir!);
    const bundlesDir = path.join(res, 'bundles');
    const uiDistDir = path.join(res, 'ui', 'dist');
    const rentalsHappPath = path.join(bundlesDir, 'holo_airbnb.happ');
    const rentalsManifestPath = path.join(bundlesDir, 'holohomes-manifest.json');
    const mediaHappPath = opts.noMedia ? null : path.join(bundlesDir, 'holo_airbnb_media.happ');
    const mediaManifestPath = path.join(bundlesDir, 'media-manifest.json');
    const dnaIdentityPath = path.join(bundlesDir, 'rentals-dna-identity.json');
    const mediaIdentityPath = path.join(bundlesDir, 'media-dna-identity.json');
    const packageMetaPath = path.join(res, 'app-meta.json');

    if (!existsSync(path.join(uiDistDir, 'index.html'))) {
      throw new Error(`Packaged HoloHomes frontend is missing at ${uiDistDir}.`);
    }
    if (!existsSync(rentalsHappPath)) {
      throw new Error(`Packaged HoloHomes rentals bundle is missing at ${rentalsHappPath}.`);
    }
    if (!existsSync(dnaIdentityPath)) {
      throw new Error(`Packaged DNA identity record is missing at ${dnaIdentityPath}.`);
    }

    const identity = readJson<{ dnaHash: string; dnaVersion?: string; experimental?: boolean }>(dnaIdentityPath);
    const rentalsHappSha256 = sha256File(rentalsHappPath);
    if (existsSync(rentalsManifestPath)) {
      const m = readJson<{ happ?: { sha256?: string }; dna?: { hash?: string } }>(rentalsManifestPath);
      if (m.happ?.sha256 && m.happ.sha256 !== rentalsHappSha256) {
        throw new Error(`Packaged holo_airbnb.happ failed SHA-256 verification against holohomes-manifest.json.`);
      }
      if (m.dna?.hash && m.dna.hash !== identity.dnaHash) {
        throw new Error(`Packaged holohomes-manifest.json DNA hash does not match rentals-dna-identity.json.`);
      }
    }

    let verifiedMediaHapp: string | null = null;
    let verifiedMediaSha: string | null = null;
    let mediaIdentityHash: string | null = null;
    if (existsSync(mediaIdentityPath)) {
      const mi = readJson<{ dnaHash?: string }>(mediaIdentityPath);
      mediaIdentityHash = typeof mi.dnaHash === 'string' ? mi.dnaHash : null;
    }
    if (mediaHappPath && existsSync(mediaHappPath)) {
      const sha = sha256File(mediaHappPath);
      if (existsSync(mediaManifestPath)) {
        const mm = readJson<{ combinedHapp?: { sha256?: string }; dna?: { hash?: string } }>(mediaManifestPath);
        if (mm.combinedHapp?.sha256 === sha && (!mediaIdentityHash || mm.dna?.hash === mediaIdentityHash)) {
          verifiedMediaHapp = mediaHappPath;
          verifiedMediaSha = sha;
        }
      } else {
        verifiedMediaHapp = mediaHappPath;
        verifiedMediaSha = sha;
      }
    }

    const meta = existsSync(packageMetaPath)
      ? readJson<{ version?: string }>(packageMetaPath)
      : { version: '0.1.0-alpha.3' };

    return {
      mode: 'packaged',
      bundlesDir,
      rentalsHappPath,
      rentalsHappSha256,
      rentalsManifestPath: existsSync(rentalsManifestPath) ? rentalsManifestPath : null,
      mediaHappPath: verifiedMediaHapp,
      mediaHappSha256: verifiedMediaSha,
      mediaManifestPath: existsSync(mediaManifestPath) ? mediaManifestPath : null,
      dnaIdentityPath,
      dnaIdentityHash: identity.dnaHash,
      dnaVersion: identity.dnaVersion ?? 'unknown',
      experimental: Boolean(identity.experimental),
      mediaIdentityPath: existsSync(mediaIdentityPath) ? mediaIdentityPath : null,
      mediaIdentityHash,
      uiDistDir,
      appVersion: meta.version ?? '0.1.0-alpha.3',
    };
  }

  // Development mode: resolve against repoRoot.
  if (!opts.repoRoot) {
    throw new Error('Cannot resolve HoloHomes bundles without packagedResourcesDir or repoRoot.');
  }
  const root = path.resolve(opts.repoRoot);
  const bundlesDir = path.join(root, 'dist');
  const uiDistDir = path.join(root, 'ui', 'dist');
  const rentalsHappPath = existsSync(path.join(bundlesDir, 'holo_airbnb.happ'))
    ? path.join(bundlesDir, 'holo_airbnb.happ')
    : path.join(root, 'workdir', 'holo_airbnb.happ');
  const rentalsManifestPath = path.join(bundlesDir, 'holohomes-manifest.json');
  const mediaHappPath = opts.noMedia ? null : path.join(bundlesDir, 'holo_airbnb_media.happ');
  const mediaManifestPath = path.join(bundlesDir, 'media-manifest.json');
  const dnaIdentityPath = resolveDnaIdentityFromRepo(root);
  const mediaIdentityPath = path.join(root, 'release', 'experimental', 'shared-media-dna-identity.json');
  const desktopPkgPath = path.join(root, 'desktop', 'package.json');

  if (!existsSync(path.join(uiDistDir, 'index.html'))) {
    throw new Error(`Production frontend not built at ${uiDistDir}. Run \`npm run build -w ui\`.`);
  }
  if (!existsSync(rentalsHappPath)) {
    throw new Error(`HoloHomes rentals hApp not found at ${rentalsHappPath}.`);
  }

  const identity = readJson<{ dnaHash: string; dnaVersion?: string; experimental?: boolean }>(dnaIdentityPath);
  const rentalsHappSha256 = sha256File(rentalsHappPath);
  const mediaIdentityHash = existsSync(mediaIdentityPath)
    ? (readJson<{ dnaHash?: string }>(mediaIdentityPath).dnaHash ?? null)
    : null;
  const hasMedia = Boolean(mediaHappPath && existsSync(mediaHappPath));
  const appVersion = existsSync(desktopPkgPath)
    ? (readJson<{ version?: string }>(desktopPkgPath).version ?? '0.1.0-alpha.3')
    : '0.1.0-alpha.3';

  return {
    mode: 'development',
    bundlesDir,
    rentalsHappPath,
    rentalsHappSha256,
    rentalsManifestPath: existsSync(rentalsManifestPath) ? rentalsManifestPath : null,
    mediaHappPath: hasMedia ? mediaHappPath : null,
    mediaHappSha256: hasMedia && mediaHappPath ? sha256File(mediaHappPath) : null,
    mediaManifestPath: existsSync(mediaManifestPath) ? mediaManifestPath : null,
    dnaIdentityPath,
    dnaIdentityHash: identity.dnaHash,
    dnaVersion: identity.dnaVersion ?? 'unknown',
    experimental: Boolean(identity.experimental),
    mediaIdentityPath: existsSync(mediaIdentityPath) ? mediaIdentityPath : null,
    mediaIdentityHash,
    uiDistDir,
    appVersion,
  };
}
