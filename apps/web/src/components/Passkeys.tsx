import { useCallback, useEffect, useState } from 'react'
import { ApiError, confirmPassword, finishPasskeyRegistration, listPasskeys, passkeyRegistrationOptions, removePasskey } from '@vault/client-core'
import type { PasskeyDTO } from '@vault/shared'
import { createPasskey, passkeysSupported } from '../lib/passkeys'
import { api, deviceLabel, useSession } from '../lib/session'
import { Alert, Field, fmtDate, useAction } from './ui'

/** Owner's passkeys: add one for this device, see which can unlock the vault, remove lost ones. */
export function Passkeys() {
  const { vault, user, reloadVault, setAuthenticated } = useSession()
  const [passkeys, setPasskeys] = useState<PasskeyDTO[]>([])
  const [label, setLabel] = useState(deviceLabel())
  const [notice, setNotice] = useState<string | null>(null)
  const [needPassword, setNeedPassword] = useState(false)
  const [password, setPassword] = useState('')
  const { busy, error, run } = useAction()
  const load = useCallback(() => listPasskeys(api).then(setPasskeys), [])
  useEffect(() => {
    load().catch(() => {})
  }, [load])

  const add = () =>
    run(async () => {
      setNotice(null)
      if (needPassword) {
        // Step-up: a session token alone can't add a passkey, so a stolen one can't plant a permanent login.
        const auth = await confirmPassword(api, user!.email, password, deviceLabel())
        setAuthenticated(auth.token, auth.user)
        setPassword('')
        setNeedPassword(false)
      }
      let options
      try {
        options = (await passkeyRegistrationOptions(api)).options
      } catch (e) {
        if (e instanceof ApiError && e.code === 'reauth_required') {
          setNeedPassword(true)
          return
        }
        throw e
      }
      const { response, prfOutput } = await createPasskey(options, user!.tenantId)
      const r = await finishPasskeyRegistration(api, vault!, response, label.trim() || 'Passkey', prfOutput)
      setNotice(
        r.canUnlockVault
          ? 'Passkey added. You can now sign in and unlock your vault with it, no password needed.'
          : "Passkey added for sign-in. This device's authenticator can't unlock the vault itself, so you'll still enter your password to decrypt.",
      )
      await Promise.all([load(), reloadVault()])
    })

  return (
    <div className="card" data-testid="passkeys">
      <h2>Passkeys</h2>
      <p className="muted small">
        Sign in with your fingerprint, face or device PIN instead of typing your password. On devices that support it, the passkey also unlocks your vault: it derives a
        key on the device that opens your vault key, and that never leaves the device.
      </p>
      {error && <Alert kind="error">{error}</Alert>}
      {notice && <Alert kind="ok">{notice}</Alert>}
      {passkeys.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Passkey</th>
              <th>Can unlock vault</th>
              <th>Added</th>
              <th>Last used</th>
              <th><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {passkeys.map((p) => (
              <tr key={p.id} data-testid="passkey-row">
                <td>{p.label}</td>
                <td>{p.canUnlockVault ? 'Yes' : 'Sign-in only'}</td>
                <td>{fmtDate(p.createdAt, true)}</td>
                <td>{p.lastUsedAt ? fmtDate(p.lastUsedAt, true) : 'Never'}</td>
                <td>
                  <button
                    className="btn danger sm"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        const warn = p.canUnlockVault
                          ? `Remove "${p.label}"? It will no longer sign in. If the device itself was lost or stolen, also reset your password with your recovery key: a removed passkey can't sign in, but treat the device as compromised.`
                          : `Remove "${p.label}"?`
                        if (!confirm(warn)) return
                        await removePasskey(api, p.id)
                        await Promise.all([load(), reloadVault()])
                      })
                    }
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {passkeysSupported() ? (
        <div className="row" style={{ marginTop: '0.75rem', alignItems: 'flex-end' }}>
          <div style={{ flex: 1 }}>
            <Field label="Name for this passkey">
              <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} name="passkeyLabel" />
            </Field>
            {needPassword && (
              <Field label="Confirm your password" help="For your security, adding a passkey needs your password.">
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus autoComplete="current-password" name="confirmPassword" />
              </Field>
            )}
          </div>
          <button className="btn" disabled={busy} onClick={add}>
            {busy ? 'Waiting for your device…' : needPassword ? 'Confirm & add passkey' : 'Add a passkey'}
          </button>
        </div>
      ) : (
        <p className="small muted">This browser doesn't support passkeys.</p>
      )}
    </div>
  )
}
