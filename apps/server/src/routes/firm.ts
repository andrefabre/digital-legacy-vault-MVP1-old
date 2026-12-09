/**
 * Law firm staff portal (LAW_FIRM_WHITE_LABEL). Staff only ever see
 * operational metadata. They cannot decrypt any vault: Share B alone is
 * mathematically useless, and the firm never holds Share A or Share C.
 */
import { Hono } from 'hono'
import { keyFingerprint, normaliseFingerprint } from '@vault/crypto-sdk'
import {
  COOLING_OFF_DAYS,
  type EnvelopeDTO,
  type FirmClientDTO,
  type FirmKeyHistoryDTO,
  type InviteDTO,
  type MyFirmKeyDTO,
  type Role,
  type RotationMaterialDTO,
  type StaffDTO,
  type StaffKeyDTO,
} from '@vault/shared'
import { appendAudit, listAudit, verifyChain } from '../audit.ts'
import { linkFor, newHumanCode, normaliseCode, sendMail, sha256b64, type AppContext } from '../context.ts'
import type { Q } from '../db.ts'
import { actorOf, b64, body, email, fail, iso, requireAuth, requireFeature, str, uuid, type Env, type TenantRow } from '../http.ts'
import { CASE_SELECT, deriveStatus, sweepCoolingOff, toCaseDTO, type CaseRow } from '../release.ts'

export const firmRoutes = new Hono<Env>()
firmRoutes.use('*', requireFeature('firmPortal'), requireAuth('firm_admin', 'firm_staff'))

const actor = actorOf

// ---------------------------------------------------------------------------
// Firm X25519 key pair. Generated in a firm admin's browser; the private key
// only ever exists on the server sealed to individual firm users' personal keys.
// ---------------------------------------------------------------------------

/** The firm key as of now, read inside the transaction and locked, so a concurrent rotation can't slip past. */
export async function lockedFirmKey(q: Q, tenantId: string): Promise<string | null> {
  const r = await q.query<{ firm_public_key: string | null }>('select firm_public_key from tenants where id = $1 for update', [tenantId])
  return r.rows[0]?.firm_public_key ?? null
}

async function notifyFirmUsers(q: Q, tenantId: string, exceptUserId: string, subject: string, body: string) {
  const r = await q.query<{ email: string }>(`select email from users where role in ('firm_admin','firm_staff') and deactivated_at is null and id <> $1`, [exceptUserId])
  for (const u of r.rows) await sendMail(q, tenantId, u.email, subject, body)
}

async function currentGrantee(q: Q, userId: string) {
  const r = await q.query<{ key_public: string | null; deactivated_at: Date | null; role: Role }>(
    'select key_public, deactivated_at, role from users where id = $1',
    [userId],
  )
  return r.rows[0] ?? null
}

firmRoutes.get('/keys', async (c) => {
  const t = c.get('tenant')
  const history = await c.get('ctx').db.withTenant(t.id, async (q) => {
    const r = await q.query<{ public_key: string; created_at: Date; retired_at: Date | null }>(
      'select public_key, created_at, retired_at from firm_keys order by created_at desc',
    )
    return r.rows.map((k): FirmKeyHistoryDTO => ({ fingerprint: keyFingerprint(k.public_key), createdAt: iso(k.created_at)!, retiredAt: iso(k.retired_at) }))
  })
  return c.json({ publicKey: t.firm_public_key, fingerprint: t.firm_public_key ? keyFingerprint(t.firm_public_key) : null, history })
})

/** The caller's own wrapped personal key, and their grant for the current firm key (if any). */
firmRoutes.get('/me/key', async (c) => {
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const res = await ctx.db.withTenant(tenant.id, async (q): Promise<MyFirmKeyDTO> => {
    const u = await q.query<{ key_public: string | null; key_wrapped: EnvelopeDTO | null; key_kdf: StaffKeyDTO['kdf'] | null }>(
      'select key_public, key_wrapped, key_kdf from users where id = $1',
      [c.get('auth').userId],
    )
    const me = u.rows[0]
    if (!me?.key_public || !me.key_wrapped || !me.key_kdf) return fail(409, 'Your account has no personal key. Ask an admin to re-invite you.')
    const g = tenant.firm_public_key
      ? await q.query<{ sealed_private_key: string }>('select sealed_private_key from firm_key_grants where user_id = $1 and firm_public_key = $2', [
          c.get('auth').userId,
          tenant.firm_public_key,
        ])
      : null
    const grant = g?.rows[0] ? { firmPublicKey: tenant.firm_public_key!, sealedFirmPrivateKey: g.rows[0].sealed_private_key } : null
    if (grant) await appendAudit(q, tenant.id, ctx.clock.now(), { actor: actorOf(c), action: 'firm_key_grant_fetched' })
    return { publicKey: me.key_public, wrappedPrivateKey: me.key_wrapped, kdf: me.key_kdf, grant }
  })
  return c.json(res)
})

