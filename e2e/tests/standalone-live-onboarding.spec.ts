import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { navigateView } from '../helpers/holohomes.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const RUN_DIR = process.env.HOLOHOMES_STANDALONE_E2E_RUN_DIR || '/tmp/holohomes-standalone-e2e';
const NETWORK_JSON_PATH = process.env.HOLOHOMES_OPERATOR_NETWORK_JSON || '';
const SCREENSHOTS_DIR =
  process.env.HOLOHOMES_SCREENSHOTS_DIR || path.join(REPO_ROOT, 'docs', 'screenshots');

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => (typeof addr === 'object' && addr ? resolve(addr.port) : reject(new Error('no port'))));
    });
  });
}

interface StandaloneProc {
  url: string;
  stop: () => Promise<void>;
}

async function startStandaloneServer(dataDir: string, port: number): Promise<StandaloneProc> {
  const child: ChildProcess = spawn(
    'node',
    [
      path.join(REPO_ROOT, 'standalone', 'server.ts'),
      '--data',
      dataDir,
      '--port',
      String(port),
      '--happ',
      path.join(REPO_ROOT, 'dist', 'holo_airbnb.happ'),
      '--manifest',
      path.join(REPO_ROOT, 'dist', 'holohomes-manifest.json'),
      '--ui-dist',
      path.join(REPO_ROOT, 'ui', 'dist'),
    ],
    {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  let logs = '';
  const url = `http://127.0.0.1:${port}`;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Standalone server timed out starting:\n${logs.slice(-2000)}`)),
      120_000,
    );
    const onData = (chunk: Buffer) => {
      logs += chunk.toString();
      if (logs.includes('HoloHomes Standalone ready at')) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Standalone server exited with code ${code}:\n${logs.slice(-2000)}`));
    });
  });

  return {
    url,
    stop: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill('SIGTERM');
      await new Promise<void>(resolve => {
        // The launcher stops its conductor cleanly first (up to 15 s, docs/RESTART_RECOVERY.md).
        const t = setTimeout(() => {
          child.kill('SIGKILL');
          resolve();
        }, 30_000);
        child.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    },
  };
}

async function readAgentKeyFromAccount(page: import('@playwright/test').Page): Promise<string> {
  await navigateView(page, 'Account');
  const techBtn = page.getByRole('button', { name: 'Technical identifiers' });
  await expect(techBtn).toBeVisible({ timeout: 20_000 });
  const expanded = await techBtn.getAttribute('aria-expanded');
  if (expanded !== 'true') {
    await techBtn.click();
  }
  const keyLoc = page.locator('text=/uhCAk[A-Za-z0-9_-]{20,}/').first();
  await expect(keyLoc).toBeVisible({ timeout: 15_000 });
  return (await keyLoc.innerText()).trim();
}

