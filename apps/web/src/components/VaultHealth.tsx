import { Link } from 'react-router-dom'
import { markReviewed } from '@vault/client-core'
import { CATEGORIES, REVIEW_INTERVALS } from '@vault/shared'
import { api, useSession } from '../lib/session'
import { fmtDate, useAction } from './ui'

interface Check {
  ok: boolean
  label: string
  hint?: React.ReactNode
}

/** A short, honest picture of how useful this vault would be to an executor today. */
export function VaultHealth() {
  const { vault, config, setVault } = useSession()
  const { busy, error, run } = useAction()
  const v = vault!
  const assets = v.payload.assets
  const firm = config!.features.thresholdRelease
  const covered = new Set(assets.map((a) => a.category))
  const missingCats = CATEGORIES.filter((c) => !covered.has(c.id))
  const noInstructions = assets.filter((a) => !a.fields.claimInstructions?.trim())
  const unlocatedCrypto = assets.filter((a) => a.category === 'crypto' && a.fields.custodyType?.startsWith('self_custody') && !a.fields.hardwareLocation?.trim())
  const packetCurrent = !!v.packet && v.payload.estatePacket?.shareSetId === v.packet.shareSetId
  const due = v.review.nextReviewAt ? new Date(v.review.nextReviewAt).getTime() <= Date.now() : false

  const checks: Check[] = [
    {
      ok: assets.length > 0 && missingCats.length <= 2,
      label: `${covered.size} of ${CATEGORIES.length} kinds of asset recorded`,
      hint: missingCats.length ? `Nothing yet for: ${missingCats.map((c) => c.label.split(/[ &,]/)[0]).join(', ')}.` : undefined,
    },
    {
      ok: assets.length > 0 && noInstructions.length === 0,
      label: 'Every asset says how to claim it',
      hint: noInstructions.length ? `${noInstructions.length} without claim instructions (e.g. "${noInstructions[0]!.title}").` : undefined,
    },
    {
      ok: unlocatedCrypto.length === 0,
      label: 'Hardware and software wallets have a recorded location',
      hint: unlocatedCrypto.length ? `Add where "${unlocatedCrypto[0]!.title}" is kept. Where it is, never what it says.` : undefined,
    },
    ...(firm
      ? [{ ok: packetCurrent, label: 'Estate packet issued and current', hint: packetCurrent ? undefined : <Link to="/vault/packet">Issue your estate packet →</Link> }]
      : []),
    {
      ok: v.passkeys.length > 0,
      label: 'A passkey can unlock your vault',
      hint: v.passkeys.length ? undefined : <Link to="/vault/security">Add a passkey →</Link>,
    },
  ]
  const score = Math.round((checks.filter((c) => c.ok).length / checks.length) * 100)

  return (
    <div className={`card health${due ? ' due' : ''}`} data-testid="vault-health">
      <div className="row spread">
        <h2>Vault health</h2>
        <span className={`badge ${score === 100 ? 'ok' : score >= 60 ? 'info' : 'warn'}`} data-testid="health-score">
          {score}%
        </span>
      </div>
      <ul className="health-list">
        {checks.map((c) => (
          <li key={c.label} className={c.ok ? 'ok' : 'todo'}>
            <span aria-hidden>{c.ok ? '✓' : '○'}</span>
            <div>
              {c.label}
              {!c.ok && c.hint && <div className="small muted">{c.hint}</div>}
            </div>
          </li>
        ))}
      </ul>
      <div className="review-row" data-testid="review-row">
        <div>
          {due ? <strong>Time for your regular review.</strong> : <span>Next review {fmtDate(v.review.nextReviewAt)}</span>}
          <div className="small muted">
            Last reviewed {fmtDate(v.review.lastReviewedAt)}. New accounts, a new exchange, a moved hardware wallet? Your executor can only find what's here.
          </div>
        </div>
        <div className="row">
          <label className="small">
            Remind me every{' '}
            <select
              value={v.review.intervalMonths}
              name="reviewInterval"
              disabled={busy}
              onChange={(e) => run(async () => setVault(await markReviewed(api, v, Number(e.target.value))))}
            >
              {REVIEW_INTERVALS.map((m) => (
                <option key={m} value={m}>
                  {m} months
                </option>
              ))}
            </select>
          </label>
          <button className={`btn sm ${due ? '' : 'secondary'}`} disabled={busy} onClick={() => run(async () => setVault(await markReviewed(api, v)))} data-testid="mark-reviewed">
            Everything's up to date
          </button>
        </div>
      </div>
      {error && <p className="small" style={{ color: 'var(--danger)' }}>{error}</p>}
    </div>
  )
}