firmRoutes.post('/keys', requireAuth('firm_admin'), async (c) => {
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  if (tenant.firm_public_key) fail(409, 'Firm keys are already configured')
  const b = await body(c)
  const publicKey = b64(b.publicKey, 'publicKey', 64)
  const sealedForMe = b64(b.sealedFirmPrivateKey, 'sealedFirmPrivateKey', 300)
  await ctx.db.withTenant(tenant.id, async (q) => {
    if (await lockedFirmKey(q, tenant.id)) fail(409, 'Firm keys are already configured')
    const me = await currentGrantee(q, c.get('auth').userId)
    if (!me?.key_public) fail(409, 'Your account has no personal key')
    const now = ctx.clock.now()
    await q.query('insert into firm_keys (tenant_id, public_key, created_by, created_at) values ($1,$2,$3,$4)', [tenant.id, publicKey, c.get('auth').userId, now])
    await q.query('insert into firm_key_grants (tenant_id, user_id, firm_public_key, sealed_private_key, granted_by, created_at) values ($1,$2,$3,$4,$2,$5)', [
      tenant.id,
      c.get('auth').userId,
      publicKey,
      sealedForMe,
      now,
    ])
    await appendAudit(q, tenant.id, now, { actor: actorOf(c), action: 'firm_keys_generated', details: { fingerprint: keyFingerprint(publicKey) } })
    await q.query('update tenants set firm_public_key = $1 where id = $2', [publicKey, tenant.id])
  })
  return c.json({ ok: true, publicKey }, 201)
})

/** Everything an admin's browser needs to rotate: current Share Bs to reseal, and active staff to re-grant. */
firmRoutes.get('/keys/rotation', requireAuth('firm_admin'), async (c) => {
  const tenant = c.get('tenant')
  if (!tenant.firm_public_key) fail(409, 'Firm keys are not set up yet')
  const res = await c.get('ctx').db.withTenant(tenant.id, async (q): Promise<RotationMaterialDTO> => {
    const shares = await q.query<{ id: string; sealed_share_b: string }>('select id, sealed_share_b from vault_shares where superseded_at is null order by created_at')
    const staff = await q.query<{ id: string; key_public: string }>(
      `select id, key_public from users where role in ('firm_admin','firm_staff') and deactivated_at is null and key_public is not null`,
    )
    return {
      currentPublicKey: tenant.firm_public_key!,
      shares: shares.rows.map((r) => ({ id: r.id, sealedShareB: r.sealed_share_b })),
      staff: staff.rows.map((r) => ({ userId: r.id, publicKey: r.key_public })),
    }
  })
  return c.json(res)
})

/**
 * Rotate the firm key. The admin's browser opened every current Share B with the old key, resealed it
 * to the new key, and sealed the new private key to each active firm user. Deactivated users get
 * nothing, so a departed employee's copy of the old key stops being useful.
 */
