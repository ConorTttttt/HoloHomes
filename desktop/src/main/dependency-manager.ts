import { createHash } from 'node:crypto';
import {
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';

/**
 * Pinned Unyt release metadata matching `unyt/devnet/fetch-unyt.sh`.
 * `unyt.happ` (FSL-1.1-ALv2) is NOT bundled inside the HoloHomes desktop installer;
 * it is fetched on first run and strictly verified against its pinned SHA-256 digest.
 */
export const PINNED_UNYT_RELEASE = {
  tag: 'v1.0.0-dev.1',
  fileName: 'unyt.happ',
  sha256: 'e8a283195718bbad94d746ab31cf9a67d452f593ebb67bd8697c36d9aaf72dcd',
  downloadUrl: 'https://github.com/unytco/unyt-sandbox/releases/download/v1.0.0-dev.1/unyt.happ',
  licence: 'FSL-1.1-ALv2',
  releasePage: 'https://github.com/unytco/unyt-sandbox/releases/tag/v1.0.0-dev.1',
} as const;

export interface DependencyProgress {
  component: 'unyt';
  phase: 'checking' | 'downloading' | 'verifying' | 'ready' | 'error';
  downloadedBytes: number;
  totalBytes: number | null;
  message: string;
}

export interface DependencyStatus {
  component: 'unyt';
  tag: string;
  licence: string;
  installed: boolean;
  verified: boolean;
  path: string;
  expectedSha256: string;
  actualSha256: string | null;
  sourceUrl: string;
  error: string | null;
}

export function computeFileSha256Stream(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export function unytBundleTargetPath(bundlesDir: string, tag: string = PINNED_UNYT_RELEASE.tag): string {
  return path.join(bundlesDir, 'unyt', tag, PINNED_UNYT_RELEASE.fileName);
}

export class UnytDependencyManager {
  private readonly bundlesDir: string;
  private readonly downloadsDir: string;
  private readonly expectedSha256: string;
  private readonly downloadUrl: string;
  private readonly tag: string;
  private readonly licence: string;
  private readonly explicitLocalPath?: string;

  constructor(opts: {
    bundlesDir: string;
    downloadsDir: string;
    downloadUrl?: string;
    expectedSha256?: string;
    tag?: string;
    licence?: string;
    explicitLocalPath?: string;
  }) {
    this.bundlesDir = path.resolve(opts.bundlesDir);
    this.downloadsDir = path.resolve(opts.downloadsDir);
    this.tag = opts.tag ?? PINNED_UNYT_RELEASE.tag;
    this.expectedSha256 = (opts.expectedSha256 ?? PINNED_UNYT_RELEASE.sha256).toLowerCase();
    this.downloadUrl = opts.downloadUrl ?? PINNED_UNYT_RELEASE.downloadUrl;
    this.licence = opts.licence ?? PINNED_UNYT_RELEASE.licence;
    this.explicitLocalPath = opts.explicitLocalPath ? path.resolve(opts.explicitLocalPath) : undefined;
  }

  get targetPath(): string {
    return unytBundleTargetPath(this.bundlesDir, this.tag);
  }

  async inspect(): Promise<DependencyStatus> {
    const target = this.targetPath;
    if (!existsSync(target)) {
      return {
        component: 'unyt',
        tag: this.tag,
        licence: this.licence,
        installed: false,
        verified: false,
        path: target,
        expectedSha256: this.expectedSha256,
        actualSha256: null,
        sourceUrl: this.downloadUrl,
        error: null,
      };
    }

    const actual = (await computeFileSha256Stream(target)).toLowerCase();
    const verified = actual === this.expectedSha256;
    return {
      component: 'unyt',
      tag: this.tag,
      licence: this.licence,
      installed: true,
      verified,
      path: target,
      expectedSha256: this.expectedSha256,
      actualSha256: actual,
      sourceUrl: this.downloadUrl,
      error: verified
        ? null
        : `Unyt wallet bundle checksum mismatch (expected ${this.expectedSha256.slice(0, 12)}…, got ${actual.slice(0, 12)}…).`,
    };
  }

  async ensureVerified(
    onProgress?: (progress: DependencyProgress) => void,
    opts?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<DependencyStatus> {
    onProgress?.({
      component: 'unyt',
      phase: 'checking',
      downloadedBytes: 0,
      totalBytes: null,
      message: 'Checking verified Unyt wallet component…',
    });

    const current = await this.inspect();
    if (current.verified) {
      onProgress?.({
        component: 'unyt',
        phase: 'ready',
        downloadedBytes: 0,
        totalBytes: null,
        message: `Unyt wallet component (${this.tag}) verified.`,
      });
      return current;
    }

    // Remove a corrupted target file before replacing it.
    if (current.installed && !current.verified) {
      try {
        unlinkSync(this.targetPath);
      } catch {
        /* ignore */
      }
    }

    // Optional explicitly configured pre-fetched file (still strictly SHA-256 verified).
    if (this.explicitLocalPath && existsSync(this.explicitLocalPath)) {
      const candidateSha = (await computeFileSha256Stream(this.explicitLocalPath)).toLowerCase();
      if (candidateSha !== this.expectedSha256) {
        const msg = `Configured HOLOHOMES_UNYT_HAPP failed SHA-256 verification (expected ${this.expectedSha256.slice(0, 12)}…, got ${candidateSha.slice(0, 12)}…).`;
        onProgress?.({ component: 'unyt', phase: 'error', downloadedBytes: 0, totalBytes: null, message: msg });
        throw new Error(msg);
      }
      mkdirSync(path.dirname(this.targetPath), { recursive: true });
      copyFileSync(this.explicitLocalPath, this.targetPath);
      this.writeReceipt(candidateSha, `local:${this.explicitLocalPath}`);
      onProgress?.({
        component: 'unyt',
        phase: 'ready',
        downloadedBytes: 0,
        totalBytes: null,
        message: `Unyt wallet component (${this.tag}) verified.`,
      });
      return this.inspect();
    }

    // Download to staging .part file, verify streaming SHA-256, atomically move into place.
    const url = new URL(this.downloadUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new Error(`Unsupported download protocol for Unyt wallet component: ${url.protocol}`);
    }
    if (url.protocol === 'http:' && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
      throw new Error('Refusing insecure non-loopback HTTP download for Unyt wallet component.');
    }

    mkdirSync(this.downloadsDir, { recursive: true });
    mkdirSync(path.dirname(this.targetPath), { recursive: true });
    const partPath = path.join(this.downloadsDir, `${PINNED_UNYT_RELEASE.fileName}.part`);
    if (existsSync(partPath)) {
      try {
        unlinkSync(partPath);
      } catch {
        /* ignore */
      }
    }

    const controller = new AbortController();
    const timeoutMs = opts?.timeoutMs ?? 60_000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onExternalAbort = () => controller.abort();
    opts?.signal?.addEventListener('abort', onExternalAbort, { once: true });

    let downloadedBytes = 0;
    let totalBytes: number | null = null;
    try {
      const response = await fetch(this.downloadUrl, { signal: controller.signal });
      if (!response.ok || !response.body) {
        throw new Error(`Download failed with HTTP ${response.status} ${response.statusText}.`);
      }
      const lenHeader = response.headers.get('content-length');
      if (lenHeader && Number.isFinite(Number(lenHeader)) && Number(lenHeader) > 0) {
        totalBytes = Number(lenHeader);
      }

      onProgress?.({
        component: 'unyt',
        phase: 'downloading',
        downloadedBytes: 0,
        totalBytes,
        message: `Downloading Unyt wallet component (${this.tag})…`,
      });

      const hash = createHash('sha256');
      const tag = this.tag;
      let lastEmit = 0;
      const progressTransform = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          hash.update(chunk);
          downloadedBytes += chunk.length;
          const now = Date.now();
          if (now - lastEmit >= 120 || (totalBytes !== null && downloadedBytes >= totalBytes)) {
            lastEmit = now;
            onProgress?.({
              component: 'unyt',
              phase: 'downloading',
              downloadedBytes,
              totalBytes,
              message: `Downloading Unyt wallet component (${tag})…`,
            });
          }
          cb(null, chunk);
        },
      });

      const nodeStream = (await import('node:stream')).Readable.fromWeb(
        response.body as import('node:stream/web').ReadableStream<Uint8Array>,
      );
      await pipeline(nodeStream, progressTransform, createWriteStream(partPath, { mode: 0o644 }));

      onProgress?.({
        component: 'unyt',
        phase: 'verifying',
        downloadedBytes,
        totalBytes,
        message: 'Verifying SHA-256 checksum…',
      });

      const digest = hash.digest('hex').toLowerCase();
      if (digest !== this.expectedSha256) {
        try {
          unlinkSync(partPath);
        } catch {
          /* ignore */
        }
        throw new Error(
          `Downloaded Unyt wallet component failed SHA-256 verification (expected ${this.expectedSha256.slice(0, 12)}…, got ${digest.slice(0, 12)}…). The unverified file was deleted.`,
        );
      }

      renameSync(partPath, this.targetPath);
      this.writeReceipt(digest, this.downloadUrl);

      onProgress?.({
        component: 'unyt',
        phase: 'ready',
        downloadedBytes,
        totalBytes: downloadedBytes,
        message: `Unyt wallet component (${this.tag}) verified.`,
      });
      return this.inspect();
    } catch (err) {
      if (existsSync(partPath)) {
        try {
          unlinkSync(partPath);
        } catch {
          /* ignore */
        }
      }
      const message =
        err instanceof Error && err.name === 'AbortError'
          ? 'Download timed out or was cancelled. Check your connection and retry.'
          : err instanceof Error
            ? err.message
            : String(err);
      onProgress?.({
        component: 'unyt',
        phase: 'error',
        downloadedBytes,
        totalBytes,
        message,
      });
      throw new Error(message);
    } finally {
      clearTimeout(timer);
      opts?.signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  private writeReceipt(sha256: string, source: string): void {
    const receiptPath = path.join(path.dirname(this.targetPath), 'verified.json');
    writeFileSync(
      receiptPath,
      JSON.stringify(
        {
          schema: 1,
          component: 'unyt',
          tag: this.tag,
          fileName: PINNED_UNYT_RELEASE.fileName,
          sha256,
          licence: this.licence,
          source,
          verifiedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      { mode: 0o644 },
    );
  }
}
