import { useState, type ReactNode } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { finishPasskeySignIn, login, passkeySignInOptions, recoverWithRecoveryKey, register, unlockFirmAccess, unlockVault, unlockVaultWithPasskey } from '@vault/client-core'
import { RecoveryKit } from '../components/RecoveryKit'
import { Alert, Field, useAction } from '../components/ui'
import { getPasskey, passkeysSupported, prfForUnlock } from '../lib/passkeys'
import { api, deviceLabel, kdfParams, useSession } from '../lib/session'

const MIN_PASSWORD = 12

export function Home() {
  const { config, user, vault } = useSession()
  if (user?.role === 'owner') return <Navigate to={vault ? '/vault' : '/unlock'} replace />
  if (user) return <Navigate to="/firm" replace />
  const firm = config!.mode === 'LAW_FIRM_WHITE_LABEL'
  return (
    <>
      <section className="hero">
        <h1>{firm ? `${config!.name} Digital Asset Vault` : 'Your private map of digital assets'}</h1>
        <p>
          {firm
            ? `An end-to-end encrypted register of your digital and financial assets, kept alongside your Will. ${config!.name} can help your executor find what exists after you're gone, but cannot read your vault while you're alive.`
            : 'Record what you own online, where your public wallet addresses and hardware are, and how each asset is claimed. It is encrypted on your device. Nobody else, including us, can read it.'}
        </p>
        <div className="row">
          {config!.features.openRegistration ? (
            <Link className="btn secondary" to="/register">
              Create my vault
            </Link>
          ) : (
            <span className="small">Clients join by invitation from {config!.name}.</span>
          )}
          <Link className="btn secondary" to="/login">
            Sign in
          </Link>
          {firm && (
            <Link className="btn ghost" style={{ color: '#fff' }} to="/recover">
              I'm an executor →
            </Link>
          )}
        </div>
      </section>
      <div className="grid grid-3">
        <div className="card">
          <h2 className="h3">🔐 Zero-knowledge</h2>
          <p className="muted small">Your vault is encrypted in this browser with a key derived from your password (Argon2id). The server only ever stores ciphertext.</p>
        </div>
        <div className="card">
          <h2 className="h3">🚫 Non-custodial</h2>
          <p className="muted small">No passwords, PINs, seed phrases, private keys or 2FA codes, ever. The app blocks them. It records where things are and how they are claimed.</p>
        </div>
        {firm ? (
          <div className="card">
            <h2 className="h3">⚖️ Pre-probate discovery</h2>
            <p className="muted small">2-of-3 threshold release: your printed packet + the firm's share, or the firm + a platform escrow share after a 14-day cooling-off you can cancel.</p>
          </div>
        ) : (
          <div className="card">
            <h2 className="h3">💻 Every device</h2>
            <p className="muted small">Sign in on your laptop, phone or tablet. Lost a device? Revoke it from any other one. Forgot your password? Use your offline recovery key.</p>
          </div>
        )}
      </div>
    </>
  )
}

function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="narrow card">
      <h1>{title}</h1>
      {children}
    </div>
  )
}

export function Register() {
  const { config, setAuthenticated, setVault, setFirmAccess } = useSession()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const invite = params.get('invite') ?? ''
  const [email, setEmail] = useState(params.get('email') ?? '')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [inviteCode, setInviteCode] = useState(invite)
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null)
  const { busy, error, setError, run } = useAction()
  const inviteOnly = !config!.features.openRegistration

  if (recoveryKey) return <div className="narrow"><RecoveryKit recoveryKey={recoveryKey} email={email} onDone={() => navigate('/vault')} /></div>

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (password.length < MIN_PASSWORD) return setError(`Use at least ${MIN_PASSWORD} characters. A short sentence works well.`)
    if (password !== confirm) return setError('Passwords do not match.')
    run(async () => {
      // The invite decides the role; register() prepares a vault for clients or a personal key for firm users.
      const out = await register(api, { email, password, displayName: name, deviceLabel: deviceLabel(), inviteCode: inviteCode || undefined, createVault: true, kdfParams, mode: config!.mode })
      setAuthenticated(out.auth.token, out.auth.user)
      if (out.auth.user.role !== 'owner') {
        setFirmAccess(await unlockFirmAccess(api, password, out.auth.user))
        return navigate('/firm')
      }
      setVault(out.vault)
      setRecoveryKey(out.recoveryKey)
    })
  }

  return (
    <AuthCard title={inviteOnly ? `Join ${config!.name}` : 'Create your vault'}>
      {inviteOnly && !invite && <Alert kind="info">This firm's vaults are invite-only. Use the link in your invitation email, or enter the invite code below.</Alert>}
      {error && <Alert kind="error">{error}</Alert>}
      <form onSubmit={submit}>
        <Field label="Full name">
          <input value={name} onChange={(e) => setName(e.target.value)} required autoComplete="name" name="name" />
        </Field>
        <Field label="Email">
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" name="email" />
        </Field>
        {inviteOnly && (
          <Field label="Invite code">
            <input value={inviteCode} onChange={(e) => setInviteCode(e.target.value)} required name="invite" className="mono" />
          </Field>
        )}
        <Field label="Master password" help={`At least ${MIN_PASSWORD} characters. It never leaves this device: it is used to derive your encryption key.`}>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" name="password" />
        </Field>
        <Field label="Confirm password">
          <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" name="confirm" />
        </Field>
        <button className="btn block" disabled={busy}>
          {busy ? 'Generating keys & encrypting…' : 'Create account'}
        </button>
      </form>
      <p className="small muted" style={{ marginTop: '1rem' }}>
        Already have an account? <Link to="/login">Sign in</Link>
      </p>
    </AuthCard>
  )
}

