/**
 * Passkeys (WebAuthn). Sign-in is verified here with @simplewebauthn/server. Unlocking the vault
 * happens in the browser: the authenticator's PRF output derives a key that unwraps the VEK, and the
 * PRF output itself is never sent to the server (the client strips it from the extension results).
 */
import { Hono } from 'hono'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import { detectCustodialSecrets, type EnvelopeDTO, type PasskeyDTO } from '@vault/shared'
import { appendAudit } from '../audit.ts'
import { linkFor, newToken, sendMail, type AppContext } from '../context.ts'
import { actorOf, body, envelope, fail, iso, rateLimit, requireAuth, str, uuid, type C, type Env } from '../http.ts'
import { pauseCoolingOffOnOwnerSignIn } from '../release.ts'
import { createSession, loadSessionUser } from './auth.ts'

interface Pending {
  challenge: string
  tenantId: string
  userId: string | null
  expires: number
}
const pending = new Map<string, Pending>()
const PENDING_MAX = 10_000

/** Adding a passkey needs a password (or recovery-key) sign-in this recent, so a stolen session token can't plant one. */
const STEP_UP_MS = 10 * 60_000

function remember(key: string, p: Omit<Pending, 'expires'>) {
  const now = Date.now()
  if (pending.size >= PENDING_MAX) for (const [k, v] of pending) if (v.expires < now) pending.delete(k)
  // Still full: drop the oldest entries (Map keeps insertion order), never everyone's in-flight ceremonies.
  for (const k of pending.keys()) {
    if (pending.size < PENDING_MAX) break
    pending.delete(k)
  }
  pending.delete(key)
  pending.set(key, { ...p, expires: now + 5 * 60_000 })
}

function take(key: string, tenantId: string): Pending {
  const p = pending.get(key)
  pending.delete(key)
  if (!p || p.tenantId !== tenantId || p.expires < Date.now()) return fail(401, 'Passkey request expired. Try again.')
  return p
}

/** The origin browsers will report for this tenant, e.g. http://harbour.localhost:5173. */
const originFor = (ctx: AppContext, domain: string) => linkFor(ctx, domain, '')

/** The PRF output must never reach the server. Refuse any response that still carries it. */
const SIGN_IN_FAILED = 'Passkey sign-in failed. Try again or use your password.'

function assertNoPrfOutput(r: { clientExtensionResults?: object }) {
  const prf = (r.clientExtensionResults as Record<string, unknown> | undefined)?.prf as { results?: unknown } | undefined
  if (prf?.results) fail(422, 'Strip PRF results before sending the response')
}

// ---------------------------------------------------------------------------
// Managing passkeys (signed-in owner)
// ---------------------------------------------------------------------------

export const passkeyRoutes = new Hono<Env>()
passkeyRoutes.use('*', requireAuth('owner'))

passkeyRoutes.get('/', async (c) => {
  const rows = await c.get('ctx').db.withTenant(c.get('tenant').id, async (q) => {
    const r = await q.query<{ id: string; label: string; enc_prf_vek: unknown; created_at: Date; last_used_at: Date | null }>(
      'select id, label, enc_prf_vek, created_at, last_used_at from webauthn_credentials where user_id = $1 order by created_at',
      [c.get('auth').userId],
    )
    return r.rows.map((p): PasskeyDTO => ({ id: p.id, label: p.label, canUnlockVault: !!p.enc_prf_vek, createdAt: iso(p.created_at)!, lastUsedAt: iso(p.last_used_at) }))
  })
  return c.json({ passkeys: rows })
})

