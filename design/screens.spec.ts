/**
 * Captures every key screen at desktop and mobile widths, runs an axe scan on
 * each, and writes a contact sheet. Not a test suite: run `npm run screens`.
 */
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Browser, type Page } from '@playwright/test'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const WEB_PORT = 5176
const OUT = join(import.meta.dirname, 'screens', 'current')
const PASSWORD = 'demo password 123'
const SHARE_A_FILE = join(import.meta.dirname, '..', 'apps', 'server', '.screens', '.data', 'demo-share-A-alice.txt')
const VIEWPORTS = { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 } }
const url = (host: string, path = '/') => `http://${host}:${WEB_PORT}${path}`

interface Shot {
  id: string
  group: string
  title: string
  note?: string
  axe: { id: string; impact: string | null; help: string; nodes: number; examples: string[] }[]
}
const shots: Shot[] = []

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VIEWPORTS.desktop })
  // The dev toolbar isn't part of the product; keep it out of the review.
  await ctx.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const s = document.createElement('style')
      s.textContent = '.devbar{display:none!important}'
      document.head.append(s)
    })
  })
  return ctx.newPage()
}

async function shot(page: Page, group: string, title: string, note?: string) {
  await page.waitForLoadState('networkidle').catch(() => {})
  await page.waitForTimeout(250)
  const id = `${String(shots.length + 1).padStart(2, '0')}-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`
  for (const [name, size] of Object.entries(VIEWPORTS)) {
    await page.setViewportSize(size)
    await page.waitForTimeout(200)
    await page.screenshot({ path: join(OUT, `${id}-${name}.png`), fullPage: true })
  }
  await page.setViewportSize(VIEWPORTS.desktop)
  const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice']).analyze()
  shots.push({ id, group, title, note, axe: res.violations.map((v) => ({ id: v.id, impact: v.impact ?? null, help: v.help, nodes: v.nodes.length, examples: v.nodes.slice(0, 4).map((n) => `${n.target.join(' ')}: ${n.any[0]?.message ?? n.failureSummary ?? ''}`.slice(0, 240)) })) })
}

