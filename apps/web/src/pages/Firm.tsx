import { useCallback, useEffect, useState } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import { grantFirmKey, keyFingerprint, myStaffFingerprint, releaseShareB, rotateFirmKey, setupFirmKeys, unlockFirmAccess } from '@vault/client-core'
import {
  COOLING_OFF_DAYS,
  auditLabel,
  type AuditEntryDTO,
  type AuditVerifyDTO,
  type FirmClientDTO,
  type FirmKeyHistoryDTO,
  type InviteDTO,
  type ReleaseCaseDTO,
  type StaffDTO,
} from '@vault/shared'
import { Alert, CaseBadge, Field, VaultBadge, fmtDate, useAction } from '../components/ui'
import { api, useSession } from '../lib/session'

// ---------------------------------------------------------------------------
// Firm dashboard
// ---------------------------------------------------------------------------

export function FirmHome() {
  const { config, user } = useSession()
  const [clients, setClients] = useState<FirmClientDTO[]>([])
  const [invites, setInvites] = useState<InviteDTO[]>([])
  const [cases, setCases] = useState<ReleaseCaseDTO[]>([])
  const load = useCallback(async () => {
    const [c, i, r] = await Promise.all([
      api.get<{ clients: FirmClientDTO[] }>('/api/firm/clients'),
      api.get<{ invites: InviteDTO[] }>('/api/firm/invites'),
      api.get<{ cases: ReleaseCaseDTO[] }>('/api/firm/release-cases'),
    ])
    setClients(c.clients)
    setInvites(i.invites)
    setCases(r.cases)
  }, [])
  useEffect(() => {
    load().catch(() => {})
  }, [load])

  if (!user || user.role === 'owner') return <Navigate to="/" replace />

  return (
    <div className="stack">
      <div>
        <h1>{config!.name}: firm portal</h1>
        <p className="muted">
          Signed in as {user.displayName} ({user.role === 'firm_admin' ? 'Firm admin' : 'Staff'}). You see operational metadata only. Client vaults are
          end-to-end encrypted and the firm holds just one share of each key, which on its own reveals nothing.
        </p>
      </div>
      <FirmAccessBar />
      {!config!.firmKeysConfigured && <FirmKeySetup />}
      <div className="grid grid-3">
        <div className="card">
          <div className="muted small">Clients</div>
          <div className="stat">{clients.length}</div>
        </div>
        <div className="card">
          <div className="muted small">Estate packets issued</div>
          <div className="stat">{clients.filter((c) => c.packetIssuedAt).length}</div>
        </div>
        <div className="card">
          <div className="muted small">Open release cases</div>
          <div className="stat">{cases.filter((c) => c.status !== 'cancelled' && c.status !== 'completed').length}</div>
        </div>
      </div>
      <ClientsTable clients={clients} cases={cases} onChange={load} />
      <ReleaseCasesTable cases={cases} />
      <InvitePanel invites={invites} onChange={load} isAdmin={user.role === 'firm_admin'} />
      <StaffPanel />
      {config!.firmPublicKey && <FirmKeyPanel />}
      <AuditPanel />
    </div>
  )
}

/**
 * Firm users unlock their personal key with their password (at sign-in, or here after a reload).
 * Through it they open their grant of the firm key. Both stay in memory only.
 */
export function FirmAccessBar() {
  const { user, config, firmAccess, setFirmAccess } = useSession()
  const [password, setPassword] = useState('')
  const { busy, error, run } = useAction()
  if (firmAccess) {
    const mine = (
      <>
        Your key fingerprint: <span className="mono" data-testid="my-fingerprint">{myStaffFingerprint(firmAccess)}</span>
      </>
    )
    if (!config!.firmKeysConfigured) return <p className="small muted">{mine}</p>
    return firmAccess.firm ? (
      <p className="small muted" data-testid="firm-access-ok">
        🔓 Firm key unlocked in this browser for this session. {mine}
      </p>
    ) : (
      <Alert kind="warn">
        <span data-testid="firm-access-pending">You don't have access to the firm key yet.</span> Ask a firm admin to grant it, and read them this fingerprint in person
        or by phone so they know the key is really yours: <strong>{mine}</strong>
      </Alert>
    )
  }
  return (
    <form
      className="card row"
      style={{ alignItems: 'flex-end' }}
      data-testid="firm-unlock"
      onSubmit={(e) => {
        e.preventDefault()
        run(async () => {
          setFirmAccess(await unlockFirmAccess(api, password, user!))
          setPassword('')
        })
      }}
    >
      <div style={{ flex: 1, minWidth: 220 }}>
        <Field label="Unlock firm access" help="Your password decrypts your personal key in this browser. Needed to release shares or manage the firm key.">
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required name="unlockPassword" autoComplete="current-password" />
        </Field>
        {error && <Alert kind="error">{error}</Alert>}
      </div>
      <div className="field">
        <button className="btn" disabled={busy}>
          {busy ? 'Unlocking…' : 'Unlock'}
        </button>
      </div>
    </form>
  )
}

