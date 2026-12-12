import { useCallback, useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import QRCode from 'qrcode'
import { FirmKeyChangedError, checkFirmKey, getConfig, issueAndStorePacket, pinFirmKey, rotateRecoveryKey } from '@vault/client-core'
import { CATEGORIES, auditLabel, getCategory, type Asset, type AuditEntryDTO, type DeviceSessionDTO, type ReleaseCaseDTO } from '@vault/shared'
import { AssetForm } from '../components/AssetForm'
import { RecoveryKit } from '../components/RecoveryKit'
import { VaultHealth } from '../components/VaultHealth'
import { Passkeys } from '../components/Passkeys'
import { ExecutorChecklist } from '../components/ExecutorChecklist'
import { Schedule } from '../components/Schedule'
import { Alert, CaseBadge, VaultBadge, fmtDate, useAction } from '../components/ui'
import { api, offline, useSession } from '../lib/session'

// ---------------------------------------------------------------------------
// Vault dashboard
// ---------------------------------------------------------------------------

export function VaultHome() {
  const { vault, config, persist } = useSession()
  const [editing, setEditing] = useState<Asset | 'new' | null>(null)
  const location = useLocation()
  const [notice, setNotice] = useState<string | null>((location.state as { notice?: string } | null)?.notice ?? null)
  const [showSchedule, setShowSchedule] = useState(false)
  const firm = config!.features.thresholdRelease
  const payload = vault!.payload

  const save = async (asset: Asset) => {
    const exists = payload.assets.some((a) => a.id === asset.id)
    const assets = exists ? payload.assets.map((a) => (a.id === asset.id ? asset : a)) : [...payload.assets, asset]
    await persist({ ...payload, assets })
    setEditing(null)
    setNotice(`"${asset.title}" encrypted and saved (version ${vault!.version + 1}).`)
  }
  const remove = async (asset: Asset) => {
    if (!confirm(`Remove "${asset.title}" from your vault?`)) return
    await persist({ ...payload, assets: payload.assets.filter((a) => a.id !== asset.id) })
  }

  const total = payload.assets.reduce((n, a) => n + (Number((a.fields.estimatedValueAud ?? '').replace(/,/g, '')) || 0), 0)

  return (
    <div className="stack">
      {firm && <ReleaseAlerts />}
      {firm && <FirmKeyNotice />}
      <div className="row spread">
        <div>
          <h1>{payload.owner.displayName}'s vault</h1>
          <p className="muted small">
            Decrypted locally · version {vault!.version} · <VaultBadge status={vault!.status} />
          </p>
        </div>
        <div className="row">
          <button className="btn secondary" onClick={() => setShowSchedule((s) => !s)}>
            {showSchedule ? 'Hide' : 'Preview'} asset schedule
          </button>
          <Link className="btn secondary" to="/vault/setup">
            Guided setup
          </Link>
          <button className="btn" onClick={() => setEditing('new')} data-testid="add-asset">
            + Add asset
          </button>
        </div>
      </div>
      {notice && <Alert kind="ok">{notice}</Alert>}
      {firm && !vault!.packet && (
        <Alert kind="warn">
          You haven't created your <strong>Estate Recovery Packet</strong> yet. Without it, your executor can't open this vault. <Link to="/vault/packet">Create it →</Link>
        </Alert>
      )}
      {!editing && payload.assets.length > 0 && <VaultHealth />}
      {editing && <AssetForm initial={editing === 'new' ? undefined : editing} onSave={save} onCancel={() => setEditing(null)} />}
      {showSchedule && (
        <>
          <Schedule payload={payload} firmName={config!.name} deceasedName={payload.owner.displayName} />
          <ExecutorChecklist payload={payload} />
        </>
      )}

      <div className="grid grid-3">
        <div className="card">
          <div className="muted small">Assets recorded</div>
          <div className="stat" data-testid="asset-count">{payload.assets.length}</div>
        </div>
        <div className="card">
          <div className="muted small">Owner-estimated value</div>
          <div className="stat">AUD {total.toLocaleString('en-AU')}</div>
        </div>
        <div className="card">
          <div className="muted small">{firm ? 'Estate packet' : 'Release'}</div>
          <div className="stat" style={{ fontSize: '1.1rem' }}>
            {firm ? (vault!.packet ? `Issued ${fmtDate(vault!.packet.issuedAt)}` : 'Not issued') : 'Owner-only (no third-party release)'}
          </div>
        </div>
      </div>

      {payload.assets.length === 0 && !editing && (
        <div className="card">
          <h2>Start your map</h2>
          <p className="muted">Add bank and super accounts, exchange accounts and public wallet addresses, domains and businesses, online accounts, and where physical items are kept.</p>
          <p className="muted">Not sure where to begin? Answer five quick questions and we'll set up the basics for you.</p>
          <Link className="btn" to="/vault/setup">
            Start guided setup
          </Link>
        </div>
      )}

      {CATEGORIES.map((cat) => {
        const items = payload.assets.filter((a) => a.category === cat.id)
        if (!items.length) return null
        return (
          <section key={cat.id}>
            <div className="category-head">
              <h2>{cat.label}</h2>
              <span className="muted small">{items.length}</span>
            </div>
            <div className="grid grid-2">
              {items.map((a) => (
                <AssetCard key={a.id} asset={a} onEdit={() => setEditing(a)} onRemove={() => remove(a)} />
              ))}
            </div>
          </section>
        )
      })}
    </div>
  )
}

function AssetCard({ asset, onEdit, onRemove }: { asset: Asset; onEdit(): void; onRemove(): void }) {
  const cat = getCategory(asset.category)!
  return (
    <div className="asset" data-testid="asset-card">
      <div className="row spread">
        <h3>{asset.title}</h3>
        <div className="row">
          <button className="btn ghost sm" onClick={onEdit} aria-label={`Edit ${asset.title}`}>
            Edit
          </button>
          <button className="btn ghost sm" onClick={onRemove} aria-label={`Remove ${asset.title}`}>
            Remove
          </button>
        </div>
      </div>
      <dl>
        {cat.fields
          .filter((f) => asset.fields[f.key])
          .map((f) => (
            <FieldRow key={f.key} label={f.label} value={f.type === 'select' ? (f.options?.find((o) => o.value === asset.fields[f.key])?.label ?? asset.fields[f.key]!) : asset.fields[f.key]!} />
          ))}
      </dl>
    </div>
  )
}

function FieldRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  )
}