passkeyRoutes.post('/register/options', async (c) => {
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const { userId, email, displayName, sessionId } = c.get('auth')
  const existing = await ctx.db.withTenant(tenant.id, async (q) => {
    const sess = await q.query<{ auth_method: string; created_at: Date }>('select auth_method, created_at from sessions where id = $1', [sessionId])
    const fresh = sess.rows[0] && sess.rows[0].auth_method !== 'passkey' && ctx.sessionClock.now().getTime() - new Date(sess.rows[0].created_at).getTime() < STEP_UP_MS
    if (!fresh) return null
    const r = await q.query<{ credential_id: string; transports: string[] }>('select credential_id, transports from webauthn_credentials where user_id = $1', [userId])
    return r.rows
  })
  if (!existing) return c.json({ error: 'Confirm your password to add a passkey.', code: 'reauth_required' }, 403)
  const options = await generateRegistrationOptions({
    rpName: tenant.name,
    rpID: tenant.domain,
    userName: email,
    userDisplayName: displayName,
    userID: new TextEncoder().encode(userId),
    attestationType: 'none',
    excludeCredentials: existing.map((e) => ({ id: e.credential_id, transports: e.transports })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  })
  remember(`reg:${sessionId}`, { challenge: options.challenge, tenantId: tenant.id, userId })
  return c.json({ options })
})

passkeyRoutes.post('/register/verify', async (c) => {
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const { userId, sessionId, email } = c.get('auth')
  const b = await body(c)
  const response = b.response as RegistrationResponseJSON
  if (!response || typeof response !== 'object') return fail(422, 'response is required')
  assertNoPrfOutput(response)
  const label = str(b.label, 'label', 80, { optional: true }) || 'Passkey'
  if (detectCustodialSecrets(label).length) return fail(422, detectCustodialSecrets(label)[0]!.message)
  const encPrfVek: EnvelopeDTO | null = b.encPrfVek ? envelope(b.encPrfVek, 'encPrfVek', 200) : null
  const p = take(`reg:${sessionId}`, tenant.id)
  let verified
  try {
    verified = await verifyRegistrationResponse({
      response,
      expectedChallenge: p.challenge,
      expectedOrigin: originFor(ctx, tenant.domain),
      expectedRPID: tenant.domain,
      requireUserVerification: true,
    })
  } catch (e) {
    console.warn('passkey registration rejected:', (e as Error).message)
    return fail(422, 'Passkey registration could not be verified. Try again.')
  }
  if (!verified.verified) return fail(422, 'Passkey registration could not be verified')
  const cred = verified.registrationInfo.credential
  const dup = await ctx.db.withTenant(tenant.id, async (q) => (await q.query('select 1 from webauthn_credentials where credential_id = $1', [cred.id])).rows.length > 0)
  if (dup) return fail(409, 'This passkey is already registered.')
  const id = await ctx.db.withTenant(tenant.id, async (q) => {
    const vault = await q.query<{ vault_id: string }>('select vault_id from vault_metadata where owner_user_id = $1', [userId])
    const r = await q.query<{ id: string }>(
      `insert into webauthn_credentials (tenant_id, user_id, credential_id, public_key, counter, transports, label, enc_prf_vek, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [
        tenant.id,
        userId,
        cred.id,
        Buffer.from(cred.publicKey).toString('base64url'),
        cred.counter,
        JSON.stringify(cred.transports ?? []),
        label,
        encPrfVek ? JSON.stringify(encPrfVek) : null,
        ctx.clock.now(),
      ],
    )
    await sendMail(
      q,
      tenant.id,
      email,
      'A passkey was added to your vault account',
      `A passkey named "${label}" was added to your account. It can sign in${encPrfVek ? ' and unlock your vault' : ''} without your password.\n\nIf this wasn't you, sign in, remove it under Devices & recovery, and reset your password with your recovery key (that also removes every passkey).\n${linkFor(ctx, tenant.domain, '/vault/security')}`,
    )
    if (c.get('features').auditLog) {
      await appendAudit(q, tenant.id, ctx.clock.now(), { actor: actorOf(c), action: 'passkey_added', vaultId: vault.rows[0]?.vault_id ?? null, details: { label, canUnlockVault: !!encPrfVek } })
    }
    return r.rows[0]!.id
  })
  return c.json({ id, canUnlockVault: !!encPrfVek }, 201)
})

passkeyRoutes.delete('/:id', async (c) => {
  const id = uuid(c.req.param('id'), 'passkey id')
  const ctx = c.get('ctx')
  const ok = await ctx.db.withTenant(c.get('tenant').id, async (q) => {
    const r = await q.query<{ label: string }>('delete from webauthn_credentials where id = $1 and user_id = $2 returning label', [id, c.get('auth').userId])
    if (r.rows[0] && c.get('features').auditLog) {
      const user = await loadSessionUser(q, c.get('auth').userId)
      await appendAudit(q, c.get('tenant').id, ctx.clock.now(), { actor: actorOf(c), action: 'passkey_removed', vaultId: user.vaultId, details: { label: r.rows[0].label } })
    }
    return !!r.rows[0]
  })
  if (!ok) return fail(404, 'Passkey not found')
  return c.json({ ok: true })
})

// ---------------------------------------------------------------------------
// Signing in with a passkey (no session yet)
// ---------------------------------------------------------------------------

export const passkeyAuthRoutes = new Hono<Env>()

passkeyAuthRoutes.post('/options', rateLimit('passkey-options', 30), async (c) => {
  const tenant = c.get('tenant')
  // Discoverable credentials: the authenticator offers this site's passkeys, so no email is needed.
  const options = await generateAuthenticationOptions({ rpID: tenant.domain, userVerification: 'required', allowCredentials: [] })
  const requestId = newToken(16)
  remember(`auth:${requestId}`, { challenge: options.challenge, tenantId: tenant.id, userId: null })
  return c.json({ requestId, options })
})

passkeyAuthRoutes.post('/verify', rateLimit('passkey-verify', 30), async (c: C) => {
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const b = await body(c)
  const requestId = str(b.requestId, 'requestId', 64)
  const deviceLabel = str(b.deviceLabel, 'deviceLabel', 120, { optional: true })
  const response = b.response as AuthenticationResponseJSON
  if (!response || typeof response !== 'object' || typeof response.id !== 'string') return fail(422, 'response is required')
  assertNoPrfOutput(response)
  const p = take(`auth:${requestId}`, tenant.id)
  const cred = await ctx.db.withTenant(tenant.id, async (q) => {
    const r = await q.query<{ id: string; user_id: string; public_key: string; counter: string; transports: string[]; enc_prf_vek: EnvelopeDTO | null }>(
      'select id, user_id, public_key, counter, transports, enc_prf_vek from webauthn_credentials where credential_id = $1',
      [response.id],
    )
    return r.rows[0] ?? null
  })
  if (!cred) return fail(401, SIGN_IN_FAILED)
  // Defence in depth: the authenticator's user handle must name the account this credential belongs to.
  const handle = (response.response as { userHandle?: string }).userHandle
  if (handle && Buffer.from(handle, 'base64url').toString('utf8') !== cred.user_id) return fail(401, SIGN_IN_FAILED)
  let verified
  try {
    verified = await verifyAuthenticationResponse({
      response,
      expectedChallenge: p.challenge,
      expectedOrigin: originFor(ctx, tenant.domain),
      expectedRPID: tenant.domain,
      requireUserVerification: true,
      credential: { id: response.id, publicKey: new Uint8Array(Buffer.from(cred.public_key, 'base64url')), counter: Number(cred.counter), transports: cred.transports as never },
    })
  } catch {
    return fail(401, SIGN_IN_FAILED)
  }
  if (!verified.verified) return fail(401, SIGN_IN_FAILED)
  const result = await ctx.db.withTenant(tenant.id, async (q) => {
    const d = await q.query<{ deactivated_at: Date | null }>('select deactivated_at from users where id = $1', [cred.user_id])
    if (!d.rows[0] || d.rows[0].deactivated_at) return null
    const n = verified.authenticationInfo.newCounter
    const upd = await q.query('update webauthn_credentials set counter = $1, last_used_at = $2 where id = $3 and (counter < $1 or $1 = 0)', [n, ctx.clock.now(), cred.id])
    if (!upd.affectedRows) return 'replayed' as const
    const s = await createSession(c, q, cred.user_id, deviceLabel, 'passkey')
    const user = await loadSessionUser(q, cred.user_id)
    if (c.get('features').auditLog) {
      await appendAudit(q, tenant.id, ctx.clock.now(), { actor: `${user.role}:${user.email}`, action: 'passkey_sign_in', vaultId: user.vaultId, details: { device: deviceLabel || 'Unknown device' } })
    }
    if (c.get('features').thresholdRelease && user.role === 'owner' && user.vaultId) await pauseCoolingOffOnOwnerSignIn(ctx, q, tenant, user.vaultId, user.email)
    return { ...s, user, credentialId: response.id, encPrfVek: cred.enc_prf_vek }
  })
  if (!result) return fail(403, 'This account has been deactivated.')
  if (result === 'replayed') return fail(401, SIGN_IN_FAILED)
  return c.json(result)
})