async function login(page: Page, host: string, email: string) {
  await page.goto(url(host, '/login'))
  await page.fill('input[name=email]', email)
  await page.fill('input[name=password]', PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
}

async function mailLink(page: Page, to: string, fragment: string): Promise<string> {
  const res = await page.request.get(url('localhost', '/api/dev/mailbox'), { headers: { 'x-dev-tools': '1' } })
  for (const m of (await res.json()).mail as { to: string; body: string }[]) {
    if (m.to !== to) continue
    const link = m.body.match(/https?:\/\/\S+/g)?.find((l) => l.includes(fragment))
    if (link) return link
  }
  throw new Error(`no ${fragment} link for ${to}`)
}

test.beforeAll(() => {
  rmSync(OUT, { recursive: true, force: true })
  mkdirSync(OUT, { recursive: true })
})

test.afterAll(() => {
  writeFileSync(join(OUT, 'axe.json'), JSON.stringify(shots, null, 2))
  writeFileSync(join(OUT, 'index.html'), contactSheet(shots))
})

test.describe.serial('screens', () => {
  test('personal mode', async ({ browser }) => {
    const G = 'Personal'
    const anon = await newPage(browser)
    await anon.goto(url('localhost', '/'))
    await shot(anon, G, 'Landing')
    await anon.goto(url('localhost', '/login'))
    await shot(anon, G, 'Sign in')
    await anon.goto(url('localhost', '/forgot'))
    await shot(anon, G, 'Forgot password')
    await anon.goto(url('localhost', '/register'))
    await shot(anon, G, 'Create vault')

    // A brand-new owner: recovery kit, then the empty vault.
    await anon.fill('input[name=name]', 'Riley New')
    await anon.fill('input[name=email]', 'riley@personal.test')
    await anon.fill('input[name=password]', PASSWORD)
    await anon.fill('input[name=confirm]', PASSWORD)
    await anon.getByRole('button', { name: 'Create account' }).click()
    await expect(anon.getByTestId('recovery-key')).toBeVisible({ timeout: 60_000 })
    await shot(anon, G, 'Recovery kit')
    await anon.getByTestId('confirm-saved').check()
    await anon.getByRole('button', { name: 'Continue to my vault' }).click()
    await expect(anon.getByRole('heading', { name: /'s vault$/ })).toBeVisible()
    await shot(anon, G, 'Empty vault', 'First thing a new owner sees')

    // Guided setup: a couple of questions answered, then review (not saved).
    await anon.getByRole('link', { name: 'Start guided setup' }).click()
    await shot(anon, G, 'Guided setup question')
    await anon.getByRole('button', { name: 'Yes' }).click()
    await anon.locator('.chip').first().click()
    await anon.locator('.chip').nth(1).click()
    for (const input of await anon.locator('input[name^=setup-]').all()) await input.fill('Commonwealth Bank')
    await shot(anon, G, 'Guided setup answering')
    for (let i = 0; i < 8; i++) {
      const next = anon.getByRole('button', { name: /^(Next|Review)$/ })
      if (!(await next.isVisible())) break
      if (!(await next.isEnabled())) await anon.getByRole('button', { name: 'No / skip' }).click()
      await next.click()
    }
    await expect(anon.getByTestId('setup-drafts')).toBeVisible()
    await shot(anon, G, 'Guided setup review')

    // The seeded demo owner with a populated vault.
    const dana = await newPage(browser)
    await login(dana, 'localhost', 'demo@personal.test')
    await expect(dana.getByRole('heading', { name: /'s vault$/ })).toBeVisible({ timeout: 60_000 })
    await shot(dana, G, 'Vault dashboard', 'Populated with the seeded sample assets')
    await dana.getByTestId('add-asset').click()
    await expect(dana.getByTestId('asset-form')).toBeVisible()
    await shot(dana, G, 'Add asset form')
    await dana.getByRole('button', { name: 'Cancel' }).click()
    await dana.getByRole('button', { name: 'Preview asset schedule' }).click()
    await expect(dana.getByTestId('schedule')).toBeVisible()
    await shot(dana, G, 'Asset schedule preview', 'Includes the executor checklist')
    await dana.getByRole('button', { name: 'Hide asset schedule' }).click()
    await dana.getByRole('link', { name: 'Devices & recovery' }).click()
    await expect(dana.getByTestId('passkeys')).toBeVisible()
    await shot(dana, G, 'Devices and recovery', 'Devices, passkeys, offline copy')
    await dana.goto(url('localhost', '/vault'))
    await expect(dana).toHaveURL(/\/unlock/)
    await shot(dana, G, 'Unlock', 'After a reload, keys are forgotten')

    await anon.goto(url('localhost', '/dev/mailbox'))
    await shot(anon, G, 'Dev mailbox', 'Demo-only on-screen inbox')
  })

  test('law firm mode', async ({ browser }) => {
    const G = 'Law firm (Harbour)'
    const H = 'harbour.localhost'
    const anon = await newPage(browser)
    await anon.goto(url(H, '/'))
    await shot(anon, G, 'Firm landing')
    await anon.goto(url(H, '/login'))
    await shot(anon, G, 'Firm sign in')
    await anon.goto(url(H, '/register'))
    await shot(anon, G, 'Register without invite')

    // Client (owner) view.
    const alice = await newPage(browser)
    await login(alice, H, 'alice@client.test')
    await expect(alice.getByRole('heading', { name: /'s vault$/ })).toBeVisible({ timeout: 60_000 })
    await shot(alice, G, 'Client vault dashboard')
    await alice.getByRole('link', { name: 'Estate packet', exact: true }).click()
    await expect(alice.getByTestId('packet')).toBeVisible()
    await shot(alice, G, 'Estate packet')
    await alice.getByRole('link', { name: 'Activity' }).click()
    await expect(alice.getByTestId('activity')).toBeVisible()
    await shot(alice, G, 'Client activity')

    // Firm portal: admin, locked then unlocked.
    const admin = await newPage(browser)
    await login(admin, H, 'admin@harbour.test')
    await expect(admin.getByRole('heading', { name: /firm portal/ })).toBeVisible({ timeout: 60_000 })
    await shot(admin, G, 'Firm portal (admin)')
    const prompt = admin.getByTestId('firm-unlock')
    if (await prompt.isVisible()) {
      await prompt.locator('input[name=unlockPassword]').fill(PASSWORD)
      await prompt.getByRole('button', { name: 'Unlock', exact: true }).click()
      await expect(prompt).toHaveCount(0)
      await shot(admin, G, 'Firm portal unlocked')
    }

    // Staff opens a release case for Alice.
    const staff = await newPage(browser)
    await login(staff, H, 'staff@harbour.test')
    await expect(staff.getByRole('heading', { name: /firm portal/ })).toBeVisible({ timeout: 60_000 })
    await shot(staff, G, 'Firm portal (staff)')
    await staff.getByTestId('client-row').filter({ hasText: 'Alice Client' }).getByRole('button', { name: 'Open release case' }).click()
    await shot(staff, G, 'Open release case form')
    await staff.fill('input[name=executorName]', 'Eve Executor')
    await staff.fill('input[name=executorEmail]', 'eve@exec.test')
    await staff.getByRole('button', { name: /Open case/ }).click()
    await expect(staff.getByText(/went only to the executor/)).toBeVisible()
    await shot(staff, G, 'Release case opened')

    const code = decodeURIComponent(new URL(await mailLink(staff, 'eve@exec.test', '/recover?code=')).searchParams.get('code')!)
    const exec = await newPage(browser)
    await exec.goto(url(H, '/recover'))
    await shot(exec, G, 'Executor access start')
    await exec.goto(url(H, `/recover?code=${encodeURIComponent(code)}`))
    await expect(exec.getByRole('heading', { name: 'Waiting for verification' })).toBeVisible()
    await shot(exec, G, 'Executor waiting')

    // The client sees the alert.
    await alice.goto(url(H, '/vault'))
    await alice.fill('input[name=password]', PASSWORD)
    await alice.getByRole('button', { name: 'Unlock', exact: true }).click()
    await expect(alice.getByTestId('release-alert')).toBeVisible()
    await shot(alice, G, 'Client release alert')

    // Admin verifies and releases Share B.
    const fingerprint = (await exec.getByTestId('device-fingerprint').textContent())!.trim()
    await admin.goto(url(H, '/firm'))
    await admin.getByRole('row').filter({ hasText: 'Alice Client' }).getByRole('link', { name: /View case|Manage/ }).first().click()
    await expect(admin.locator('input[name=dcRef]')).toBeVisible()
    await shot(admin, G, 'Case verification')
    await admin.fill('input[name=dcRef]', 'WA BDM 2026/000123')
    await admin.fill('input[name=willRef]', 'Will dated 1 March 2024')
    await admin.fill('input[name=fingerprint]', fingerprint)
    await admin.check('input[name=dcSighted]')
    await admin.check('input[name=willOk]')
    await admin.getByRole('button', { name: 'Record verification' }).click()
    await expect(admin.getByRole('heading', { name: /Release the firm's share/ })).toBeVisible()
    const p2 = admin.getByTestId('firm-unlock')
    if (await p2.isVisible()) {
      await p2.locator('input[name=unlockPassword]').fill(PASSWORD)
      await p2.getByRole('button', { name: 'Unlock', exact: true }).click()
      await expect(p2).toHaveCount(0)
    }
    await shot(admin, G, 'Case ready to release')
    await admin.getByRole('button', { name: 'Release Share B to executor' }).click()
    await expect(admin.getByText('Share B released', { exact: true })).toBeVisible()
    await shot(admin, G, 'Case released')

    // Executor combines Share A + B.
    await expect(exec.getByTestId('enter-share-a')).toBeVisible({ timeout: 30_000 })
    await shot(exec, G, 'Executor enter Share A')
    await exec.fill('textarea[name=shareA]', readFileSync(SHARE_A_FILE, 'utf8').trim())
    await exec.getByRole('button', { name: 'Open the asset schedule' }).click()
    await expect(exec.getByTestId('schedule')).toBeVisible()
    await shot(exec, G, 'Executor asset schedule', 'Schedule + executor checklist')
  })
})

function contactSheet(list: Shot[]): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
  const groups = [...new Set(list.map((s) => s.group))]
  const body = groups
    .map((g) => {
      const cards = list
        .filter((s) => s.group === g)
        .map((s) => {
          const issues = s.axe.length
            ? `<details><summary>${s.axe.length} accessibility issue${s.axe.length > 1 ? 's' : ''}</summary><ul>${s.axe.map((v) => `<li><b>${esc(v.impact ?? '')}</b> ${esc(v.help)} (${v.nodes})</li>`).join('')}</ul></details>`
            : '<p class="ok">No accessibility issues found</p>'
          return `<article id="${s.id}">
  <h3>${esc(s.id.slice(0, 2))}. ${esc(s.title)}</h3>${s.note ? `<p class="note">${esc(s.note)}</p>` : ''}
  <div class="pair">
    <a href="${s.id}-desktop.png" target="_blank"><img src="${s.id}-desktop.png" alt="${esc(s.title)}, desktop" loading="lazy"></a>
    <a href="${s.id}-mobile.png" target="_blank"><img src="${s.id}-mobile.png" alt="${esc(s.title)}, mobile" loading="lazy" class="m"></a>
  </div>${issues}
</article>`
        })
        .join('\n')
      return `<section><h2>${esc(g)}</h2>${cards}</section>`
    })
    .join('\n')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Screens: current UI</title>
<style>
body{font:15px/1.5 system-ui,sans-serif;margin:0;padding:2rem;background:#f4f5f7;color:#111}
h1{margin:0 0 .25rem}h2{margin:2.5rem 0 1rem;border-bottom:1px solid #ccd;padding-bottom:.4rem}
article{background:#fff;border:1px solid #dde;border-radius:8px;padding:1rem 1.25rem;margin-bottom:1.25rem}
h3{margin:0 0 .25rem}.note{margin:0 0 .5rem;color:#555}
.pair{display:flex;gap:1rem;align-items:flex-start}
.pair a:first-child{flex:1}.pair img{width:100%;max-height:520px;object-fit:cover;object-position:top;border:1px solid #ccd;border-radius:4px}
.pair img.m{width:180px}.ok{color:#1a7f37;margin:.5rem 0 0}details{margin-top:.5rem}summary{color:#b35900;cursor:pointer}
</style></head><body><h1>Current UI</h1><p>${list.length} screens, desktop 1440 wide and mobile 390 wide. Click an image to open it full size.</p>
${body}</body></html>`
}
