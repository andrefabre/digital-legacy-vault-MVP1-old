/**
 * Seed local tenants and demo accounts:
 *   npm run seed            → personal tenant + two law firms (admin invites printed)
 *   npm run seed -- --demo  → also creates ready-to-use demo accounts, assets and an estate packet
 *
 * Demo accounts are created through the real client-core flows (OPAQUE,
 * client-side keys) against an in-process copy of the API. Stop the dev
 * server first.
 */
import './demo-env.ts'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  Api,
  getConfig,
  grantFirmKey,
  issueAndStorePacket,
  ready,
  register,
  saveVault,
  setupFirmKeys,
  unlockFirmAccess,
} from '@vault/client-core'
import type { Asset, StaffDTO, VaultPayload } from '@vault/shared'
import { createApp } from '../app.ts'
import { linkFor } from '../context.ts'
import { domainFor, onboardFirm, PERSONAL_TENANT, upsertTenant } from '../tenants.ts'
import { dataDir, flag, openContext } from './common.ts'

const DEMO_PASSWORD = 'demo password 123'

await ready()
const ctx = await openContext()
const app = createApp(ctx)
const client = (host: string) => new Api((path, init) => app.request(`http://${host}${path}`, init))

await upsertTenant(ctx, PERSONAL_TENANT)
const firms = [
  { slug: 'harbour', name: 'Harbour & Co Lawyers', primary: '#0f766e', accent: '#f59e0b', tagline: 'Estate planning · Perth', admin: 'Hana Harbour' },
  { slug: 'summit', name: 'Summit Estate Law', primary: '#7c2d12', accent: '#0284c7', tagline: 'Wills & probate · Fremantle', admin: 'Sam Summit' },
]

const existing = new Set((await ctx.db.admin.query<{ slug: string }>('select slug from tenants')).rows.map((r) => r.slug))
const invites: Record<string, { code: string; link: string }> = {}
for (const f of firms) {
  if (existing.has(f.slug)) {
    console.log(`• ${f.name} already exists, skipping`)
    continue
  }
  const { invite } = await onboardFirm(ctx, {
    slug: f.slug,
    domain: domainFor(f.slug),
    mode: 'LAW_FIRM_WHITE_LABEL',
    name: f.name,
    theme: { primary: f.primary, accent: f.accent, logoText: f.name, tagline: f.tagline },
    adminEmail: `admin@${f.slug}.test`,
    adminName: f.admin,
  })
  invites[f.slug] = invite
}

const now = () => new Date().toISOString()
const asset = (category: Asset['category'], title: string, fields: Record<string, string>): Asset => ({
  id: crypto.randomUUID(),
  category,
  title,
  fields,
  createdAt: now(),
  updatedAt: now(),
})
const sampleAssets = (): Asset[] => [
  asset('crypto', 'Bitcoin cold storage', {
    network: 'bitcoin',
    custodyType: 'self_custody_hardware',
    publicAddress: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
    exchangeOrWallet: 'Ledger Nano X',
    hardwareLocation: 'Fireproof safe, home study. Metal backup plate with the solicitor.',
    claimInstructions: 'Value at date of death from the public address. The executor needs specialist help to move the funds.',
    estimatedValueAud: '42000',
  }),
  asset('crypto', 'CoinSpot account', {
    network: 'ethereum',
    custodyType: 'exchange',
    publicAddress: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
    exchangeOrWallet: 'CoinSpot',
    claimInstructions: 'Email CoinSpot support with the death certificate and Grant of Probate. They transfer to the estate account.',
    estimatedValueAud: '8500',
  }),
  asset('financial', 'Everyday + savings', {
    institution: 'Commonwealth Bank',
    accountType: 'bank',
    accountReference: 'BSB 066-000, accounts ending 4821 and 9930',
    contactChannel: 'CommBank Deceased Estates 13 22 21',
    claimInstructions: 'Bereavement Care team. Provide death certificate and Will.',
    estimatedValueAud: '23000',
  }),
  asset('financial', 'Superannuation', {
    institution: 'AustralianSuper',
    accountType: 'superannuation',
    accountReference: 'Member no. ending 7712',
    claimInstructions: 'Binding death nomination on file (spouse). Contact the fund directly.',
  }),
  asset('digital_ip', 'Consulting business domain', {
    assetType: 'domain',
    identifier: 'example-consulting.com.au',
    registrarOrPlatform: 'VentraIP',
    renewalDate: '2027-06-30',
    successionNotes: 'Business partner Jo can keep the site running. Auto-renew is on.',
  }),
  asset('online_account', 'Google account', {
    provider: 'Google',
    accountIdentifier: 'owner.example@gmail.com',
    legacyFeature: 'google_inactive_account_manager',
    desiredAction: 'download_then_close',
  }),
  asset('physical_location', 'Original Will', {
    itemDescription: 'Original signed Will and Estate Recovery Packet',
    location: 'Safe custody, Harbour & Co Lawyers',
    accessHolder: 'Harbour & Co Lawyers',
  }),
]

