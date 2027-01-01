/**
 * HomesDemo Standalone Participant Launcher
 *
 * Serves the production React build (`ui/dist/`) on loopback `127.0.0.1` alongside a
 * nonce-authenticated local provisioning bridge (`/__hh_launcher/*`).
 *
 * - Keeps Holochain `AdminWebsocket` strictly inside this Node process; never exposes admin ports
 *   or other participants' keys to the browser.
 * - Requires NO `?devnet=` URL parameters, NO Vite dev server, and NO predefined guest/host identities.
 * - Persists the participant's single Holochain agent identity and paired HomesDemo + Unyt cells
 *   in `--data` across restarts.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StandaloneBridgeController } from './lib/bridge-controller.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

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
};

function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  return (
    remoteAddress === '127.0.0.1' ||
    remoteAddress === '::1' ||
    remoteAddress === '::ffff:127.0.0.1'
  );
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown, noStore = true) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (noStore) {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Pragma', 'no-cache');
  }
  res.end(JSON.stringify(body));
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 1_048_576) {
      throw new Error('Request payload too large');
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {} as T;
  return JSON.parse(text) as T;
}

function injectNonceMeta(html: string, nonce: string): string {
  const metaTag = `<meta name="hh-launcher-nonce" content="${nonce}" />`;
  if (html.includes('</head>')) {
    return html.replace('</head>', `  ${metaTag}\n</head>`);
  }
  return `${metaTag}\n${html}`;
}

async function main() {
  const dataDir = path.resolve(
    arg('--data') ?? process.env.HOMESDEMO_STANDALONE_DATA ?? process.env.HOLOHOMES_STANDALONE_DATA ?? path.join(REPO_ROOT, 'standalone', '.participant'),
  );
  const port = Number(arg('--port') ?? process.env.HOMESDEMO_STANDALONE_PORT ?? 48700);
  const uiDistDir = path.resolve(arg('--ui-dist') ?? path.join(REPO_ROOT, 'ui', 'dist'));
  const happPath = arg('--happ') ? path.resolve(arg('--happ')!) : undefined;
  const manifestPath = arg('--manifest') ? path.resolve(arg('--manifest')!) : undefined;
  // Optional combined rentals+media hApp; --no-media installs the rentals-only hApp for new participants.
  const mediaHappPath = process.argv.includes('--no-media') ? null : arg('--media-happ') ? path.resolve(arg('--media-happ')!) : undefined;
  const invitePath = arg('--invite') ? path.resolve(arg('--invite')!) : undefined;
  const servicesConfigRaw = arg('--services-config') ?? process.env.HOMESDEMO_SERVICES_CONFIG;
  const servicesConfigPath = servicesConfigRaw ? path.resolve(servicesConfigRaw) : undefined;

  if (!existsSync(path.join(uiDistDir, 'index.html'))) {
    throw new Error(`Production UI not found at ${uiDistDir}. Run \`npm run build -w ui\` first.`);
  }

  const launcherNonce = randomBytes(32).toString('hex');
  const controller = new StandaloneBridgeController({
    dataDir,
    happPath,
    manifestPath,
    mediaHappPath,
    preloadedInvitePath: invitePath,
    servicesConfigPath,
  });

  await controller.initialize();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);

    if (url.pathname.startsWith('/__hh_launcher/')) {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        sendJson(res, 403, { error: 'Forbidden: launcher bridge accepts loopback requests only.' });
        return;
      }
      const fetchSite = req.headers['sec-fetch-site'];
      if (typeof fetchSite === 'string' && fetchSite !== 'same-origin' && fetchSite !== 'none') {
        sendJson(res, 403, { error: 'Forbidden cross-origin bridge call.' });
        return;
      }
      if (req.headers['x-hh-launcher-nonce'] !== launcherNonce) {
        sendJson(res, 401, { error: 'Missing or invalid launcher session nonce.' });
        return;
      }

      try {
        if (req.method === 'GET' && url.pathname === '/__hh_launcher/status') {
          sendJson(res, 200, controller.getStatus());
          return;
        }
        if (req.method === 'GET' && url.pathname === '/__hh_launcher/network') {
          sendJson(res, 200, await controller.getNetworkHealth(url.searchParams.get('ws') !== '0'));
          return;
        }
        if (req.method === 'POST' && url.pathname === '/__hh_launcher/identity') {
          const body = await readJsonBody<{ handle?: string; displayName?: string }>(req);
          const status = await controller.setIdentity({
            handle: body.handle ?? '',
            displayName: body.displayName,
          });
          sendJson(res, 200, status);
          return;
        }
        if (req.method === 'POST' && url.pathname === '/__hh_launcher/invite/validate') {
          const body = await readJsonBody<{ rawInvite?: string }>(req);
          const result = await controller.validateInvite(body.rawInvite ?? '');
          sendJson(res, 200, result);
          return;
        }
        if (req.method === 'POST' && url.pathname === '/__hh_launcher/provision') {
          const body = await readJsonBody<{ rawInvite?: string; handle?: string; displayName?: string }>(req);
          const status = await controller.provision({
            rawInvite: body.rawInvite ?? '',
            handle: body.handle,
            displayName: body.displayName,
          });
          sendJson(res, 200, status);
          return;
        }
        if (req.method === 'POST' && url.pathname === '/__hh_launcher/session') {
          const session = await controller.issueRuntimeSession();
          sendJson(res, 200, session, true);
          return;
        }
        if (req.method === 'POST' && url.pathname === '/__hh_launcher/credit-check') {
          const result = await controller.runCreditCheck();
          sendJson(res, 200, result);
          return;
        }
        if (req.method === 'POST' && url.pathname === '/__hh_launcher/reconnect') {
          const status = await controller.reconnect();
          sendJson(res, 200, status);
          return;
        }
        if (req.method === 'GET' && url.pathname === '/__hh_launcher/services') {
          const services = await controller.listServices();
          sendJson(res, 200, services);
          return;
        }
        if (req.method === 'POST' && url.pathname === '/__hh_launcher/services/refresh') {
          const services = await controller.refreshServices();
          sendJson(res, 200, services);
          return;
        }
        if (req.method === 'POST' && url.pathname === '/__hh_launcher/services/connect') {
          const body = await readJsonBody<{ serviceId?: string }>(req);
          const descriptor = await controller.getServiceConnection(body.serviceId ?? '');
          sendJson(res, 200, descriptor, true);
          return;
        }
        sendJson(res, 404, { error: 'Unknown launcher endpoint.' });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sendJson(res, 400, { error: message });
      }
      return;
    }

    // Serve static production UI build
    const relPath = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const candidate = path.resolve(uiDistDir, relPath || 'index.html');
    const safeInsideDist = candidate === uiDistDir || candidate.startsWith(uiDistDir + path.sep);

    if (safeInsideDist && existsSync(candidate) && statSync(candidate).isFile()) {
      const ext = path.extname(candidate).toLowerCase();
      res.setHeader('Content-Type', MIME_TYPES[ext] ?? 'application/octet-stream');
      if (path.basename(candidate) === 'index.html') {
        res.setHeader('Cache-Control', 'no-store, max-age=0');
        const html = readFileSync(candidate, 'utf8');
        res.end(injectNonceMeta(html, launcherNonce));
      } else {
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.end(readFileSync(candidate));
      }
      return;
    }

    // SPA fallback to index.html
    const indexPath = path.join(uiDistDir, 'index.html');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.end(injectNonceMeta(readFileSync(indexPath, 'utf8'), launcherNonce));
  });

  await new Promise<void>(resolve => {
    server.listen(port, '127.0.0.1', resolve);
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  console.log(`[standalone] HomesDemo Standalone ready at http://127.0.0.1:${actualPort}`);
  console.log(`[standalone] participant data directory: ${dataDir}`);
  console.log(
    `[standalone] expected DNA: ${controller.expectedDna.dnaHash} (${controller.expectedDna.dnaVersion}${controller.expectedDna.experimental ? ', EXPERIMENTAL' : ''})`,
  );
  console.log(`[standalone] identity source: ${controller.expectedDna.sourceLabel}`);

  const shutdown = async () => {
    console.log('[standalone] shutting down…');
    server.close();
    await controller.stop();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch(err => {
  console.error('[standalone] failed to start:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
