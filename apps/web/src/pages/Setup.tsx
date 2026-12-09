/**
 * Guided setup (#18): one question per screen, quick picks, then a review of the assets it will
 * create. Everything runs in the browser; answers are validated by the anti-custody guardrail and
 * saved with a single encrypted write.
 */
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { INTERVIEW, draftsFromInterview, getCategory, type Asset, type InterviewAnswers } from '@vault/shared'
import { Alert, Field, useAction } from '../components/ui'
import { useSession } from '../lib/session'

type Choice = 'yes' | 'no' | null

export function GuidedSetup() {
  const { vault, persist } = useSession()
  const navigate = useNavigate()
  const [step, setStep] = useState(0)
  const [choices, setChoices] = useState<Choice[]>(INTERVIEW.map(() => null))
  const [answers, setAnswers] = useState<InterviewAnswers>({})
  const { busy, error, run } = useAction()

  const total = INTERVIEW.length
  const reviewing = step >= total

  const effectiveAnswers: InterviewAnswers = Object.fromEntries(
    INTERVIEW.filter((_, i) => choices[i] === 'yes').map((s) => [s.category, answers[s.category] ?? {}]),
  )
  const drafts = draftsFromInterview(effectiveAnswers)
  const blocked = drafts.filter((d) => d.errors.length > 0)

  const save = () =>
    run(async () => {
      const now = new Date().toISOString()
      const created: Asset[] = drafts.map((d) => ({
        id: crypto.randomUUID(),
        category: d.draft.category as Asset['category'],
        title: d.draft.title,
        fields: Object.fromEntries(Object.entries(d.draft.fields).filter((e): e is [string, string] => !!e[1])),
        createdAt: now,
        updatedAt: now,
      }))
      await persist({ ...vault!.payload, assets: [...vault!.payload.assets, ...created] })
      navigate('/vault', { state: { notice: `${created.length} asset${created.length === 1 ? '' : 's'} encrypted and saved. Add claim instructions to each when you can.` } })
    })

  if (reviewing) {
    return (
      <div className="narrow stack">
        <p className="muted small">Guided setup · review</p>
        <h1>Here's what we'll add</h1>
        {error && <Alert kind="error">{error}</Alert>}
        {drafts.length === 0 ? (
          <Alert kind="info">You didn't pick anything to add. You can go back, or add assets one at a time from your vault.</Alert>
        ) : (
          <div className="card">
            <ul className="health-list" data-testid="setup-drafts">
              {drafts.map((d, i) => (
                <li key={i} data-testid="setup-draft">
                  <strong>{d.draft.title}</strong> <span className="muted small">· {getCategory(d.draft.category)?.label}</span>
                  {d.errors.map((e, j) => (
                    <div key={j} className="small" style={{ color: 'var(--danger, #b91c1c)' }}>
                      {e.message}
                    </div>
                  ))}
                </li>
              ))}
            </ul>
            <p className="muted small">
              These start with the basics. Open each one afterwards to add claim instructions, partial account numbers or public wallet addresses. Nothing is sent until
              you save, and then only as ciphertext.
            </p>
          </div>
        )}
        {blocked.length > 0 && <Alert kind="error">Fix the answers flagged above: they look like secrets, which must never be stored here.</Alert>}
        <div className="row">
          <button className="btn ghost" onClick={() => setStep(total - 1)}>
            Back
          </button>
          <button className="btn" disabled={busy || drafts.length === 0 || blocked.length > 0} onClick={save}>
            {busy ? 'Encrypting…' : `Encrypt & save ${drafts.length} asset${drafts.length === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>
    )
  }

  const s = INTERVIEW[step]!
  const mine = answers[s.category] ?? {}
  const choice = choices[step]
  const setChoice = (c: Choice) => setChoices((cs) => cs.map((x, i) => (i === step ? c : x)))
  const toggle = (id: string, on: boolean) =>
    setAnswers((a) => {
      const next = { ...(a[s.category] ?? {}) }
      if (on) next[id] = next[id] ?? ''
      else delete next[id]
      return { ...a, [s.category]: next }
    })
  const setAnswer = (id: string, v: string) => setAnswers((a) => ({ ...a, [s.category]: { ...(a[s.category] ?? {}), [id]: v } }))
  const stepDrafts = choice === 'yes' ? draftsFromInterview({ [s.category]: mine }) : []
  const stepErrors = stepDrafts.flatMap((d) => d.errors)

  return (
    <div className="narrow stack">
      <div className="row spread">
        <p className="muted small" data-testid="setup-progress">
          Guided setup · question {step + 1} of {total}
        </p>
        <Link to="/vault" className="small">
          Exit
        </Link>
      </div>
      <div className="progress-bar" aria-hidden>
        <div style={{ width: `${(step / total) * 100}%` }} />
      </div>
      <div className="card stack">
        <h1 style={{ marginTop: 0 }}>{s.question}</h1>
        <p className="muted">{s.why}</p>
        <div className="row">
          <button className={`btn ${choice === 'yes' ? '' : 'secondary'}`} aria-pressed={choice === 'yes'} onClick={() => setChoice('yes')}>
            Yes
          </button>
          <button className={`btn ${choice === 'no' ? '' : 'secondary'}`} aria-pressed={choice === 'no'} onClick={() => setChoice('no')}>
            No / skip
          </button>
        </div>
        {choice === 'yes' && (
          <>
            <p className="small">Tick what applies:</p>
            <div className="chips">
              {s.picks.map((p) => (
                <label key={p.id} className={`chip${p.id in mine ? ' on' : ''}`}>
                  <input type="checkbox" checked={p.id in mine} onChange={(e) => toggle(p.id, e.target.checked)} />
                  {p.label}
                </label>
              ))}
            </div>
            {s.picks
              .filter((p) => p.id in mine)
              .map((p) => (
                <Field key={p.id} label={p.prompt} help={p.multiple ? 'Separate several with commas.' : undefined}>
                  <input name={`setup-${p.id}`} value={mine[p.id] ?? ''} placeholder={p.placeholder} onChange={(e) => setAnswer(p.id, e.target.value)} maxLength={300} />
                </Field>
              ))}
            {stepErrors.length > 0 && <Alert kind="error">{stepErrors[0]!.message}</Alert>}
          </>
        )}
      </div>
      <div className="row">
        <button className="btn ghost" disabled={step === 0} onClick={() => setStep(step - 1)}>
          Back
        </button>
        <button className="btn" disabled={choice === null || stepErrors.length > 0} onClick={() => setStep(step + 1)}>
          {step === total - 1 ? 'Review' : 'Next'}
        </button>
      </div>
    </div>
  )
}
