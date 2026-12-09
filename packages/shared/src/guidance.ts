/**
 * Executor guidance: practical next steps for each recorded asset, in Australian terms.
 *
 * General information only, phrased so an executor knows which official channel to use. It is not
 * legal advice; the firm (or the executor's lawyer) decides what applies to the estate. The owner's
 * own "how to claim" instructions always come first.
 */
import type { Asset, VaultPayload } from './assets.ts'

export interface GuidanceStep {
  /** Stable within the asset, so a ticked checklist survives re-rendering. */
  key: string
  text: string
  /** Safety-critical advice is highlighted in the UI. */
  warning?: boolean
}

export interface ChecklistItem extends GuidanceStep {
  /** Unique across the checklist: `general:<key>` or `<assetId>:<key>`. */
  id: string
}

export interface ChecklistSection {
  id: string
  title: string
  subtitle?: string
  items: ChecklistItem[]
}

const s = (key: string, text: string, warning = false): GuidanceStep => ({ key, text, ...(warning ? { warning } : {}) })

export const GENERAL_STEPS: GuidanceStep[] = [
  s('certificates', 'Order several certified copies of the Death Certificate from the Registry of Births, Deaths and Marriages. Most institutions want their own copy.'),
  s('will', 'Confirm you hold the original, last unrevoked Will and that you are the named executor.'),
  s('probate', 'Ask the lawyer whether a Grant of Probate is needed. Many banks and platforms release larger balances only after probate.'),
  s('no-logins', "Don't sign in to the deceased's accounts with their credentials, even if you know them. Use each institution's deceased-estate process instead.", true),
  s('valuation', 'Record the value of each asset at the date of death. You will need it for the Statement of Assets and Liabilities.'),
  s('notify-gov', 'Notify Services Australia (Centrelink/Medicare) and arrange the final tax return with the ATO or the accountant.'),
]

function financialSteps(f: Record<string, string>): GuidanceStep[] {
  switch (f.accountType) {
    case 'bank':
    case 'term_deposit':
    case 'managed_fund':
      return [
        s('contact', `Contact ${f.institution || 'the institution'}'s deceased estates (bereavement) team${f.contactChannel ? ` (${f.contactChannel})` : ''}. Accounts are usually frozen once they're notified.`),
        s('documents', 'Provide the Death Certificate, the Will and your ID. Ask what their threshold is for releasing funds without probate.'),
        s('statement', 'Request a date-of-death balance statement for the Statement of Assets and Liabilities.'),
      ]
    case 'superannuation':
      return [
        s('contact', `Contact ${f.institution || 'the super fund'} to lodge a death benefit claim.`),
        s('nomination', "Ask whether there is a binding death benefit nomination. Super often doesn't form part of the estate and may be paid directly to dependants."),
        s('insurance', 'Ask whether the account includes death cover (life insurance inside super).'),
      ]
    case 'shares_brokerage':
      return [
        s('registry', `Contact ${f.institution || 'the broker'} and the share registry (e.g. Computershare, MUFG/Link) about transmitting or selling the holdings.`),
        s('statement', 'Request a holding statement as at the date of death, including the HIN or SRN.'),
      ]
    case 'insurance':
      return [
        s('claim', `Lodge a claim with ${f.institution || 'the insurer'} with the Death Certificate. Check who the nominated beneficiary is.`),
        s('premiums', 'Ask them to stop premium debits while the claim is processed.'),
      ]
    case 'loan_liability':
      return [
        s('notify', `Notify ${f.institution || 'the lender'} of the death and ask for a payout figure.`),
        s('liability', 'Record it as a liability on the Statement of Assets and Liabilities. Check for any loan protection insurance.'),
      ]
    default:
      return [s('contact', `Contact ${f.institution || 'the institution'} and ask for their deceased-estate process and a date-of-death statement.`)]
  }
}

function cryptoSteps(f: Record<string, string>): GuidanceStep[] {
  const seedWarning = s(
    'no-seed',
    'Never type a seed phrase or private key into a website, app or form, and never share it with anyone who offers to "recover" funds. Legitimate exchanges and specialists never ask for it.',
    true,
  )
  const value = f.publicAddress
    ? [s('value', `Check the balance at the date of death with a public block explorer using the recorded address (${f.publicAddress}). Looking up an address is safe and moves nothing.`)]
    : []
  switch (f.custodyType) {
    case 'exchange':
      return [
        s('contact', `Contact ${f.exchangeOrWallet || 'the exchange'}'s support team and ask for their deceased-estate process. Australian exchanges are registered with AUSTRAC and have one.`),
        s('documents', 'Provide the Death Certificate, the Will and (usually) the Grant of Probate. Ask them to transfer or sell the holdings into the estate account.'),
        ...value,
        seedWarning,
      ]
    case 'self_custody_hardware':
    case 'self_custody_software':
      return [
        s('locate', f.hardwareLocation ? `Locate the device or backup: ${f.hardwareLocation}. Keep it secure and record who handles it.` : 'Locate the wallet device or its backup and keep it secure.'),
        ...value,
        s('specialist', 'Engage a reputable specialist (ask the firm) to move the funds into the estate. Do this with the lawyer, not alone.'),
        seedWarning,
      ]
    case 'multisig':
      return [
        s('cosigners', `Contact the other key holders or the collaborative custody provider${f.exchangeOrWallet ? ` (${f.exchangeOrWallet})` : ''} about their inheritance process.`),
        ...value,
        seedWarning,
      ]
    default:
      return [...value, s('specialist', 'Ask the firm for a specialist to identify and move these holdings.'), seedWarning]
  }
}

