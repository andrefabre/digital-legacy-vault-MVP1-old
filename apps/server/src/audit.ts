/**
 * Hash-chained audit log (spec §2.3). Each entry's hash commits to the
 * previous entry's hash and to its own canonical content, so editing,
 * deleting or reordering any historical entry breaks verification from that
 * point on. The app DB role also has no UPDATE grant on audit_log.
 */
import type { AuditEntryDTO, AuditVerifyDTO } from '@vault/shared'
import type { Q } from './db.ts'
import { sha256hex } from './context.ts'

export const GENESIS_HASH = '0'.repeat(64)

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const obj = value as Record<string, unknown>
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(',')}}`
}

export function entryHash(prevHash: string, e: Omit<AuditEntryDTO, 'hash' | 'prevHash'>): string {
  return sha256hex(`${prevHash}|${stableStringify({ seq: e.seq, at: e.at, actor: e.actor, action: e.action, vaultId: e.vaultId, details: e.details })}`)
}

export interface AuditInput {
  actor: string
  action: string
  vaultId?: string | null
  details?: Record<string, unknown>
}

export async function appendAudit(q: Q, tenantId: string, at: Date, input: AuditInput): Promise<AuditEntryDTO> {
  const head = await q.query<{ seq: number; hash: string }>('select seq, hash from audit_log order by seq desc limit 1')
  const prev = head.rows[0]
  const entry = {
    seq: (prev?.seq ?? 0) + 1,
    at: at.toISOString(),
    actor: input.actor,
    action: input.action,
    vaultId: input.vaultId ?? null,
    details: input.details ?? {},
  }
  const prevHash = prev?.hash ?? GENESIS_HASH
  const hash = entryHash(prevHash, entry)
  await q.query(
    `insert into audit_log (tenant_id, seq, at, actor, action, vault_id, details, prev_hash, hash)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [tenantId, entry.seq, entry.at, entry.actor, entry.action, entry.vaultId, JSON.stringify(entry.details), prevHash, hash],
  )
  return { ...entry, prevHash, hash }
}

interface AuditRow {
  seq: number
  at: string
  actor: string
  action: string
  vault_id: string | null
  details: Record<string, unknown>
  prev_hash: string
  hash: string
}

export async function listAudit(q: Q, vaultId?: string): Promise<AuditEntryDTO[]> {
  const res = vaultId
    ? await q.query<AuditRow>('select * from audit_log where vault_id = $1 order by seq', [vaultId])
    : await q.query<AuditRow>('select * from audit_log order by seq')
  return res.rows.map((r) => ({
    seq: r.seq,
    at: r.at,
    actor: r.actor,
    action: r.action,
    vaultId: r.vault_id,
    details: r.details,
    prevHash: r.prev_hash,
    hash: r.hash,
  }))
}

export function verifyChain(entries: AuditEntryDTO[]): AuditVerifyDTO {
  let prev = GENESIS_HASH
  for (const [i, e] of entries.entries()) {
    if (e.seq !== i + 1 || e.prevHash !== prev || entryHash(prev, e) !== e.hash) {
      return { ok: false, entries: entries.length, brokenAtSeq: e.seq, headHash: null }
    }
    prev = e.hash
  }
  return { ok: true, entries: entries.length, brokenAtSeq: null, headHash: entries.length ? prev : null }
}
