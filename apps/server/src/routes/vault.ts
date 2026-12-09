import { Hono } from 'hono'
import { keyFingerprint } from '@vault/crypto-sdk'
import { addMonths, REVIEW_INTERVALS, type EnvelopeDTO, type KdfParamsDTO, type VaultDTO, type VaultStatus } from '@vault/shared'
import { appendAudit, listAudit } from '../audit.ts'
import { linkFor, sendMail } from '../context.ts'
import type { Q } from '../db.ts'
import { actorOf, b64, body, envelope, fail, iso, requireAuth, requireFeature, str, uuid, type Env } from '../http.ts'
import { CASE_SELECT, deriveStatus, toCaseDTO, type CaseRow } from '../release.ts'
import { lockedFirmKey } from './firm.ts'

export const vaultRoutes = new Hono<Env>()
vaultRoutes.use('*', requireAuth('owner'))

async function ownVaultId(q: Q, userId: string): Promise<string> {
  const r = await q.query<{ vault_id: string }>('select vault_id from vault_metadata where owner_user_id = $1', [userId])
  return r.rows[0]?.vault_id ?? fail(404, 'No vault for this account')
}

async function vaultStatus(q: Q, vaultId: string, packetIssued: boolean): Promise<VaultStatus> {
  const r = await q.query<CaseRow>('select * from release_cases where vault_id = $1', [vaultId])
  const statuses = r.rows.map(deriveStatus)
  if (statuses.includes('completed')) return 'released'
  if (statuses.some((s) => s !== 'cancelled')) return 'release_in_progress'
  return packetIssued ? 'packet_issued' : 'active'
}

vaultRoutes.get('/', async (c) => {
  const { userId } = c.get('auth')
  const dto = await c.get('ctx').db.withTenant(c.get('tenant').id, async (q): Promise<VaultDTO> => {
    const vaultId = await ownVaultId(q, userId)
    const r = await q.query<{
      mode: VaultDTO['mode']
      share_set_id: string | null
      packet_issued_at: Date | null
      kdf_salt: string
      kdf_params: KdfParamsDTO
      enc_mk_vek: EnvelopeDTO
      version: number
      envelope: EnvelopeDTO
      blob_updated_at: Date
      review_interval_months: number
      last_reviewed_at: Date | null
      next_review_at: Date | null
    }>(
      `select m.mode, m.share_set_id, m.packet_issued_at, m.review_interval_months, m.last_reviewed_at, m.next_review_at,
              k.kdf_salt, k.kdf_params, k.enc_mk_vek,
              b.version, b.envelope, b.updated_at as blob_updated_at
         from vault_metadata m join vault_keys k using (vault_id) join vault_blobs b using (vault_id)
        where m.vault_id = $1`,
      [vaultId],
    )
    const v = r.rows[0]!
    const pk = await q.query<{ credential_id: string; enc_prf_vek: EnvelopeDTO }>(
      'select credential_id, enc_prf_vek from webauthn_credentials where user_id = $1 and enc_prf_vek is not null',
      [userId],
    )
    return {
      vaultId,
      mode: v.mode,
      status: await vaultStatus(q, vaultId, !!v.packet_issued_at),
      keys: { kdfSalt: v.kdf_salt, kdfParams: v.kdf_params, encMkVek: v.enc_mk_vek },
      blob: { version: v.version, envelope: v.envelope, updatedAt: iso(v.blob_updated_at)! },
      packet: v.share_set_id && v.packet_issued_at ? { shareSetId: v.share_set_id, issuedAt: iso(v.packet_issued_at)! } : null,
      review: { intervalMonths: v.review_interval_months, lastReviewedAt: iso(v.last_reviewed_at), nextReviewAt: iso(v.next_review_at) },
      passkeys: pk.rows.map((p) => ({ credentialId: p.credential_id, encPrfVek: p.enc_prf_vek })),
    }
  })
  return c.json(dto)
})

vaultRoutes.put('/blob', async (c) => {
  const { userId } = c.get('auth')
  const b = await body(c)
  const expectedVersion = Number(b.expectedVersion)
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) fail(422, 'expectedVersion must be a positive integer')
  const env = envelope(b.envelope, 'envelope')
  const ctx = c.get('ctx')
  const version = await ctx.db.withTenant(c.get('tenant').id, async (q) => {
    const vaultId = await ownVaultId(q, userId)
    const now = ctx.clock.now()
    // Optimistic concurrency: a stale device gets 409 and must re-fetch and merge.
    const r = await q.query<{ version: number }>(
      'update vault_blobs set envelope = $1, version = version + 1, updated_at = $2 where vault_id = $3 and version = $4 returning version',
      [JSON.stringify(env), now, vaultId, expectedVersion],
    )
    if (!r.rows[0]) fail(409, 'Your vault was changed on another device. Reload to get the latest version.')
    await q.query('update vault_metadata set updated_at = $1 where vault_id = $2', [now, vaultId])
    if (c.get('features').auditLog) {
      await appendAudit(q, c.get('tenant').id, now, {
        actor: `owner:${c.get('auth').email}`,
        action: 'vault_updated',
        vaultId,
        details: { version: r.rows[0]!.version },
      })
    }
    return r.rows[0]!.version
  })
  return c.json({ version })
})

