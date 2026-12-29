#!/usr/bin/env node
/**
 * One-command development demonstration workflow for HoloHomes + live Unyt escrow wallet:
 *   1. Resolves a compatible Holochain (>= 0.7.1) conductor binary without modifying globals.
 *   2. Picks free ports (defaulting to 47201/47202/5173 when available).
 *   3. Starts the Unyt + HoloHomes devnet (with executor and price oracle unless flags omit them).
 *   4. Starts the Vite React frontend.
 *   5. Prints ready session URLs for Guest, Host, and Executor, plus test agent keys.
 *   6. Handles startup failures and cleans up child processes on SIGINT/SIGTERM.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DEVNET_JSON = path.join(
  process.env.HOLOHOMES_DEVNET_DIR ? path.resolve(process.env.HOLOHOMES_DEVNET_DIR) : path.join(REPO_ROOT, 'unyt', '.devnet'),
  'devnet.json',
);
// The devnet runs HH_HAPP when set (e.g. dist/holo_airbnb.happ from npm run build:canonical).
const HOLOHOMES_HAPP = process.env.HH_HAPP ? path.resolve(process.env.HH_HAPP) : path.join(REPO_ROOT, 'workdir', 'holo_airbnb.happ');
const UNYT_HAPP = path.join(REPO_ROOT, 'unyt', 'vendor', 'unyt.happ');

function checkNodeVersion() {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 24) {
    console.error(`[demo] Node >= 24 is required (current: ${process.version}).`);
    process.exit(1);
  }
}

function resolveHolochainBin() {
  const resolver = path.join(REPO_ROOT, 'scripts', 'resolve-holochain.sh');
  try {
    return execFileSync('bash', [resolver], { encoding: 'utf8' }).trim();
  } catch (err) {
    console.error('[demo] Could not find Holochain >= 0.7.1.');
    console.error('[demo] Run: bash scripts/install-holochain-0.7.1.sh');
    process.exit(1);
  }
}

function checkPortAvailable(port) {
  return new Promise(resolve => {
    const srv = createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => (addr && typeof addr === 'object' ? resolve(addr.port) : reject(new Error('no port'))));
    });
  });
}

async function pickPort(envValue, preferred) {
  if (envValue) return Number(envValue);
  return (await checkPortAvailable(preferred)) ? preferred : findFreePort();
}

async function waitForDevnetReady(startedAtMs, child, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`devnet exited prematurely with code ${child.exitCode}`);
    }
    if (existsSync(DEVNET_JSON)) {
      const mtime = statSync(DEVNET_JSON).mtimeMs;
      if (mtime >= startedAtMs - 500) {
        try {
          const parsed = JSON.parse(readFileSync(DEVNET_JSON, 'utf8'));
          if (parsed?.appPort && parsed?.agents?.guest?.pubKey) {
            return parsed;
          }
        } catch {
          /* file still flushing */
        }
      }
    }
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`Timed out waiting for ${DEVNET_JSON} after ${timeoutMs}ms`);
}

