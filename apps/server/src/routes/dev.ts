/**
 * Local-testing helpers, mounted only when DEV_TOOLS=1 or --dev-tools.
 * Every request must carry `x-dev-tools: 1` (a custom header forces a CORS preflight, which
 * this API never grants, so other websites can't drive these routes) and target a *.localhost host
 * (which blocks DNS-rebinding). They are never part of
 * a production deployment:
 *  - a mailbox that shows every "email" the app would have sent (no email service, $0)
 *  - a clock you can move forward to test the 14-day Share C cooling-off
 */
import { Hono } from 'hono'
import type { DevMail } from '@vault/shared'
import { hostOf, iso, type Env } from '../http.ts'
import { appendAudit } from '../audit.ts'
import { sweepAllTenants } from '../release.ts'
import { sweepReviewReminders } from '../reminders.ts'

export const devRoutes = new Hono<Env>()

devRoutes.use('*', async (c, next) => {
  const host = hostOf(c)
  if (c.req.header('x-dev-tools') !== '1' || !(host === 'localhost' || host === '127.0.0.1' || host.endsWith('.localhost'))) {
    return c.json({ error: 'Not found' }, 404)
  }
  await next()
})

devRoutes.get('/mailbox', async (c) => {
  const r = await c.get('ctx').db.admin.query<{ id: string; slug: string; to_email: string; subject: string; body: string; created_at: Date }>(
    `select o.id, t.slug, o.to_email, o.subject, o.body, o.created_at
       from outbox o join tenants t on t.id = o.tenant_id order by o.created_at desc limit 200`,
  )
  const mail: DevMail[] = r.rows.map((m) => ({
    id: m.id,
    tenantSlug: m.slug,
    to: m.to_email,
    subject: m.subject,
    body: m.body,
    createdAt: iso(m.created_at)!,
  }))
  return c.json({ mail })
})

devRoutes.get('/clock', (c) => {
  const clock = c.get('ctx').clock
  return c.json({ now: clock.now().toISOString(), offsetDays: clock.offsetMs / 86_400_000 })
})

devRoutes.post('/clock', async (c) => {
  const ctx = c.get('ctx')
  const b = (await c.req.json().catch(() => ({}))) as { advanceDays?: number; reset?: boolean }
  if (b.reset) ctx.clock.reset()
  else {
    const days = Number(b.advanceDays)
    if (!Number.isFinite(days) || days <= 0 || days > 365) return c.json({ error: 'advanceDays must be 0–365' }, 422)
    ctx.clock.advance(days * 86_400_000)
  }
  // Leave a trace in every firm's audit chain: moved time explains otherwise impossible timestamps.
  const firms = await ctx.db.admin.query<{ id: string }>(`select id from tenants where mode = 'LAW_FIRM_WHITE_LABEL'`)
  for (const t of firms.rows) {
    await ctx.db.withTenant(t.id, (q) =>
      appendAudit(q, t.id, ctx.clock.now(), { actor: 'dev:clock', action: 'dev_clock_moved', details: { offsetDays: ctx.clock.offsetMs / 86_400_000 } }),
    )
  }
  const released = await sweepAllTenants(ctx)
  const reminders = await sweepReviewReminders(ctx)
  return c.json({ now: ctx.clock.now().toISOString(), offsetDays: ctx.clock.offsetMs / 86_400_000, sharesReleased: released, remindersSent: reminders })
})
