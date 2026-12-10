import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import { secureHeaders } from 'hono/secure-headers'
import { toB64 } from '@vault/crypto-sdk'
import type { PublicTenantConfig } from '@vault/shared'
import type { AppContext } from './context.ts'
import { demoGate, serveWeb } from './demo.ts'
import { resolveTenant, type Env } from './http.ts'
import { authRoutes, sessionRoutes } from './routes/auth.ts'
import { devRoutes } from './routes/dev.ts'
import { firmRoutes } from './routes/firm.ts'
import { passkeyAuthRoutes, passkeyRoutes } from './routes/passkeys.ts'
import { recoverRoutes } from './routes/recover.ts'
import { vaultRoutes } from './routes/vault.ts'

export function createApp(ctx: AppContext) {
  const app = new Hono<Env>()

  app.use('*', secureHeaders())
  app.use('*', bodyLimit({ maxSize: 8 * 1024 * 1024, onError: (c) => c.json({ error: 'Request too large' }, 413) }))
  app.use('*', async (c, next) => {
    c.set('ctx', ctx)
    c.header('Cache-Control', 'no-store')
    await next()
  })

  // Private hosted demo: nothing (API or app) without the shared access link.
  app.use('*', demoGate())

  app.onError((err, c) => {
    if (err instanceof HTTPException) return c.json({ error: err.message }, err.status)
    console.error(err)
    return c.json({ error: 'Internal error' }, 500)
  })

  app.get('/api/health', (c) => c.json({ ok: true }))

  if (ctx.devTools) app.route('/api/dev', devRoutes)

  const api = new Hono<Env>()
  api.use('*', resolveTenant)

  api.get('/config', (c) => {
    const t = c.get('tenant')
    const cfg: PublicTenantConfig = {
      tenantId: t.id,
      slug: t.slug,
      name: t.name,
      mode: t.mode,
      features: c.get('features'),
      theme: t.theme,
      firmKeysConfigured: !!t.firm_public_key,
      firmPublicKey: t.firm_public_key,
      platformEscrowPublicKey: toB64(ctx.secrets.escrow.publicKey),
      devTools: ctx.devTools,
    }
    return c.json(cfg)
  })

  api.route('/auth/passkey', passkeyAuthRoutes)
  api.route('/auth', authRoutes)
  api.route('/passkeys', passkeyRoutes)
  api.route('/sessions', sessionRoutes)
  api.route('/vault', vaultRoutes)
  api.route('/firm', firmRoutes)
  api.route('/recover', recoverRoutes)

  app.route('/api', api)
  if (ctx.webDist) app.use('*', serveWeb(ctx.webDist))
  app.notFound((c) => c.json({ error: 'Not found' }, 404))
  return app
}

export type App = ReturnType<typeof createApp>
