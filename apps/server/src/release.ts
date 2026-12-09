/**
 * Release-case state machine (LAW_FIRM_WHITE_LABEL, spec §3.2).
 *
 *   awaiting_executor ──executor binds ephemeral key──▶ awaiting_verification
 *   ──firm verifies Death Certificate + Will──▶ verified
 *   ──firm reseals Share B to executor──▶ share_b_released        (standard A+B path)
 *   ──firm admin requests Share C──▶ share_c_pending_approval
 *   ──a second firm user approves──▶ cooling_off (14 days, owner alerted, owner can cancel)
 *   ──owner signs in──▶ cooling_off_paused (owner cancels, or lets it continue)
 *   ──cooling-off expires──▶ share_c_released                       (failover B+C path)
 *   executor decrypts ──▶ completed        owner/firm cancels ──▶ cancelled
 *
 * Status is derived from timestamps, so concurrent paths (B released while
 * C cools off) stay consistent.
 */
import { keyFingerprint, openSealed, sealToPublicKey } from '@vault/crypto-sdk'
import type { ReleaseCaseDTO, ReleaseCaseStatus } from '@vault/shared'
import { appendAudit } from './audit.ts'
import { linkFor, sendMail, type AppContext } from './context.ts'
import type { Q } from './db.ts'
import { iso } from './http.ts'

export interface CaseRow {
  id: string
  tenant_id: string
  vault_id: string
  executor_name: string
  executor_email: string
  executor_public_key: string | null
  death_certificate_ref: string | null
  will_ref: string | null
  verified_by: string | null
  verified_at: Date | null
  share_b_for_executor: string | null
  share_b_released_at: Date | null
  share_c_requested_at: Date | null
  share_c_requested_by: string | null
  share_c_reason: string | null
  share_c_approved_at: Date | null
  share_c_approved_by: string | null
  cooling_off_ends_at: Date | null
  cooling_off_paused_at: Date | null
  share_c_for_executor: string | null
  share_c_released_at: Date | null
  cancelled_at: Date | null
  cancel_reason: string | null
  completed_at: Date | null
  created_at: Date
  created_by: string | null
  owner_name?: string
  owner_email?: string
  verified_by_email?: string | null
  requested_by_email?: string | null
  approved_by_email?: string | null
  created_by_email?: string | null
}

export function deriveStatus(r: CaseRow): ReleaseCaseStatus {
  if (r.cancelled_at) return 'cancelled'
  if (r.completed_at) return 'completed'
  if (r.share_c_released_at) return 'share_c_released'
  if (r.share_c_requested_at && !r.share_c_approved_at) return 'share_c_pending_approval'
  if (r.share_c_approved_at && r.cooling_off_paused_at) return 'cooling_off_paused'
  if (r.share_c_approved_at) return 'cooling_off'
  if (r.share_b_released_at) return 'share_b_released'
  if (r.verified_at) return 'verified'
  if (r.executor_public_key) return 'awaiting_verification'
  return 'awaiting_executor'
}

export const isOpen = (r: CaseRow) => !r.cancelled_at

export const CASE_SELECT = /* sql */ `
  select rc.*, u.display_name as owner_name, u.email as owner_email, vu.email as verified_by_email,
         ru.email as requested_by_email, au.email as approved_by_email, cu.email as created_by_email
    from release_cases rc
    join vault_metadata v on v.vault_id = rc.vault_id
    join users u on u.id = v.owner_user_id
    left join users vu on vu.id = rc.verified_by
    left join users ru on ru.id = rc.share_c_requested_by
    left join users au on au.id = rc.share_c_approved_by
    left join users cu on cu.id = rc.created_by`

export function toCaseDTO(r: CaseRow): ReleaseCaseDTO {
  return {
    id: r.id,
    vaultId: r.vault_id,
    ownerName: r.owner_name ?? '',
    ownerEmail: r.owner_email ?? '',
    executorName: r.executor_name,
    executorEmail: r.executor_email,
    status: deriveStatus(r),
    executorKeyBound: !!r.executor_public_key,
    executorKeyFingerprint: r.executor_public_key ? keyFingerprint(r.executor_public_key) : null,
    deathCertificateRef: r.death_certificate_ref,
    willRef: r.will_ref,
    verifiedBy: r.verified_by_email ?? null,
    verifiedAt: iso(r.verified_at),
    shareBReleasedAt: iso(r.share_b_released_at),
    shareCRequestedAt: iso(r.share_c_requested_at),
    shareCRequestedBy: r.requested_by_email ?? null,
    shareCReason: r.share_c_reason,
    shareCApprovedAt: iso(r.share_c_approved_at),
    shareCApprovedBy: r.approved_by_email ?? null,
    coolingOffEndsAt: iso(r.cooling_off_ends_at),
    coolingOffPausedAt: iso(r.cooling_off_paused_at),
    shareCReleasedAt: iso(r.share_c_released_at),
    cancelledAt: iso(r.cancelled_at),
    cancelReason: r.cancel_reason,
    completedAt: iso(r.completed_at),
    createdAt: iso(r.created_at)!,
    createdBy: r.created_by_email ?? null,
  }
}