export function Login() {
  const { config, setAuthenticated, setVault, setFirmAccess } = useSession()
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const { busy, error, run } = useAction()
  const withPasskey = () =>
    run(async () => {
      const { requestId, options } = await passkeySignInOptions(api)
      const { response, prfOutput } = await getPasskey(options, config!.tenantId)
      const { auth, vault } = await finishPasskeySignIn(api, requestId, response, prfOutput, deviceLabel())
      setAuthenticated(auth.token, auth.user)
      if (auth.user.role !== 'owner') return navigate('/firm')
      if (vault) setVault(vault)
      navigate(vault ? '/vault' : '/unlock')
    })
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    run(async () => {
      const auth = await login(api, email, password, deviceLabel())
      setAuthenticated(auth.token, auth.user)
      if (auth.user.role === 'owner') {
        setVault(await unlockVault(api, password))
        navigate('/vault')
      } else {
        // Same password unlocks the firm user's personal key (and through it, their firm-key grant).
        setFirmAccess(await unlockFirmAccess(api, password, auth.user))
        navigate('/firm')
      }
    })
  }
  return (
    <AuthCard title="Sign in">
      {error && <Alert kind="error">{error}</Alert>}
      <form onSubmit={submit}>
        <Field label="Email">
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="username" name="email" />
        </Field>
        <Field label="Password">
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" name="password" />
        </Field>
        <button className="btn block" disabled={busy}>
          {busy ? 'Verifying & decrypting…' : 'Sign in'}
        </button>
      </form>
      {passkeysSupported() && (
        <button type="button" className="btn secondary block" style={{ marginTop: '0.75rem' }} disabled={busy} onClick={withPasskey}>
          Sign in with a passkey
        </button>
      )}
      <p className="small muted" style={{ marginTop: '1rem' }}>
        Forgot your password? <Link to="/forgot">Use your offline recovery key</Link>
      </p>
    </AuthCard>
  )
}

export function Unlock() {
  const { user, setVault, signOut } = useSession()
  const navigate = useNavigate()
  const [password, setPassword] = useState('')
  const { busy, error, run } = useAction()
  if (!user) return <Navigate to="/login" replace />
  return (
    <AuthCard title="Unlock your vault">
      <p className="muted">
        Signed in as <strong>{user.email}</strong> on this device. Your vault key is kept only in memory, so enter your password to decrypt it.
      </p>
      {error && <Alert kind="error">{error}</Alert>}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          run(async () => {
            setVault(await unlockVault(api, password))
            navigate('/vault')
          })
        }}
      >
        <Field label="Password">
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus autoComplete="current-password" name="password" />
        </Field>
        <div className="row">
          <button className="btn" disabled={busy}>
            {busy ? 'Decrypting…' : 'Unlock'}
          </button>
          {passkeysSupported() && (
            <button
              type="button"
              className="btn secondary"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  setVault(await unlockVaultWithPasskey(api, (ids) => prfForUnlock(location.hostname, user.tenantId, ids)))
                  navigate('/vault')
                })
              }
            >
              Unlock with passkey
            </button>
          )}
          <button type="button" className="btn ghost" onClick={() => signOut()}>
            Use a different account
          </button>
        </div>
      </form>
    </AuthCard>
  )
}

export function ForgotPassword() {
  const { config, setAuthenticated, setVault } = useSession()
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [key, setKey] = useState('')
  const [password, setPassword] = useState('')
  const { busy, error, setError, run } = useAction()
  return (
    <AuthCard title="Recover with your recovery key">
      <p className="muted small">Your recovery key decrypts your vault key locally, then you choose a new password. Every other device is signed out.</p>
      {error && <Alert kind="error">{error}</Alert>}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (password.length < MIN_PASSWORD) return setError(`Use at least ${MIN_PASSWORD} characters.`)
          run(async () => {
            const { auth, vault } = await recoverWithRecoveryKey(api, { email, recoveryKey: key, newPassword: password, deviceLabel: deviceLabel(), kdfParams, mode: config!.mode })
            setAuthenticated(auth.token, auth.user)
            setVault(vault)
            navigate('/vault')
          })
        }}
      >
        <Field label="Email">
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required name="email" />
        </Field>
        <Field label="Recovery key" help="Dashes and letter case don't matter.">
          <textarea value={key} onChange={(e) => setKey(e.target.value)} required className="mono" name="recoveryKey" />
        </Field>
        <Field label="New password">
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" name="password" />
        </Field>
        <button className="btn block" disabled={busy}>
          {busy ? 'Recovering…' : 'Recover vault'}
        </button>
      </form>
    </AuthCard>
  )
}
