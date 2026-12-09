/**
 * Structured discovery schemas (spec Phase 5). These definitions drive the
 * client-side forms, validation and the probate schedule export. They are
 * deliberately missing any field that could hold a secret: no password, PIN,
 * seed or private-key fields exist anywhere.
 */

export type FieldType = 'text' | 'textarea' | 'select' | 'number' | 'date'

/** How a field maps onto the Digital Asset Discovery Schedule columns. */
export type ExportRole = 'institution' | 'identifier' | 'location' | 'value' | 'instructions' | 'detail'

export interface FieldDef {
  key: string
  label: string
  type: FieldType
  required?: boolean
  options?: { value: string; label: string }[]
  placeholder?: string
  help?: string
  exportAs?: ExportRole
}

export type CategoryId = 'financial' | 'crypto' | 'digital_ip' | 'online_account' | 'physical_location'

export interface CategoryDef {
  id: CategoryId
  label: string
  description: string
  fields: FieldDef[]
}

const COMMON_TAIL: FieldDef[] = [
  {
    key: 'claimInstructions',
    label: 'How an executor claims this (official channel)',
    type: 'textarea',
    exportAs: 'instructions',
    placeholder: 'e.g. Contact the deceased estates team with the death certificate and Grant of Probate.',
  },
  {
    key: 'estimatedValueAud',
    label: 'Estimated value (AUD, optional)',
    type: 'number',
    exportAs: 'value',
    help: 'Indicative only. Date-of-death valuation is done by the executor/lawyer.',
  },
  { key: 'notes', label: 'Other notes', type: 'textarea', exportAs: 'detail' },
]