function digitalIpSteps(f: Record<string, string>): GuidanceStep[] {
  switch (f.assetType) {
    case 'domain':
      return [
        s('renewal', `Make sure ${f.identifier || 'the domain'} doesn't lapse${f.renewalDate ? ` (renews ${f.renewalDate})` : ''}. Pay the renewal if needed while the estate is administered.`),
        s('transfer', `Ask ${f.registrarOrPlatform || 'the registrar'} for their deceased-registrant transfer process. .au domains also require the new holder to meet eligibility rules.`),
      ]
    case 'website':
    case 'software_saas':
      return [
        s('keep-running', `Keep hosting and subscriptions with ${f.registrarOrPlatform || 'the platform'} paid until you decide whether to sell, transfer or close.`),
        s('contact', 'Contact the platform for their process to transfer the account to the estate or a beneficiary.'),
      ]
    case 'business_entity':
      return [
        s('director', 'If the deceased was the sole director, a new director must be appointed. Ask the lawyer: the executor may be able to appoint one (Corporations Act s 201F).'),
        s('asic', 'Notify ASIC of the change of officeholders within 28 days.'),
        s('continuity', f.successionNotes ? `Owner's continuity notes: ${f.successionNotes}` : 'Speak to the accountant about keeping the business trading.'),
      ]
    case 'intellectual_property':
      return [s('ip', 'Record the change of ownership with IP Australia once the estate transfers it.')]
    case 'social_channel':
      return [s('income', `Contact ${f.registrarOrPlatform || 'the platform'} about transferring the channel or its income to the estate.`)]
    default:
      return [s('contact', 'Contact the platform or registry about transferring this asset to the estate.')]
  }
}

const PROVIDER_STEPS: [RegExp, string][] = [
  [/google|gmail|youtube/i, "Use Google's request process for a deceased user's account. If Inactive Account Manager was set up, the nominated contacts may already have been sent data."],
  [/apple|icloud/i, 'If a Legacy Contact was set up, they can request access with the access key and the Death Certificate. Otherwise Apple generally needs a court order.'],
  [/facebook|instagram|meta/i, 'Request memorialisation or removal through Meta. A Legacy Contact (if set) can manage a memorialised Facebook profile.'],
  [/microsoft|outlook|hotmail/i, 'Contact Microsoft about closing the account. Data release generally needs legal documents.'],
  [/linkedin/i, 'Use LinkedIn\'s process to report a deceased member and close the profile.'],
]

function onlineAccountSteps(f: Record<string, string>): GuidanceStep[] {
  const provider = f.provider || 'the provider'
  const steps: GuidanceStep[] = []
  const specific = PROVIDER_STEPS.find(([re]) => re.test(provider))
  steps.push(s('provider', specific ? specific[1] : `Look up ${provider}'s process for a deceased user's account and follow it with the Death Certificate.`))
  const wish: Record<string, string> = {
    memorialise: 'The owner asked for this account to be memorialised.',
    close: 'The owner asked for this account to be closed.',
    download_then_close: 'The owner asked for their data to be downloaded first, then the account closed.',
    transfer: 'The owner asked for this account to be transferred.',
    keep_active: 'The owner asked for this account to stay active.',
  }
  if (f.desiredAction && wish[f.desiredAction]) steps.push(s('wishes', wish[f.desiredAction]!))
  steps.push(s('billing', 'Cancel paid plans and card-on-file subscriptions so they stop charging the estate.'))
  return steps
}

function physicalSteps(f: Record<string, string>): GuidanceStep[] {
  return [
    s('retrieve', `Retrieve ${f.itemDescription || 'the item'} from ${f.location || 'its recorded location'}${f.accessHolder ? ` (access held by ${f.accessHolder})` : ''}. Banks usually need the Death Certificate and probate to open a safe deposit box.`),
    s('custody', 'Note who collected it and when, so there is a clear chain of custody.'),
  ]
}

/** Next steps for one asset. The owner's own claim instructions come first when they wrote any. */
export function guidanceFor(asset: Asset): GuidanceStep[] {
  const f = asset.fields
  const own = f.claimInstructions?.trim() ? [s('owner', `Owner's instructions: ${f.claimInstructions.trim()}`)] : []
  const byCategory: Record<Asset['category'], (f: Record<string, string>) => GuidanceStep[]> = {
    financial: financialSteps,
    crypto: cryptoSteps,
    digital_ip: digitalIpSteps,
    online_account: onlineAccountSteps,
    physical_location: physicalSteps,
  }
  return [...own, ...(byCategory[asset.category]?.(f) ?? [])]
}

/** The first practical step for an asset, for the schedule's "Next step" column. */
export function nextStepFor(asset: Asset): string {
  const steps = guidanceFor(asset)
  return (steps.find((x) => x.key !== 'owner') ?? steps[0])?.text ?? ''
}

/** The executor's full checklist: general first steps, then a section per asset. */
export function executorChecklist(payload: VaultPayload): ChecklistSection[] {
  return [
    { id: 'general', title: 'First steps', items: GENERAL_STEPS.map((x) => ({ ...x, id: `general:${x.key}` })) },
    ...payload.assets.map((a) => ({
      id: a.id,
      title: a.title,
      subtitle: a.fields.institution || a.fields.exchangeOrWallet || a.fields.provider || a.fields.registrarOrPlatform || a.fields.location || undefined,
      items: guidanceFor(a).map((x) => ({ ...x, id: `${a.id}:${x.key}` })),
    })),
  ]
}