firmRoutes.post('/keys/rotate', requireAuth('firm_admin'), async (c) => {
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const b = await body(c)
  const oldPublicKey = b64(b.oldPublicKey, 'oldPublicKey', 64)
  const newPublicKey = b64(b.newPublicKey, 'newPublicKey', 64)
  if (!Array.isArray(b.reseals) || !Array.isArray(b.grants)) return fail(422, 'reseals and grants are required')
  const reseals = (b.reseals as Record<string, unknown>[]).map((r) => ({ id: uuid(r.id, 'reseal.id'), sealedShareB: b64(r.sealedShareB, 'reseal.sealedShareB', 1000) }))
  const grants = (b.grants as Record<string, unknown>[]).map((g) => ({ userId: uuid(g.userId, 'grant.userId'), sealed: b64(g.sealedFirmPrivateKey, 'grant.sealedFirmPrivateKey', 300) }))
  if (oldPublicKey !== tenant.firm_public_key) fail(409, 'The firm key changed while you were rotating. Reload and try again.')
  if (newPublicKey === oldPublicKey) fail(422, 'The new key must differ from the old one')
  if (!grants.some((g) => g.userId === c.get('auth').userId)) fail(422, 'Include a grant for yourself, or nobody could use the new key')
  await ctx.db.withTenant(tenant.id, async (q) => {
    if ((await lockedFirmKey(q, tenant.id)) !== oldPublicKey) fail(409, 'The firm key changed while you were rotating. Reload and try again.')
    const current = await q.query<{ id: string }>('select id from vault_shares where superseded_at is null')
    const want = new Set(current.rows.map((r) => r.id))
    if (want.size !== reseals.length || !reseals.every((r) => want.has(r.id))) {
      fail(409, 'Every current Share B must be resealed. A client issued a packet during rotation; reload and try again.')
    }
    for (const g of grants) {
      const u = await currentGrantee(q, g.userId)
      if (!u || u.deactivated_at || !u.key_public || u.role === 'owner') fail(422, 'Grants can only go to active firm users')
    }
    const now = ctx.clock.now()
    for (const r of reseals) {
      await q.query('update vault_shares set sealed_share_b = $1, firm_public_key = $2 where id = $3', [r.sealedShareB, newPublicKey, r.id])
    }
    await q.query('delete from firm_key_grants where firm_public_key = $1', [oldPublicKey])
    for (const g of grants) {
      await q.query('insert into firm_key_grants (tenant_id, user_id, firm_public_key, sealed_private_key, granted_by, created_at) values ($1,$2,$3,$4,$5,$6)', [
        tenant.id,
        g.userId,
        newPublicKey,
        g.sealed,
        c.get('auth').userId,
        now,
      ])
    }
    await q.query('update firm_keys set retired_at = $1 where public_key = $2', [now, oldPublicKey])
    await q.query('insert into firm_keys (tenant_id, public_key, created_by, created_at) values ($1,$2,$3,$4)', [tenant.id, newPublicKey, c.get('auth').userId, now])
    await appendAudit(q, tenant.id, now, {
      actor: actorOf(c),
      action: 'firm_key_rotated',
      details: { from: keyFingerprint(oldPublicKey), to: keyFingerprint(newPublicKey), sharesResealed: reseals.length, usersGranted: grants.length },
    })
    await q.query('update tenants set firm_public_key = $1 where id = $2', [newPublicKey, tenant.id])
    await notifyFirmUsers(
      q,
      tenant.id,
      c.get('auth').userId,
      `${tenant.name}: the firm key was rotated`,
      `${c.get('auth').displayName} rotated the firm key (new fingerprint ${keyFingerprint(newPublicKey)}). Ask an admin to grant you access again. You'll be asked to read out your own key fingerprint.`,
    )
  })
  return c.json({ ok: true, publicKey: newPublicKey, fingerprint: keyFingerprint(newPublicKey) })
})

// ---------------------------------------------------------------------------
// Firm users: access grants and deactivation
// ---------------------------------------------------------------------------

firmRoutes.get('/staff', async (c) => {
  const tenant = c.get('tenant')
  const staff = await c.get('ctx').db.withTenant(tenant.id, async (q) => {
    const r = await q.query<{
      id: string
      email: string
      display_name: string
      role: Role
      key_public: string | null
      deactivated_at: Date | null
      created_at: Date
      last_seen_at: Date | null
      has_grant: boolean
    }>(
      `select u.id, u.email, u.display_name, u.role, u.key_public, u.deactivated_at, u.created_at,
              (select max(last_seen_at) from sessions s where s.user_id = u.id) as last_seen_at,
              exists (select 1 from firm_key_grants g where g.user_id = u.id and g.firm_public_key = $1) as has_grant
         from users u where u.role in ('firm_admin','firm_staff') order by u.deactivated_at nulls first, u.display_name`,
      [tenant.firm_public_key ?? ''],
    )
    return r.rows.map(
      (u): StaffDTO => ({
        userId: u.id,
        email: u.email,
        displayName: u.display_name,
        role: u.role,
        publicKey: u.key_public,
        publicKeyFingerprint: u.key_public ? keyFingerprint(u.key_public) : null,
        hasFirmKeyAccess: u.has_grant,
        deactivatedAt: iso(u.deactivated_at),
        lastSeenAt: iso(u.last_seen_at),
        createdAt: iso(u.created_at)!,
      }),
    )
  })
  return c.json({ staff })
})

