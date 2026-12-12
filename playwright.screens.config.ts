import { defineConfig, devices } from '@playwright/test'

/**
 * Design review screenshots: `npm run screens`.
 * Runs its own API + web on spare ports against a throwaway, demo-seeded
 * database (apps/server/.screens/.data), so it never touches your dev data.
 * Output: design/screens/current/ (git-ignored), open index.html there.
 */
const API_PORT = 8791
const WEB_PORT = 5176

export default defineConfig({
  testDir: 'design',
  testMatch: 'screens.spec.ts',
  timeout: 600_000,
  expect: { timeout: 30_000 },
  workers: 1,
  reporter: [['list']],
  use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
  webServer: [
    {
      command: 'npm run reset -w @vault/server && npm run seed -w @vault/server -- --demo && npm run start -w @vault/server',
      url: `http://127.0.0.1:${API_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 300_000,
      env: { DATA_DIR: '.screens/.data', PORT: String(API_PORT), PUBLIC_ORIGIN: `http://{domain}:${WEB_PORT}`, RATE_LIMIT: '0', DEV_TOOLS: '1' },
    },
    {
      command: 'npm run dev -w @vault/web -- --bypass-lock',
      url: `http://127.0.0.1:${WEB_PORT}`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { WEB_PORT: String(WEB_PORT), VAULT_API: `http://127.0.0.1:${API_PORT}` },
    },
  ],
})
