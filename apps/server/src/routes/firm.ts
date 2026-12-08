/**
 * Law firm staff portal (LAW_FIRM_WHITE_LABEL). Staff only ever see
 * operational metadata. They cannot decrypt any vault: Share B alone is
 * mathematically useless, and the firm never holds Share A or Share C.
 */
import { Hono } from 'hono'
import { keyFingerprint, normaliseFingerprint } from '@vault/crypto-sdk'
import { COOLING_OFF_DAYS, type FirmClientDTO, type InviteDTO, type Role } from '@vault/shared'
import { appendAudit, listAudit, verifyChain } from '../audit.ts'
import { linkFor, newHumanCode, normaliseCode, sendMail, sha256b64, type AppContext } from '../context.ts'
import type { Q } from '../db.ts'
import { b64, body, email, envelope, fail, iso, kdfParams, requireAuth, requireFeature, str, uuid, type Env, type TenantRow } from '../http.ts'
import { CASE_SELECT, deriveStatus, sweepCoolingOff, toCaseDTO, type CaseRow } from '../release.ts'

export const firmRoutes = new Hono<Env>()
firmRoutes.use('*', requireFeature('firmPortal'), requireAuth('firm_admin', 'firm_staff'))

const actor = (c: { get(k: 'auth'): { role: Role; email: string } }) => `${c.get('auth').role}:${c.get('auth').email}`

// ---------------------------------------------------------------------------
// Firm X25519 key pair (generated in the firm admin's browser)
// ---------------------------------------------------------------------------

firmRoutes.get('/keys', async (c) => {
  const t = c.get('tenant')
  return c.json({ publicKey: t.firm_public_key, wrappedPrivateKey: t.firm_private_key_wrapped, kdf: t.firm_key_kdf })
})

firmRoutes.post('/keys', requireAuth('firm_admin'), async (c) => {
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  if (tenant.firm_public_key) fail(409, 'Firm keys are already configured')
  const b = await body(c)
  const publicKey = b64(b.publicKey, 'publicKey', 64)
  const wrappedPrivateKey = envelope(b.wrappedPrivateKey, 'wrappedPrivateKey', 200)
  const kdf = (b.kdf ?? {}) as Record<string, unknown>
  const kdfRecord = { salt: b64(kdf.salt, 'kdf.salt', 64), params: kdfParams(kdf.params, c.get('ctx').allowWeakKdf) }
  // tenants is not RLS-scoped (it is looked up by Host), so update via the superuser handle, guarded by id.
  const r = await ctx.db.admin.query(
    'update tenants set firm_public_key = $1, firm_private_key_wrapped = $2, firm_key_kdf = $3 where id = $4 and firm_public_key is null',
    [publicKey, JSON.stringify(wrappedPrivateKey), JSON.stringify(kdfRecord), tenant.id],
  )
  if (!r.affectedRows) fail(409, 'Firm keys are already configured')
  await ctx.db.withTenant(tenant.id, (q) =>
    appendAudit(q, tenant.id, ctx.clock.now(), { actor: actor(c), action: 'firm_keys_generated', details: { publicKey } }),
  )
  return c.json({ ok: true, publicKey }, 201)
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
      last_seen_at: Date | null
    }>(
      `select u.id, u.email, u.display_name, u.created_at, v.vault_id, v.packet_issued_at,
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
    const s = await q.query<{ sealed_share_b: string; share_set_id: string }>(
      'select sealed_share_b, share_set_id from vault_shares where vault_id = $1 and superseded_at is null',
      [rc.vault_id],
    )
    return {
      case: toCaseDTO(rc),
      executorPublicKey: rc.executor_public_key,
      sealedShareB: s.rows[0]?.sealed_share_b ?? null,
      shareSetId: s.rows[0]?.share_set_id ?? null,
      audit: await listAudit(q, rc.vault_id),
    }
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
    const endsAt = new Date(now.getTime() + COOLING_OFF_DAYS * 86_400_000)
    await q.query('update release_cases set share_c_requested_at = $1, cooling_off_ends_at = $2 where id = $3', [now, endsAt, id])
    await appendAudit(q, tenant.id, now, {
      actor: actor(c),
      action: 'share_c_requested_cooling_off_started',
      vaultId: rc.vault_id,
      details: { caseId: id, reason, coolingOffEndsAt: endsAt.toISOString(), days: COOLING_OFF_DAYS },
    })
    await sendMail(
      q,
      tenant.id,
      rc.owner_email!,
      'URGENT: escrow release requested for your vault (14-day cooling-off started)',
      `${tenant.name} has requested release of the platform escrow share for your vault because: ${reason}.\n\nUnless you object, the share will be released on ${endsAt.toUTCString()}.\nIf you are alive, sign in and cancel now: ${linkFor(ctx, tenant.domain, '/vault')}`,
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