/**
 * Firm-key pinning (trust on first use). The fingerprint the owner accepted lives inside the encrypted
 * payload. If the server starts serving a different firm key, say so plainly before anything is sealed to it.
 */
function FirmKeyNotice() {
  const { vault, config, setVault } = useSession()
  const { busy, error, run } = useAction()
  const check = checkFirmKey(vault!.payload, config!)
  if (check?.state !== 'changed') return null
  return (
    <div className="alert warn" data-testid="firm-key-changed">
      <strong>{config!.name}'s encryption key has changed.</strong> You confirmed <span className="mono">{check.pinned}</span> on {fmtDate(check.pinnedAt)}; the key now
      on file is <span className="mono">{check.current}</span>. Firms rotate keys after staff changes, and your printed packet still works. Before you accept it, ask{' '}
      {config!.name} to confirm the new fingerprint by phone or in person.
      {error && <p>{error}</p>}
      <div className="row" style={{ marginTop: '0.5rem' }}>
        <button className="btn secondary sm" disabled={busy} onClick={() => run(async () => setVault(await pinFirmKey(api, vault!, config!)))}>
          The firm confirmed it: trust the new key
        </button>
      </div>
    </div>
  )
}

/** Owner-side alert: any release case on this vault, with an "I'm alive" cancel button. */
function ReleaseAlerts() {
  const [cases, setCases] = useState<ReleaseCaseDTO[]>([])
  const { reloadVault } = useSession()
  const { busy, error, run } = useAction()
  const load = useCallback(() => api.get<{ cases: ReleaseCaseDTO[] }>('/api/vault/release-cases').then((r) => setCases(r.cases)), [])
  useEffect(() => {
    load().catch(() => {})
  }, [load])
  const open = cases.filter((c) => c.status !== 'cancelled' && c.status !== 'completed')
  if (!open.length) return null
  return (
    <div className="alert error" data-testid="release-alert">
      <h2>⚠️ A release of your vault has been requested</h2>
      {error && <p>{error}</p>}
      {open.map((c) => (
        <div key={c.id} className="row spread" style={{ marginTop: '0.5rem' }}>
          <div>
            Executor <strong>{c.executorName}</strong> · <CaseBadge status={c.status} />
            {c.coolingOffEndsAt && c.status === 'cooling_off' && <> · escrow share releases {fmtDate(c.coolingOffEndsAt, true)}</>}
            {c.status === 'cooling_off_paused' && (
              <p className="small" data-testid="release-paused">
                Because you signed in, the escrow release is <strong>on hold</strong>. Cancel it if you're well. If you want your executor to proceed (for example you're
                unwell and asked them to), you can let it continue.
              </p>
            )}
          </div>
          {c.status === 'cooling_off_paused' && (
            <button
              className="btn secondary"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  if (!confirm('Let the release continue? Your executor will receive the escrow share when the cooling-off ends.')) return
                  await api.post(`/api/vault/release-cases/${c.id}/resume`)
                  await load()
                })
              }
            >
              Let it continue
            </button>
          )}
          <button
            className="btn danger"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await api.post(`/api/vault/release-cases/${c.id}/cancel`, { reason: 'Owner confirmed they are alive' })
                await load()
                await reloadVault()
              })
            }
          >
            I'm alive: cancel this release
          </button>
        </div>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Devices & recovery
