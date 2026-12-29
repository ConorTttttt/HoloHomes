import { expect, test } from '@playwright/test';
import { identityFile, isExperimental, readIdentity } from '../../scripts/dna-identity.mjs';
import { navigateView, openMockSession } from '../helpers/holohomes.ts';

const ACTIVE_ID_FILE = identityFile();
const ACTIVE_ID = readIdentity(ACTIVE_ID_FILE);
const EXPECTED_DNA = String(ACTIVE_ID.dnaHash);
const EXPECTED_EXPERIMENTAL = isExperimental(ACTIVE_ID_FILE);

function makeSampleNetworkJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schema: 2,
    name: 'HoloHomes Community Preview',
    warning: 'Test network. HHT credits have no monetary value.',
    bootstrapUrl: 'http://127.0.0.1:47300',
    networkSeed: 'holohomes-preview-seed',
    holohomesDnaHash: 'uhC0kSeededHH01',
    holohomes: {
      happSha256: '66ca3d8cf44d57f4d4ae543aa3149b9350bfa3c089db400db1c325ea5e77c184',
      dnaIdentity: EXPECTED_DNA,
      version: '0.1.0-alpha.1',
      buildConfig: 'hh-canonical-1-b0b52d7c6854',
      verified: true,
    },
    unyt: {
      dnaHash: 'uhC0kSeededUnyt01',
      progenitor: 'uhCAkProgenitor01',
      globalDefinition: 'uhCkkGlobalDef01',
      codeTemplate: 'uhCkkCodeTemplate01',
    },
    escrowServices: { GBP: 'uhCkkSvcGbp', EUR: 'uhCkkSvcEur', USD: 'uhCkkSvcUsd' },
    executor: 'uhCAkExecutorKey01',
    creditLimit: '1000',
    currencies: [
      { symbol: 'HHT-GBP', fiat: 'GBP', index: '0', testOnly: true },
      { symbol: 'HHT-EUR', fiat: 'EUR', index: '1', testOnly: true },
      { symbol: 'HHT-USD', fiat: 'USD', index: '2', testOnly: true },
    ],
    ...overrides,
  });
}

function toInviteUri(json: string): string {
  const b64url = Buffer.from(json, 'utf8').toString('base64url');
  return `holohomes-invite:v1:${b64url}`;
}