firmRoutes.post('/staff/:id/grant', requireAuth('firm_admin'), async (c) => {
  const id = uuid(c.req.param('id'), 'user id')
  const b = await body(c)
  const firmPublicKey = b64(b.firmPublicKey, 'firmPublicKey', 64)
  const sealed = b64(b.sealedFirmPrivateKey, 'sealedFirmPrivateKey', 300)
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  await ctx.db.withTenant(tenant.id, async (q) => {
    if ((await lockedFirmKey(q, tenant.id)) !== firmPublicKey) fail(409, 'The firm key changed. Reload and try again.')
    const u = await currentGrantee(q, id)
    if (!u || u.role === 'owner') fail(404, 'Firm user not found')
    if (u!.deactivated_at) fail(409, 'Reactivate this user first')
    if (!u!.key_public) fail(409, 'This user has no personal key')
    const now = ctx.clock.now()
    await q.query(
      `insert into firm_key_grants (tenant_id, user_id, firm_public_key, sealed_private_key, granted_by, created_at) values ($1,$2,$3,$4,$5,$6)
       on conflict (user_id, firm_public_key) do update set sealed_private_key = excluded.sealed_private_key, granted_by = excluded.granted_by, created_at = excluded.created_at`,
      [tenant.id, id, firmPublicKey, sealed, c.get('auth').userId, now],
    )
    const who = await q.query<{ email: string }>('select email from users where id = $1', [id])
    await appendAudit(q, tenant.id, now, { actor: actorOf(c), action: 'firm_key_granted', details: { userId: id, email: who.rows[0]?.email } })
  })
  return c.json({ ok: true })
})

firmRoutes.post('/staff/:id/deactivate', requireAuth('firm_admin'), async (c) => {
  const id = uuid(c.req.param('id'), 'user id')
  if (id === c.get('auth').userId) fail(409, "You can't deactivate yourself. Ask another admin.")
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  await ctx.db.withTenant(tenant.id, async (q) => {
    const r = await q.query<{ email: string }>(
      `update users set deactivated_at = $1 where id = $2 and role in ('firm_admin','firm_staff') and deactivated_at is null returning email`,
      [ctx.clock.now(), id],
    )
    const u = r.rows[0] ?? fail(404, 'Active firm user not found')
    await q.query('update sessions set revoked_at = $1 where user_id = $2 and revoked_at is null', [ctx.sessionClock.now(), id])
    await q.query('delete from firm_key_grants where user_id = $1', [id])
    await appendAudit(q, tenant.id, ctx.clock.now(), { actor: actorOf(c), action: 'staff_deactivated', details: { userId: id, email: u.email } })
    await notifyFirmUsers(q, tenant.id, c.get('auth').userId, `${tenant.name}: ${u.email} was deactivated`, `${c.get('auth').displayName} deactivated ${u.email}. If this wasn't expected, contact your other admins.`)
  })
  return c.json({ ok: true, rotateRecommended: true })
})

firmRoutes.post('/staff/:id/reactivate', requireAuth('firm_admin'), async (c) => {
  const id = uuid(c.req.param('id'), 'user id')
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  await ctx.db.withTenant(tenant.id, async (q) => {
    const r = await q.query<{ email: string }>(
      `update users set deactivated_at = null where id = $1 and role in ('firm_admin','firm_staff') and deactivated_at is not null returning email`,
      [id],
    )
    const u = r.rows[0] ?? fail(404, 'Deactivated firm user not found')
    await appendAudit(q, tenant.id, ctx.clock.now(), { actor: actorOf(c), action: 'staff_reactivated', details: { userId: id, email: u.email } })
  })
  return c.json({ ok: true })
})

// ---------------------------------------------------------------------------
// Clients and invites
// ---------------------------------------------------------------------------

firmRoutes.get('/clients', async (c) => {
  const rows = await c.get('ctx').db.withTenant(c.get('tenant').id, async (q) => {
    const r = await q.query<{
      id: string
      email: string
      display_name: string
      created_at: Date
      vault_id: string | null
      packet_issued_at: Date | null
      last_reviewed_at: Date | null
      last_seen_at: Date | null
    }>(
      `select u.id, u.email, u.display_name, u.created_at, v.vault_id, v.packet_issued_at, v.last_reviewed_at,
              (select max(last_seen_at) from sessions s where s.user_id = u.id) as last_seen_at
         from users u left join vault_metadata v on v.owner_user_id = u.id
        where u.role = 'owner' order by u.display_name`,
    )
    const cases = await q.query<CaseRow>('select * from release_cases')
    return r.rows.map((u): FirmClientDTO => {
      const mine = cases.rows.filter((rc) => rc.vault_id === u.vault_id).map(deriveStatus)
      const status = mine.includes('completed')
        ? 'released'
        : mine.some((s) => s !== 'cancelled')
          ? 'release_in_progress'
          : u.packet_issued_at
            ? 'packet_issued'
            : 'active'
      return {
        userId: u.id,
        email: u.email,
        displayName: u.display_name,
        vaultId: u.vault_id,
        vaultStatus: u.vault_id ? status : null,
        packetIssuedAt: iso(u.packet_issued_at),
        lastReviewedAt: iso(u.last_reviewed_at),
        lastSeenAt: iso(u.last_seen_at),
        createdAt: iso(u.created_at)!,
      }
    })
  })
  return c.json({ clients: rows })
})

