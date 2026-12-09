/**
 * Guided setup (#18): a short interview, one category at a time, that turns plain answers into
 * structured assets. No LLM and nothing leaves the browser; every draft goes through the same
 * validation and anti-custody guardrail as the full asset form.
 */
import type { CategoryId } from './assets.ts'
import { validateAsset, type AssetDraft, type ValidationError } from './guardrails.ts'

export interface InterviewPick {
  id: string
  label: string
  /** The one follow-up question asked when this pick is chosen. */
  prompt: string
  placeholder: string
  /** Comma-separated answers become one asset each (e.g. several banks). */
  multiple?: boolean
  build(answer: string): Omit<AssetDraft, 'category'>
}

export interface InterviewStep {
  category: CategoryId
  question: string
  /** One line on why this matters to an executor. */
  why: string
  picks: InterviewPick[]
}

const financial = (id: string, label: string, accountType: string, noun: string, prompt: string, placeholder: string): InterviewPick => ({
  id,
  label,
  prompt,
  placeholder,
  multiple: true,
  build: (name) => ({ title: `${name} ${noun}`, fields: { institution: name, accountType } }),
})

export const INTERVIEW: InterviewStep[] = [
  {
    category: 'financial',
    question: 'Do you have bank accounts, super, shares or insurance?',
    why: 'Executors often miss accounts they never knew existed, especially super and insurance.',
    picks: [
      financial('bank', 'Bank accounts', 'bank', 'bank account', 'Which banks?', 'e.g. Commonwealth Bank, ING'),
      financial('super', 'Superannuation', 'superannuation', 'superannuation', 'Which super funds?', 'e.g. AustralianSuper'),
      financial('shares', 'Shares or managed funds', 'shares_brokerage', 'shares', 'Which brokers or share registries?', 'e.g. CommSec, Computershare'),
      financial('insurance', 'Life or income insurance', 'insurance', 'insurance policy', 'Which insurers?', 'e.g. TAL'),
      financial('loan', 'Loans or debts', 'loan_liability', 'loan', 'Which lenders?', 'e.g. Westpac home loan'),
    ],
  },
  {
    category: 'crypto',
    question: 'Do you own any cryptocurrency?',
    why: 'Crypto is lost for good if nobody knows it exists or where the wallet is. Never record seed phrases or keys, only where things are.',
    picks: [
      {
        id: 'exchange',
        label: 'On an exchange',
        prompt: 'Which exchanges?',
        placeholder: 'e.g. CoinSpot, Swyftx',
        multiple: true,
        build: (name) => ({ title: `${name} exchange account`, fields: { network: 'other', custodyType: 'exchange', exchangeOrWallet: name } }),
      },
      {
        id: 'hardware',
        label: 'Hardware wallet',
        prompt: 'Where is the device (and its backup) kept?',
        placeholder: 'e.g. Fireproof safe, home study',
        build: (where) => ({ title: 'Hardware wallet', fields: { network: 'other', custodyType: 'self_custody_hardware', hardwareLocation: where } }),
      },
      {
        id: 'software',
        label: 'Wallet app',
        prompt: 'Which wallet apps?',
        placeholder: 'e.g. MetaMask, Phantom',
        multiple: true,
        build: (name) => ({ title: `${name} wallet`, fields: { network: 'other', custodyType: 'self_custody_software', exchangeOrWallet: name } }),
      },
    ],
  },
  {
    category: 'digital_ip',
    question: 'Do you own domains, a website, a business or online income?',
    why: 'Domains lapse and online businesses stop earning within weeks if nobody can act.',
    picks: [
      {
        id: 'domain',
        label: 'Domain names',
        prompt: 'Which domains?',
        placeholder: 'e.g. example.com.au',
        multiple: true,
        build: (d) => ({ title: d, fields: { assetType: 'domain', identifier: d } }),
      },
      {
        id: 'website',
        label: 'Website or online store',
        prompt: 'Which sites or stores?',
        placeholder: 'e.g. Shopify store mystore.com',
        multiple: true,
        build: (s) => ({ title: s, fields: { assetType: 'website', identifier: s } }),
      },
      {
        id: 'business',
        label: 'A business I run',
        prompt: 'Business name or ABN?',
        placeholder: 'e.g. Acme Consulting Pty Ltd',
        multiple: true,
        build: (b) => ({ title: b, fields: { assetType: 'business_entity', identifier: b } }),
      },
      {
        id: 'channel',
        label: 'Income-producing channel',
        prompt: 'Which channels?',
        placeholder: 'e.g. YouTube channel, Etsy shop',
        multiple: true,
        build: (ch) => ({ title: ch, fields: { assetType: 'social_channel', identifier: ch } }),
      },
    ],
  },
  {
    category: 'online_account',
    question: 'Which online accounts would someone need to deal with?',
    why: 'Email is usually the key to everything else, and subscriptions keep charging until cancelled.',
    picks: [
      {
        id: 'email',
        label: 'Email',
        prompt: 'Which email providers?',
        placeholder: 'e.g. Gmail, Outlook',
        multiple: true,
        build: (p) => ({ title: `${p} email account`, fields: { provider: p } }),
      },
      {
        id: 'social',
        label: 'Social media',
        prompt: 'Which social networks?',
        placeholder: 'e.g. Facebook, Instagram, LinkedIn',
        multiple: true,
        build: (p) => ({ title: `${p} account`, fields: { provider: p } }),
      },
      {
        id: 'cloud',
        label: 'Photos and cloud storage',
        prompt: 'Which services?',
        placeholder: 'e.g. iCloud, Google Photos, Dropbox',
        multiple: true,
        build: (p) => ({ title: `${p} storage`, fields: { provider: p, desiredAction: 'download_then_close' } }),
      },
      {
        id: 'subscription',
        label: 'Paid subscriptions',
        prompt: 'Which subscriptions?',
        placeholder: 'e.g. Netflix, Spotify, Microsoft 365',
        multiple: true,
        build: (p) => ({ title: `${p} subscription`, fields: { provider: p, desiredAction: 'close' } }),
      },
    ],
  },
  {
    category: 'physical_location',
    question: 'Is anything important kept somewhere physical?',
    why: 'Say where things are and who holds the key, never the combination or code.',
    picks: [
      {
        id: 'will',
        label: 'My original Will',
        prompt: 'Where is the original Will kept?',
        placeholder: 'e.g. With my solicitor, Harbour & Co',
        build: (where) => ({ title: 'Original Will', fields: { itemDescription: 'Original Will', location: where } }),
      },
      {
        id: 'safe',
        label: 'Safe or deposit box',
        prompt: 'Where is it?',
        placeholder: 'e.g. Safe deposit box, NAB Perth CBD',
        build: (where) => ({ title: 'Safe / deposit box', fields: { itemDescription: 'Safe or deposit box', location: where } }),
      },
      {
        id: 'backups',
        label: 'Backup drives or documents',
        prompt: 'Where are they kept?',
        placeholder: 'e.g. Filing cabinet, home office',
        build: (where) => ({ title: 'Backups and documents', fields: { itemDescription: 'Backup drives and documents', location: where } }),
      },
    ],
  },
]

/** For each category, the chosen picks and their answers (pick id → answer text). */
export type InterviewAnswers = Partial<Record<CategoryId, Record<string, string>>>

export interface InterviewDraft {
  draft: AssetDraft
  errors: ValidationError[]
}

/** Build asset drafts from the answers, validating each (including the anti-custody guardrail). */
export function draftsFromInterview(answers: InterviewAnswers): InterviewDraft[] {
  const out: InterviewDraft[] = []
  for (const step of INTERVIEW) {
    const chosen = answers[step.category]
    if (!chosen) continue
    for (const pick of step.picks) {
      const raw = chosen[pick.id]?.trim()
      if (!raw) continue
      const values = pick.multiple ? raw.split(',').map((v) => v.trim()).filter(Boolean) : [raw]
      for (const v of values) {
        const built = pick.build(v)
        const draft: AssetDraft = { category: step.category, title: built.title, fields: { ...built.fields } }
        out.push({ draft, errors: validateAsset(draft).errors })
      }
    }
  }
  return out
}
