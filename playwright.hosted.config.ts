import { defineConfig, devices } from '@playwright/test'

/**
 * Smoke test of the hosted-demo shape, locally: the production web build served by the API process
 * (as on Render), behind the private-demo access gate, with the real Content-Security-Policy and
 * service worker. PGlite stands in for Neon.
 *
 *   npm run e2e:hosted
 */
const PORT = 8790

export default defineConfig({
  testDir: 'e2e-hosted',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: [['list']],
  use: { ...devices['Desktop Chrome'], trace: 'retain-on-failure' },
  webServer: {
    command:
      'npm run build -w @vault/web && node -e "require(\'fs\').rmSync(\'apps/server/.e2e-hosted\',{recursive:true,force:true})" && npm run start -w @vault/server',
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      PORT: String(PORT),
      DATA_DIR: '.e2e-hosted/.data',
      PUBLIC_ORIGIN: `http://{domain}:${PORT}`,
      WEB_DIST: '../web/dist',
      DEMO_ACCESS_CODE: 'hosted-smoke-code-1',
      DEV_TOOLS: '1',
      RATE_LIMIT: '0',
    },
  },
})
