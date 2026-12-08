import { resolve } from 'node:path'
import { createContext } from '../context.ts'

export const dataDir = resolve(process.env.DATA_DIR ?? '.data')

export async function openContext() {
  try {
    return await createContext({ dataDir, devTools: true, rateLimit: false, publicOrigin: process.env.PUBLIC_ORIGIN ?? 'http://{domain}:5173' })
  } catch (e) {
    console.error(`Could not open the database in ${dataDir}. Stop the dev server first (PGlite allows one process at a time).`)
    throw e
  }
}

export function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i > -1 ? process.argv[i + 1] : fallback
}
export const flag = (name: string) => process.argv.includes(`--${name}`)