firmRoutes.get('/invites', async (c) => {
  const invites = await c.get('ctx').db.withTenant(c.get('tenant').id, async (q) => {
    const r = await q.query<{ id: string; email: string; display_name: string; role: Role; created_at: Date; accepted_at: Date | null }>(
      'select id, email, display_name, role, created_at, accepted_at from invites order by created_at desc',
    )
    return r.rows.map((i): InviteDTO => ({
      id: i.id,
      email: i.email,
      displayName: i.display_name,
      role: i.role,
      createdAt: iso(i.created_at)!,
      acceptedAt: iso(i.accepted_at),
    }))
  })
  return c.json({ invites })
})

export async function createInvite(
  ctx: AppContext,
  q: Q,
  tenant: Pick<TenantRow, 'id' | 'name' | 'domain'>,
  input: { email: string; displayName: string; role: Role; createdBy: string | null; actor: string },
) {
  const code = newHumanCode()
  const r = await q.query<{ id: string }>(
    'insert into invites (tenant_id, code_hash, email, display_name, role, created_by, created_at) values ($1,$2,$3,$4,$5,$6,$7) returning id',
    [tenant.id, sha256b64(normaliseCode(code)), input.email, input.displayName, input.role, input.createdBy, ctx.clock.now()],
  )
  const link = linkFor(ctx, tenant.domain, `/register?invite=${encodeURIComponent(code)}&email=${encodeURIComponent(input.email)}`)
  const what = input.role === 'owner' ? 'set up your encrypted digital asset vault' : `join the ${tenant.name} staff portal`
  await sendMail(
    q,
    tenant.id,
    input.email,
    `${tenant.name}: you're invited to ${what}`,
    `Hi ${input.displayName},\n\n${tenant.name} has invited you to ${what}.\n\nOpen: ${link}\nInvite code: ${code}\n\nYour vault is end-to-end encrypted. ${tenant.name} cannot read it.`,
  )
  await appendAudit(q, tenant.id, ctx.clock.now(), {
    actor: input.actor,
    action: 'invite_created',
    details: { inviteId: r.rows[0]!.id, role: input.role, email: input.email },
  })
  return { id: r.rows[0]!.id, code, link }
}

firmRoutes.post('/invites', async (c) => {
  const b = await body(c)
  const mail = email(b.email)
  const displayName = str(b.displayName, 'displayName', 120)
  const role = (str(b.role, 'role', 20, { optional: true }) || 'owner') as Role
  if (!['owner', 'firm_staff', 'firm_admin'].includes(role)) fail(422, 'role invalid')
  if (role !== 'owner' && c.get('auth').role !== 'firm_admin') fail(403, 'Only a firm admin can invite staff')
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const res = await ctx.db.withTenant(tenant.id, async (q) => {
    const exists = await q.query('select 1 from users where email = $1', [mail])
    if (exists.rows.length) fail(409, 'That person already has an account')
    if (role !== 'owner') {
      // Every new firm account is visible to colleagues: a quiet second account is how one person could fake four-eyes approval.
      await notifyFirmUsers(q, tenant.id, c.get('auth').userId, `${tenant.name}: new ${role === 'firm_admin' ? 'admin' : 'staff'} invited`, `${c.get('auth').displayName} invited ${displayName} <${mail}> as ${role === 'firm_admin' ? 'a firm admin' : 'firm staff'}. If you don't recognise them, tell your other admins.`)
    }
    return createInvite(ctx, q, tenant, { email: mail, displayName, role, createdBy: c.get('auth').userId, actor: actor(c) })
  })
  return c.json(res, 201)
})

// ---------------------------------------------------------------------------
// Release cases (pre-probate discovery)
// ---------------------------------------------------------------------------

async function loadCase(q: Q, id: string): Promise<CaseRow> {
  const r = await q.query<CaseRow>(`${CASE_SELECT} where rc.id = $1`, [id])
  return r.rows[0] ?? fail(404, 'Release case not found')
}

firmRoutes.get('/release-cases', async (c) => {
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const cases = await ctx.db.withTenant(tenant.id, async (q) => {
    await sweepCoolingOff(ctx, q, tenant.id, tenant.domain)
    const r = await q.query<CaseRow>(`${CASE_SELECT} order by rc.created_at desc`)
    return r.rows.map(toCaseDTO)
  })
  return c.json({ cases })
})

