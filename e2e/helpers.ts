import { expect, type APIRequestContext, type Page } from '@playwright/test'

export const PORT = 5174
export const url = (host: string, path = '/') => `http://${host}:${PORT}${path}`

export interface Mail {
  tenantSlug: string
  to: string
  subject: string
  body: string
}

export async function mailbox(request: APIRequestContext): Promise<Mail[]> {
  const res = await request.get(url('localhost', '/api/dev/mailbox'), { headers: { 'x-dev-tools': '1' } })
  return (await res.json()).mail
}

/** Latest link in mail to `to`, matching a path fragment. */
export async function linkFromMail(request: APIRequestContext, to: string, fragment: string): Promise<string> {
  const mail = await mailbox(request)
  for (const m of mail) {
    if (m.to !== to) continue
    const link = m.body.match(/https?:\/\/\S+/g)?.find((l) => l.includes(fragment))
    if (link) return link
  }
  throw new Error(`no ${fragment} link mailed to ${to}`)
}

export async function registerViaForm(page: Page, opts: { name: string; email?: string; password: string }) {
  await page.fill('input[name=name]', opts.name)
  if (opts.email) await page.fill('input[name=email]', opts.email)
  await page.fill('input[name=password]', opts.password)
  await page.fill('input[name=confirm]', opts.password)
  await page.getByRole('button', { name: 'Create account' }).click()
}

/** Completes the recovery-kit step and returns the recovery key text. */
export async function acceptRecoveryKit(page: Page): Promise<string> {
  const key = (await page.getByTestId('recovery-key').textContent())!.trim()
  await page.getByTestId('confirm-saved').check()
  await page.getByRole('button', { name: 'Continue to my vault' }).click()
  await expect(page.getByRole('heading', { name: /'s vault$/ })).toBeVisible()
  return key
}

export async function login(page: Page, host: string, email: string, password: string) {
  await page.goto(url(host, '/login'))
  await page.fill('input[name=email]', email)
  await page.fill('input[name=password]', password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
}

export async function addAsset(page: Page, category: string, title: string, fields: Record<string, string>) {
  await page.getByTestId('add-asset').click()
  const form = page.getByTestId('asset-form')
  await form.locator('select[name=category]').selectOption(category)
  await form.locator('input[name=title]').fill(title)
  for (const [k, v] of Object.entries(fields)) {
    const el = form.locator(`[name=${k}]`)
    const tag = await el.evaluate((n) => n.tagName)
    if (tag === 'SELECT') await el.selectOption(v)
    else await el.fill(v)
  }
  await form.getByRole('button', { name: 'Encrypt & save' }).click()
  await expect(page.getByTestId('asset-card').filter({ hasText: title })).toBeVisible()
}