if (flag('demo')) {
  const out: string[] = []
  // Personal demo
  try {
    const api = client(domainFor('personal'))
    const r = await register(api, { email: 'demo@personal.test', password: DEMO_PASSWORD, displayName: 'Dana Demo', deviceLabel: 'Seed script', createVault: true, mode: 'PERSONAL_ONLY' })
    const payload: VaultPayload = { ...r.vault!.payload, assets: sampleAssets() }
    await saveVault(api, r.vault!, payload)
    out.push(`PERSONAL  ${linkFor(ctx, domainFor('personal'), '')}  demo@personal.test / ${DEMO_PASSWORD}`, `          recovery key: ${r.recoveryKey}`)
  } catch (e) {
    out.push(`PERSONAL  demo@personal.test already exists (${(e as Error).message})`)
  }

  // Harbour demo: admin + firm keys + client with packet
  if (invites.harbour) {
    const admin = client(domainFor('harbour'))
    const cfg = await getConfig(admin)
    await register(admin, { email: 'admin@harbour.test', password: DEMO_PASSWORD, displayName: 'Hana Harbour', deviceLabel: 'Seed script', inviteCode: invites.harbour.code, createVault: false, mode: 'LAW_FIRM_WHITE_LABEL' })
    const firmKey = await setupFirmKeys(admin, await unlockFirmAccess(admin, DEMO_PASSWORD, { tenantId: cfg.tenantId, email: 'admin@harbour.test' }))
    const { code: staffCode } = await admin.post<{ code: string }>('/api/firm/invites', { email: 'staff@harbour.test', displayName: 'Sol Staff', role: 'firm_staff' })
    await register(client(domainFor('harbour')), { email: 'staff@harbour.test', password: DEMO_PASSWORD, displayName: 'Sol Staff', deviceLabel: 'Seed script', inviteCode: staffCode, createVault: false, mode: 'LAW_FIRM_WHITE_LABEL' })
    const { staff } = await admin.get<{ staff: StaffDTO[] }>('/api/firm/staff')
    const sol = staff.find((u) => u.email === 'staff@harbour.test')!
    // The seed plays both people, so it reads Sol's fingerprint directly; in real life Sol reads it out.
    await grantFirmKey(admin, firmKey, { userId: sol.userId, publicKey: sol.publicKey! }, sol.publicKeyFingerprint!)
    const { code: clientCode } = await admin.post<{ code: string }>('/api/firm/invites', { email: 'alice@client.test', displayName: 'Alice Client', role: 'owner' })
    const alice = client(domainFor('harbour'))
    const reg = await register(alice, { email: 'alice@client.test', password: DEMO_PASSWORD, displayName: 'Alice Client', deviceLabel: 'Seed script', inviteCode: clientCode, createVault: true, mode: 'LAW_FIRM_WHITE_LABEL' })
    const vault = await saveVault(alice, reg.vault!, { ...reg.vault!.payload, assets: sampleAssets() })
    const issued = await issueAndStorePacket(alice, vault, await getConfig(alice))
    const packet = issued.payload.estatePacket!
    const shareFile = join(dataDir, 'demo-share-A-alice.txt')
    writeFileSync(shareFile, `${packet.shareA}\n`)
    // A second, packet-less client, so the "invite → onboard" path can be tried by hand.
    const { link: bobLink } = await admin.post<{ link: string }>('/api/firm/invites', { email: 'bob@client.test', displayName: 'Bob Client', role: 'owner' })
    out.push(
      `LAW FIRM  ${linkFor(ctx, domainFor('harbour'), '')}`,
      `          firm admin  admin@harbour.test / ${DEMO_PASSWORD}`,
      `          firm staff  staff@harbour.test / ${DEMO_PASSWORD}`,
      `          client      alice@client.test / ${DEMO_PASSWORD}  (estate packet issued; recovery key: ${reg.recoveryKey})`,
      `          Alice's Share A (normally printed in the packet): ${shareFile}`,
      `          uninvited client to try onboarding: ${bobLink}`,
    )
  }

  // Summit: claim its admin invite too. On the shared hosted demo every tester can read the
  // on-screen mailbox, so an unclaimed firm-admin invite would let anyone become that firm's admin.
  if (invites.summit) {
    const summit = client(domainFor('summit'))
    const cfg = await getConfig(summit)
    await register(summit, { email: 'admin@summit.test', password: DEMO_PASSWORD, displayName: 'Sam Summit', deviceLabel: 'Seed script', inviteCode: invites.summit.code, createVault: false, mode: 'LAW_FIRM_WHITE_LABEL' })
    await setupFirmKeys(summit, await unlockFirmAccess(summit, DEMO_PASSWORD, { tenantId: cfg.tenantId, email: 'admin@summit.test' }))
    out.push(`LAW FIRM  ${linkFor(ctx, domainFor('summit'), '')}`, `          firm admin  admin@summit.test / ${DEMO_PASSWORD}`)
  }
  console.log('\nDemo accounts\n' + out.join('\n'))
}

for (const [slug, inv] of Object.entries(invites)) {
  if (flag('demo') && (slug === 'harbour' || slug === 'summit')) continue
  console.log(`\nFirm admin invite for ${slug}: ${inv.link}`)
}
console.log(`\nAll outgoing "emails" (invites, alerts) are in the on-screen mailbox: ${linkFor(ctx, domainFor('personal'), '/dev/mailbox')}\n`)
await ctx.db.close()
