/** Tenant provisioning (platform-operator side: CLI scripts and tests). */
import type { Mode, Role, TenantTheme } from '@vault/shared'
import type { AppContext } from './context.ts'
import { appendAudit } from './audit.ts'
import { createInvite } from './routes/firm.ts'
import type { TenantRow } from './http.ts'

export interface NewTenant {
  slug: string
  domain: string
  mode: Mode
  name: string
  theme: TenantTheme
}

export async function upsertTenant(ctx: AppContext, t: NewTenant): Promise<TenantRow> {
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(t.slug)) throw new Error('slug must be lowercase letters, digits and dashes')
  const r = await ctx.db.admin.query<TenantRow>(
    `insert into tenants (slug, domain, mode, name, theme) values ($1,$2,$3,$4,$5)
     on conflict (slug) do update set domain = excluded.domain, mode = excluded.mode, name = excluded.name, theme = excluded.theme
     returning *`,
    [t.slug, t.domain.toLowerCase(), t.mode, t.name, JSON.stringify(t.theme)],
  )
  return r.rows[0]!
}

/** Onboard a law firm: create the tenant and invite its first admin. */
export async function onboardFirm(ctx: AppContext, t: NewTenant & { adminEmail: string; adminName: string }) {
  const tenant = await upsertTenant(ctx, { ...t, mode: 'LAW_FIRM_WHITE_LABEL' })
  const invite = await ctx.db.withTenant(tenant.id, async (q) => {
    await appendAudit(q, tenant.id, ctx.clock.now(), { actor: 'platform:onboarding', action: 'tenant_onboarded', details: { slug: t.slug, domain: t.domain } })
    return createInvite(ctx, q, tenant, {
      email: t.adminEmail.toLowerCase(),
      displayName: t.adminName,
      role: 'firm_admin' as Role,
      createdBy: null,
      actor: 'platform:onboarding',
    })
  })
  return { tenant, invite }
}

/**
 * Where each demo tenant lives. Locally: localhost (personal) and <slug>.localhost (firms).
 * Hosted demo: <slug>.<DEMO_BASE_DOMAIN>, e.g. personal.demo.example.com, harbour.demo.example.com,
 * so one wildcard custom domain covers them all.
 */
export function domainFor(slug: string): string {
  const base = (process.env.DEMO_BASE_DOMAIN ?? 'localhost').toLowerCase()
  if (base === 'localhost') return slug === 'personal' ? 'localhost' : `${slug}.localhost`
  return `${slug}.${base}`
}

export const PERSONAL_TENANT: NewTenant = {
  slug: 'personal',
  domain: domainFor('personal'),
  mode: 'PERSONAL_ONLY',
  name: 'Digital Legacy Vault',
  theme: { primary: '#1e3a8a', accent: '#0ea5e9', logoText: 'Digital Legacy Vault', tagline: 'Your private map of digital assets' },
}
