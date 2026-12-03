import { defineConfig } from '@playwright/test';
import { BACKEND_PORT, FRONTEND_PORT } from './helpers/env';

// One backend and one queue for the whole run, so tests run one at a time.
export default defineConfig({
  globalSetup: './global-setup.ts',
  globalTeardown: './global-teardown.ts',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  outputDir: 'test-results',
  projects: [
    { name: 'api', testDir: './tests/api', use: { baseURL: `http://127.0.0.1:${BACKEND_PORT}` } },
    { name: 'ui', testDir: './tests/ui', use: { baseURL: `http://127.0.0.1:${FRONTEND_PORT}`, browserName: 'chromium' } },
  ],
});
