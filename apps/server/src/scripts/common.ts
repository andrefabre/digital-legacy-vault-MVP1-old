import { resolve } from 'node:path'
import { createContext } from '../context.ts'

export const dataDir = resolve(process.env.DATA_DIR ?? '.data')

/**
 * Locally: the PGlite database in apps/server/.data.
 * Hosted demo: set DATABASE_URL and PLATFORM_SECRETS (the same values as on Render) to seed or manage
 * the Neon database from your own machine.
 */
export async function openContext() {
  const databaseUrl = process.env.DATABASE_URL || undefined
  try {
    return await createContext({
      dataDir,
      databaseUrl,
      devTools: true,
      rateLimit: false,
      publicOrigin: process.env.PUBLIC_ORIGIN ?? 'http://{domain}:5173',
    })
  } catch (e) {
    if (!databaseUrl) console.error(`Could not open the database in ${dataDir}. Stop the dev server first (PGlite allows one process at a time).`)
    throw e
  }
}

export function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i > -1 ? process.argv[i + 1] : fallback
}
export const flag = (name: string) => process.argv.includes(`--${name}`)
