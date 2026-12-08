/**
 * Onboard a law firm tenant (platform operator task).
 *   npm run tenant:create -- --slug harbour --name "Harbour & Co Lawyers" \
 *     --admin-email admin@harbour.test --admin-name "Hana Harbour" [--domain harbour.localhost] [--primary #0f766e]
 */
import { arg } from './common.ts'
import { openContext } from './common.ts'
import { onboardFirm } from '../tenants.ts'

const slug = arg('slug')
const name = arg('name')
const adminEmail = arg('admin-email')
const adminName = arg('admin-name', 'Firm Admin')!
if (!slug || !name || !adminEmail) {
  console.error('Usage: npm run tenant:create -- --slug <slug> --name "<Firm name>" --admin-email <email> [--admin-name "<name>"] [--domain <host>] [--primary <hex>] [--accent <hex>]')
  process.exit(1)
}
const ctx = await openContext()
const { tenant, invite } = await onboardFirm(ctx, {
  slug,
  domain: arg('domain', `${slug}.localhost`)!,
  mode: 'LAW_FIRM_WHITE_LABEL',
  name,
  theme: { primary: arg('primary', '#0f766e')!, accent: arg('accent', '#f59e0b')!, logoText: name, tagline: arg('tagline') },
  adminEmail,
  adminName,
})
console.log(`\nTenant "${tenant.name}" → http://${tenant.domain}:5173`)
console.log(`Firm admin invite for ${adminEmail}:\n  ${invite.link}\n  code: ${invite.code}\n`)
await ctx.db.close()
