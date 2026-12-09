import { defineConfig, devices } from '@playwright/test'

/**
 * E2E runs on its own ports with a throwaway database (apps/server/.e2e/.data),
 * so it never touches your dev data. Tenants are seeded (no demo accounts);
 * every account is created through the UI.
 */
const API_PORT = 8788
const WEB_PORT = 5174

export default defineConfig({
  testDir: 'e2e',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: 'npm run reset -w @vault/server && npm run seed -w @vault/server && npm run start -w @vault/server',
      url: `http://127.0.0.1:${API_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { DATA_DIR: '.e2e/.data', PORT: String(API_PORT), PUBLIC_ORIGIN: `http://{domain}:${WEB_PORT}`, RATE_LIMIT: '0', DEV_TOOLS: '1', ALLOW_WEAK_KDF: '1' },
    },
    {
      command: 'npm run dev -w @vault/web -- --bypass-lock',
      url: `http://127.0.0.1:${WEB_PORT}`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { WEB_PORT: String(WEB_PORT), VAULT_API: `http://127.0.0.1:${API_PORT}`, VITE_FAST_KDF: '1', VITE_SW: '1' },
    },
  ],
})

