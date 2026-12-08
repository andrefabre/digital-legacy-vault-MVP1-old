/**
 * Anti-custody guardrail (Invariant 3). Runs client-side on every field
 * before encryption, because the server only ever sees ciphertext and cannot
 * check anything. These are heuristics that catch honest mistakes; they do not
 * stop someone determined to obfuscate a secret.
 */
import { wordlist } from '@scure/bip39/wordlists/english'
import { CATEGORIES, getCategory, type FieldDef } from './assets.ts'

export type SecretKind = 'seed_phrase' | 'private_key' | 'password' | 'pin' | 'two_factor'

export interface GuardrailFinding {
  kind: SecretKind
  message: string
}

const BIP39 = new Set(wordlist)
const SEED_RUN = 12

const MESSAGES: Record<SecretKind, string> = {
  seed_phrase:
    'This looks like a wallet seed/recovery phrase. Never store seed phrases here. Record where the backup is physically kept instead.',
  private_key:
    'This looks like a private key. Never store private keys here. Public addresses are fine (if this is a transaction hash, leave it out).',
  password: 'This looks like a password. Passwords must never be stored here. Point to the official claim channel instead.',
  pin: 'This looks like a PIN. PINs and combinations must never be stored here. Name who holds access instead.',
  two_factor: 'This looks like a 2FA secret or backup code. Never store 2FA codes here.',
}

const B58 = '1-9A-HJ-NP-Za-km-z'
const PRIVATE_KEY_PATTERNS: RegExp[] = [
  /(?<![0-9a-fA-F])(?:0x)?[0-9a-fA-F]{64}(?![0-9a-fA-F])/, // raw 256-bit hex key
  new RegExp(`(?<![${B58}])[5KL][${B58}]{50,51}(?![${B58}])`), // Bitcoin WIF
  new RegExp(`(?<![${B58}])[xyztuvYZUV]prv[${B58}]{100,112}(?![${B58}])`), // BIP32 extended private key
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/, // PEM
  new RegExp(`(?<![${B58}])[${B58}]{86,90}(?![${B58}])`), // Solana-style 64-byte secret in base58
  /\[\s*(?:\d{1,3}\s*,\s*){31,63}\d{1,3}\s*\]/, // JSON byte-array keyfile
]

const NOT_A_VALUE = '(?:stored|kept|held|saved|managed|located|known|in|with|at|on|by|not|written|recorded|reset|via|from|manager|vault)\\b'
const PASSWORD_PATTERN = new RegExp(
  `\\b(?:password|passwd|passcode|passphrase|pass\\s+phrase|pwd)\\b\\s*(?:is|:|=|-)\\s*(?!${NOT_A_VALUE})\\S+`,
  'i',
)
const SEED_LABEL_PATTERN = new RegExp(
  `\\b(?:seed|recovery|mnemonic|secret|backup)\\s+(?:phrase|words)\\b\\s*(?:is|:|=|-)\\s*(?!${NOT_A_VALUE})\\S+`,
  'i',
)
const PIN_PATTERN = /\b(?:pin|pin\s*code|pin\s*number|combination|combo)\b\s*(?:is|:|=|-|#)?\s*\d{4,8}\b/i
const TWO_FACTOR_KEYWORD = /\b(?:2fa|mfa|otp|totp|authenticator|backup\s+codes?|recovery\s+codes?|verification\s+codes?|one[-\s]time\s+codes?)\b/i
const TWO_FACTOR_VALUE = /\b(?:\d{6,8}|[a-z0-9]{4,5}-[a-z0-9]{4,5}|[A-Z2-7]{16,64}|\d{4}[\s-]\d{4})\b/

function hasSeedPhraseRun(text: string): boolean {
  const tokens = text.toLowerCase().split(/[^a-z]+/).filter(Boolean)
  let run = 0
  for (const t of tokens) {
    run = BIP39.has(t) ? run + 1 : 0
    if (run >= SEED_RUN) return true
  }
  return false
}

export function detectCustodialSecrets(text: string): GuardrailFinding[] {
  if (!text) return []
  const kinds = new Set<SecretKind>()
  if (hasSeedPhraseRun(text) || SEED_LABEL_PATTERN.test(text)) kinds.add('seed_phrase')
  if (PRIVATE_KEY_PATTERNS.some((p) => p.test(text))) kinds.add('private_key')
  if (PASSWORD_PATTERN.test(text)) kinds.add('password')
  if (PIN_PATTERN.test(text)) kinds.add('pin')
  if (TWO_FACTOR_KEYWORD.test(text) && TWO_FACTOR_VALUE.test(text)) kinds.add('two_factor')
  return [...kinds].map((kind) => ({ kind, message: MESSAGES[kind] }))
}

// ---------------------------------------------------------------------------
// Public address validation
// ---------------------------------------------------------------------------

export function isValidPublicAddress(network: string, address: string): boolean {
  const a = address.trim()
  switch (network) {
    case 'bitcoin':
      return /^(?:bc1[02-9ac-hj-np-z]{11,71}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/.test(a)
    case 'ethereum':
      return /^0x[0-9a-fA-F]{40}$/.test(a)
    case 'solana':
      return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)
    default:
      return /^\S{10,120}$/.test(a) && detectCustodialSecrets(a).length === 0
  }
}

// ---------------------------------------------------------------------------
// Whole-asset validation
// ---------------------------------------------------------------------------

export interface ValidationError {
  field: string
  message: string
  kind?: SecretKind
}

export interface AssetDraft {
  category: string
  title: string
  fields: Record<string, string | undefined>
}

export function validateAsset(draft: AssetDraft): { ok: boolean; errors: ValidationError[] } {
  const errors: ValidationError[] = []
  const cat = getCategory(draft.category)
  if (!cat) return { ok: false, errors: [{ field: 'category', message: `Unknown category. Choose one of: ${CATEGORIES.map((c) => c.label).join(', ')}` }] }

  const check = (field: string, value: string) => {
    for (const f of detectCustodialSecrets(value)) errors.push({ field, message: f.message, kind: f.kind })
  }

  if (!draft.title?.trim()) errors.push({ field: 'title', message: 'Give this asset a name you will recognise.' })
  else check('title', draft.title)

  const known = new Map<string, FieldDef>(cat.fields.map((f) => [f.key, f]))
  for (const f of cat.fields) {
    const v = draft.fields[f.key]?.trim() ?? ''
    if (f.required && !v) errors.push({ field: f.key, message: `${f.label} is required.` })
    if (v && f.type === 'select' && !f.options?.some((o) => o.value === v)) {
      errors.push({ field: f.key, message: `Choose a valid ${f.label.toLowerCase()}.` })
    }
    if (v && f.type === 'number' && !/^\d+(\.\d{1,2})?$/.test(v.replace(/,/g, ''))) {
      errors.push({ field: f.key, message: `${f.label} must be a number.` })
    }
  }
  for (const [key, value] of Object.entries(draft.fields)) {
    if (!known.has(key)) {
      errors.push({ field: key, message: 'Unknown field.' })
      continue
    }
    if (value && key !== 'publicAddress') check(key, value)
  }

  const address = draft.fields.publicAddress?.trim()
  if (cat.id === 'crypto' && address) {
    if (detectCustodialSecrets(address).length > 0 || !isValidPublicAddress(draft.fields.network ?? 'other', address)) {
      const secret = detectCustodialSecrets(address)[0]
      errors.push({
        field: 'publicAddress',
        message: secret?.message ?? 'That does not look like a valid public address for the selected network.',
        kind: secret?.kind,
      })
    }
  }
  return { ok: errors.length === 0, errors }
}