async function waitForHttpReady(url, child, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`UI dev server exited prematurely with code ${child.exitCode}`);
    }
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* server starting */
    }
    await new Promise(r => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for UI at ${url}`);
}

checkNodeVersion();

if (!existsSync(HOLOHOMES_HAPP)) {
  console.error(`[demo] Missing ${HOLOHOMES_HAPP}. Run: npm run build:happ`);
  process.exit(1);
}
if (!existsSync(UNYT_HAPP)) {
  console.error(`[demo] Missing ${UNYT_HAPP}. Run: npm run fetch -w unyt`);
  process.exit(1);
}

const holochainBin = resolveHolochainBin();
const holochainVer = execFileSync(holochainBin, ['--version'], { encoding: 'utf8' }).trim();
const adminPort = await pickPort(process.env.HOLOHOMES_DEVNET_ADMIN_PORT, 47201);
const appPort = await pickPort(process.env.HOLOHOMES_DEVNET_APP_PORT, 47202);
const uiPort = await pickPort(process.env.UI_PORT, 5173);

const passthroughFlags = process.argv.slice(2).filter(a => a === '--no-executor' || a === '--no-oracle');

console.log(`[demo] Conductor : ${holochainBin} (${holochainVer})`);
console.log(`[demo] Ports     : admin=${adminPort}, app=${appPort}, ui=${uiPort}`);

const children = [];
let shuttingDown = false;

async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('\n[demo] Shutting down devnet and frontend cleanly...');
  for (const child of [...children].reverse()) {
    if (child.exitCode === null && child.pid) {
      try {
        // Kill process group when detached so conductor/vite descendants stop cleanly
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        child.kill('SIGTERM');
      }
    }
  }
  await new Promise(r => setTimeout(r, 1000));
  for (const child of children) {
    if (child.exitCode === null && child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }
  }
  process.exit(code);
}

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));

try {
  const devnetArgs = ['run', 'devnet', '-w', 'unyt', ...(passthroughFlags.length ? ['--', ...passthroughFlags] : [])];
  const startedAtMs = Date.now();
  const devnetProc = spawn('npm', devnetArgs, {
    cwd: REPO_ROOT,
    detached: true,
    stdio: 'inherit',
    env: {
      ...process.env,
      HOLOCHAIN_BIN: holochainBin,
      HOLOHOMES_DEVNET_ADMIN_PORT: String(adminPort),
      HOLOHOMES_DEVNET_APP_PORT: String(appPort),
    },
  });
  children.push(devnetProc);
  devnetProc.once('exit', code => {
    if (!shuttingDown) {
      console.error(`[demo] Devnet exited unexpectedly with code ${code}`);
      void shutdown(code ?? 1);
    }
  });

  const devnet = await waitForDevnetReady(startedAtMs, devnetProc);

  const uiProc = spawn('npm', ['run', 'dev', '-w', 'ui'], {
    cwd: REPO_ROOT,
    detached: true,
    stdio: 'inherit',
    env: {
      ...process.env,
      UI_PORT: String(uiPort),
    },
  });
  children.push(uiProc);
  uiProc.once('exit', code => {
    if (!shuttingDown) {
      console.error(`[demo] Frontend exited unexpectedly with code ${code}`);
      void shutdown(code ?? 1);
    }
  });

  const baseUrl = `http://localhost:${uiPort}`;
  await waitForHttpReady(baseUrl, uiProc);

  console.log('\n============================================================');
  console.log('HoloHomes + Live Unyt Devnet Demo Ready');
  console.log('============================================================');
  console.log('WARNING: Local devnet only. HHT test credits have no real monetary value.');
  console.log('         Open Guest, Host, and Executor in separate browser profiles/contexts:\n');
  console.log(`  Guest   : ${baseUrl}/?devnet=guest`);
  console.log(`  Host    : ${baseUrl}/?devnet=host`);
  console.log(`  Executor: ${baseUrl}/?devnet=holohomes-ops\n`);
  console.log('Test identities (1,000 credit limit in HHT-GBP, HHT-EUR, HHT-USD):');
  console.log(`  guest         : ${devnet.agents.guest.pubKey}`);
  console.log(`  host          : ${devnet.agents.host.pubKey}`);
  console.log(`  holohomes-ops : ${devnet.agents['holohomes-ops'].pubKey}`);
  console.log('\nSeeded listings (search "London" + expand to 500 km):');
  console.log('  - Example HoloHomes Cottage (£50/night, HHT-GBP)');
  console.log('  - Example HoloHomes Apartment (EUR) (€60/night, HHT-EUR)');
  console.log('\nPress Ctrl+C to stop all services cleanly.');
  console.log('============================================================\n');

  await new Promise(() => {});
} catch (err) {
  console.error('[demo] Startup failed:', err instanceof Error ? err.message : err);
  await shutdown(1);
}
