import { useState } from 'react'
import { Alert, download } from './ui'

/** Shown exactly once after the offline recovery key is generated. */
export function RecoveryKit({ recoveryKey, email, onDone }: { recoveryKey: string; email: string; onDone(): void }) {
  const [confirmed, setConfirmed] = useState(false)
  const text = `DIGITAL LEGACY VAULT — OFFLINE RECOVERY KIT\n\nAccount: ${email}\nRecovery key: ${recoveryKey}\nCreated: ${new Date().toISOString()}\n\nThis key can reset your password and decrypt your vault. Keep it offline (printed, in a safe place).\nNobody, including the platform or your law firm, can recover your vault without your password or this key.\n`
  return (
    <div className="card stack" data-testid="recovery-kit">
      <h1 className="h2">Save your offline recovery key</h1>
      <Alert kind="warn">
        This is the <strong>only</strong> way back into your vault if you forget your password. We can't reset it for you: we never see your password or your keys.
      </Alert>
      <div className="secret" data-testid="recovery-key">
        {recoveryKey}
      </div>
      <div className="row no-print">
        <button className="btn secondary" onClick={() => download('vault-recovery-kit.txt', text)}>
          Download kit (.txt)
        </button>
        <button className="btn secondary" onClick={() => window.print()}>
          Print
        </button>
        <button className="btn ghost" onClick={() => navigator.clipboard?.writeText(recoveryKey)}>
          Copy
        </button>
      </div>
      <label className="check">
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} data-testid="confirm-saved" />I have stored my
        recovery key somewhere safe and offline.
      </label>
      <button className="btn" disabled={!confirmed} onClick={onDone}>
        Continue to my vault
      </button>
    </div>
  )
}
