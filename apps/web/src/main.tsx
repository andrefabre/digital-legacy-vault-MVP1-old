import { StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import type { Features } from '@vault/shared'
import { Layout } from './components/Layout'
import { Alert } from './components/ui'
import { ForgotPassword, Home, Login, Register, Unlock } from './pages/Auth'
import { FirmCase, FirmHome } from './pages/Firm'
import { DevMailbox, Recover } from './pages/Recover'
import { GuidedSetup } from './pages/Setup'
import { Activity, EstatePacket, Security, VaultHome } from './pages/Vault'
import { SessionProvider, useSession } from './lib/session'
import './styles.css'

function RequireUnlockedOwner({ children }: { children: ReactNode }) {
  const { user, vault } = useSession()
  if (!user) return <Navigate to="/login" replace />
  if (user.role !== 'owner') return <Navigate to="/firm" replace />
  if (!vault) return <Navigate to="/unlock" replace />
  return <>{children}</>
}

function RequireStaff({ children }: { children: ReactNode }) {
  const { user } = useSession()
  if (!user) return <Navigate to="/login" replace />
  if (user.role === 'owner') return <Navigate to="/vault" replace />
  return <>{children}</>
}

/** Mode gate (Invariant 1): routes for disabled features don't exist in the client either. */
function Feature({ name, children }: { name: keyof Features; children: ReactNode }) {
  const { config } = useSession()
  return config!.features[name] ? <>{children}</> : <NotFound />
}

function NotFound() {
  return (
    <div className="narrow card">
      <h1>Not found</h1>
      <p className="muted">That page doesn't exist here.</p>
    </div>
  )
}

function Shell() {
  const { booting, config, configError } = useSession()
  if (booting) return <p style={{ padding: '2rem' }}>Loading…</p>
  if (!config)
    return (
      <main>
        <Alert kind="error">{configError ?? 'Unknown tenant'}</Alert>
        <p className="muted">Local tenants: <a href="http://localhost:5173">localhost</a> (personal) · <a href="http://harbour.localhost:5173">harbour.localhost</a> · <a href="http://summit.localhost:5173">summit.localhost</a>. Run <code>npm run seed</code> first.</p>
      </main>
    )
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Home />} />
        <Route path="register" element={<Register />} />
        <Route path="login" element={<Login />} />
        <Route path="unlock" element={<Unlock />} />
        <Route path="forgot" element={<ForgotPassword />} />
        <Route path="vault" element={<RequireUnlockedOwner><VaultHome /></RequireUnlockedOwner>} />
        <Route path="vault/setup" element={<RequireUnlockedOwner><GuidedSetup /></RequireUnlockedOwner>} />
        <Route path="vault/security" element={<RequireUnlockedOwner><Security /></RequireUnlockedOwner>} />
        <Route path="vault/packet" element={<Feature name="thresholdRelease"><RequireUnlockedOwner><EstatePacket /></RequireUnlockedOwner></Feature>} />
        <Route path="vault/activity" element={<Feature name="auditLog"><RequireUnlockedOwner><Activity /></RequireUnlockedOwner></Feature>} />
        <Route path="firm" element={<Feature name="firmPortal"><RequireStaff><FirmHome /></RequireStaff></Feature>} />
        <Route path="firm/cases/:id" element={<Feature name="firmPortal"><RequireStaff><FirmCase /></RequireStaff></Feature>} />
        <Route path="recover" element={<Feature name="executorRecovery"><Recover /></Feature>} />
        {config.devTools && <Route path="dev/mailbox" element={<DevMailbox />} />}
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SessionProvider>
      <BrowserRouter>
        <Shell />
      </BrowserRouter>
    </SessionProvider>
  </StrictMode>,
)

// Offline app shell (#19). Production builds only, or dev with VITE_SW=1 (the e2e run), because a
// caching worker would serve stale modules while developing.
if ('serviceWorker' in navigator && (import.meta.env.PROD || import.meta.env.VITE_SW === '1')) {
  navigator.serviceWorker.register('/sw.js').catch(() => {})
}
