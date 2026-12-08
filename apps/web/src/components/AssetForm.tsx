import { useMemo, useState } from 'react'
import { CATEGORIES, detectCustodialSecrets, getCategory, validateAsset, type Asset, type CategoryId } from '@vault/shared'
import { Alert, Field } from './ui'

interface Props {
  initial?: Asset
  onSave(asset: Asset): Promise<void>
  onCancel(): void
}

/**
 * Structured asset form. Every keystroke is checked by the anti-custody
 * guardrail. Seeds, keys, passwords, PINs and 2FA codes are blocked before
 * anything is encrypted.
 */
export function AssetForm({ initial, onSave, onCancel }: Props) {
  const [category, setCategory] = useState<CategoryId>(initial?.category ?? 'financial')
  const [title, setTitle] = useState(initial?.title ?? '')
  const [fields, setFields] = useState<Record<string, string>>(initial?.fields ?? {})
  const [submitted, setSubmitted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const cat = getCategory(category)!

  // Only keep fields that belong to the current category.
  const scoped = useMemo<Record<string, string>>(() => Object.fromEntries(cat.fields.map((f) => [f.key, fields[f.key] ?? '']).filter(([, v]) => v !== '')), [cat, fields])
  const result = validateAsset({ category, title, fields: scoped })
  const errorFor = (key: string) => {
    const errs = result.errors.filter((e) => e.field === key)
    const blocking = errs.find((e) => e.kind) // guardrail hits show immediately
    if (blocking) return blocking.message
    return submitted ? errs[0]?.message : undefined
  }
  const guardrailHits = result.errors.filter((e) => e.kind)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSubmitted(true)
    if (!result.ok) return
    setSaving(true)
    setSaveError(null)
    const now = new Date().toISOString()
    try {
      await onSave({
        id: initial?.id ?? crypto.randomUUID(),
        category,
        title: title.trim(),
        fields: Object.fromEntries(Object.entries(scoped).map(([k, v]) => [k, v.trim()])),
        createdAt: initial?.createdAt ?? now,
        updatedAt: now,
      })
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="card" onSubmit={submit} noValidate data-testid="asset-form">
      <h2>{initial ? 'Edit asset' : 'Add an asset'}</h2>
      <Alert kind="info">
        Record <strong>what exists, where it is, and how it is claimed</strong>. Never record passwords, PINs, seed phrases, private keys or 2FA codes. The form blocks them.
      </Alert>
      {guardrailHits.length > 0 && (
        <Alert kind="error">
          <strong>Blocked by the anti-custody guardrail.</strong> Remove the highlighted secret before saving.
        </Alert>
      )}
      {saveError && <Alert kind="error">{saveError}</Alert>}
      <Field label="Category">
        <select value={category} onChange={(e) => setCategory(e.target.value as CategoryId)} name="category" disabled={!!initial}>
          {CATEGORIES.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </Field>
      <p className="muted small">{cat.description}</p>
      <Field label="Name" error={errorFor('title')}>
        <input name="title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Everyday account, Bitcoin cold storage" />
      </Field>
      <div className="grid grid-2">
        {cat.fields.map((f) => {
          const value = fields[f.key] ?? ''
          const set = (v: string) => setFields((prev) => ({ ...prev, [f.key]: v }))
          const label = f.label + (f.required ? ' *' : '')
          const wide = f.type === 'textarea'
          return (
            <div key={f.key} style={wide ? { gridColumn: '1 / -1' } : undefined}>
              <Field label={label} help={f.help} error={errorFor(f.key)}>
                {f.type === 'select' ? (
                  <select name={f.key} value={value} onChange={(e) => set(e.target.value)}>
                    <option value="">Select…</option>
                    {f.options!.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                ) : f.type === 'textarea' ? (
                  <textarea name={f.key} value={value} onChange={(e) => set(e.target.value)} placeholder={f.placeholder} />
                ) : (
                  <input
                    name={f.key}
                    type={f.type === 'date' ? 'date' : 'text'}
                    inputMode={f.type === 'number' ? 'decimal' : undefined}
                    value={value}
                    onChange={(e) => set(e.target.value)}
                    placeholder={f.placeholder}
                    autoComplete="off"
                    spellCheck={false}
                  />
                )}
              </Field>
            </div>
          )
        })}
      </div>
      <div className="row">
        <button className="btn" type="submit" disabled={saving || guardrailHits.length > 0}>
          {saving ? 'Encrypting…' : 'Encrypt & save'}
        </button>
        <button className="btn secondary" type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}

export function hasSecrets(text: string) {
  return detectCustodialSecrets(text).length > 0
}
