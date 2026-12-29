import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
};

function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  return (
    remoteAddress === '127.0.0.1' ||
    remoteAddress === '::1' ||
    remoteAddress === '::ffff:127.0.0.1'
  );
}

export interface StaticUiServer {
  origin: string;
  port: number;
  close(): Promise<void>;
}

/**
 * Serves the production React frontend (`ui/dist`) on a loopback-only origin (`127.0.0.1`).
 * When `portFile` is provided, reuses the profile's previously allocated dynamic port so
 * origin-scoped UI state (`localStorage` preferences, onboarding dismissal) survives restarts;
 * falls back cleanly to port `0` if the saved port is already in use by another process.
 * Does NOT expose `/__hh_launcher/*` HTTP endpoints; privileged launcher calls flow exclusively
 * over Electron IPC (`window.__HH_LAUNCHER_BRIDGE__`).
 */
export async function startStaticUiServer(
  uiDistDir: string,
  opts?: { portFile?: string },
): Promise<StaticUiServer> {
  const root = path.resolve(uiDistDir);
  const indexPath = path.join(root, 'index.html');
  if (!existsSync(indexPath)) {
    throw new Error(`Production UI index.html not found at ${indexPath}.`);
  }

  const server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname.startsWith('/__hh_launcher/')) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Launcher HTTP bridge is disabled in desktop mode.' }));
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }

    let decoded = '';
    try {
      decoded = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (decoded.includes('\0')) {
      res.writeHead(400).end();
      return;
    }

    const rel = decoded.replace(/^\/+/, '');
    const candidate = path.resolve(root, rel || 'index.html');
    const safeInsideRoot = candidate === root || candidate.startsWith(root + path.sep);

    if (safeInsideRoot && existsSync(candidate) && statSync(candidate).isFile()) {
      const ext = path.extname(candidate).toLowerCase();
      const isHtml = path.basename(candidate) === 'index.html';
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Cache-Control': isHtml ? 'no-store, max-age=0' : 'public, max-age=3600',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      if (isHtml) {
        res.end(readFileSync(candidate));
      } else {
        createReadStream(candidate).on('error', () => res.destroy()).pipe(res);
      }
      return;
    }

    // SPA fallback to index.html
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'no-store, max-age=0',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(readFileSync(indexPath));
  });

  let preferredPort = 0;
  if (opts?.portFile && existsSync(opts.portFile)) {
    try {
      const parsed = JSON.parse(readFileSync(opts.portFile, 'utf8')) as { port?: number };
      if (typeof parsed.port === 'number' && Number.isInteger(parsed.port) && parsed.port > 1024 && parsed.port < 65536) {
        preferredPort = parsed.port;
      }
    } catch {
      preferredPort = 0;
    }
  }

  const listenOn = (port: number) =>
    new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => reject(err);
      server.once('error', onError);
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', onError);
        resolve();
      });
    });

  try {
    await listenOn(preferredPort);
  } catch {
    if (preferredPort === 0) throw new Error('Failed to bind local UI server port.');
    await listenOn(0);
  }

  const addr = server.address();
  if (!addr || typeof addr !== 'object') {
    throw new Error('Failed to bind local UI server port.');
  }

  if (opts?.portFile) {
    try {
      mkdirSync(path.dirname(opts.portFile), { recursive: true });
      writeFileSync(opts.portFile, JSON.stringify({ port: addr.port }), { mode: 0o600 });
    } catch {
      /* non-fatal: UI still serves on addr.port */
    }
  }

  return {
    origin: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    close: () =>
      new Promise<void>(resolve => {
        server.close(() => resolve());
      }),
  };
}