/** The owner confirms their vault is up to date; optionally changes how often they're reminded. */
vaultRoutes.post('/review', async (c) => {
  const b = await body(c)
  const interval = b.intervalMonths === undefined ? null : Number(b.intervalMonths)
  if (interval !== null && !(REVIEW_INTERVALS as readonly number[]).includes(interval)) fail(422, `intervalMonths must be one of ${REVIEW_INTERVALS.join(', ')}`)
  const ctx = c.get('ctx')
  const review = await ctx.db.withTenant(c.get('tenant').id, async (q) => {
    const vaultId = await ownVaultId(q, c.get('auth').userId)
    const now = ctx.clock.now()
    const r = await q.query<{ review_interval_months: number; next_review_at: Date }>(
      `update vault_metadata set review_interval_months = coalesce($1::int, review_interval_months), last_reviewed_at = $2::timestamptz,
              next_review_at = $2::timestamptz + make_interval(months => coalesce($1::int, review_interval_months)), review_reminder_sent_at = null
        where vault_id = $3 returning review_interval_months, next_review_at`,
      [interval, now, vaultId],
    )
    if (c.get('features').auditLog) {
      await appendAudit(q, c.get('tenant').id, now, { actor: actorOf(c), action: 'vault_reviewed', vaultId, details: { intervalMonths: r.rows[0]!.review_interval_months } })
    }
    return { intervalMonths: r.rows[0]!.review_interval_months, lastReviewedAt: now.toISOString(), nextReviewAt: iso(r.rows[0]!.next_review_at) }
  })
  return c.json({ review })
})

/** Rotate the offline recovery key: the client rewraps the VEK under a new RK. */
vaultRoutes.put('/recovery-key', async (c) => {
  const b = await body(c)
  const encRkVek = envelope(b.encRkVek, 'encRkVek', 200)
  const recoveryVerifier = b64(b.recoveryVerifier, 'recoveryVerifier', 64)
  const ctx = c.get('ctx')
  await ctx.db.withTenant(c.get('tenant').id, async (q) => {
    const vaultId = await ownVaultId(q, c.get('auth').userId)
    const now = ctx.clock.now()
    await q.query('update vault_keys set enc_rk_vek = $1, recovery_verifier = $2, updated_at = $3 where vault_id = $4', [
      JSON.stringify(encRkVek),
      recoveryVerifier,
      now,
      vaultId,
    ])
    if (c.get('features').auditLog) {
      await appendAudit(q, c.get('tenant').id, now, { actor: `owner:${c.get('auth').email}`, action: 'recovery_key_rotated', vaultId })
    }
  })
  return c.json({ ok: true })
})

// ---------------------------------------------------------------------------
// LAW_FIRM_WHITE_LABEL: estate packet + release visibility for the owner
// ---------------------------------------------------------------------------

vaultRoutes.post('/packet', requireFeature('thresholdRelease'), async (c) => {
  const tenant = c.get('tenant')
  const ctx = c.get('ctx')
  if (!tenant.firm_public_key) fail(409, `${tenant.name} has not finished setting up its firm keys yet. Try again later.`)
  const b = await body(c)
  const shareSetId = str(b.shareSetId, 'shareSetId', 64)
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(shareSetId)) fail(422, 'shareSetId invalid')
  const sealedShareB = b64(b.sealedShareB, 'sealedShareB', 1000)
  const sealedShareC = b64(b.sealedShareC, 'sealedShareC', 1000)
  const firmPublicKey = b64(b.firmPublicKey, 'firmPublicKey', 64)
  const res = await ctx.db.withTenant(tenant.id, async (q) => {
    // Checked under the tenant row lock, so a packet can't be sealed to a key that a concurrent rotation just retired.
    if ((await lockedFirmKey(q, tenant.id)) !== firmPublicKey) fail(409, `${tenant.name} has changed its firm key. Reload the page and check the new fingerprint before issuing a packet.`)
    const vaultId = await ownVaultId(q, c.get('auth').userId)
    const now = ctx.clock.now()
    const open = await q.query<CaseRow>('select * from release_cases where vault_id = $1 and cancelled_at is null and completed_at is null', [vaultId])
    if (open.rows.length) fail(409, 'A release case is open for this vault. Cancel it before issuing a new estate packet.')
    // Superseded shares are wiped, not just flagged: an old paper Share A must not meet an old Share B.
    await q.query(`update vault_shares set superseded_at = $1, sealed_share_b = '', sealed_share_c = '' where vault_id = $2 and superseded_at is null`, [now, vaultId])
    await q.query(
      'insert into vault_shares (vault_id, tenant_id, share_set_id, sealed_share_b, sealed_share_c, firm_public_key, created_at) values ($1,$2,$3,$4,$5,$6,$7)',
      [vaultId, tenant.id, shareSetId, sealedShareB, sealedShareC, firmPublicKey, now],
    )
    await q.query('update vault_metadata set share_set_id = $1, packet_issued_at = $2, updated_at = $2 where vault_id = $3', [shareSetId, now, vaultId])
    await appendAudit(q, tenant.id, now, {
      actor: `owner:${c.get('auth').email}`,
      action: 'estate_packet_issued',
      vaultId,
      details: { shareSetId, shareB: 'sealed_to_firm_key', shareC: 'sealed_to_platform_escrow', firmKeyFingerprint: keyFingerprint(firmPublicKey) },
    })
    return { vaultId, shareSetId, issuedAt: now.toISOString() }
  })
  return c.json(res, 201)
})

