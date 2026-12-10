import { serve } from '@hono/node-server'
import { resolve } from 'node:path'
import { createApp } from './app.ts'
import { createContext, parseAllowedModes } from './context.ts'
import { sweepAllTenants } from './release.ts'
import { sweepReviewReminders } from './reminders.ts'
import { PERSONAL_TENANT, upsertTenant } from './tenants.ts'

const env = process.env
const port = Number(env.PORT ?? 8787)
const dataDir = resolve(env.DATA_DIR ?? '.data')
// Hosted demo (Render + Neon): DATABASE_URL set. See docs/hosted-demo.md.
const databaseUrl = env.DATABASE_URL || undefined
const hosted = !!databaseUrl
const demoAccessCode = env.DEMO_ACCESS_CODE?.trim() || undefined
// Opt-in only: `npm run dev` passes --dev-tools. In a hosted deployment they're only allowed behind the
// private-demo access gate.
const devTools = env.DEV_TOOLS === '1' || process.argv.includes('--dev-tools')

function refuse(message: string): never {
  console.error(message)
  process.exit(1)
}

const publicOrigin = env.PUBLIC_ORIGIN ?? 'http://{domain}:5173'
// Passkeys and session tokens rely on HTTPS outside local development. Refuse a plain-http origin
// unless it is localhost (or local dev tools are on).
const localOrigin = /^http:\/\/(\{domain\}|[^/]*localhost)(:\d+)?$/.test(publicOrigin.replace(/^http:\/\/\{domain\}$/, ''))
if (!/^https:\/\//.test(publicOrigin) && !localOrigin && (hosted || !devTools)) {
  refuse(`PUBLIC_ORIGIN must be https:// in a deployed environment (got ${publicOrigin}).`)
}
if (hosted && devTools && !demoAccessCode) {
  refuse('DEV_TOOLS=1 on a hosted deployment exposes the mailbox and clock. Set DEMO_ACCESS_CODE so only people with the link can reach them.')
}
if (demoAccessCode && demoAccessCode.length < 12) refuse('DEMO_ACCESS_CODE must be at least 12 characters.')
if (hosted) {
  const base = (env.DEMO_BASE_DOMAIN ?? '').toLowerCase()
  if (!base.includes('.') || base.endsWith('localhost')) refuse('Set DEMO_BASE_DOMAIN to the demo domain, e.g. demo.example.com (a subdomain used only for this demo).')
  if (env.DEMO_COOKIE_DOMAIN && env.DEMO_COOKIE_DOMAIN.toLowerCase() !== base) {
    refuse('DEMO_COOKIE_DOMAIN must equal DEMO_BASE_DOMAIN, so the access cookie only reaches the demo sites.')
  }
}

const ctx = await createContext({
  dataDir,
  databaseUrl,
  devTools,
  allowedModes: parseAllowedModes(env.ALLOWED_MODES),
  publicOrigin,
  rateLimit: env.RATE_LIMIT !== '0',
  allowWeakKdf: env.ALLOW_WEAK_KDF === '1',
  demo: demoAccessCode ? { accessCode: demoAccessCode, cookieDomain: env.DEMO_COOKIE_DOMAIN || undefined } : undefined,
  webDist: env.WEB_DIST ? resolve(env.WEB_DIST) : undefined,
})
await upsertTenant(ctx, PERSONAL_TENANT)

const app = createApp(ctx)
// Render routes traffic to 0.0.0.0; locally the API only listens on loopback.
const hostname = env.HOST ?? (hosted ? '0.0.0.0' : '127.0.0.1')
serve({ fetch: app.fetch, port, hostname }, (info) => {
  console.log(
    `vault API on http://${hostname}:${info.port} (db: ${hosted ? 'postgres' : dataDir}, devTools: ${devTools}, demo gate: ${!!demoAccessCode}, web: ${ctx.webDist ?? 'vite dev server'})`,
  )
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