test.describe('6-Step First-Run Onboarding, Invite Validation, Resume & Diagnostics (Mocked / Browser Preview)', () => {
  test('walks through 6-step wizard, validates network.json & QR URI, rejects incompatible invites, and shows honest NoWallet diagnostics', async ({
    browser,
  }) => {
    const { context, page } = await openMockSession(browser);
    try {
      // Step 1: Welcome
      await expect(page.getByRole('heading', { name: /Welcome to peer-to-peer stays/i })).toBeVisible();
      await expect(page.getByTestId('onboarding-step-badge')).toContainText('Step 1 of 6');
      await page.getByTestId('onboarding-next-btn').click();

      // Step 2: Identity (Holochain app identity & separate Flowsta verification)
      await expect(page.getByTestId('onboarding-step-badge')).toContainText('Step 2 of 6');
      await expect(page.getByText(/Application & wallet identity/i)).toBeVisible();
      await expect(page.getByText(/Flowsta Vault verification \(optional & separate\)/i)).toBeVisible();
      await page.getByTestId('onboarding-next-btn').click();

      // Step 3: Community invite validation (reject incompatible first, then accept valid QR URI & JSON)
      await expect(page.getByTestId('onboarding-step-badge')).toContainText('Step 3 of 6');

      const preCanonical = makeSampleNetworkJson({ schema: 1, holohomes: undefined });
      await page.getByTestId('invite-text-input').fill(preCanonical);
      await page.getByTestId('verify-invite-btn').click();
      await expect(page.getByTestId('invite-incompatible-alert')).toContainText(
        /before canonical HoloHomes builds/i,
      );

      const wrongDna = makeSampleNetworkJson({
        holohomes: {
          happSha256: 'abc',
          dnaIdentity: 'uhC0kWrongDna000',
          version: '0.1.0',
          buildConfig: null,
          verified: false,
        },
      });
      await page.getByTestId('invite-text-input').fill(wrongDna);
      await page.getByTestId('verify-invite-btn').click();
      await expect(page.getByTestId('invite-incompatible-alert')).toContainText(
        /different HoloHomes application version.*left untouched/i,
      );

      // Valid QR invite URI
      const validUri = toInviteUri(makeSampleNetworkJson());
      await page.getByTestId('invite-text-input').fill(validUri);
      await page.getByTestId('verify-invite-btn').click();
      const trustSummary = page.getByTestId('invite-trust-summary');
      await expect(trustSummary).toBeVisible();
      await expect(trustSummary).toContainText('HoloHomes Community Preview');
      await expect(trustSummary).toContainText(
        EXPECTED_EXPERIMENTAL ? /Experimental DNA verified/i : /Canonical DNA verified/i,
      );
      await expect(trustSummary).toContainText('HHT-GBP, HHT-EUR, HHT-USD');
      await expect(trustSummary).toContainText('1000 per currency');
      await page.getByTestId('onboarding-next-btn').click();

      // Step 4: Honest no-launcher-bridge wallet setup notice (never fakes provisioning)
      await expect(page.getByTestId('onboarding-step-badge')).toContainText('Step 4 of 6');
      await expect(page.getByText(/No launcher provisioning bridge in this browser session/i)).toBeVisible();
      await page.getByTestId('onboarding-next-btn').click();

      // Step 5: Honest ledger verification view
      await expect(page.getByTestId('onboarding-step-badge')).toContainText('Step 5 of 6');
      await expect(page.getByTestId('test-credit-onboarding-card')).toBeVisible();
      await expect(page.getByTestId('credit-onboarding-HHT-GBP')).toContainText('Unavailable');
      await page.getByTestId('onboarding-next-btn').click();

      // Step 6: Completion
      await expect(page.getByTestId('onboarding-step-badge')).toContainText('Step 6 of 6');
      await page.getByTestId('onboarding-complete-btn').click();
      await expect(page.getByTestId('onboarding-modal')).toBeHidden();

      // Wallet & Connection Diagnostics panel
      await navigateView(page, 'Wallet');
      const diag = page.getByTestId('connection-diagnostics-panel');
      await expect(diag).toBeVisible();
      await expect(diag).toContainText('No wallet cell in this session');
      await expect(page.getByTestId('application-readiness-summary')).toBeVisible();
      await expect(page.getByTestId('diagnostics-media-service-row')).toContainText(
        'Not configured (optional)',
      );
      await diag.getByRole('button', { name: 'View connection details' }).click();
      await expect(page.getByTestId('connection-details-drawer')).toContainText('Standard Browser Preview');
      await expect(page.getByTestId('connection-details-drawer')).toContainText('Optional application services');
    } finally {
      await context.close();
    }
  });

  test('persists interrupted onboarding step across reload and supports mobile viewport without overflow', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    try {
      await page.goto('/');
      await expect(page.getByTestId('onboarding-modal')).toBeVisible({ timeout: 20_000 });

      // Check zero horizontal overflow on mobile (390px)
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(overflow).toBe(false);

      // Advance to Step 3, then interrupt by clicking Skip
      await page.getByTestId('onboarding-next-btn').click();
      await page.getByTestId('onboarding-next-btn').click();
      await expect(page.getByTestId('onboarding-step-badge')).toContainText('Step 3 of 6');
      await page.getByRole('button', { name: 'Skip welcome guide' }).click();
      await expect(page.getByTestId('onboarding-modal')).toBeHidden();

      // Reload page — user can browse freely, and Account/Wallet offers Resume setup
      await page.reload();
      await expect(page.getByRole('banner')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('onboarding-modal')).toBeHidden();

      await navigateView(page, 'Account');
      await page.getByRole('button', { name: /Resume setup wizard/i }).click();
      await expect(page.getByTestId('onboarding-modal')).toBeVisible();
      await expect(page.getByTestId('onboarding-step-badge')).toContainText('Step 3 of 6');

      // Browse without wallet jumps cleanly to completion or closes
      await page.getByTestId('onboarding-browse-without-wallet-btn').click();
      await expect(page.getByTestId('onboarding-step-badge')).toContainText('Step 6 of 6');
    } finally {
      await context.close();
    }
  });
});
