import { SCHEDULE_HEADERS, scheduleToCsv, toScheduleRows, type VaultPayload } from '@vault/shared'
import { download, fmtDate } from './ui'

interface Props {
  payload: VaultPayload
  firmName: string
  deceasedName: string
  onExport?(kind: 'csv' | 'print'): void
}

/** Digital Asset Discovery Schedule, used to prepare the Statement of Assets and Liabilities. */
export function Schedule({ payload, firmName, deceasedName, onExport }: Props) {
  const rows = toScheduleRows(payload.assets)
  const total = payload.assets.reduce((n, a) => n + (Number((a.fields.estimatedValueAud ?? '').replace(/,/g, '')) || 0), 0)
  const slug = deceasedName.toLowerCase().replace(/[^a-z0-9]+/g, '-')
  return (
    <div className="card" data-testid="schedule">
      <div className="row spread">
        <div>
          <h2>Digital Asset Discovery Schedule</h2>
          <p className="muted">
            Estate of <strong>{deceasedName}</strong> · prepared via {firmName} · {fmtDate(new Date().toISOString())}
          </p>
        </div>
        <div className="row no-print">
          <button
            className="btn secondary"
            onClick={() => {
              download(`asset-schedule-${slug}.csv`, scheduleToCsv(rows), 'text/csv')
              onExport?.('csv')
            }}
          >
            Export CSV
          </button>
          <button
            className="btn"
            onClick={() => {
              onExport?.('print')
              window.print()
            }}
          >
            Print / save PDF
          </button>
        </div>
      </div>
      <p className="small muted">
        Supports preparation of the sworn Statement of Assets and Liabilities before a Grant of Probate. Values are the owner's own estimates. Value
        public addresses and accounts at the date of death. The vault holds no passwords, keys or seed phrases. Claim each asset through the official
        institutional channel listed.
      </p>
      <div className="table-wrap" tabIndex={0} role="region" aria-label="Asset schedule table">
        <table>
          <thead>
            <tr>
              <th>#</th>
              {SCHEDULE_HEADERS.map(([, h]) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td>{i + 1}</td>
                {SCHEDULE_HEADERS.map(([k]) => (
                  <td key={k} className={k === 'identifier' ? 'mono small' : undefined}>
                    {r[k] || '—'}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small">
        <strong>{rows.length}</strong> assets · owner-estimated total <strong>AUD {total.toLocaleString('en-AU')}</strong>
      </p>
    </div>
  )
}