test.describe('Live Standalone Wallet Provisioning & First-Run Onboarding (Production UI + Real Holochain/Unyt)', () => {
  test.setTimeout(420_000);

  test('fresh participant completes 6-step onboarding, verifies live Unyt wallet, survives restart & disconnect, and isolates identities', async ({
    browser,
  }) => {
    expect(NETWORK_JSON_PATH, 'HOLOHOMES_OPERATOR_NETWORK_JSON must be set').toBeTruthy();
    const realNetwork = JSON.parse(readFileSync(NETWORK_JSON_PATH, 'utf8')) as {
      creditLimit: string;
      [key: string]: unknown;
    };
    const expectedLimit = Number(realNetwork.creditLimit).toLocaleString('en-US');

    const p1Dir = path.join(RUN_DIR, 'participant-maya');
    const p1Port = await getFreePort();
    let p1Proc: StandaloneProc | null = await startStandaloneServer(p1Dir, p1Port);

    const context1 = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    const page1 = await context1.newPage();

    let mayaAgentKey = '';

    try {
      // Navigate to production UI with ZERO ?devnet= params
      await page1.goto(p1Proc.url);
      await expect(page1.getByTestId('onboarding-modal')).toBeVisible({ timeout: 30_000 });
      await expect(page1.getByTestId('onboarding-step-badge')).toContainText('Step 1 of 6');
      await page1.screenshot({ path: path.join(SCREENSHOTS_DIR, 'standalone-01-welcome.png') });

      // Step 2: Identity (participant handle + separate Flowsta explanation)
      await page1.getByTestId('onboarding-next-btn').click();
      await expect(page1.getByTestId('onboarding-step-badge')).toContainText('Step 2 of 6');
      await expect(page1.getByText(/Flowsta Vault verification \(optional & separate\)/i)).toBeVisible();
      await page1.getByTestId('onboarding-handle-input').fill('maya-traveller');
      await page1.getByTestId('onboarding-displayname-input').fill('Maya');
      await page1.screenshot({ path: path.join(SCREENSHOTS_DIR, 'standalone-02-identity.png') });
      await page1.getByTestId('onboarding-next-btn').click();

      // Step 3: Community invite — reject pre-canonical AND wrong-DNA (Alpha 1) invite first, then upload real network.json
      await expect(page1.getByTestId('onboarding-step-badge')).toContainText('Step 3 of 6');
      const preCanonical = JSON.stringify({ ...realNetwork, schema: 1, holohomes: undefined });
      await page1.getByTestId('invite-text-input').fill(preCanonical);
      await page1.getByTestId('verify-invite-btn').click();
      await expect(page1.getByTestId('invite-incompatible-alert')).toBeVisible();

      const alpha1Invite = JSON.stringify({
        ...realNetwork,
        holohomes: {
          ...(realNetwork.holohomes as Record<string, unknown>),
          dnaIdentity: 'uhC0k18eo63w7zqkRpSijxb0LnP4RpjoHkssbhYhA3pvy0cAW8Ax4',
          version: '0.1.0-alpha.1',
        },
      });
      await page1.getByTestId('invite-text-input').fill(alpha1Invite);
      await page1.getByTestId('verify-invite-btn').click();
      await expect(page1.getByTestId('invite-incompatible-alert')).toContainText(/left untouched/i);

      // Upload operator's real network.json
      await page1.getByTestId('invite-file-input').setInputFiles(NETWORK_JSON_PATH);
      const trustSummary = page1.getByTestId('invite-trust-summary');
      await expect(trustSummary).toBeVisible({ timeout: 15_000 });
      await expect(trustSummary).toContainText('HoloHomes Test');
      await expect(trustSummary).toContainText(/(Experimental|Canonical) DNA verified/i);
      await expect(trustSummary).toContainText('Bootstrap reachable');
      await page1.screenshot({ path: path.join(SCREENSHOTS_DIR, 'standalone-03-community-trust.png') });
      await page1.getByTestId('onboarding-next-btn').click();

      // Step 4: Live standalone wallet provisioning
      await expect(page1.getByTestId('onboarding-step-badge')).toContainText('Step 4 of 6');
      await page1.screenshot({ path: path.join(SCREENSHOTS_DIR, 'standalone-04-wallet-setup.png') });
      await page1.getByTestId('provision-wallet-btn').click();

      // Provisioning starts real conductor, installs paired HoloHomes + Unyt cells, runs credit check
      await expect(page1.getByTestId('onboarding-step-badge')).toContainText('Step 5 of 6', {
        timeout: 180_000,
      });

      // Step 5: Live Unyt ledger verification
      const creditCard = page1.getByTestId('test-credit-onboarding-card');
      await expect(creditCard).toBeVisible({ timeout: 30_000 });
      await expect(creditCard).toContainText('Test credits active', { timeout: 30_000 });
      await expect(page1.getByTestId('credit-onboarding-HHT-GBP')).toContainText(`${expectedLimit} HHT-GBP`, {
        timeout: 30_000,
      });
      await expect(page1.getByTestId('credit-onboarding-HHT-EUR')).toContainText(`${expectedLimit} HHT-EUR`);
      await expect(page1.getByTestId('credit-onboarding-HHT-USD')).toContainText(`${expectedLimit} HHT-USD`);
      await page1.screenshot({
        path: path.join(SCREENSHOTS_DIR, 'standalone-05-wallet-verification.png'),
      });
      await page1.getByTestId('onboarding-next-btn').click();

      // Step 6: Completion
      await expect(page1.getByTestId('onboarding-step-badge')).toContainText('Step 6 of 6');
      await page1.screenshot({ path: path.join(SCREENSHOTS_DIR, 'standalone-06-completion.png') });
      await page1.getByRole('button', { name: 'Open Wallet' }).click();
      await expect(page1.getByTestId('onboarding-modal')).toBeHidden();

      // Travel Wallet & Connection Diagnostics (live Unyt balances, zero mock preview bar)
      await expect(page1.getByText('Wallet connected')).toBeVisible({ timeout: 30_000 });
      await expect(page1.getByText(/Preview mode/i)).toHaveCount(0);
      await expect(page1.getByTestId('currency-card-HHT-GBP')).toContainText(`${expectedLimit} HHT-GBP`);
      await expect(page1.getByTestId('currency-card-HHT-EUR')).toContainText(`${expectedLimit} HHT-EUR`);
      await expect(page1.getByTestId('currency-card-HHT-USD')).toContainText(`${expectedLimit} HHT-USD`);
      await page1.screenshot({ path: path.join(SCREENSHOTS_DIR, 'standalone-07-travel-wallet.png') });

      const diag = page1.getByTestId('connection-diagnostics-panel');
      await expect(diag).toContainText('Connected to local HoloHomes cell');
      await expect(diag).toContainText(/HoloHomes Test \((experimental DNA|canonical verified)/i);
      await diag.getByRole('button', { name: 'View connection details' }).click();
      await expect(page1.getByTestId('connection-details-drawer')).toContainText('maya-traveller');
      await expect(page1.getByTestId('connection-details-drawer')).toContainText(/installed:/i);
      await expect(page1.getByTestId('connection-details-drawer')).toContainText(/Bootstrap poll/i);
      await page1.screenshot({
        path: path.join(SCREENSHOTS_DIR, 'standalone-08-connection-diagnostics.png'),
      });

      // Verify localStorage contains zero signing keys, private keys, capSecrets, or tokens
      const localStorageDump = await page1.evaluate(() => JSON.stringify(window.localStorage));
      expect(localStorageDump).not.toContain('privateKey');
      expect(localStorageDump).not.toContain('signingKey');
      expect(localStorageDump).not.toContain('capSecret');
      expect(localStorageDump).not.toContain('APP_INTERFACE_TOKEN');

      mayaAgentKey = await readAgentKeyFromAccount(page1);
      expect(mayaAgentKey).toMatch(/^uhCAk/);

      // Mobile layout check (390x844) on live Travel Wallet
      await page1.setViewportSize({ width: 390, height: 844 });
      await page1.getByLabel('Open Wallet').click();
      await expect(page1.getByTestId('currency-card-HHT-GBP')).toBeVisible();
      const mobileOverflow = await page1.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(mobileOverflow).toBe(false);
      await page1.screenshot({ path: path.join(SCREENSHOTS_DIR, 'standalone-09-mobile-wallet.png') });
      await page1.setViewportSize({ width: 1360, height: 900 });

      // Full application + conductor restart on the SAME participant data directory & origin
      await p1Proc.stop();
      p1Proc = null;
      p1Proc = await startStandaloneServer(p1Dir, p1Port);

      // Install controllable WebSocket proxy BEFORE reloading so disconnect/reconnect can drop live sockets
      let blockWs = false;
      const openSockets = new Set<{ close: (o?: { code?: number; reason?: string }) => Promise<void> }>();
      await page1.routeWebSocket(/ws:\/\/(127\.0\.0\.1|localhost):\d+/, ws => {
        if (blockWs) {
          void ws.close({ code: 1011, reason: 'conductor temporarily offline' });
          return;
        }
        ws.connectToServer();
        openSockets.add(ws);
        ws.onClose(() => openSockets.delete(ws));
      });

      // Existing browser context reloads -> same AgentPubKey, completed onboarding, & live wallet restored
      await page1.goto(p1Proc.url);
      await expect(page1.getByRole('banner')).toBeVisible({ timeout: 30_000 });
      await expect(page1.getByTestId('onboarding-modal')).toBeHidden();
      await navigateView(page1, 'Wallet');
      await expect(page1.getByText('Wallet connected')).toBeVisible({ timeout: 90_000 });
      await expect(page1.getByTestId('currency-card-HHT-GBP')).toContainText(`${expectedLimit} HHT-GBP`);
      const restartedKey = await readAgentKeyFromAccount(page1);
      expect(restartedKey).toBe(mayaAgentKey);

      // Reopening onboarding wizard detects existing wallet without duplicate installation
      await page1.getByRole('button', { name: /Reopen welcome guide/i }).click();
      await expect(page1.getByTestId('onboarding-modal')).toBeVisible();
      await page1.getByTestId('onboarding-next-btn').click(); // Step 2
      await page1.getByTestId('onboarding-next-btn').click(); // Step 3
      await page1.getByTestId('onboarding-next-btn').click(); // Step 4
      await expect(page1.getByTestId('wallet-detected-card')).toContainText(
        /Compatible Unyt wallet detected/i,
      );
      await page1.getByRole('button', { name: 'Skip welcome guide' }).click();

      // Temporary conductor WebSocket disconnection & reconnection (without creating new key)
      blockWs = true;
      await Promise.allSettled(
        [...openSockets].map(ws => ws.close({ code: 1011, reason: 'conductor temporarily offline' })),
      );

      await navigateView(page1, 'Wallet');
      await page1.getByRole('button', { name: 'Refresh wallet balances and activity' }).click();
      await expect(page1.getByTestId('diagnostics-reconnect-btn')).toBeVisible({ timeout: 25_000 });
      await expect(page1.getByTestId('connection-diagnostics-panel')).toContainText(
        /Node offline \(saved identity retained\)/i,
      );

      blockWs = false;
      await page1.getByTestId('diagnostics-reconnect-btn').click();
      await expect(page1.getByText('Wallet connected')).toBeVisible({ timeout: 30_000 });
      expect(await readAgentKeyFromAccount(page1)).toBe(mayaAgentKey);
    } finally {
      await context1.close().catch(() => {});
      if (p1Proc) {
        await p1Proc.stop();
        p1Proc = null;
      }
    }

    // Second standalone participant gets its own distinct identity & isolated wallet
    const p2Dir = path.join(RUN_DIR, 'participant-sam');
    const p2Port = await getFreePort();
    const p2Proc = await startStandaloneServer(p2Dir, p2Port);
    const context2 = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    const page2 = await context2.newPage();

    try {
      await page2.goto(p2Proc.url);
      await expect(page2.getByTestId('onboarding-modal')).toBeVisible({ timeout: 30_000 });
      await page2.getByTestId('onboarding-next-btn').click();
      await page2.getByTestId('onboarding-handle-input').fill('sam-host');
      await page2.getByTestId('onboarding-next-btn').click();
      await page2.getByTestId('invite-file-input').setInputFiles(NETWORK_JSON_PATH);
      await expect(page2.getByTestId('invite-trust-summary')).toBeVisible({ timeout: 15_000 });
      await page2.getByTestId('onboarding-next-btn').click();
      await page2.getByTestId('provision-wallet-btn').click();
      await expect(page2.getByTestId('onboarding-step-badge')).toContainText('Step 5 of 6', {
        timeout: 180_000,
      });
      await page2.getByTestId('onboarding-next-btn').click();
      await page2.getByTestId('onboarding-complete-btn').click();

      const samAgentKey = await readAgentKeyFromAccount(page2);
      expect(samAgentKey).toMatch(/^uhCAk/);
      expect(samAgentKey).not.toBe(mayaAgentKey);
    } finally {
      await context2.close().catch(() => {});
      await p2Proc.stop();
    }
  });
});
