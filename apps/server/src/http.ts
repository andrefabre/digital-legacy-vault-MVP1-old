import { HTTPException } from 'hono/http-exception'
import type { Context, MiddlewareHandler } from 'hono'
import { featuresFor, SESSION_POLICY, type Features, type Mode, type Role, type TenantTheme, type KdfParamsDTO, type EnvelopeDTO } from '@vault/shared'
import type { AppContext } from './context.ts'
import { sha256b64 } from './context.ts'
import { isUuid } from './db.ts'
import { pauseCoolingOffOnOwnerSignIn } from './release.ts'

export interface TenantRow {
  id: string
  slug: string
  domain: string
  mode: Mode
  name: string
  theme: TenantTheme
  firm_public_key: string | null
}

export interface AuthInfo {
  userId: string
  sessionId: string
  role: Role
  email: string
  displayName: string
}

export type Env = {
  Variables: {
    ctx: AppContext
    tenant: TenantRow
    features: Features
    auth: AuthInfo
  }
}

export type C = Context<Env>

export const fail = (status: 400 | 401 | 403 | 404 | 409 | 410 | 422 | 429, message: string): never => {
  throw new HTTPException(status, { message })
}

export function hostOf(c: Context): string {
  // X-Forwarded-Host is client-controlled unless a proxy you run overwrites it. Render (and the Vite dev
  // proxy) pass the real Host through, so it is only read when explicitly enabled.
  const forwarded = process.env.TRUST_FORWARDED_HOST === '1' ? c.req.header('x-forwarded-host') : undefined
  const raw = forwarded ?? c.req.header('host') ?? new URL(c.req.url).host
  return raw.split(',')[0]!.trim().toLowerCase().replace(/:\d+$/, '')
}

/** Resolve the tenant (and therefore the mode) from the request's Host. */
export const resolveTenant: MiddlewareHandler<Env> = async (c, next) => {
  const ctx = c.get('ctx')
  const host = hostOf(c)
  const res = await ctx.db.admin.query<TenantRow>('select * from tenants where domain = $1', [host])
  const tenant = res.rows[0]
  if (!tenant) return c.json({ error: `No vault is configured for ${host}`, code: 'unknown_tenant' }, 404)
  if (!ctx.allowedModes.includes(tenant.mode)) {
    return c.json({ error: `Mode ${tenant.mode} is disabled on this deployment`, code: 'mode_disabled' }, 404)
  }
  c.set('tenant', tenant)
  c.set('features', featuresFor(tenant.mode))
  await next()
}

export const requireFeature =
  (feature: keyof Features): MiddlewareHandler<Env> =>
  async (c, next) => {
    // 404 rather than 403, so a PERSONAL_ONLY deployment doesn't even advertise release routes.
    if (!c.get('features')[feature]) return c.json({ error: 'Not found', code: 'feature_disabled' }, 404)
    await next()
  }

export const requireAuth =
  (...roles: Role[]): MiddlewareHandler<Env> =>
  async (c, next) => {
    const header = c.req.header('authorization') ?? ''
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
    if (!token) return c.json({ error: 'Sign in required', code: 'unauthenticated' }, 401)
    const ctx = c.get('ctx')
    const tenant = c.get('tenant')
    const result = await ctx.db.withTenant(tenant.id, async (q) => {
      const r = await q.query<{
        session_id: string
        user_id: string
        role: Role
        email: string
        display_name: string
        created_at: Date
        last_seen_at: Date
      }>(
        `select s.id as session_id, s.created_at, s.last_seen_at, u.id as user_id, u.role, u.email, u.display_name
           from sessions s join users u on u.id = s.user_id
          where s.token_hash = $1 and s.revoked_at is null and u.deactivated_at is null`,
        [sha256b64(token)],
      )
      const row = r.rows[0]
      if (!row) return null
      const now = ctx.sessionClock.now()
      const policy = SESSION_POLICY[row.role]
      const idle = now.getTime() - new Date(row.last_seen_at).getTime() > policy.idleMinutes * 60_000
      const tooOld = now.getTime() - new Date(row.created_at).getTime() > policy.absoluteHours * 3_600_000
      if (idle || tooOld) {
        await q.query('update sessions set revoked_at = $1 where id = $2', [now, row.session_id])
        return 'expired' as const
      }
      await q.query('update sessions set last_seen_at = $1 where id = $2', [now, row.session_id])
      // Proof of life: any request from the owner's own session (not just a fresh sign-in) puts a running
      // Share C cooling-off on hold. Cheap: it only touches rows when such a case exists.
      if (row.role === 'owner' && c.get('features').thresholdRelease) {
        const v = await q.query<{ vault_id: string }>('select vault_id from vault_metadata where owner_user_id = $1', [row.user_id])
        if (v.rows[0]) await pauseCoolingOffOnOwnerSignIn(ctx, q, tenant, v.rows[0].vault_id, row.email)
      }
      return row
    })
    if (!result) return c.json({ error: 'Session expired or revoked', code: 'unauthenticated' }, 401)
    if (result === 'expired') return c.json({ error: 'Your session timed out. Sign in again.', code: 'session_expired' }, 401)
    const auth = result
    if (roles.length && !roles.includes(auth.role)) return c.json({ error: 'Not permitted for your role', code: 'forbidden' }, 403)
    c.set('auth', { userId: auth.user_id, sessionId: auth.session_id, role: auth.role, email: auth.email, displayName: auth.display_name })
    await next()
  }

