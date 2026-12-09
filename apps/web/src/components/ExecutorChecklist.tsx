import { useEffect, useState } from 'react'
import { executorChecklist, type VaultPayload } from '@vault/shared'

interface Props {
  payload: VaultPayload
  /** Where ticks are remembered (this device only). Omit for a read-only preview. */
  storageKey?: string
}

/**
 * Practical next steps for the executor, one section per asset. Ticks are stored only in this browser:
 * the checklist is derived from the decrypted vault, so it never goes back to the server.
 */
export function ExecutorChecklist({ payload, storageKey }: Props) {
  const sections = executorChecklist(payload)
  const [done, setDone] = useState<Record<string, boolean>>(() => {
    if (!storageKey) return {}
    try {
      return JSON.parse(localStorage.getItem(storageKey) ?? '{}')
    } catch {
      return {}
    }
  })
  useEffect(() => {
    if (storageKey) localStorage.setItem(storageKey, JSON.stringify(done))
  }, [done, storageKey])
  const total = sections.reduce((n, s) => n + s.items.length, 0)
  const ticked = sections.reduce((n, s) => n + s.items.filter((i) => done[i.id]).length, 0)

  return (
    <div className="card checklist" data-testid="executor-checklist">
      <div className="row spread">
        <div>
          <h2>{storageKey ? 'Your executor checklist' : 'What your executor will see'}</h2>
          <p className="small muted">
            General guidance in Australian terms, not legal advice. The firm will tell you what applies to this estate.
            {storageKey && ' Ticks are saved in this browser only.'}
          </p>
        </div>
        {storageKey && (
          <div className="progress-pill" data-testid="checklist-progress">
            {ticked}/{total} done
          </div>
        )}
      </div>
      {sections.map((s) => (
        <section key={s.id} className="checklist-section">
          <h3>
            {s.title}
            {s.subtitle && <span className="small muted"> · {s.subtitle}</span>}
          </h3>
          <ul>
            {s.items.map((i) => (
              <li key={i.id} className={i.warning ? 'warning' : undefined}>
                {storageKey ? (
                  <label className="check">
                    <input type="checkbox" checked={!!done[i.id]} onChange={(e) => setDone((d) => ({ ...d, [i.id]: e.target.checked }))} />
                    <span className={done[i.id] ? 'done' : undefined}>{i.text}</span>
                  </label>
                ) : (
                  i.text
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
