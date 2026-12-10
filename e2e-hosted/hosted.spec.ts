import { expect, test } from '@playwright/test'

const BASE = 'http://localhost:8790'
const CODE = 'hosted-smoke-code-1'

test('private demo: locked without the link, then the production build works end to end', async ({ page }) => {
  const cspErrors: string[] = []
  page.on('console', (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) cspErrors.push(m.text())
  })

  await page.goto(BASE + '/')
  await expect(page.getByRole('heading', { name: 'Private demo' })).toBeVisible()
  await page.fill('input[name=access]', 'wrong code')
  await page.getByRole('button', { name: 'Open' }).click()
  await expect(page.getByText("That access code isn't right.")).toBeVisible()

  await page.goto(`${BASE}/?access=${CODE}`)
  expect(new URL(page.url()).search).toBe('') // the code is dropped from the address bar
  await expect(page.getByTestId('mode-pill')).toHaveText('Personal')

  // Registration runs Argon2id and OPAQUE (WebAssembly) under the production CSP.
  await page.getByRole('link', { name: 'Create my vault' }).click()
  await page.fill('input[name=name]', 'Hosted Smoke')
  await page.fill('input[name=email]', 'smoke@hosted.test')
  await page.fill('input[name=password]', 'hosted smoke password')
  await page.fill('input[name=confirm]', 'hosted smoke password')
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByTestId('recovery-key')).toBeVisible({ timeout: 60_000 })
  await page.getByTestId('confirm-saved').check()
  await page.getByRole('button', { name: 'Continue to my vault' }).click()
  await expect(page.getByRole('heading', { name: /'s vault$/ })).toBeVisible()

  // The service worker registers in the production build.
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !!r))).toBe(true)

  // The on-screen mailbox works behind the gate.
  await page.goto(BASE + '/dev/mailbox')
  await expect(page.getByRole('heading', { name: /mailbox/i })).toBeVisible()

  expect(cspErrors).toEqual([])
})