function FirmKeySetup() {
  const { user, firmAccess, setFirmAccess, reloadConfig } = useSession()
  const { busy, error, run } = useAction()
  if (user!.role !== 'firm_admin') return <Alert kind="warn">Your firm admin hasn't generated the firm key pair yet. Clients can't issue estate packets until they do.</Alert>
  return (
    <div className="card" data-testid="firm-key-setup">
      <h2>Set up the firm key pair</h2>
      <p className="muted small">
        A new X25519 key pair is generated <strong>in this browser</strong>. Clients seal their Share B to its public key. The private key is sealed to{' '}
        <strong>your personal key</strong> (which only your password unlocks) and, when you grant access, to each colleague's. There is no shared passphrase to
        leak, and access can be removed person by person.
      </p>
      {error && <Alert kind="error">{error}</Alert>}
      <button
        className="btn"
        disabled={busy || !firmAccess}
        onClick={() =>
          run(async () => {
            const firm = await setupFirmKeys(api, firmAccess!)
            setFirmAccess({ ...firmAccess!, firm })
            await reloadConfig()
          })
        }
      >
        {busy ? 'Generating…' : 'Generate firm keys'}
      </button>
      {!firmAccess && <p className="small muted">Unlock firm access above first.</p>}
    </div>
  )
}

