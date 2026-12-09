/**
 * Zero-knowledge authentication with OPAQUE: the password never reaches the
 * server, not even as a hash. The server stores an OPAQUE registration record
 * and issues an opaque random session token per device.
 */
import { Hono } from 'hono'
import { createHash } from 'node:crypto'
import * as opaque from '@serenity-kit/opaque'
import { addMonths, DEFAULT_REVIEW_INTERVAL, type AuthResult, type DeviceSessionDTO, type NewVaultDTO, type Role, type SessionUser, type StaffKeyDTO } from '@vault/shared'
import { appendAudit } from '../audit.ts'
import { linkFor, newToken, normaliseCode, safeEqual, sendMail, sha256b64 } from '../context.ts'
import type { Q } from '../db.ts'
import { actorOf, b64, body, checkLimit, email, envelope, fail, iso, kdfParams, rateLimit, requireAuth, str, uuid, type C, type Env } from '../http.ts'
import { pauseCoolingOffOnOwnerSignIn } from '../release.ts'

interface PendingLogin {
  serverLoginState: string
  userId: string | null
  tenantId: string
  expires: number
}
interface PendingRecovery {
  userId: string
  vaultId: string
  tenantId: string
  email: string
  expires: number
}
const pendingLogins = new Map<string, PendingLogin>()
const pendingRecoveries = new Map<string, PendingRecovery>()

function sweepPending() {
  const now = Date.now()
  for (const [k, v] of pendingLogins) if (v.expires < now) pendingLogins.delete(k)
  for (const [k, v] of pendingRecoveries) if (v.expires < now) pendingRecoveries.delete(k)
}

const opaqueId = (tenantId: string, mail: string) => `${tenantId}:${mail}`

interface InviteRow {
  id: string
  email: string
  display_name: string
  role: Role
  accepted_at: Date | null
}

async function findInvite(q: Q, code: string | undefined, mail: string): Promise<InviteRow | null> {
  if (!code) return null
  const r = await q.query<InviteRow>('select * from invites where code_hash = $1', [sha256b64(normaliseCode(code))])
  const inv = r.rows[0]
  if (!inv || inv.accepted_at || inv.email !== mail) return null
  return inv
}

export type AuthMethod = 'password' | 'recovery' | 'passkey'

export async function createSession(c: C, q: Q, userId: string, deviceLabel: string, method: AuthMethod = 'password') {
  const token = newToken()
  const r = await q.query<{ id: string }>(
    'insert into sessions (tenant_id, user_id, token_hash, device_label, auth_method, created_at, last_seen_at) values ($1,$2,$3,$4,$5,$6,$6) returning id',
    [c.get('tenant').id, userId, sha256b64(token), deviceLabel.slice(0, 120) || 'Unknown device', method, c.get('ctx').sessionClock.now()],
  )
  return { token, sessionId: r.rows[0]!.id }
}

export async function loadSessionUser(q: Q, userId: string): Promise<SessionUser> {
  const r = await q.query<{ id: string; email: string; role: Role; display_name: string; tenant_id: string; vault_id: string | null }>(
    `select u.id, u.email, u.role, u.display_name, u.tenant_id, v.vault_id
       from users u left join vault_metadata v on v.owner_user_id = u.id where u.id = $1`,
    [userId],
  )
  const u = r.rows[0]
  if (!u) return fail(401, 'User not found')
  return { id: u.id, email: u.email, role: u.role, displayName: u.display_name, tenantId: u.tenant_id, vaultId: u.vault_id }
}

function parseNewVault(v: unknown, allowWeak: boolean): NewVaultDTO {
  const x = (v ?? {}) as Record<string, unknown>
  return {
    vaultId: uuid(x.vaultId, 'vault.vaultId'),
    kdfSalt: b64(x.kdfSalt, 'vault.kdfSalt', 64),
    kdfParams: kdfParams(x.kdfParams, allowWeak),
    encMkVek: envelope(x.encMkVek, 'vault.encMkVek', 200),
    encRkVek: envelope(x.encRkVek, 'vault.encRkVek', 200),
    recoveryVerifier: b64(x.recoveryVerifier, 'vault.recoveryVerifier', 64),
    blob: envelope(x.blob, 'vault.blob'),
  }
}

