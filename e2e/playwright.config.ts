import { defineConfig } from '@playwright/test';

const baseURL = process.env.HOLOHOMES_UI_URL || 'http://localhost:5173';
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_BIN;

export default defineConfig({
  testDir: './tests',
  timeout: 180_000,
  expect: {
    timeout: 25_000,
  },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    // Live runs share one devnet, so a failure cannot be rerun as it was: keep what happened.
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    baseURL,
    headless: true,
    viewport: { width: 1360, height: 900 },
    launchOptions: {
      ...(executablePath ? { executablePath } : {}),
      args: [
        '--no-sandbox',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-webgl',
        '--ignore-gpu-blocklist',
      ],
    },
  },
  projects: [
    {
      name: 'mock',
      testMatch: /mock-.*\.spec\.ts/,
    },
    {
      name: 'live',
      // Anchored to the file name: standalone-live-*.spec.ts needs a standalone launcher and belongs to
      // the standalone-live project.
      testMatch: /(^|[\\/])live-[^\\/]*\.spec\.ts$/,
    },
    {
      name: 'standalone-live',
      testMatch: /standalone-live-.*\.spec\.ts/,
    },
  ],
});
