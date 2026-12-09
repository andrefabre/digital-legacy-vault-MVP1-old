import { useState, type ReactNode } from 'react'
import type { ReleaseCaseStatus, VaultStatus } from '@vault/shared'

export function Alert({ kind = 'info', children }: { kind?: 'info' | 'ok' | 'warn' | 'error'; children: ReactNode }) {
  return (
    <div className={`alert ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  )
}

export function Field({
  label,
  help,
  error,
  children,
}: {
  label: string
  help?: string
  error?: string
  children: ReactNode
}) {
  return (
    <div className={`field${error ? ' invalid' : ''}`}>
      <label>
        {label}
        {children}
      </label>
      {help && <div className="help">{help}</div>}
      {error && <div className="error">{error}</div>}
    </div>
  )
}

const CASE_LABEL: Record<ReleaseCaseStatus, [string, string]> = {
  awaiting_executor: ['Awaiting executor', 'info'],
  awaiting_verification: ['Awaiting verification', 'warn'],
  verified: ['Verified', 'info'],
  share_b_released: ['Share B released', 'ok'],
  share_c_pending_approval: ['Escrow: awaiting approval', 'warn'],
  cooling_off: ['Cooling-off', 'warn'],
  cooling_off_paused: ['On hold: owner signed in', 'danger'],
  share_c_released: ['Share C released', 'ok'],
  cancelled: ['Cancelled', 'danger'],
  completed: ['Completed', 'ok'],
}

export function CaseBadge({ status }: { status: ReleaseCaseStatus }) {
  const [label, kind] = CASE_LABEL[status]
  return <span className={`badge ${kind}`}>{label}</span>
}

const VAULT_LABEL: Record<VaultStatus, [string, string]> = {
  active: ['Active', 'info'],
  packet_issued: ['Packet issued', 'ok'],
  release_in_progress: ['Release in progress', 'warn'],
  released: ['Released', 'danger'],
}

export function VaultBadge({ status }: { status: VaultStatus | null }) {
  if (!status) return <span className="badge">No vault</span>
  const [label, kind] = VAULT_LABEL[status]
  return <span className={`badge ${kind}`}>{label}</span>
}

export function fmtDate(iso: string | null | undefined, withTime = false): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return withTime
    ? d.toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' })
    : d.toLocaleDateString('en-AU', { dateStyle: 'medium' })
}

/** Wraps an async action with busy/error state. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true)
    setError(null)
    try {
      return await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong')
      return undefined
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, setError, run }
}

export function download(filename: string, content: string, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
