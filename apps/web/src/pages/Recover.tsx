/**
 * Executor recovery. The executor's browser holds an ephemeral X25519 key
 * (localStorage on this device). Released shares arrive sealed to it, and
 * reconstruction and decryption happen right here, in memory.
 */
import { useCallback, useEffect, useState } from 'react'
import {
  claimCase,
  deserializeKeyPair,
  fetchCase,
  generateKeyPair,
  reconstructAndDecrypt,
  serializeKeyPair,
  type KeyPair,
} from '@vault/client-core'
import type { ExecutorCaseView, VaultPayload } from '@vault/shared'
import { Schedule } from '../components/Schedule'
import { Alert, CaseBadge, Field, fmtDate, useAction } from '../components/ui'
import { api } from '../lib/session'

const CURRENT = 'dlv.exec.current'
const keyFor = (code: string) => `dlv.exec.key.${code.toUpperCase().replace(/[^0-9A-Z]/g, '')}`

export function Recover() {
  const [code, setCode] = useState<string>(() => {
    const fromUrl = new URLSearchParams(location.search).get('code')
    if (fromUrl) {
      localStorage.setItem(CURRENT, fromUrl)
      history.replaceState(null, '', '/recover') // keep the bearer code out of history/referrers
      return fromUrl
    }
    return localStorage.getItem(CURRENT) ?? ''
  })
  const [kp, setKp] = useState<KeyPair | null>(null)
  const [view, setView] = useState<ExecutorCaseView | null>(null)
  const [shareA, setShareA] = useState('')
  const [result, setResult] = useState<{ payload: VaultPayload; path: string } | null>(null)
  const { busy, error, run } = useAction()

  const start = useCallback(
    (caseCode: string) =>
      run(async () => {
        // Persist the device key *before* claiming, so a repeated call (StrictMode, refresh) reuses it.
        const stored = localStorage.getItem(keyFor(caseCode))
        const pair = stored ? deserializeKeyPair(stored) : generateKeyPair()
        if (!stored) localStorage.setItem(keyFor(caseCode), serializeKeyPair(pair))
        localStorage.setItem(CURRENT, caseCode.trim())
        const v = await claimCase(api, caseCode.trim(), pair)
        setKp(pair)
        setView(v)
      }),
    [run],
  )

  useEffect(() => {
    if (code && !kp) start(code)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Poll for status changes while waiting.
  useEffect(() => {
    if (!view || result) return
    const t = setInterval(() => fetchCase(api).then(setView).catch(() => {}), 4000)
    return () => clearInterval(t)
  }, [view, result])

  const decrypt = (withShareA: boolean) =>
    run(async () => {
      const fresh = await fetchCase(api)
      setView(fresh)
      const r = await reconstructAndDecrypt(fresh, kp!, withShareA ? shareA : undefined)
      setResult(r)
      await api.post('/api/recover/case/events', { event: 'vault_decrypted', path: r.path })
    })

  if (result && view) {
    return (
      <div className="stack">
        <Alert kind="ok">
          Vault reconstructed in this browser using <strong>Share {result.path}</strong>. The key existed only in memory and has been wiped. Nothing
          decrypted was sent to the server.
        </Alert>
        <Schedule
          payload={result.payload}
          firmName={view.firmName}
          deceasedName={view.ownerName}
          onExport={(kind) => api.post('/api/recover/case/events', { event: kind === 'csv' ? 'schedule_exported_csv' : 'schedule_printed' }).catch(() => {})}
        />
        <div className="card no-print">
          <h2>Next steps after the Grant of Probate</h2>
          <p className="small">
            Use each asset's <em>claim instructions</em> to contact the institution through its official deceased-estates channel. For self-custody crypto,
            the schedule tells you where hardware and backups are physically kept. Engage a specialist to transfer funds. The vault never held keys or
            seed phrases.
          </p>
        </div>
      </div>
    )
  }

  if (!view) {
    return (
      <div className="narrow card">
        <h1>Executor access</h1>
        <p className="muted">Enter the case code the firm sent you. This browser generates a private device key, and every share is sealed to it.</p>
        {error && <Alert kind="error">{error}</Alert>}
        <form
          onSubmit={(e) => {
            e.preventDefault()
            start(code)
          }}
        >
          <Field label="Case code">
            <input value={code} onChange={(e) => setCode(e.target.value)} required className="mono" name="caseCode" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX" />
          </Field>
          <button className="btn block" disabled={busy}>
            {busy ? 'Connecting…' : 'Start'}
          </button>
        </form>
      </div>
    )
  }

  const shareB = !!view.shareBForExecutor
  const shareC = !!view.shareCForExecutor
  return (
    <div className="stack">
      <div className="row spread">
        <div>
          <h1>Estate of {view.ownerName}</h1>
          <p className="muted">
            {view.firmName} · executor {view.executorName}
          </p>
        </div>
        <CaseBadge status={view.status} />
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      {view.executorKeyFingerprint && view.status !== 'cancelled' && !shareB && !shareC && (
        <div className="card">
          <h2>Your device fingerprint</h2>
          <div className="secret" data-testid="device-fingerprint" style={{ fontSize: '1.4rem', textAlign: 'center' }}>
            {view.executorKeyFingerprint}
          </div>
          <p className="small muted" style={{ marginTop: '0.5rem' }}>
            Read this out (or show this screen) to {view.firmName} when you present the documents. The firm types it in to confirm the shares go to <em>your</em> device and not to someone who intercepted your link.
          </p>
        </div>
      )}
      <Alert kind="info">
        Use this same browser on this device until you finish. Your device key is stored here, and clearing site data means the firm must reissue the case.
      </Alert>
      {view.status === 'cancelled' && <Alert kind="error">This release case was cancelled.</Alert>}
      {(view.status === 'awaiting_verification' || view.status === 'awaiting_executor') && (
        <div className="card">
          <h2>Waiting for verification</h2>
          <p>Bring the <strong>Certified Death Certificate</strong> and the <strong>original Will</strong> to {view.firmName}. After verifying them, the firm releases its share to this browser.</p>
        </div>
      )}
      {view.status === 'verified' && !shareB && (
        <div className="card">
          <h2>Verified</h2>
          <p>The firm has verified the documents and will release its share shortly.</p>
        </div>
      )}
      {view.status === 'cooling_off' && !shareC && (
        <Alert kind="warn">
          The platform escrow share (Share C) is in a 14-day cooling-off, ending <strong>{fmtDate(view.coolingOffEndsAt, true)}</strong>. If you have the
          printed packet, you don't need to wait: enter Share A below.
        </Alert>
      )}
      {shareB && !shareC && view.status !== 'cancelled' && (
        <div className="card" data-testid="enter-share-a">
          <h2>Enter Share A from the Estate Recovery Packet</h2>
          <p className="small muted">The firm's share (B) has arrived. Type or paste the code printed in the packet (it starts with DLV1-A-). It is combined with Share B here in your browser.</p>
          <Field label="Share A">
            <textarea value={shareA} onChange={(e) => setShareA(e.target.value)} className="mono" name="shareA" placeholder="DLV1-A-…" />
          </Field>
          <button className="btn" disabled={busy || !shareA.trim()} onClick={() => decrypt(true)}>
            {busy ? 'Reconstructing…' : 'Open the asset schedule'}
          </button>
          <p className="small muted" style={{ marginTop: '0.75rem' }}>
            No packet? Ask {view.firmName} to request the escrow share. It is released after a 14-day cooling-off.
          </p>
        </div>
      )}
      {shareC && view.status !== 'cancelled' && (
        <div className="card">
          <h2>Escrow share released</h2>
          <p>The cooling-off ended without objection. The firm's share and the escrow share can now be combined in this browser.</p>
          <button className="btn" disabled={busy} onClick={() => decrypt(false)} data-testid="decrypt-bc">
            {busy ? 'Reconstructing…' : 'Open the asset schedule (Share B + C)'}
          </button>
        </div>
      )}
    </div>
  )
}

export function DevMailbox() {
  const [mail, setMail] = useState<{ id: string; tenantSlug: string; to: string; subject: string; body: string; createdAt: string }[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const load = () => fetch('/api/dev/mailbox', { headers: { 'x-dev-tools': '1' } }).then((r) => r.json()).then((j) => setMail(j.mail ?? []))
  useEffect(() => {
    load()
  }, [])
  const linkify = (text: string) =>
    text.split(/(https?:\/\/\S+)/g).map((part, i) =>
      /^https?:\/\//.test(part) ? (
        <a key={i} href={part}>
          {part}
        </a>
      ) : (
        part
      ),
    )
  return (
    <div className="stack">
      <div className="row spread">
        <h1>Dev mailbox</h1>
        <button className="btn secondary" onClick={load}>
          Refresh
        </button>
      </div>
      <p className="muted small">Every email the app would send (invites, release alerts, cooling-off warnings), across all tenants. Local testing only.</p>
      {mail.map((m) => (
        <div key={m.id} className="card" data-testid="mail">
          <div className="row spread" style={{ cursor: 'pointer' }} onClick={() => setOpen(open === m.id ? null : m.id)}>
            <div>
              <span className="badge info">{m.tenantSlug}</span> <strong>{m.subject}</strong>
              <div className="small muted">
                to {m.to} · {fmtDate(m.createdAt, true)}
              </div>
            </div>
            <span>{open === m.id ? '▾' : '▸'}</span>
          </div>
          {open === m.id && <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', marginTop: '0.75rem' }}>{linkify(m.body)}</pre>}
        </div>
      ))}
      {!mail.length && <p className="muted">No mail yet.</p>}
    </div>
  )
}
