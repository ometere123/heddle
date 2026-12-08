import { defineConfig, devices } from '@playwright/test';

/**
 * e2e runs against the PRODUCTION build (`pnpm build:fixture && pnpm e2e`, or `pnpm build && pnpm e2e`
 * once real evidence exists). Chromium is the preinstalled build; no browser download is ever attempted.
 */
const PORT = Number(process.env.E2E_PORT ?? 3100);
import { existsSync } from 'node:fs';
const pre = process.env.PLAYWRIGHT_CHROMIUM_PATH ?? '/opt/pw-browsers/chromium';
const executablePath = existsSync(pre) ? pre : undefined; // CI installs its own chromium

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : 4,
  reporter: [['list']],
  timeout: 45_000,
  expect: { timeout: 8_000 },
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
    launchOptions: { executablePath, args: ['--no-sandbox', '--no-proxy-server'] },
  },
  projects: [
    { name: 'mobile', use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, defaultBrowserType: 'chromium' } },
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 } } },
  ],
  webServer: {
    command: `pnpm exec next start -p ${PORT} -H 127.0.0.1`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
