import { useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom'
import { api, useSession } from '../lib/session'

export function Layout() {
  const { config, user, vault, signOut } = useSession()
  const navigate = useNavigate()
  const firm = config?.mode === 'LAW_FIRM_WHITE_LABEL'
  const staff = user && user.role !== 'owner'

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <Link to="/" className="brand">
            <span className="brand-mark" aria-hidden>
              {firm ? config!.theme.logoText.slice(0, 1) : '◆'}
            </span>
            <span>
              {config?.theme.logoText ?? 'Digital Legacy Vault'}
              {config?.theme.tagline && <small>{config.theme.tagline}</small>}
            </span>
          </Link>
          <span className="mode-pill" data-testid="mode-pill">
            {config?.mode === 'LAW_FIRM_WHITE_LABEL' ? 'Law firm portal' : 'Personal'}
          </span>
          <nav className="nav">
            {user?.role === 'owner' && vault && (
              <>
                <NavLink to="/vault" end>My vault</NavLink>
                {firm && <NavLink to="/vault/packet">Estate packet</NavLink>}
                {config?.features.auditLog && <NavLink to="/vault/activity">Activity</NavLink>}
                <NavLink to="/vault/security">Devices &amp; recovery</NavLink>
              </>
            )}
            {staff && <NavLink to="/firm">Firm portal</NavLink>}
            {firm && !user && <NavLink to="/recover">Executor access</NavLink>}
            {user ? (
              <button
                onClick={async () => {
                  await signOut()
                  navigate('/')
                }}
              >
                Sign out
              </button>
            ) : (
              <>
                <NavLink to="/login">Sign in</NavLink>
                {config?.features.openRegistration && <NavLink to="/register">Create vault</NavLink>}
              </>
            )}
          </nav>
        </div>
      </header>
      <main>
        {vault?.offline && (
          <div className="alert warn" role="status" data-testid="offline-banner" style={{ marginBottom: '1rem' }}>
            You're offline. This is the copy saved on this device, decrypted locally, and it's read-only until you reconnect.
          </div>
        )}
        <Outlet />
      </main>
      {config?.devTools && <DevBar />}
    </>
  )
}

function DevBar() {
  const [clock, setClock] = useState<{ now: string; offsetDays: number } | null>(null)
  const load = () => fetch('/api/dev/clock', { headers: { 'x-dev-tools': '1' } }).then((r) => r.json()).then(setClock).catch(() => {})
  useEffect(() => {
    load()
  }, [])
  const advance = async (body: object) => {
    const r = await fetch('/api/dev/clock', { method: 'POST', headers: { 'content-type': 'application/json', 'x-dev-tools': '1' }, body: JSON.stringify(body) })
    const j = await r.json()
    setClock(j)
    if (j.sharesReleased) alert(`${j.sharesReleased} escrow share(s) released after cooling-off`)
  }
  void api
  return (
    <div className="devbar no-print" data-testid="devbar">
      <strong>DEV TOOLS</strong>
      <a href="/dev/mailbox" target="_blank" rel="noreferrer">
        Mailbox
      </a>
      <span>
        Server clock: {clock ? new Date(clock.now).toLocaleString('en-AU') : '…'}
        {clock && clock.offsetDays > 0 ? ` (+${clock.offsetDays.toFixed(1)} days)` : ''}
      </span>
      <button onClick={() => advance({ advanceDays: 1 })}>+1 day</button>
      <button onClick={() => advance({ advanceDays: 14 })} data-testid="advance-14">
        +14 days
      </button>
      <button onClick={() => advance({ reset: true })}>reset clock</button>
      <span className="muted">Other tenants: <a href="http://localhost:5173">personal</a> · <a href="http://harbour.localhost:5173">harbour</a> · <a href="http://summit.localhost:5173">summit</a></span>
    </div>
  )
}