export const CATEGORIES: CategoryDef[] = [
  {
    id: 'financial',
    label: 'Financial & Investment Accounts',
    description: 'Banks, super, brokerage, insurance, loans and other liabilities.',
    fields: [
      { key: 'institution', label: 'Institution', type: 'text', required: true, exportAs: 'institution', placeholder: 'e.g. Commonwealth Bank' },
      {
        key: 'accountType',
        label: 'Account type',
        type: 'select',
        required: true,
        exportAs: 'detail',
        options: [
          { value: 'bank', label: 'Bank account' },
          { value: 'superannuation', label: 'Superannuation' },
          { value: 'shares_brokerage', label: 'Shares / brokerage' },
          { value: 'managed_fund', label: 'Managed fund' },
          { value: 'term_deposit', label: 'Term deposit' },
          { value: 'insurance', label: 'Life / income insurance' },
          { value: 'loan_liability', label: 'Loan or liability' },
          { value: 'other', label: 'Other' },
        ],
      },
      {
        key: 'accountReference',
        label: 'Account reference (partial)',
        type: 'text',
        exportAs: 'identifier',
        placeholder: 'e.g. BSB 062-000, acct ending 4821, member no. 1234567',
        help: 'Partial identifiers only. Never full card numbers, passwords or PINs.',
      },
      { key: 'contactChannel', label: 'Deceased estates contact', type: 'text', exportAs: 'detail', placeholder: 'Phone / email / branch' },
      ...COMMON_TAIL,
    ],
  },
  {
    id: 'crypto',
    label: 'Cryptocurrency & Web3',
    description: 'Exchange accounts and self-custody wallets: public addresses and where devices are kept. Never seeds or private keys.',
    fields: [
      {
        key: 'network',
        label: 'Network',
        type: 'select',
        required: true,
        exportAs: 'detail',
        options: [
          { value: 'bitcoin', label: 'Bitcoin' },
          { value: 'ethereum', label: 'Ethereum / EVM' },
          { value: 'solana', label: 'Solana' },
          { value: 'other', label: 'Other' },
        ],
      },
      {
        key: 'custodyType',
        label: 'Custody type',
        type: 'select',
        required: true,
        exportAs: 'detail',
        options: [
          { value: 'exchange', label: 'Held on an exchange' },
          { value: 'self_custody_hardware', label: 'Self-custody: hardware wallet' },
          { value: 'self_custody_software', label: 'Self-custody: software wallet' },
          { value: 'multisig', label: 'Multisig / collaborative custody' },
          { value: 'other', label: 'Other' },
        ],
      },
      {
        key: 'publicAddress',
        label: 'Public address (for date-of-death valuation)',
        type: 'text',
        exportAs: 'identifier',
        placeholder: 'bc1q… / 0x… — public address only',
        help: 'Public addresses are safe to record; they cannot move funds.',
      },
      { key: 'exchangeOrWallet', label: 'Exchange or wallet product', type: 'text', exportAs: 'institution', placeholder: 'e.g. CoinSpot, Ledger Nano X' },
      {
        key: 'hardwareLocation',
        label: 'Physical location of device / backup',
        type: 'text',
        exportAs: 'location',
        placeholder: 'e.g. Fireproof safe, home study; backup with solicitor',
        help: 'Where it is, never what it says.',
      },
      ...COMMON_TAIL,
    ],
  },
  {
    id: 'digital_ip',
    label: 'Digital IP, Domains & Business Continuity',
    description: 'Domains, websites, sole-director businesses, IP and income-producing channels.',
    fields: [
      {
        key: 'assetType',
        label: 'Asset type',
        type: 'select',
        required: true,
        exportAs: 'detail',
        options: [
          { value: 'domain', label: 'Domain name' },
          { value: 'website', label: 'Website / online store' },
          { value: 'business_entity', label: 'Business entity (e.g. sole-director Pty Ltd)' },
          { value: 'intellectual_property', label: 'IP (trademark, copyright, patent)' },
          { value: 'social_channel', label: 'Income-producing channel' },
          { value: 'software_saas', label: 'Software / SaaS' },
          { value: 'other', label: 'Other' },
        ],
      },
      { key: 'identifier', label: 'Identifier', type: 'text', exportAs: 'identifier', placeholder: 'example.com.au, ABN 12 345 678 901, TM 1234567' },
      { key: 'registrarOrPlatform', label: 'Registrar / platform', type: 'text', exportAs: 'institution', placeholder: 'e.g. VentraIP, Shopify, ASIC' },
      { key: 'renewalDate', label: 'Renewal date', type: 'date', exportAs: 'detail' },
      { key: 'successionNotes', label: 'Business continuity notes', type: 'textarea', exportAs: 'detail', placeholder: 'Who can keep it running; key contacts' },
      ...COMMON_TAIL,
    ],
  },
  {
    id: 'online_account',
    label: 'Online Accounts & Subscriptions',
    description: 'Email, social media, cloud storage and paid subscriptions.',
    fields: [
      { key: 'provider', label: 'Provider', type: 'text', required: true, exportAs: 'institution', placeholder: 'e.g. Google, Apple, Facebook, Netflix' },
      { key: 'accountIdentifier', label: 'Account username / email', type: 'text', exportAs: 'identifier' },
      {
        key: 'legacyFeature',
        label: 'Provider legacy feature set up?',
        type: 'select',
        exportAs: 'detail',
        options: [
          { value: 'none', label: 'None / not sure' },
          { value: 'google_inactive_account_manager', label: 'Google Inactive Account Manager' },
          { value: 'apple_legacy_contact', label: 'Apple Legacy Contact' },
          { value: 'facebook_legacy_contact', label: 'Facebook Legacy Contact' },
          { value: 'other', label: 'Other' },
        ],
      },
      {
        key: 'desiredAction',
        label: 'Wishes',
        type: 'select',
        exportAs: 'detail',
        options: [
          { value: 'memorialise', label: 'Memorialise' },
          { value: 'close', label: 'Close' },
          { value: 'download_then_close', label: 'Download data, then close' },
          { value: 'transfer', label: 'Transfer' },
          { value: 'keep_active', label: 'Keep active' },
        ],
      },
      ...COMMON_TAIL,
    ],
  },
  {
    id: 'physical_location',
    label: 'Physical Storage Locations',
    description: 'Where devices, documents and backups are physically kept.',
    fields: [
      { key: 'itemDescription', label: 'What is stored', type: 'text', required: true, exportAs: 'identifier', placeholder: 'e.g. Original Will, hardware wallet, USB backup' },
      { key: 'location', label: 'Location', type: 'text', required: true, exportAs: 'location', placeholder: 'e.g. Safe deposit box 114, NAB Perth CBD' },
      { key: 'accessHolder', label: 'Who holds the key / access', type: 'text', exportAs: 'detail', help: 'Name a person or firm. Never record the combination or code.' },
      ...COMMON_TAIL,
    ],
  },
]