firmRoutes.post('/release-cases', async (c) => {
  const b = await body(c)
  const vaultId = uuid(b.vaultId, 'vaultId')
  const executorName = str(b.executorName, 'executorName', 120)
  const executorEmail = email(b.executorEmail)
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const res = await ctx.db.withTenant(tenant.id, async (q) => {
    const v = await q.query<{ packet_issued_at: Date | null; email: string; display_name: string }>(
      'select m.packet_issued_at, u.email, u.display_name from vault_metadata m join users u on u.id = m.owner_user_id where m.vault_id = $1',
      [vaultId],
    )
    const vault = v.rows[0] ?? fail(404, 'Client vault not found')
    if (!vault.packet_issued_at) fail(409, 'This client has not issued an estate packet yet, so there are no shares to release.')
    const open = await q.query('select 1 from release_cases where vault_id = $1 and cancelled_at is null and completed_at is null', [vaultId])
    if (open.rows.length) fail(409, 'A release case is already open for this client')
    const code = newHumanCode()
    const now = ctx.clock.now()
    const r = await q.query<{ id: string }>(
      `insert into release_cases (tenant_id, vault_id, case_code_hash, executor_name, executor_email, created_by, created_at)
       values ($1,$2,$3,$4,$5,$6,$7) returning id`,
      [tenant.id, vaultId, sha256b64(normaliseCode(code)), executorName, executorEmail, c.get('auth').userId, now],
    )
    const id = r.rows[0]!.id
    const link = linkFor(ctx, tenant.domain, `/recover?code=${encodeURIComponent(code)}`)
    await appendAudit(q, tenant.id, now, { actor: actor(c), action: 'release_case_opened', vaultId, details: { caseId: id, executorEmail } })
    await sendMail(
      q,
      tenant.id,
      executorEmail,
      `${tenant.name}: estate asset discovery for ${vault.display_name}`,
      `Dear ${executorName},\n\n${tenant.name} has opened a pre-probate discovery case for the estate of ${vault.display_name}.\n\n1. Open this link on the computer you will use: ${link}\n   Case code: ${code}\n2. Bring the Certified Death Certificate and the original Will to ${tenant.name} for verification.\n3. Keep the client's Estate Recovery Packet (Share A) ready if you have it.`,
    )
    await sendMail(
      q,
      tenant.id,
      vault.email,
      `Important: a release request was opened for your vault`,
      `${tenant.name} has opened an estate release case for your Digital Asset Vault (executor: ${executorName}).\n\nIf you are alive and did not expect this, sign in now and cancel it:\n${linkFor(ctx, tenant.domain, '/vault')}`,
    )
    // The one-time case code goes only to the executor's email, never back to firm staff.
    return { case: toCaseDTO(await loadCase(q, id)) }
  })
  return c.json(res, 201)
})

firmRoutes.get('/release-cases/:id', async (c) => {
  const id = uuid(c.req.param('id'), 'case id')
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const res = await ctx.db.withTenant(tenant.id, async (q) => {
    await sweepCoolingOff(ctx, q, tenant.id, tenant.domain)
    const rc = await loadCase(q, id)
    const s = await q.query<{ share_set_id: string }>('select share_set_id from vault_shares where vault_id = $1 and superseded_at is null', [rc.vault_id])
    return {
      case: toCaseDTO(rc),
      executorPublicKey: rc.executor_public_key,
      shareSetId: s.rows[0]?.share_set_id ?? null,
      audit: await listAudit(q, rc.vault_id),
    }
  })
  return c.json(res)
})

/** The sealed Share B, served only once the case is verified, and logged every time. */
firmRoutes.get('/release-cases/:id/share-b', async (c) => {
  const id = uuid(c.req.param('id'), 'case id')
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const res = await ctx.db.withTenant(tenant.id, async (q) => {
    const rc = await loadCase(q, id)
    if (rc.cancelled_at) fail(409, 'This case was cancelled')
    if (!rc.verified_at) fail(409, 'Verify the Death Certificate and Will first')
    const s = await q.query<{ sealed_share_b: string; firm_public_key: string }>(
      'select sealed_share_b, firm_public_key from vault_shares where vault_id = $1 and superseded_at is null',
      [rc.vault_id],
    )
    const share = s.rows[0] ?? fail(409, 'No estate packet on file for this client')
    await appendAudit(q, tenant.id, ctx.clock.now(), { actor: actor(c), action: 'sealed_share_b_fetched', vaultId: rc.vault_id, details: { caseId: id } })
    return { executorPublicKey: rc.executor_public_key, sealedShareB: share.sealed_share_b, firmPublicKey: share.firm_public_key }
  })
  return c.json(res)
})

