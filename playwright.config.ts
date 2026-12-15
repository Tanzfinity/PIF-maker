import { defineConfig, devices } from '@playwright/test';

// E2E runs against a production build and the LOCAL Supabase stack (.env.local).
export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  // One worker: some tests switch database-wide feature flags (generation.spec.ts) on the local stack.
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'off',
    // Optional: a preinstalled Chromium (e.g. cloud dev containers). CI installs its own.
    launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm run start',
    url: 'http://localhost:3000',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
