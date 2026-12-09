import { expect, test } from '@playwright/test'
import { acceptRecoveryKit, registerViaForm, url } from './helpers'

test('guided setup: five questions turn into encrypted assets, and secrets are refused', async ({ page }) => {
  const bodies: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('/api/') && r.postData()) bodies.push(r.postData()!)
  })

  await page.goto(url('localhost'))
  await page.getByRole('link', { name: 'Create my vault' }).click()
  await registerViaForm(page, { name: 'Gus Guided', email: 'gus@personal.test', password: 'gus guided password' })
  await acceptRecoveryKit(page)

  await page.getByRole('link', { name: 'Start guided setup' }).click()
  await expect(page.getByTestId('setup-progress')).toHaveText('Guided setup · question 1 of 5')

  // 1. Financial: two banks from one answer.
  await page.getByRole('button', { name: 'Yes' }).click()
  await page.getByLabel('Bank accounts').check()
  await page.fill('input[name=setup-bank]', 'Commonwealth Bank, ING')
  await page.getByRole('button', { name: 'Next' }).click()

  // 2. Crypto: a combination is caught by the guardrail and blocks progress.
  await page.getByRole('button', { name: 'Yes' }).click()
  await page.getByLabel('Hardware wallet').check()
  await page.fill('input[name=setup-hardware]', 'Study safe, combination 4821')
  await expect(page.getByText('This looks like a PIN')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Next' })).toBeDisabled()
  await page.fill('input[name=setup-hardware]', 'Fireproof safe, home study')
  await page.getByRole('button', { name: 'Next' }).click()

  // 3 and 4: skipped.
  await page.getByRole('button', { name: 'No / skip' }).click()
  await page.getByRole('button', { name: 'Next' }).click()
  await page.getByRole('button', { name: 'No / skip' }).click()
  await page.getByRole('button', { name: 'Next' }).click()

  // 5. Physical: where the Will is.
  await page.getByRole('button', { name: 'Yes' }).click()
  await page.getByLabel('My original Will').check()
  await page.fill('input[name=setup-will]', 'With my solicitor')
  await page.getByRole('button', { name: 'Review' }).click()

  await expect(page.getByTestId('setup-draft')).toHaveCount(4)
  await page.getByRole('button', { name: 'Encrypt & save 4 assets' }).click()
  await expect(page.getByText('4 assets encrypted and saved')).toBeVisible()
  await expect(page.getByTestId('asset-card')).toHaveCount(4)
  await expect(page.getByTestId('asset-card').filter({ hasText: 'ING bank account' })).toBeVisible()

  // Answers only ever left the browser as ciphertext.
  for (const b of bodies) {
    expect(b).not.toContain('Commonwealth Bank')
    expect(b).not.toContain('Fireproof safe')
  }
})