function StaffPanel() {
  const { user, config, firmAccess } = useSession()
  const [staff, setStaff] = useState<StaffDTO[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const [granting, setGranting] = useState<StaffDTO | null>(null)
  const [fp, setFp] = useState('')
  const { busy, error, run } = useAction()
  const isAdmin = user!.role === 'firm_admin'
  const load = useCallback(() => api.get<{ staff: StaffDTO[] }>('/api/firm/staff').then((r) => setStaff(r.staff)), [])
  useEffect(() => {
    load().catch(() => {})
  }, [load, config?.firmPublicKey])
  return (
    <div className="card" data-testid="staff-panel">
      <h2>Firm users</h2>
      {error && <Alert kind="error">{error}</Alert>}
      {notice && <Alert kind="warn">{notice}</Alert>}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Role</th>
              <th>Firm key</th>
              <th>Last seen</th>
              {isAdmin && <th><span className="sr-only">Actions</span></th>}
            </tr>
          </thead>
          <tbody>
            {staff.map((u) => (
              <tr key={u.userId} data-testid="staff-row" className={u.deactivatedAt ? 'muted' : ''}>
                <td>
                  <strong>{u.displayName}</strong>
                  <div className="small muted">{u.email}</div>
                </td>
                <td>
                  <span className="badge">{u.role === 'firm_admin' ? 'admin' : 'staff'}</span>
                </td>
                <td>
                  {u.deactivatedAt ? (
                    <span className="badge danger">Deactivated {fmtDate(u.deactivatedAt)}</span>
                  ) : u.hasFirmKeyAccess ? (
                    <span className="badge ok">Has access</span>
                  ) : (
                    <span className="badge warn">No access</span>
                  )}
                </td>
                <td className="small">{fmtDate(u.lastSeenAt, true)}</td>
                {isAdmin && (
                  <td>
                    <div className="row" style={{ justifyContent: 'flex-end' }}>
                    {!u.deactivatedAt && !u.hasFirmKeyAccess && u.publicKey && (
                      <button
                        className="btn sm"
                        disabled={busy || !firmAccess?.firm}
                        title={firmAccess?.firm ? '' : 'Unlock firm access first'}
                        onClick={() => (setGranting(u), setFp(''))}
                      >
                        Grant access
                      </button>
                    )}
                    {u.userId !== user!.id &&
                      (u.deactivatedAt ? (
                        <button className="btn ghost sm" disabled={busy} onClick={() => run(async () => (await api.post(`/api/firm/staff/${u.userId}/reactivate`), await load()))}>
                          Reactivate
                        </button>
                      ) : (
                        <button
                          className="btn ghost sm"
                          disabled={busy}
                          onClick={() =>
                            run(async () => {
                              if (!confirm(`Deactivate ${u.displayName}? They are signed out everywhere and lose access to the firm key.`)) return
                              await api.post(`/api/firm/staff/${u.userId}/deactivate`)
                              setNotice(`${u.displayName} was deactivated. If they could have copied the firm key, rotate it below so their copy stops working.`)
                              await load()
                            })
                          }
                        >
                          Deactivate
                        </button>
                      ))}
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {granting && (
        <form
          className="card"
          data-testid="grant-form"
          style={{ marginTop: '1rem' }}
          onSubmit={(e) => {
            e.preventDefault()
            run(async () => {
              await grantFirmKey(api, firmAccess!.firm!, { userId: granting.userId, publicKey: granting.publicKey! }, fp)
              setGranting(null)
              await load()
            })
          }}
        >
          <h3>Grant firm-key access to {granting.displayName}</h3>
          <p className="small muted">
            Ask {granting.displayName} to read the fingerprint shown in <em>their</em> portal, in person or by phone. Don't copy it from this page: checking it is what
            stops a compromised server from swapping in its own key.
          </p>
          <Field label="Their key fingerprint">
            <input value={fp} onChange={(e) => setFp(e.target.value)} required name="grantFingerprint" className="mono" placeholder="XXXX-XXXX-XXXX" autoComplete="off" />
          </Field>
          <div className="row">
            <button className="btn" disabled={busy}>
              Confirm &amp; grant
            </button>
            <button type="button" className="btn ghost" onClick={() => setGranting(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  )
}

function FirmKeyPanel() {
  const { user, config, firmAccess, setFirmAccess, reloadConfig } = useSession()
  const [history, setHistory] = useState<FirmKeyHistoryDTO[]>([])
  const { busy, error, run } = useAction()
  const [done, setDone] = useState<string | null>(null)
  const load = useCallback(() => api.get<{ history: FirmKeyHistoryDTO[] }>('/api/firm/keys').then((r) => setHistory(r.history)), [])
  useEffect(() => {
    load().catch(() => {})
  }, [load, config?.firmPublicKey])
  return (
    <div className="card">
      <h2>Firm key</h2>
      <p className="small muted" data-testid="firm-key-fingerprint">
        Current fingerprint: <span className="mono">{keyFingerprint(config!.firmPublicKey!)}</span>. It should match the fingerprint printed on clients' estate packets.
      </p>
      {done && <Alert kind="ok">{done}</Alert>}
      {error && <Alert kind="error">{error}</Alert>}
      {history.length > 1 && (
        <ul className="small muted">
          {history.map((h) => (
            <li key={h.fingerprint}>
              <span className="mono">{h.fingerprint}</span>: created {fmtDate(h.createdAt)}
              {h.retiredAt ? `, retired ${fmtDate(h.retiredAt)}` : ' (current)'}
            </li>
          ))}
        </ul>
      )}
      {user!.role === 'firm_admin' && (
        <>
          <p className="small muted">
            Rotating generates a new key pair in this browser and reseals every client's Share B to it. Only you hold the new key afterwards: re-grant colleagues one by
            one, confirming their fingerprints. Clients' printed packets keep working, and clients see a notice that the firm key changed.
          </p>
          <button
            className="btn secondary"
            data-testid="rotate-firm-key"
            disabled={busy || !firmAccess?.firm}
            onClick={() =>
              run(async () => {
                if (!confirm('Rotate the firm key now?')) return
                const firm = await rotateFirmKey(api, firmAccess!)
                setFirmAccess({ ...firmAccess!, firm })
                await reloadConfig()
                setDone(`Rotated. New fingerprint: ${keyFingerprint(firm.publicKey)}. Re-grant colleagues under Firm users.`)
              })
            }
          >
            {busy ? 'Rotating…' : 'Rotate firm key'}
          </button>
        </>
      )}
    </div>
  )
}

function ClientsTable({ clients, cases, onChange }: { clients: FirmClientDTO[]; cases: ReleaseCaseDTO[]; onChange(): void }) {
  const [opening, setOpening] = useState<FirmClientDTO | null>(null)
  const [executorName, setExecutorName] = useState('')
  const [executorEmail, setExecutorEmail] = useState('')
  const [created, setCreated] = useState<{ case: ReleaseCaseDTO } | null>(null)
  const { busy, error, run } = useAction()
  return (
    <div className="card">
      <h2>Clients</h2>
      {created && (
        <Alert kind="ok">
          Release case opened for <strong>{created.case.ownerName}</strong>. The one-time case code went <strong>only</strong> to the executor's email ({created.case.executorEmail}). Firm staff never see it.{' '}
          <span className="small">The client was also alerted and can cancel if they're alive. <Link to={`/firm/cases/${created.case.id}`}>Open case →</Link></span>
        </Alert>
      )}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Client</th>
              <th>Vault</th>
              <th>Packet issued</th>
              <th>Last reviewed</th>
              <th>Last seen</th>
              <th><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {clients.map((c) => {
              const openCase = cases.find((rc) => rc.vaultId === c.vaultId && rc.status !== 'cancelled' && rc.status !== 'completed')
              return (
                <tr key={c.userId} data-testid="client-row">
                  <td>
                    <strong>{c.displayName}</strong>
                    <div className="small muted">{c.email}</div>
                  </td>
                  <td>
                    <VaultBadge status={c.vaultStatus} />
                  </td>
                  <td>{fmtDate(c.packetIssuedAt)}</td>
                  <td>{fmtDate(c.lastReviewedAt)}</td>
                  <td>{fmtDate(c.lastSeenAt, true)}</td>
                  <td>
                    {openCase ? (
                      <Link to={`/firm/cases/${openCase.id}`}>View case</Link>
                    ) : (
                      c.packetIssuedAt && (
                        <button className="btn secondary sm" onClick={() => setOpening(c)}>
                          Open release case
                        </button>
                      )
                    )}
                  </td>
                </tr>
              )
            })}
            {!clients.length && (
              <tr>
                <td colSpan={6} className="muted">
                  No clients yet. Invite one below.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {opening && (
        <form
          className="card"
          style={{ marginTop: '1rem' }}
          onSubmit={(e) => {
            e.preventDefault()
            run(async () => {
              const res = await api.post<{ case: ReleaseCaseDTO }>('/api/firm/release-cases', {
                vaultId: opening.vaultId,
                executorName,
                executorEmail,
              })
              setCreated(res)
              setOpening(null)
              setExecutorName('')
              setExecutorEmail('')
              onChange()
            })
          }}
        >
          <h3>Open a pre-probate release case for {opening.displayName}</h3>
          <p className="small muted">Do this when an executor reports the client's death. Nothing is released until you verify the Death Certificate and Will.</p>
          {error && <Alert kind="error">{error}</Alert>}
          <div className="grid grid-2">
            <Field label="Executor name">
              <input value={executorName} onChange={(e) => setExecutorName(e.target.value)} required name="executorName" />
            </Field>
            <Field label="Executor email">
              <input type="email" value={executorEmail} onChange={(e) => setExecutorEmail(e.target.value)} required name="executorEmail" />
            </Field>
          </div>
          <div className="row">
            <button className="btn" disabled={busy}>
              Open case &amp; email executor
            </button>
            <button type="button" className="btn ghost" onClick={() => setOpening(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  )
}

function ReleaseCasesTable({ cases }: { cases: ReleaseCaseDTO[] }) {
  if (!cases.length) return null
  return (
    <div className="card">
      <h2>Release cases</h2>
      <table>
        <thead>
          <tr>
            <th>Client</th>
            <th>Executor</th>
            <th>Status</th>
            <th>Opened</th>
            <th><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {cases.map((c) => (
            <tr key={c.id}>
              <td>{c.ownerName}</td>
              <td>
                {c.executorName}
                <div className="small muted">{c.executorEmail}</div>
              </td>
              <td>
                <CaseBadge status={c.status} />
              </td>
              <td>{fmtDate(c.createdAt)}</td>
              <td>
                <Link to={`/firm/cases/${c.id}`}>Manage</Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function InvitePanel({ invites, onChange, isAdmin }: { invites: InviteDTO[]; onChange(): void; isAdmin: boolean }) {
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [role, setRole] = useState('owner')
  const [last, setLast] = useState<{ code: string; link: string } | null>(null)
  const { busy, error, run } = useAction()
  return (
    <div className="card">
      <h2>Invitations</h2>
      {error && <Alert kind="error">{error}</Alert>}
      {last && (
        <Alert kind="ok">
          Invite sent (see the dev mailbox). Link: <a href={last.link} data-testid="invite-link">{last.link}</a>
        </Alert>
      )}
      <form
        className="row"
        style={{ alignItems: 'flex-end' }}
        onSubmit={(e) => {
          e.preventDefault()
          run(async () => {
            setLast(await api.post<{ code: string; link: string }>('/api/firm/invites', { email, displayName: name, role }))
            setEmail('')
            setName('')
            onChange()
          })
        }}
      >
        <div style={{ flex: 1, minWidth: 180 }}>
          <Field label="Name">
            <input value={name} onChange={(e) => setName(e.target.value)} required name="inviteName" />
          </Field>
        </div>
        <div style={{ flex: 1, minWidth: 200 }}>
          <Field label="Email">
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required name="inviteEmail" />
          </Field>
        </div>
        {isAdmin && (
          <div style={{ minWidth: 150 }}>
            <Field label="Role">
              <select value={role} onChange={(e) => setRole(e.target.value)} name="inviteRole">
                <option value="owner">Client</option>
                <option value="firm_staff">Staff</option>
              </select>
            </Field>
          </div>
        )}
        <div className="field">
          <button className="btn" disabled={busy}>
            Send invite
          </button>
        </div>
      </form>
      <table>
        <tbody>
          {invites.map((i) => (
            <tr key={i.id}>
              <td>{i.displayName}</td>
              <td className="small">{i.email}</td>
              <td>
                <span className="badge">{i.role === 'owner' ? 'client' : i.role.replace('firm_', '')}</span>
              </td>
              <td className="small">{i.acceptedAt ? `Joined ${fmtDate(i.acceptedAt)}` : `Invited ${fmtDate(i.createdAt)}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function AuditPanel() {
  const [entries, setEntries] = useState<AuditEntryDTO[]>([])
  const [verify, setVerify] = useState<AuditVerifyDTO | null>(null)
  useEffect(() => {
    api.get<{ entries: AuditEntryDTO[] }>('/api/firm/audit').then((r) => setEntries(r.entries)).catch(() => {})
  }, [])
  return (
    <div className="card">
      <div className="row spread">
        <h2>Audit log (hash-chained)</h2>
        <button className="btn secondary sm" onClick={() => api.get<AuditVerifyDTO>('/api/firm/audit/verify').then(setVerify)} data-testid="verify-audit">
          Verify chain
        </button>
      </div>
      {verify &&
        (verify.ok ? (
          <Alert kind="ok">Chain intact: {verify.entries} entries, head {verify.headHash?.slice(0, 16)}…</Alert>
        ) : (
          <Alert kind="error">Chain broken at entry #{verify.brokenAtSeq}. The log has been tampered with.</Alert>
        ))}
      <AuditTable entries={entries.slice(-15).reverse()} />
    </div>
  )
}

function AuditTable({ entries }: { entries: AuditEntryDTO[] }) {
  return (
    <div className="table-wrap" tabIndex={0} role="region" aria-label="Audit log">
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>When</th>
            <th>Actor</th>
            <th>Action</th>
            <th>Hash</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.seq}>
              <td>{e.seq}</td>
              <td className="small">{fmtDate(e.at, true)}</td>
              <td className="small">{e.actor}</td>
              <td>{auditLabel(e.action)}</td>
              <td className="mono small">{e.hash.slice(0, 12)}…</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Release case detail
// ---------------------------------------------------------------------------

interface CaseDetail {
  case: ReleaseCaseDTO
  executorPublicKey: string | null
  audit: AuditEntryDTO[]
}

export function FirmCase() {
  const { id } = useParams()
  const { user, firmAccess } = useSession()
  const [detail, setDetail] = useState<CaseDetail | null>(null)
  const [dc, setDc] = useState('')
  const [will, setWill] = useState('')
  const [dcSighted, setDcSighted] = useState(false)
  const [willOk, setWillOk] = useState(false)
  const [fingerprint, setFingerprint] = useState('')
  const [reason, setReason] = useState('')
  const { busy, error, run } = useAction()
  const load = useCallback(() => api.get<CaseDetail>(`/api/firm/release-cases/${id}`).then(setDetail), [id])
  useEffect(() => {
    load().catch(() => {})
  }, [load])
  if (!detail) return <p>Loading…</p>
  const c = detail.case
  const closed = c.status === 'cancelled' || c.status === 'completed'

  const steps: [string, boolean][] = [
    ['Case opened, executor emailed, client alerted', true],
    ['Executor opened the recovery link on their device', c.executorKeyBound],
    ['Death Certificate and Will verified by the firm', !!c.verifiedAt],
    ['Share B released to the executor', !!c.shareBReleasedAt],
    ['Executor decrypted the asset schedule', !!c.completedAt],
  ]

  return (
    <div className="stack">
      <Link to="/firm">← Firm portal</Link>
      <div className="row spread">
        <h1>Release case: estate of {c.ownerName}</h1>
        <CaseBadge status={c.status} />
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      {c.status === 'cancelled' && <Alert kind="error">Cancelled {fmtDate(c.cancelledAt, true)}: {c.cancelReason}</Alert>}
      {c.status === 'cooling_off_paused' && (
        <Alert kind="error">
          <strong>On hold since {fmtDate(c.coolingOffPausedAt, true)}: the client signed in during the cooling-off.</strong> Contact them. Only they can let it continue. If
          someone else used their password, cancel this case and open a new one.
        </Alert>
      )}
      <div className="grid grid-2">
        <div className="card">
          <h2>Progress</h2>
          <ul className="timeline">
            {steps.map(([label, done], i) => (
              <li key={i} className={done ? 'done' : steps.findIndex(([, d]) => !d) === i ? 'current' : ''}>
                <span className="dot" />
                {label}
              </li>
            ))}
          </ul>
          <p className="small muted" style={{ marginTop: '0.75rem' }}>
            Executor: {c.executorName} ({c.executorEmail})<br />
            {c.verifiedAt && (
              <>
                Verified by {c.verifiedBy} on {fmtDate(c.verifiedAt, true)}. DC ref {c.deathCertificateRef}, Will ref {c.willRef}
                <br />
              </>
            )}
            {c.createdBy && <>Opened by {c.createdBy}<br /></>}
            {c.shareCRequestedAt && (
              <>
                Escrow (Share C) requested by {c.shareCRequestedBy} on {fmtDate(c.shareCRequestedAt, true)} ({c.shareCReason})
                <br />
              </>
            )}
            {c.shareCApprovedAt && (
              <>
                Approved by {c.shareCApprovedBy} on {fmtDate(c.shareCApprovedAt, true)}; cooling-off ends {fmtDate(c.coolingOffEndsAt, true)}
                {c.shareCReleasedAt && `; released ${fmtDate(c.shareCReleasedAt, true)}`}
              </>
            )}
          </p>
        </div>

        {!closed && (
          <div className="card stack">
            {!c.executorKeyBound && <Alert kind="info">Waiting for the executor to open their recovery link. Their browser generates the key that the shares are sealed to.</Alert>}
            {c.executorKeyBound && !c.verifiedAt && (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  run(async () => {
                    await api.post(`/api/firm/release-cases/${c.id}/verify`, { deathCertificateRef: dc, willRef: will, deathCertificateSighted: dcSighted, willUnrevokedConfirmed: willOk, executorKeyFingerprint: fingerprint })
                    await load()
                  })
                }}
              >
                <h2>1. Verify documents</h2>
                <Field label="Certified Death Certificate reference">
                  <input value={dc} onChange={(e) => setDc(e.target.value)} required name="dcRef" placeholder="e.g. WA BDM registration no." />
                </Field>
                <Field label="Will reference">
                  <input value={will} onChange={(e) => setWill(e.target.value)} required name="willRef" placeholder="e.g. Will dated 1 March 2024, safe custody #88" />
                </Field>
                <Field label="Executor's device fingerprint" help="Ask the executor to read it from their recovery page. It confirms the shares will be sealed to their device.">
                  <input value={fingerprint} onChange={(e) => setFingerprint(e.target.value)} required name="fingerprint" className="mono" placeholder="XXXX-XXXX-XXXX" autoComplete="off" />
                </Field>
                <label className="check">
                  <input type="checkbox" checked={dcSighted} onChange={(e) => setDcSighted(e.target.checked)} name="dcSighted" />I have sighted the original
                  Certified Death Certificate.
                </label>
                <label className="check">
                  <input type="checkbox" checked={willOk} onChange={(e) => setWillOk(e.target.checked)} name="willOk" />I have confirmed this is the last
                  unrevoked Will and the executor is named in it.
                </label>
                <button className="btn" disabled={busy || !dcSighted || !willOk}>
                  Record verification
                </button>
              </form>
            )}
            {c.verifiedAt && !c.shareBReleasedAt && (
              <div>
                <h2>2. Release the firm's share (Share B)</h2>
                <p className="small muted">
                  The firm key, unlocked in this browser with your password, opens Share B and reseals it to the executor's device key. The server never sees it in the
                  clear.
                </p>
                {!firmAccess ? (
                  <FirmAccessBar />
                ) : !firmAccess.firm ? (
                  <Alert kind="warn">You don't have access to the firm key. Ask a firm admin to grant it.</Alert>
                ) : (
                  <button className="btn" disabled={busy} onClick={() => run(async () => (await releaseShareB(api, c.id, firmAccess.firm!), await load()))}>
                    {busy ? 'Releasing…' : 'Release Share B to executor'}
                  </button>
                )}
              </div>
            )}
            {c.verifiedAt && !c.shareCRequestedAt && user!.role === 'firm_admin' && c.createdBy !== user!.email && (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  run(async () => {
                    await api.post(`/api/firm/release-cases/${c.id}/request-share-c`, { reason })
                    await load()
                  })
                }}
              >
                <h3>Packet lost? Request the escrow share (Share C)</h3>
                <p className="small muted">
                  A second firm user must approve. Then a {COOLING_OFF_DAYS}-day cooling-off starts: the client is alerted, and signing in puts it on hold. Afterwards the
                  platform releases Share C to the executor, who combines it with Share B.
                </p>
                <Field label="Reason">
                  <input value={reason} onChange={(e) => setReason(e.target.value)} name="shareCReason" placeholder="Estate Recovery Packet not found" />
                </Field>
                <button className="btn secondary" disabled={busy}>
                  Request Share C
                </button>
              </form>
            )}
            {c.status === 'share_c_pending_approval' &&
              (c.shareCRequestedBy === user!.email ? (
                <Alert kind="info">Waiting for a second firm user to approve your escrow request.</Alert>
              ) : (
                <div>
                  <h3>Approve the escrow request</h3>
                  <p className="small muted">
                    {c.shareCRequestedBy} asked for Share C: <em>{c.shareCReason}</em>. Approving starts the {COOLING_OFF_DAYS}-day cooling-off and alerts the client.
                  </p>
                  <button
                    className="btn secondary"
                    disabled={busy}
                    onClick={() => run(async () => (await api.post(`/api/firm/release-cases/${c.id}/approve-share-c`), await load()))}
                  >
                    Approve &amp; start cooling-off
                  </button>
                </div>
              ))}
            <button
              className="btn ghost"
              onClick={() =>
                run(async () => {
                  if (!confirm('Cancel this release case?')) return
                  await api.post(`/api/firm/release-cases/${c.id}/cancel`, { reason: 'Cancelled by firm' })
                  await load()
                })
              }
            >
              Cancel case
            </button>
          </div>
        )}
      </div>
      <div className="card">
        <h2>Chain of custody for this vault</h2>
        <AuditTable entries={detail.audit.slice().reverse()} />
      </div>
    </div>
  )
}