firmRoutes.post('/release-cases/:id/verify', async (c) => {
  const id = uuid(c.req.param('id'), 'case id')
  const b = await body(c)
  const deathCertificateRef = str(b.deathCertificateRef, 'deathCertificateRef', 120)
  const willRef = str(b.willRef, 'willRef', 120)
  const presentedFingerprint = normaliseFingerprint(str(b.executorKeyFingerprint, 'executorKeyFingerprint', 40))
  if (b.deathCertificateSighted !== true || b.willUnrevokedConfirmed !== true) {
    fail(422, 'Confirm you sighted the Certified Death Certificate and confirmed the Will is the last unrevoked Will')
  }
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const dto = await ctx.db.withTenant(tenant.id, async (q) => {
    const rc = await loadCase(q, id)
    if (rc.cancelled_at) fail(409, 'This case was cancelled')
    if (!rc.executor_public_key) fail(409, 'The executor has not opened their recovery link yet')
    if (rc.verified_at) fail(409, 'Already verified')
    if (rc.created_by === c.get('auth').userId) fail(403, 'Separation of duties: a different firm user must verify the documents than the one who opened the case.')
    if (presentedFingerprint !== keyFingerprint(rc.executor_public_key!)) {
      fail(422, "The device fingerprint doesn't match the device that opened this case. If the executor didn't open it themselves, cancel this case and open a new one.")
    }
    const now = ctx.clock.now()
    await q.query('update release_cases set death_certificate_ref = $1, will_ref = $2, verified_by = $3, verified_at = $4 where id = $5', [
      deathCertificateRef,
      willRef,
      c.get('auth').userId,
      now,
      id,
    ])
    await appendAudit(q, tenant.id, now, {
      actor: actor(c),
      action: 'death_certificate_and_will_verified',
      vaultId: rc.vault_id,
      details: { caseId: id, deathCertificateRef, willRef, executorKeyFingerprint: presentedFingerprint },
    })
    return toCaseDTO(await loadCase(q, id))
  })
  return c.json({ case: dto })
})

firmRoutes.post('/release-cases/:id/release-share-b', async (c) => {
  const id = uuid(c.req.param('id'), 'case id')
  const b = await body(c)
  const shareBForExecutor = b64(b.shareBForExecutor, 'shareBForExecutor', 1000)
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const dto = await ctx.db.withTenant(tenant.id, async (q) => {
    const rc = await loadCase(q, id)
    if (rc.cancelled_at) fail(409, 'This case was cancelled')
    if (!rc.verified_at) fail(409, 'Verify the Death Certificate and Will first')
    if (rc.share_b_released_at) fail(409, 'Share B was already released')
    const now = ctx.clock.now()
    await q.query('update release_cases set share_b_for_executor = $1, share_b_released_at = $2 where id = $3', [shareBForExecutor, now, id])
    await appendAudit(q, tenant.id, now, {
      actor: actor(c),
      action: 'share_b_released_to_executor',
      vaultId: rc.vault_id,
      details: { caseId: id, sealedTo: 'executor_ephemeral_key' },
    })
    await sendMail(
      q,
      tenant.id,
      rc.executor_email,
      `${tenant.name} has released the firm share`,
      `The firm's share (Share B) has been released to your recovery session.\nReturn to ${linkFor(ctx, tenant.domain, '/recover')} on the same device and enter Share A from the Estate Recovery Packet.`,
    )
    return toCaseDTO(await loadCase(q, id))
  })
  return c.json({ case: dto })
})

firmRoutes.post('/release-cases/:id/request-share-c', async (c) => {
  const id = uuid(c.req.param('id'), 'case id')
  const b = await body(c)
  const reason = str(b.reason, 'reason', 500, { optional: true }) || 'Estate Recovery Packet (Share A) unavailable'
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const dto = await ctx.db.withTenant(tenant.id, async (q) => {
    const rc = await loadCase(q, id)
    if (rc.cancelled_at) fail(409, 'This case was cancelled')
    if (!rc.verified_at) fail(409, 'Verify the Death Certificate and Will first')
    if (c.get('auth').role !== 'firm_admin') fail(403, 'Only a firm admin can request the escrow share.')
    if (rc.created_by === c.get('auth').userId) fail(403, 'Separation of duties: the user who opened the case cannot request the escrow share.')
    if (rc.share_c_requested_at) fail(409, 'Share C was already requested')
    const now = ctx.clock.now()
    await q.query('update release_cases set share_c_requested_at = $1, share_c_requested_by = $2, share_c_reason = $3 where id = $4', [
      now,
      c.get('auth').userId,
      reason,
      id,
    ])
    await appendAudit(q, tenant.id, now, { actor: actor(c), action: 'share_c_requested', vaultId: rc.vault_id, details: { caseId: id, reason } })
    const others = await q.query<{ email: string }>(
      `select email from users where role in ('firm_admin','firm_staff') and deactivated_at is null and id <> $1`,
      [c.get('auth').userId],
    )
    for (const o of others.rows) {
      await sendMail(
        q,
        tenant.id,
        o.email,
        `Approval needed: escrow share request for ${rc.owner_name}`,
        `${c.get('auth').displayName} has asked for the platform escrow share (Share C) for ${rc.owner_name} because: ${reason}.\n\nA second firm user must approve before the 14-day cooling-off starts.\n${linkFor(ctx, tenant.domain, `/firm/cases/${id}`)}`,
      )
    }
    return toCaseDTO(await loadCase(q, id))
  })
  return c.json({ case: dto })
})