/** `role:email` audit actor for the signed-in user. */
export const actorOf = (c: C) => `${c.get('auth').role}:${c.get('auth').email}`

// ---------------------------------------------------------------------------
// Simple in-memory rate limiting for unauthenticated, guessable endpoints
// ---------------------------------------------------------------------------

const buckets = new Map<string, { count: number; resetAt: number }>()

/**
 * The client address for rate limiting. Behind a trusted proxy (TRUST_PROXY=1): Cloudflare's
 * CF-Connecting-IP (Render sits behind Cloudflare, which overwrites it), else the last
 * X-Forwarded-For hop. Otherwise all clients share one bucket.
 */
export function clientIp(c: Context): string {
  if (process.env.TRUST_PROXY !== '1') return 'direct'
  return c.req.header('cf-connecting-ip')?.trim() || c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim() || 'direct'
}

export const rateLimit =
  (name: string, max: number, windowMs = 60_000): MiddlewareHandler<Env> =>
  async (c, next) => {
    if (!c.get('ctx').rateLimit) return next()
    const key = `${name}:${hostOf(c)}:${clientIp(c)}`
    if (!checkLimit(key, max, windowMs)) return c.json({ error: 'Too many attempts. Wait a minute and try again.', code: 'rate_limited' }, 429)
    await next()
  }

/** Returns false when the key has exceeded max hits in the window. Also used for per-account limits. */
export function checkLimit(key: string, max: number, windowMs = 60_000): boolean {
  const now = Date.now()
  if (buckets.size > 50_000) for (const [k, v] of buckets) if (v.resetAt < now) buckets.delete(k)
  if (buckets.size > 50_000) buckets.clear()
  const b = buckets.get(key)
  if (!b || b.resetAt < now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs })
    return true
  }
  return ++b.count <= max
}

// ---------------------------------------------------------------------------
// Input validation helpers
// ---------------------------------------------------------------------------

export async function body<T = Record<string, unknown>>(c: C): Promise<T> {
  try {
    const b = await c.req.json()
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Error()
    return b as T
  } catch {
    return fail(400, 'Expected a JSON object body')
  }
}

export function str(v: unknown, name: string, max = 500, { optional = false } = {}): string {
  if (v === undefined || v === null || v === '') {
    if (optional) return ''
    return fail(422, `${name} is required`)
  }
  if (typeof v !== 'string') return fail(422, `${name} must be a string`)
  if (v.length > max) return fail(422, `${name} is too long`)
  return v.trim()
}

export function email(v: unknown): string {
  const e = str(v, 'email', 254).toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) fail(422, 'A valid email address is required')
  return e
}

export function uuid(v: unknown, name: string): string {
  if (!isUuid(v)) fail(422, `${name} must be a UUID`)
  return (v as string).toLowerCase()
}

const B64URL = /^[A-Za-z0-9_-]+$/

export function b64(v: unknown, name: string, max = 10_000): string {
  const s = str(v, name, max)
  if (!B64URL.test(s)) fail(422, `${name} must be base64url`)
  return s
}

export function envelope(v: unknown, name: string, maxCt = 5_000_000): EnvelopeDTO {
  const e = v as EnvelopeDTO
  if (!e || typeof e !== 'object' || e.v !== 1 || e.alg !== 'xchacha20poly1305-ietf') fail(422, `${name} must be an encrypted envelope`)
  return { v: 1, alg: 'xchacha20poly1305-ietf', nonce: b64(e.nonce, `${name}.nonce`, 64), ct: b64(e.ct, `${name}.ct`, maxCt) }
}

/**
 * Argon2id bounds. The floor stops weak wrapping of keys that other people can download (the firm
 * key); the ceiling stops a key that other users' browsers can't afford to unwrap. Tests and e2e opt
 * into weak params (ALLOW_WEAK_KDF=1) for speed.
 */
export function kdfParams(v: unknown, allowWeak = false): KdfParamsDTO {
  const p = v as KdfParamsDTO
  if (!p || p.alg !== 'argon2id13' || !Number.isInteger(p.opsLimit) || !Number.isInteger(p.memLimit)) fail(422, 'kdfParams invalid')
  const [minOps, minMem] = allowWeak ? [1, 8192] : [2, 64 * 1024 * 1024]
  if (p.opsLimit < minOps || p.opsLimit > 10 || p.memLimit < minMem || p.memLimit > 256 * 1024 * 1024) fail(422, 'kdfParams out of range')
  return { alg: 'argon2id13', opsLimit: p.opsLimit, memLimit: p.memLimit }
}

export const iso = (d: Date | string | null | undefined): string | null =>
  d == null ? null : (d instanceof Date ? d : new Date(d)).toISOString()