export function getCategory(id: string): CategoryDef | undefined {
  return CATEGORIES.find((c) => c.id === id)
}

export interface Asset {
  id: string
  category: CategoryId
  title: string
  fields: Record<string, string>
  createdAt: string
  updatedAt: string
}

/** The plaintext shape that is encrypted into the vault blob under the VEK. */
export interface VaultPayload {
  schema: 1
  owner: { displayName: string }
  assets: Asset[]
  /**
   * LAW_FIRM_WHITE_LABEL: copy of the current Share A so the owner can reprint
   * the packet. Safe inside the VEK-encrypted payload: anyone who can read
   * this already holds the VEK.
   */
  estatePacket?: { shareSetId: string; shareA: string; issuedAt: string; firmKeyFingerprint?: string }
  /**
   * LAW_FIRM_WHITE_LABEL: the firm key fingerprint this owner has accepted (trust on first use).
   * Kept inside the encrypted payload so the server can't quietly change it. If the server later
   * serves a different firm key, the client warns before sealing anything to it.
   */
  pinnedFirmKey?: { fingerprint: string; pinnedAt: string }
}

export function emptyVault(displayName: string): VaultPayload {
  return { schema: 1, owner: { displayName }, assets: [] }
}

// ---------------------------------------------------------------------------
// Digital Asset Discovery Schedule (probate export)
// ---------------------------------------------------------------------------

export interface ScheduleRow {
  category: string
  asset: string
  institution: string
  identifier: string
  location: string
  details: string
  instructions: string
  nextStep: string
  estimatedValueAud: string
}

export function toScheduleRows(assets: Asset[]): ScheduleRow[] {
  return assets.map((a) => {
    const cat = getCategory(a.category)
    const row: ScheduleRow = {
      category: cat?.label ?? a.category,
      asset: a.title,
      institution: '',
      identifier: '',
      location: '',
      details: '',
      instructions: '',
      nextStep: nextStepFor(a),
      estimatedValueAud: '',
    }
    const details: string[] = []
    for (const f of cat?.fields ?? []) {
      const raw = a.fields[f.key]
      if (!raw) continue
      const value = f.type === 'select' ? (f.options?.find((o) => o.value === raw)?.label ?? raw) : raw
      switch (f.exportAs) {
        case 'institution': row.institution = value; break
        case 'identifier': row.identifier = value; break
        case 'location': row.location = value; break
        case 'value': row.estimatedValueAud = value; break
        case 'instructions': row.instructions = value; break
        default: details.push(`${f.label}: ${value}`)
      }
    }
    row.details = details.join('; ')
    return row
  })
}

import { nextStepFor } from './guidance.ts'

const SCHEDULE_HEADERS: [keyof ScheduleRow, string][] = [
  ['category', 'Category'],
  ['asset', 'Asset'],
  ['institution', 'Institution / Platform'],
  ['identifier', 'Public identifier'],
  ['location', 'Physical location'],
  ['details', 'Details'],
  ['instructions', 'Claim instructions'],
  ['nextStep', 'Suggested next step'],
  ['estimatedValueAud', 'Owner-estimated value (AUD)'],
]

function csvCell(value: string): string {
  // Neutralise spreadsheet formula injection, then RFC 4180 quote.
  // Test after Unicode normalisation (fullwidth ＝) and trimming, so " =cmd" and "\n=cmd" are caught too.
  const probe = value.normalize('NFKC').trimStart()
  const safe = /^[=+\-@%\t\r\n]/.test(probe) || /^\s/.test(value) ? `'${value}` : value
  return `"${safe.replace(/"/g, '""')}"`
}

export function scheduleToCsv(rows: ScheduleRow[]): string {
  const lines = [SCHEDULE_HEADERS.map(([, h]) => csvCell(h)).join(',')]
  for (const r of rows) lines.push(SCHEDULE_HEADERS.map(([k]) => csvCell(r[k])).join(','))
  return lines.join('\r\n') + '\r\n'
}

export { SCHEDULE_HEADERS }
