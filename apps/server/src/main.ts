import { serve } from '@hono/node-server'
import { resolve } from 'node:path'
import { createApp } from './app.ts'
import { createContext, parseAllowedModes } from './context.ts'
import { sweepAllTenants } from './release.ts'
import { sweepReviewReminders } from './reminders.ts'
import { PERSONAL_TENANT, upsertTenant } from './tenants.ts'

const port = Number(process.env.PORT ?? 8787)
const dataDir = resolve(process.env.DATA_DIR ?? '.data')
// Opt-in only: `npm run dev` passes --dev-tools. Never enable in a deployed environment.
const devTools = process.env.DEV_TOOLS === '1' || process.argv.includes('--dev-tools')

const publicOrigin = process.env.PUBLIC_ORIGIN ?? 'http://{domain}:5173'
// Passkeys and session tokens rely on HTTPS outside local development. Refuse a plain-http origin
// unless it is localhost or dev tools are on.
if (!devTools && !/^https:\/\//.test(publicOrigin) && !/^http:\/\/(\{domain\}|[^/]*localhost)(:\d+)?$/.test(publicOrigin.replace(/^http:\/\/\{domain\}$/, ''))) {
  console.error(`PUBLIC_ORIGIN must be https:// in a deployed environment (got ${publicOrigin}).`)
  process.exit(1)
}

const ctx = await createContext({
  dataDir,
  devTools,
  allowedModes: parseAllowedModes(process.env.ALLOWED_MODES),
  publicOrigin,
  rateLimit: process.env.RATE_LIMIT !== '0',
  allowWeakKdf: process.env.ALLOW_WEAK_KDF === '1',
})
await upsertTenant(ctx, PERSONAL_TENANT)

const app = createApp(ctx)
serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, (info) => {
  console.log(`vault API on http://127.0.0.1:${info.port} (data: ${dataDir}, devTools: ${devTools})`)
})

// Release Share C for expired cooling-off periods, and send due review reminders, once a minute.
setInterval(() => {
  void sweepAllTenants(ctx).catch((e) => console.error('sweep failed', e))
  void sweepReviewReminders(ctx).catch((e) => console.error('reminder sweep failed', e))
}, 60_000)

const shutdown = async () => {
  await ctx.db.close()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