export function parseStaffKey(v: unknown, allowWeak: boolean): StaffKeyDTO {
  const x = (v ?? {}) as Record<string, unknown>
  const kdf = (x.kdf ?? {}) as Record<string, unknown>
  return {
    publicKey: b64(x.publicKey, 'staffKey.publicKey', 64),
    wrappedPrivateKey: envelope(x.wrappedPrivateKey, 'staffKey.wrappedPrivateKey', 200),
    kdf: { salt: b64(kdf.salt, 'staffKey.kdf.salt', 64), params: kdfParams(kdf.params, allowWeak) },
  }
}

export const authRoutes = new Hono<Env>()

authRoutes.post('/register/start', rateLimit('register', 30), async (c) => {
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const b = await body(c)
  const mail = email(b.email)
  const registrationRequest = b64(b.registrationRequest, 'registrationRequest', 200)
  const inviteCode = str(b.inviteCode, 'inviteCode', 64, { optional: true })
  const role = await ctx.db.withTenant(tenant.id, async (q): Promise<Role> => {
    // Invite first, so an invite-only tenant doesn't reveal which emails already have accounts.
    const invite = await findInvite(q, inviteCode, mail)
    if (!c.get('features').openRegistration && !invite) {
      fail(403, `${tenant.name} vaults are invite-only. Use the invite link sent by the firm (the email must match the invite).`)
    }
    const exists = await q.query('select 1 from users where email = $1', [mail])
    if (exists.rows.length) fail(409, 'An account with that email already exists. Sign in instead.')
    return invite?.role ?? 'owner'
  })
  const { registrationResponse } = opaque.server.createRegistrationResponse({
    serverSetup: ctx.secrets.opaqueServerSetup,
    userIdentifier: opaqueId(tenant.id, mail),
    registrationRequest,
  })
  // The role tells the browser what to prepare: a vault (clients) or a personal key pair (firm users).
  return c.json({ registrationResponse, role })
})

