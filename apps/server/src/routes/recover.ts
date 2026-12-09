/**
 * Executor recovery (LAW_FIRM_WHITE_LABEL). The executor has no account: a
 * one-time case code (issued by the firm) acts as a bearer capability, and
 * the executor's browser binds an ephemeral X25519 public key to the case on
 * first use. Every share is resealed to that key, so the server relays only
 * ciphertext. Reconstruction (A+B or B+C) and decryption happen in the
 * executor's browser.
 */
import { Hono } from 'hono'
import { keyFingerprint } from '@vault/crypto-sdk'
import type { EnvelopeDTO, ExecutorCaseView } from '@vault/shared'
import { appendAudit } from '../audit.ts'
import { normaliseCode, sendMail, sha256b64 } from '../context.ts'
import type { Q } from '../db.ts'
import { b64, body, fail, rateLimit, requireFeature, str, type C, type Env } from '../http.ts'
import { CASE_SELECT, deriveStatus, sweepCoolingOff, type CaseRow } from '../release.ts'

export const recoverRoutes = new Hono<Env>()
recoverRoutes.use('*', requireFeature('executorRecovery'), rateLimit('recover-case', 120))

async function caseByCode(q: Q, code: string): Promise<CaseRow> {
  if (!code) fail(401, 'Case code required')
  const r = await q.query<CaseRow>(`${CASE_SELECT} where rc.case_code_hash = $1`, [sha256b64(normaliseCode(code))])
  return r.rows[0] ?? fail(404, 'No release case matches that code. Check it with the firm.')
}

async function view(c: C, q: Q, rc: CaseRow): Promise<ExecutorCaseView> {
  const released = !rc.cancelled_at && (rc.share_b_released_at || rc.share_c_released_at)
  let vault: ExecutorCaseView['vault'] = null
  if (released) {
    const b = await q.query<{ envelope: EnvelopeDTO }>('select envelope from vault_blobs where vault_id = $1', [rc.vault_id])
    if (b.rows[0]) vault = { vaultId: rc.vault_id, envelope: b.rows[0].envelope }
  }
  return {
    caseId: rc.id,
    firmName: c.get('tenant').name,
    ownerName: rc.owner_name ?? '',
    executorName: rc.executor_name,
    status: deriveStatus(rc),
    executorKeyBound: !!rc.executor_public_key,
    executorKeyFingerprint: rc.executor_public_key ? keyFingerprint(rc.executor_public_key) : null,
    coolingOffEndsAt: rc.cooling_off_ends_at ? rc.cooling_off_ends_at.toISOString() : null,
    shareBForExecutor: rc.cancelled_at ? null : rc.share_b_for_executor,
    shareCForExecutor: rc.cancelled_at ? null : rc.share_c_for_executor,
    vault,
  }
}

recoverRoutes.post('/claim', rateLimit('recover-claim', 20), async (c) => {
  const b = await body(c)
  const code = str(b.caseCode, 'caseCode', 64)
  const executorPublicKey = b64(b.executorPublicKey, 'executorPublicKey', 64)
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const res = await ctx.db.withTenant(tenant.id, async (q) => {
    const rc = await caseByCode(q, code)
    if (rc.cancelled_at) fail(410, 'This release case was cancelled')
    if (rc.executor_public_key && rc.executor_public_key !== executorPublicKey) {
      // Logged and committed before refusing: a second device holding the code is worth the firm's attention.
      await appendAudit(q, tenant.id, ctx.clock.now(), {
        actor: `executor:${rc.executor_email}`,
        action: 'executor_claim_conflict',
        vaultId: rc.vault_id,
        details: { caseId: rc.id, attemptedKeyFingerprint: keyFingerprint(executorPublicKey) },
      })
      return 'conflict' as const
    }
    if (!rc.executor_public_key) {
      const now = ctx.clock.now()
      await q.query('update release_cases set executor_public_key = $1 where id = $2', [executorPublicKey, rc.id])
      await appendAudit(q, tenant.id, now, {
        actor: `executor:${rc.executor_email}`,
        action: 'executor_device_bound',
        vaultId: rc.vault_id,
        details: { caseId: rc.id },
      })
      const staff = await q.query<{ email: string }>(`select email from users where role in ('firm_admin','firm_staff') and deactivated_at is null`)
      for (const s of staff.rows) {
        await sendMail(q, tenant.id, s.email, `Executor ready for verification: ${rc.owner_name}`, `${rc.executor_name} has opened their recovery link. Verify the Death Certificate and Will to continue.`)
      }
    }
    return view(c, q, await caseByCode(q, code))
  })
  if (res === 'conflict') return fail(409, 'This case was already opened on another device. Ask the firm to reissue the case if you need to switch devices.')
  return c.json(res)
})

recoverRoutes.get('/case', async (c) => {
  const code = c.req.header('x-case-code') ?? ''
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  const res = await ctx.db.withTenant(tenant.id, async (q) => {
    await sweepCoolingOff(ctx, q, tenant.id, tenant.domain)
    return view(c, q, await caseByCode(q, code))
  })
  return c.json(res)
})

const EVENTS = new Set(['vault_decrypted', 'schedule_exported_csv', 'schedule_printed'])

recoverRoutes.post('/case/events', async (c) => {
  const code = c.req.header('x-case-code') ?? ''
  const b = await body(c)
  const event = str(b.event, 'event', 40)
  if (!EVENTS.has(event)) fail(422, 'Unknown event')
  const path = str(b.path, 'path', 10, { optional: true })
  const ctx = c.get('ctx')
  const tenant = c.get('tenant')
  await ctx.db.withTenant(tenant.id, async (q) => {
    const rc = await caseByCode(q, code)
    if (rc.cancelled_at) fail(410, 'This release case was cancelled')
    if (!rc.share_b_released_at && !rc.share_c_released_at) fail(409, 'No share has been released yet')
    const now = ctx.clock.now()
    // Informational only. It never closes a case whose Share C is still cooling off, so the owner's veto stays intact.
    if (event === 'vault_decrypted' && !rc.completed_at && !(rc.share_c_requested_at && !rc.share_c_released_at)) {
      await q.query('update release_cases set completed_at = $1 where id = $2', [now, rc.id])
    }
    await appendAudit(q, tenant.id, now, {
      actor: `executor:${rc.executor_email}`,
      action: `executor_${event}`,
      vaultId: rc.vault_id,
      details: { caseId: rc.id, ...(path ? { reconstructionPath: path } : {}) },
    })
  })
  return c.json({ ok: true })
})