// ---------------------------------------------------------------------------

export function Security() {
  const { vault, user, reloadVault } = useSession()
  const [keepOffline, setKeepOffline] = useState(offline.enabled())
  const [sessions, setSessions] = useState<DeviceSessionDTO[]>([])
  const [newKey, setNewKey] = useState<string | null>(null)
  const { busy, error, run } = useAction()
  const load = useCallback(() => api.get<{ sessions: DeviceSessionDTO[] }>('/api/sessions').then((r) => setSessions(r.sessions)), [])
  useEffect(() => {
    load().catch(() => {})
  }, [load])

  if (newKey) return <div className="narrow"><RecoveryKit recoveryKey={newKey} email={user!.email} onDone={() => setNewKey(null)} /></div>

  return (
    <div className="stack">
      <h1>Devices, passkeys &amp; recovery</h1>
      {error && <Alert kind="error">{error}</Alert>}
      <div className="card">
        <h2>Signed-in devices</h2>
        <p className="muted small">Each device downloads only ciphertext and decrypts it locally. If you lose a device, revoke it here.</p>
        <table>
          <thead>
            <tr>
              <th>Device</th>
              <th>Signed in</th>
              <th>Last active</th>
              <th><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {sessions.map((s) => (
              <tr key={s.id} data-testid="device-row">
                <td>
                  {s.deviceLabel} {s.current && <span className="badge ok">This device</span>}
                </td>
                <td>{fmtDate(s.createdAt, true)}</td>
                <td>{fmtDate(s.lastSeenAt, true)}</td>
                <td>
                  {!s.current && (
                    <button className="btn danger sm" disabled={busy} onClick={() => run(async () => { await api.del(`/api/sessions/${s.id}`); await load() })}>
                      Revoke
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Passkeys />
      <div className="card">
        <h2>Offline access on this device</h2>
        <p className="muted small">
          Keep the encrypted copy of your vault on this device so you can unlock and read it without a connection (for example, at a lawyer's office with no Wi-Fi).
          Only ciphertext and your wrapped keys are stored, the same as the server holds, and they're removed when you sign out. Don't turn this on for a shared
          computer.
        </p>
        <label className="check">
          <input
            type="checkbox"
            data-testid="offline-toggle"
            checked={keepOffline}
            onChange={(e) => {
              const on = e.target.checked
              setKeepOffline(on)
              if (!on) return offline.disable()
              offline.enable(user!)
              // Writes the current copy to the device.
              run(reloadVault).then(() => {
                if (!localStorage.getItem('dlv.offline.vault')) {
                  offline.disable()
                  setKeepOffline(false)
                }
              })
            }}
          />{' '}
          Keep an encrypted copy on this device for offline access
        </label>
      </div>
      <div className="card">
        <h2>Offline recovery key</h2>
        <p className="muted small">If you've lost your recovery kit, generate a new one. The old key stops working immediately.</p>
        <button className="btn secondary" disabled={busy} onClick={() => run(async () => setNewKey(await rotateRecoveryKey(api, vault!)))}>
          Generate a new recovery kit
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Estate packet (LAW_FIRM_WHITE_LABEL)
// ---------------------------------------------------------------------------

export function EstatePacket() {
  const { vault, config, setVault } = useSession()
  const [qr, setQr] = useState<string | null>(null)
  const { busy, error, run } = useAction()
  const packet = vault!.payload.estatePacket
  const stale = packet && vault!.packet && packet.shareSetId !== vault!.packet.shareSetId

  useEffect(() => {
    if (packet) QRCode.toDataURL(packet.shareA, { errorCorrectionLevel: 'M', margin: 1, width: 220 }).then(setQr)
  }, [packet])

  const [keyChange, setKeyChange] = useState<FirmKeyChangedError | null>(null)
  const issue = (acceptChangedFirmKey = false) =>
    run(async () => {
      try {
        setVault(await issueAndStorePacket(api, vault!, await getConfig(api), { acceptChangedFirmKey }))
        setKeyChange(null)
      } catch (e) {
        if (e instanceof FirmKeyChangedError) return setKeyChange(e)
        throw e
      }
    })

  return (
    <div className="stack">
      <div className="no-print">
        <h1>Estate Recovery Packet</h1>
        <p className="muted">
          Your vault key is split into <strong>three shares</strong>. Any two can rebuild it, and one alone reveals nothing.
        </p>
        <div className="grid grid-3">
          <div className="card">
            <h2 className="h3">Share A · your packet</h2>
            <p className="small muted">Printed below. Keep it with your original Will. Never uploaded.</p>
          </div>
          <div className="card">
            <h2 className="h3">Share B · {config!.name}</h2>
            <p className="small muted">Encrypted to the firm's key. Released only after the firm sights the Death Certificate and Will.</p>
          </div>
          <div className="card">
            <h2 className="h3">Share C · platform escrow</h2>
            <p className="small muted">Fallback if your packet is lost. Released only after a 14-day cooling-off with alerts to you.</p>
          </div>
        </div>
        {error && <Alert kind="error">{error}</Alert>}
        {!config!.firmKeysConfigured && <Alert kind="warn">{config!.name} hasn't finished setting up its firm keys yet, so packets can't be issued.</Alert>}
        {stale && <Alert kind="warn">The packet shown below is out of date. Issue a new one.</Alert>}
        {keyChange && (
          <Alert kind="warn">
            {config!.name}'s key changed from <span className="mono">{keyChange.pinned}</span> to <span className="mono">{keyChange.current}</span> since you last
            confirmed it. Ask the firm to confirm the new fingerprint before you seal a new Share B to it.{' '}
            <button className="btn secondary sm" onClick={() => issue(true)} disabled={busy}>
              Confirmed: issue with the new key
            </button>
          </Alert>
        )}
        {vault!.packet && !packet && (
          <Alert kind="warn">A packet was issued on {fmtDate(vault!.packet.issuedAt)}, but no copy is stored in this vault to reprint. If you've lost the printed page, reissue it.</Alert>
        )}
        <div className="row">
          <button className="btn" onClick={() => issue()} disabled={busy || !config!.firmKeysConfigured} data-testid="issue-packet">
            {busy ? 'Splitting key…' : vault!.packet ? 'Reissue packet (invalidates the old Share A)' : 'Create my estate packet'}
          </button>
          {packet && (
            <button className="btn secondary" onClick={() => window.print()}>
              Print packet
            </button>
          )}
        </div>
      </div>
      {packet && (
        <div className="card" data-testid="packet">
          <h2>Estate Recovery Packet · Share A</h2>
          <p>
            <strong>{vault!.payload.owner.displayName}</strong> · Digital Asset Vault at {config!.name} · issued {fmtDate(packet.issuedAt)}
          </p>
          <div className="row" style={{ alignItems: 'flex-start' }}>
            {qr && <img src={qr} alt="Share A QR code" width={180} height={180} />}
            <div style={{ flex: 1, minWidth: 260 }}>
              <div className="secret" data-testid="share-a">
                {packet.shareA}
              </div>
              <ol className="small">
                <li>Store this page with your original Will.</li>
                <li>After my death, my executor brings this page, the Certified Death Certificate and the Will to {config!.name}.</li>
                <li>The executor enters this code at the firm's recovery page. It is combined with the firm's share in their browser.</li>
              </ol>
              {packet.firmKeyFingerprint && (
                <p className="small">
                  Share B was sealed to {config!.name}'s key <span className="mono" data-testid="packet-firm-fingerprint">{packet.firmKeyFingerprint}</span>. Ask the firm to confirm it matches the fingerprint in their portal.
                </p>
              )}
              <p className="small muted">This share alone cannot open the vault. It contains no passwords, keys or seed phrases.</p>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Activity (LAW_FIRM_WHITE_LABEL): the owner's own slice of the audit chain
// ---------------------------------------------------------------------------

export function Activity() {
  const [entries, setEntries] = useState<AuditEntryDTO[] | null>(null)
  const { error, run } = useAction()
  useEffect(() => {
    run(async () => setEntries((await api.get<{ entries: AuditEntryDTO[] }>('/api/vault/audit')).entries))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const who = (actor: string) => {
    const [role, email] = actor.split(':')
    return role === 'owner' ? 'You' : role === 'executor' ? `Executor (${email})` : role?.startsWith('firm') ? `${email} (firm)` : role === 'platform' ? 'Platform' : actor
  }
  return (
    <div className="stack">
      <div>
        <h1>Activity</h1>
        <p className="muted">
          Everything recorded about your vault, including every time the firm touched your release case. Entries come from a tamper-evident hash chain. Nobody can see
          inside your vault from here: this is metadata only.
        </p>
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      <div className="card">
        <div className="table-wrap" tabIndex={0} role="region" aria-label="Activity log">
          <table data-testid="activity">
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>What</th>
              </tr>
            </thead>
            <tbody>
              {(entries ?? [])
                .slice()
                .reverse()
                .map((e) => (
                  <tr key={e.seq}>
                    <td className="small">{fmtDate(e.at, true)}</td>
                    <td className="small">{who(e.actor)}</td>
                    <td>
                      {auditLabel(e.action)}
                      {typeof e.details.device === 'string' && <span className="small muted"> · {e.details.device}</span>}
                    </td>
                  </tr>
                ))}
              {entries && !entries.length && (
                <tr>
                  <td colSpan={3} className="muted">
                    Nothing yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