/**
 * Release Share C for every case in this tenant whose cooling-off has expired
 * without cancellation. The platform escrow key opens Share C transiently and
 * immediately reseals it to the executor's ephemeral public key. One share on
 * its own reveals nothing about the VEK.
 */
export async function sweepCoolingOff(ctx: AppContext, q: Q, tenantId: string, tenantDomain: string): Promise<number> {
  const now = ctx.clock.now()
  const due = await q.query<CaseRow>(
    `select * from release_cases
      where share_c_approved_at is not null and share_c_released_at is null
        and cooling_off_paused_at is null
        and cancelled_at is null and completed_at is null
        and executor_public_key is not null and cooling_off_ends_at <= $1`,
    [now],
  )
  for (const rc of due.rows) {
    const share = await q.query<{ sealed_share_c: string; share_set_id: string }>(
      'select sealed_share_c, share_set_id from vault_shares where vault_id = $1 and superseded_at is null',
      [rc.vault_id],
    )
    const current = share.rows[0]
    if (!current) continue
    const shareC = openSealed(ctx.secrets.escrow, current.sealed_share_c)
    const resealed = sealToPublicKey(rc.executor_public_key!, shareC)
    shareC.fill(0)
    await q.query('update release_cases set share_c_for_executor = $1, share_c_released_at = $2 where id = $3', [resealed, now, rc.id])
    await appendAudit(q, tenantId, now, {
      actor: 'platform:escrow',
      action: 'share_c_released_after_cooling_off',
      vaultId: rc.vault_id,
      details: { caseId: rc.id, shareSetId: current.share_set_id, coolingOffEndedAt: iso(rc.cooling_off_ends_at) },
    })
    await sendMail(
      q,
      tenantId,
      rc.executor_email,
      'Escrow share released: you can now open the asset schedule',
      `The 14-day cooling-off period has ended without objection. The platform escrow share (Share C) is now available to you.\n\nReturn to the recovery page on the same device you started on:\n${linkFor(ctx, tenantDomain, '/recover')}`,
    )
  }
  return due.rows.length
}

/**
 * Proof of life. If the owner signs in while a Share C cooling-off is running, the release is put on
 * hold: the sweeper skips paused cases. The owner then cancels, or explicitly lets it continue. If a
 * relative signed in with the owner's password, the firm cancels and opens a new case.
 */
export async function pauseCoolingOffOnOwnerSignIn(
  ctx: AppContext,
  q: Q,
  tenant: { id: string; domain: string; name: string },
  vaultId: string,
  ownerEmail: string,
): Promise<number> {
  const now = ctx.clock.now()
  const r = await q.query<{ id: string; executor_email: string }>(
    `update release_cases set cooling_off_paused_at = $1
      where vault_id = $2 and share_c_approved_at is not null and share_c_released_at is null
        and cooling_off_paused_at is null and cancelled_at is null and completed_at is null
      returning id, executor_email`,
    [now, vaultId],
  )
  for (const rc of r.rows) {
    await appendAudit(q, tenant.id, now, { actor: `owner:${ownerEmail}`, action: 'cooling_off_paused_owner_signed_in', vaultId, details: { caseId: rc.id } })
    const staff = await q.query<{ email: string }>(`select email from users where role in ('firm_admin','firm_staff') and deactivated_at is null`)
    for (const s of staff.rows) {
      await sendMail(
        q,
        tenant.id,
        s.email,
        'Release on hold: the vault owner signed in',
        `The owner of a vault with an escrow release in cooling-off has just signed in, so the release is on hold.

Contact the client. If someone else used their password, cancel the case and open a new one.
${linkFor(ctx, tenant.domain, `/firm/cases/${rc.id}`)}`,
      )
    }
  }
  return r.rows.length
}

/** Sweep every tenant (superuser lookup of tenant ids only, then per-tenant RLS transactions). */
export async function sweepAllTenants(ctx: AppContext): Promise<number> {
  const tenants = await ctx.db.admin.query<{ id: string; domain: string }>(
    `select id, domain from tenants where mode = 'LAW_FIRM_WHITE_LABEL'`,
  )
  let n = 0
  for (const t of tenants.rows) n += await ctx.db.withTenant(t.id, (q) => sweepCoolingOff(ctx, q, t.id, t.domain))
  return n
}