vaultRoutes.get('/release-cases', requireFeature('thresholdRelease'), async (c) => {
  const cases = await c.get('ctx').db.withTenant(c.get('tenant').id, async (q) => {
    const vaultId = await ownVaultId(q, c.get('auth').userId)
    const r = await q.query<CaseRow>(`${CASE_SELECT} where rc.vault_id = $1 order by rc.created_at desc`, [vaultId])
    return r.rows.map(toCaseDTO)
  })
  return c.json({ cases })
})

vaultRoutes.post('/release-cases/:id/cancel', requireFeature('thresholdRelease'), async (c) => {
  const id = uuid(c.req.param('id'), 'case id')
  const b = await body(c)
  const reason = str(b.reason, 'reason', 500, { optional: true }) || 'Cancelled by vault owner (owner is alive)'
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const dto = await ctx.db.withTenant(tenant.id, async (q) => {
    const vaultId = await ownVaultId(q, c.get('auth').userId)
    const now = ctx.clock.now()
    const r = await q.query<CaseRow>(
      'update release_cases set cancelled_at = $1, cancel_reason = $2 where id = $3 and vault_id = $4 and cancelled_at is null returning *',
      [now, reason, id, vaultId],
    )
    const rc = r.rows[0] ?? fail(404, 'No open release case with that id')
    await appendAudit(q, tenant.id, now, {
      actor: `owner:${c.get('auth').email}`,
      action: 'release_cancelled_by_owner',
      vaultId,
      details: { caseId: id, reason },
    })
    await sendMail(q, tenant.id, rc.executor_email, 'Release case cancelled', `The vault owner has cancelled this release case.\n\nReason: ${reason}`)
    const staff = await q.query<{ email: string }>(`select email from users where role in ('firm_admin','firm_staff') and deactivated_at is null`)
    for (const s of staff.rows) {
      await sendMail(q, tenant.id, s.email, `Owner cancelled release case for ${c.get('auth').displayName}`, `Reason: ${reason}\n${linkFor(ctx, tenant.domain, '/firm')}`)
    }
    const full = await q.query<CaseRow>(`${CASE_SELECT} where rc.id = $1`, [id])
    return toCaseDTO(full.rows[0]!)
  })
  return c.json({ case: dto })
})

/** The owner may let a paused release continue (e.g. they are unwell and want the executor to proceed). */
vaultRoutes.post('/release-cases/:id/resume', requireFeature('thresholdRelease'), async (c) => {
  const id = uuid(c.req.param('id'), 'case id')
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const dto = await ctx.db.withTenant(tenant.id, async (q) => {
    const vaultId = await ownVaultId(q, c.get('auth').userId)
    const r = await q.query<{ id: string }>(
      'update release_cases set cooling_off_paused_at = null where id = $1 and vault_id = $2 and cooling_off_paused_at is not null and cancelled_at is null returning id',
      [id, vaultId],
    )
    if (!r.rows[0]) fail(404, 'No paused release case with that id')
    await appendAudit(q, tenant.id, ctx.clock.now(), { actor: actorOf(c), action: 'cooling_off_resumed_by_owner', vaultId, details: { caseId: id } })
    const full = await q.query<CaseRow>(`${CASE_SELECT} where rc.id = $1`, [id])
    return toCaseDTO(full.rows[0]!)
  })
  return c.json({ case: dto })
})

/** The owner's own audit trail: every recorded event that touched their vault. */
vaultRoutes.get('/audit', requireFeature('auditLog'), async (c) => {
  const entries = await c.get('ctx').db.withTenant(c.get('tenant').id, async (q) => listAudit(q, await ownVaultId(q, c.get('auth').userId)))
  return c.json({ entries })
})