authRoutes.post('/register/finish', rateLimit('register', 30), async (c) => {
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const features = c.get('features')
  const b = await body(c)
  const mail = email(b.email)
  const displayName = str(b.displayName, 'displayName', 120)
  const registrationRecord = b64(b.registrationRecord, 'registrationRecord', 500)
  const deviceLabel = str(b.deviceLabel, 'deviceLabel', 120, { optional: true })
  const inviteCode = str(b.inviteCode, 'inviteCode', 64, { optional: true })

  const result = await ctx.db.withTenant(tenant.id, async (q): Promise<AuthResult> => {
    const exists = await q.query('select 1 from users where email = $1', [mail])
    if (exists.rows.length) fail(409, 'An account with that email already exists.')
    const invite = await findInvite(q, inviteCode, mail)
    if (!features.openRegistration && !invite) fail(403, 'A valid invite is required.')
    const role: Role = invite?.role ?? 'owner'
    const vault = role === 'owner' ? parseNewVault(b.vault, ctx.allowWeakKdf) : null
    const staffKey = role === 'owner' ? null : parseStaffKey(b.staffKey, ctx.allowWeakKdf)

    const u = await q.query<{ id: string }>(
      'insert into users (tenant_id, email, display_name, role, opaque_record, key_public, key_wrapped, key_kdf) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id',
      [
        tenant.id,
        mail,
        displayName,
        role,
        registrationRecord,
        staffKey?.publicKey ?? null,
        staffKey ? JSON.stringify(staffKey.wrappedPrivateKey) : null,
        staffKey ? JSON.stringify(staffKey.kdf) : null,
      ],
    )
    const userId = u.rows[0]!.id
    const now = ctx.clock.now()
    if (vault) {
      await q.query(
        `insert into vault_metadata (vault_id, tenant_id, owner_user_id, mode, review_interval_months, last_reviewed_at, next_review_at, created_at, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$6,$6)`,
        [vault.vaultId, tenant.id, userId, tenant.mode, DEFAULT_REVIEW_INTERVAL, now, addMonths(now, DEFAULT_REVIEW_INTERVAL)],
      )
      await q.query(
        `insert into vault_keys (vault_id, tenant_id, kdf_salt, kdf_params, enc_mk_vek, enc_rk_vek, recovery_verifier, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [vault.vaultId, tenant.id, vault.kdfSalt, JSON.stringify(vault.kdfParams), JSON.stringify(vault.encMkVek), JSON.stringify(vault.encRkVek), vault.recoveryVerifier, now],
      )
      await q.query('insert into vault_blobs (vault_id, tenant_id, version, envelope, updated_at) values ($1,$2,1,$3,$4)', [
        vault.vaultId,
        tenant.id,
        JSON.stringify(vault.blob),
        now,
      ])
    }
    if (invite) await q.query('update invites set accepted_at = $1, accepted_user_id = $2 where id = $3', [now, userId, invite.id])
    if (features.auditLog) {
      await appendAudit(q, tenant.id, now, {
        actor: `${role}:${mail}`,
        action: role === 'owner' ? 'client_vault_created' : 'staff_account_created',
        vaultId: vault?.vaultId ?? null,
        details: { role, inviteId: invite?.id ?? null },
      })
    }
    const s = await createSession(c, q, userId, deviceLabel)
    return { ...s, user: await loadSessionUser(q, userId) }
  })
  return c.json(result, 201)
})

authRoutes.post('/login/start', rateLimit('login', 30), async (c) => {
  sweepPending()
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const b = await body(c)
  const mail = email(b.email)
  const startLoginRequest = b64(b.startLoginRequest, 'startLoginRequest', 200)
  if (ctx.rateLimit && !checkLimit(`login-acct:${tenant.id}:${mail}`, 10)) fail(429, 'Too many sign-in attempts for this account. Wait a minute.')
  if (pendingLogins.size > 10_000) pendingLogins.clear()
  const user = await ctx.db.withTenant(tenant.id, async (q) => {
    const r = await q.query<{ id: string; opaque_record: string }>('select id, opaque_record from users where email = $1', [mail])
    return r.rows[0] ?? null
  })
  // Unknown users get a fake OPAQUE response, so the endpoint doesn't reveal who has an account.
  const { serverLoginState, loginResponse } = opaque.server.startLogin({
    serverSetup: ctx.secrets.opaqueServerSetup,
    userIdentifier: opaqueId(tenant.id, mail),
    registrationRecord: user?.opaque_record ?? null,
    startLoginRequest,
  })
  const loginId = newToken(16)
  pendingLogins.set(loginId, { serverLoginState, userId: user?.id ?? null, tenantId: tenant.id, expires: Date.now() + 120_000 })
  return c.json({ loginId, loginResponse })
})

authRoutes.post('/login/finish', rateLimit('login', 30), async (c) => {
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const b = await body(c)
  const loginId = str(b.loginId, 'loginId', 64)
  const finishLoginRequest = b64(b.finishLoginRequest, 'finishLoginRequest', 500)
  const deviceLabel = str(b.deviceLabel, 'deviceLabel', 120, { optional: true })
  const pending = pendingLogins.get(loginId)
  pendingLogins.delete(loginId)
  if (!pending || pending.tenantId !== tenant.id || pending.expires < Date.now() || !pending.userId) {
    return fail(401, 'Email or password is incorrect.')
  }
  try {
    opaque.server.finishLogin({ serverLoginState: pending.serverLoginState, finishLoginRequest })
  } catch {
    return fail(401, 'Email or password is incorrect.')
  }
  const userId = pending.userId
  const result = await ctx.db.withTenant(tenant.id, async (q): Promise<AuthResult | null> => {
    const d = await q.query<{ deactivated_at: Date | null }>('select deactivated_at from users where id = $1', [userId])
    if (d.rows[0]?.deactivated_at) return null
    const s = await createSession(c, q, userId, deviceLabel)
    const user = await loadSessionUser(q, userId)
    const now = ctx.clock.now()
    if (c.get('features').auditLog) {
      const owner = user.role === 'owner'
      await appendAudit(q, tenant.id, now, {
        actor: `${user.role}:${user.email}`,
        action: owner ? 'owner_heartbeat_sign_in' : 'staff_signed_in',
        vaultId: user.vaultId,
        details: { device: deviceLabel.slice(0, 120) || 'Unknown device' },
      })
    }
    // Proof of life: an owner signing in puts any running Share C cooling-off on hold.
    if (c.get('features').thresholdRelease && user.role === 'owner' && user.vaultId) {
      await pauseCoolingOffOnOwnerSignIn(ctx, q, tenant, user.vaultId, user.email)
    }
    return { ...s, user }
  })
  if (!result) return fail(403, `Your access to ${tenant.name} has been deactivated. Contact a firm administrator.`)
  return c.json(result)
})

authRoutes.post('/logout', requireAuth(), async (c) => {
  const { sessionId } = c.get('auth')
  const ctx = c.get('ctx')
  await ctx.db.withTenant(c.get('tenant').id, async (q) => {
    await q.query('update sessions set revoked_at = $1 where id = $2', [ctx.sessionClock.now(), sessionId])
    if (c.get('features').auditLog) {
      const user = await loadSessionUser(q, c.get('auth').userId)
      await appendAudit(q, c.get('tenant').id, ctx.clock.now(), { actor: actorOf(c), action: 'signed_out', vaultId: user.vaultId, details: { sessionId } })
    }
  })
  return c.json({ ok: true })
})

authRoutes.get('/me', requireAuth(), async (c) => {
  const user = await c.get('ctx').db.withTenant(c.get('tenant').id, (q) => loadSessionUser(q, c.get('auth').userId))
  return c.json({ user, sessionId: c.get('auth').sessionId })
})

// ---------------------------------------------------------------------------
// Offline recovery key → reset password (both modes)
// ---------------------------------------------------------------------------

authRoutes.post('/recover/start', rateLimit('recover', 10), async (c) => {
  sweepPending()
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const b = await body(c)
  const mail = email(b.email)
  const recoveryAuthKey = b64(b.recoveryAuthKey, 'recoveryAuthKey', 64)
  if (ctx.rateLimit && !checkLimit(`recover-acct:${tenant.id}:${mail}`, 5)) fail(429, 'Too many recovery attempts for this account. Wait a minute.')
  if (pendingRecoveries.size > 10_000) pendingRecoveries.clear()
  const registrationRequest = b64(b.registrationRequest, 'registrationRequest', 200)
  const found = await ctx.db.withTenant(tenant.id, async (q) => {
    const r = await q.query<{ id: string; vault_id: string; recovery_verifier: string; enc_rk_vek: unknown }>(
      `select u.id, k.vault_id, k.recovery_verifier, k.enc_rk_vek
         from users u join vault_metadata v on v.owner_user_id = u.id join vault_keys k on k.vault_id = v.vault_id
        where u.email = $1 and u.role = 'owner'`,
      [mail],
    )
    return r.rows[0] ?? null
  })
  const presented = createHash('sha256').update(Buffer.from(recoveryAuthKey, 'base64url')).digest('base64url')
  if (!found || !safeEqual(presented, found.recovery_verifier)) {
    // Logged (for existing accounts) in its own transaction, so the failure response doesn't roll it back.
    if (found && c.get('features').auditLog) {
      await ctx.db.withTenant(tenant.id, (q) =>
        appendAudit(q, tenant.id, ctx.clock.now(), { actor: `unknown:${mail}`, action: 'recovery_key_attempt_failed', vaultId: found.vault_id }),
      )
    }
    return fail(401, 'That recovery key does not match this account.')
  }
  const { registrationResponse } = opaque.server.createRegistrationResponse({
    serverSetup: ctx.secrets.opaqueServerSetup,
    userIdentifier: opaqueId(tenant.id, mail),
    registrationRequest,
  })
  const ticket = newToken(24)
  pendingRecoveries.set(ticket, { userId: found.id, vaultId: found.vault_id, tenantId: tenant.id, email: mail, expires: Date.now() + 10 * 60_000 })
  return c.json({ ticket, registrationResponse, vaultId: found.vault_id, encRkVek: found.enc_rk_vek })
})

authRoutes.post('/recover/finish', rateLimit('recover', 10), async (c) => {
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const b = await body(c)
  const ticket = str(b.ticket, 'ticket', 64)
  const pending = pendingRecoveries.get(ticket)
  pendingRecoveries.delete(ticket)
  if (!pending || pending.tenantId !== tenant.id || pending.expires < Date.now()) return fail(401, 'Recovery session expired. Start again.')
  const registrationRecord = b64(b.registrationRecord, 'registrationRecord', 500)
  const kdfSalt = b64(b.kdfSalt, 'kdfSalt', 64)
  const params = kdfParams(b.kdfParams, c.get('ctx').allowWeakKdf)
  const encMkVek = envelope(b.encMkVek, 'encMkVek', 200)
  const deviceLabel = str(b.deviceLabel, 'deviceLabel', 120, { optional: true })
  const result = await ctx.db.withTenant(tenant.id, async (q): Promise<AuthResult> => {
    const now = ctx.clock.now()
    await q.query('update users set opaque_record = $1 where id = $2', [registrationRecord, pending.userId])
    await q.query('update vault_keys set kdf_salt = $1, kdf_params = $2, enc_mk_vek = $3, updated_at = $4 where vault_id = $5', [
      kdfSalt,
      JSON.stringify(params),
      JSON.stringify(encMkVek),
      now,
      pending.vaultId,
    ])
    await q.query('update sessions set revoked_at = $1 where user_id = $2 and revoked_at is null', [ctx.sessionClock.now(), pending.userId])
    // Passkeys go too: one added from a stolen session must not survive the owner taking the account back.
    const removed = await q.query('delete from webauthn_credentials where user_id = $1', [pending.userId])
    await sendMail(
      q,
      tenant.id,
      pending.email,
      'Your vault password was reset with your recovery key',
      `Your vault password was reset using your offline recovery key. All other devices were signed out${removed.affectedRows ? ' and your passkeys were removed (add them again in Devices & recovery)' : ''}.\n\nIf this wasn't you, contact ${tenant.name} immediately.\n${linkFor(ctx, tenant.domain, '/login')}`,
    )
    if (c.get('features').auditLog) {
      await appendAudit(q, tenant.id, now, { actor: `owner:${pending.email}`, action: 'owner_recovered_with_recovery_key', vaultId: pending.vaultId })
    }
    const s = await createSession(c, q, pending.userId, deviceLabel, 'recovery')
    return { ...s, user: await loadSessionUser(q, pending.userId) }
  })
  return c.json(result)
})

// ---------------------------------------------------------------------------
// Device sessions (multi-device sync + revocation)
// ---------------------------------------------------------------------------

export const sessionRoutes = new Hono<Env>()
sessionRoutes.use('*', requireAuth())

sessionRoutes.get('/', async (c) => {
  const { userId, sessionId } = c.get('auth')
  const rows = await c.get('ctx').db.withTenant(c.get('tenant').id, async (q) => {
    const r = await q.query<{ id: string; device_label: string; created_at: Date; last_seen_at: Date }>(
      'select id, device_label, created_at, last_seen_at from sessions where user_id = $1 and revoked_at is null order by last_seen_at desc',
      [userId],
    )
    return r.rows
  })
  const sessions: DeviceSessionDTO[] = rows.map((r) => ({
    id: r.id,
    deviceLabel: r.device_label,
    createdAt: iso(r.created_at)!,
    lastSeenAt: iso(r.last_seen_at)!,
    current: r.id === sessionId,
  }))
  return c.json({ sessions })
})

sessionRoutes.delete('/:id', async (c) => {
  const id = uuid(c.req.param('id'), 'session id')
  const { userId } = c.get('auth')
  const ctx = c.get('ctx')
  const ok = await ctx.db.withTenant(c.get('tenant').id, async (q) => {
    const r = await q.query<{ device_label: string }>(
      'update sessions set revoked_at = $1 where id = $2 and user_id = $3 and revoked_at is null returning device_label',
      [ctx.sessionClock.now(), id, userId],
    )
    const row = r.rows[0]
    if (row && c.get('features').auditLog) {
      const user = await loadSessionUser(q, userId)
      await appendAudit(q, c.get('tenant').id, ctx.clock.now(), {
        actor: actorOf(c),
        action: 'session_revoked',
        vaultId: user.vaultId,
        details: { sessionId: id, device: row.device_label },
      })
    }
    return !!row
  })
  if (!ok) return fail(404, 'Session not found')
  return c.json({ ok: true })
})