/** Four-eyes: a different firm user approves the escrow request, which starts the 14-day cooling-off. */
firmRoutes.post('/release-cases/:id/approve-share-c', async (c) => {
  const id = uuid(c.req.param('id'), 'case id')
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const dto = await ctx.db.withTenant(tenant.id, async (q) => {
    const rc = await loadCase(q, id)
    if (rc.cancelled_at) fail(409, 'This case was cancelled')
    if (!rc.share_c_requested_at) fail(409, 'Share C has not been requested')
    if (rc.share_c_approved_at) fail(409, 'Already approved')
    if (rc.share_c_requested_by === c.get('auth').userId) fail(403, 'Four-eyes rule: a different firm user must approve your own escrow request.')
    const requester = await q.query<{ deactivated_at: Date | null }>('select deactivated_at from users where id = $1', [rc.share_c_requested_by])
    if (!requester.rows[0] || requester.rows[0].deactivated_at) fail(409, 'The person who requested this has been deactivated. Cancel and, if needed, request again.')
    const now = ctx.clock.now()
    const endsAt = new Date(now.getTime() + COOLING_OFF_DAYS * 86_400_000)
    await q.query('update release_cases set share_c_approved_at = $1, share_c_approved_by = $2, cooling_off_ends_at = $3 where id = $4', [
      now,
      c.get('auth').userId,
      endsAt,
      id,
    ])
    await appendAudit(q, tenant.id, now, {
      actor: actor(c),
      action: 'share_c_approved_cooling_off_started',
      vaultId: rc.vault_id,
      details: { caseId: id, requestedBy: rc.requested_by_email, coolingOffEndsAt: endsAt.toISOString(), days: COOLING_OFF_DAYS },
    })
    await sendMail(
      q,
      tenant.id,
      rc.owner_email!,
      'URGENT: escrow release requested for your vault (14-day cooling-off started)',
      `${tenant.name} has requested release of the platform escrow share for your vault because: ${rc.share_c_reason}.\n\nUnless you object, the share will be released on ${endsAt.toUTCString()}.\nIf you are alive, sign in now: signing in puts the release on hold, and you can cancel it.\n${linkFor(ctx, tenant.domain, '/vault')}`,
    )
    return toCaseDTO(await loadCase(q, id))
  })
  return c.json({ case: dto })
})

firmRoutes.post('/release-cases/:id/cancel', async (c) => {
  const id = uuid(c.req.param('id'), 'case id')
  const b = await body(c)
  const reason = str(b.reason, 'reason', 500, { optional: true }) || 'Cancelled by firm'
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const dto = await ctx.db.withTenant(tenant.id, async (q) => {
    const rc = await loadCase(q, id)
    if (rc.cancelled_at) fail(409, 'Case is already cancelled')
    const now = ctx.clock.now()
    await q.query('update release_cases set cancelled_at = $1, cancel_reason = $2 where id = $3', [now, reason, id])
    await appendAudit(q, tenant.id, now, { actor: actor(c), action: 'release_cancelled_by_firm', vaultId: rc.vault_id, details: { caseId: id, reason } })
    return toCaseDTO(await loadCase(q, id))
  })
  return c.json({ case: dto })
})

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

firmRoutes.get('/audit', async (c) => {
  const vaultId = c.req.query('vaultId')
  const entries = await c.get('ctx').db.withTenant(c.get('tenant').id, (q) => listAudit(q, vaultId ? uuid(vaultId, 'vaultId') : undefined))
  return c.json({ entries })
})

firmRoutes.get('/audit/verify', async (c) => {
  const entries = await c.get('ctx').db.withTenant(c.get('tenant').id, (q) => listAudit(q))
  return c.json(verifyChain(entries))
})
