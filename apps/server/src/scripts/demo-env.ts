/**
 * Load the hosted demo's settings from apps/server/.env.demo (git-ignored) when a script runs with
 * --hosted. This keeps DATABASE_URL and PLATFORM_SECRETS out of shell history. Import it first:
 * other modules read the environment when they load.
 */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

export const DEMO_ENV_FILE = resolve(import.meta.dirname, '../../.env.demo')

if (process.argv.includes('--hosted')) {
  if (!existsSync(DEMO_ENV_FILE)) {
    console.error(`Create ${DEMO_ENV_FILE} first (see docs/hosted-demo.md, step 5).`)
    process.exit(1)
  }
  process.loadEnvFile(DEMO_ENV_FILE)
  if (!process.env.DATABASE_URL || !process.env.PLATFORM_SECRETS || !process.env.DEMO_BASE_DOMAIN) {
    console.error(`${DEMO_ENV_FILE} must set DATABASE_URL, PLATFORM_SECRETS and DEMO_BASE_DOMAIN.`)
    process.exit(1)
  }
  process.env.PUBLIC_ORIGIN ??= 'https://{domain}'
}
