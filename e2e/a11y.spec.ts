import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { acceptRecoveryKit, addAsset, registerViaForm, url } from './helpers'

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21aa']

async function violations(page: Page) {
  const res = await new AxeBuilder({ page }).withTags(WCAG).exclude('.devbar').analyze()
  return res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)
}

test.describe('accessibility and layout', () => {
  for (const [host, name] of [
    ['localhost', 'personal'],
    ['harbour.localhost', 'law firm (tenant colours)'],
  ] as const) {
    test(`public pages pass WCAG AA checks: ${name}`, async ({ page }) => {
      for (const path of ['/', '/login', '/register']) {
        await page.goto(url(host, path))
        await expect(page.locator('h1').first()).toBeVisible()
        expect(await violations(page), `${host}${path}`).toEqual([])
      }
    })
  }

  test('owner vault: recovery kit, dashboard and schedule pass AA, and asset cards stay readable on a phone', async ({ page }) => {
    await page.goto(url('localhost', '/register'))
    await registerViaForm(page, { name: 'Ada Access', email: 'ada@personal.test', password: 'ada access password' })
    await expect(page.getByTestId('recovery-kit')).toBeVisible()
    expect(await violations(page), 'recovery kit').toEqual([])
    await acceptRecoveryKit(page)
    await addAsset(page, 'financial', 'Everyday savings', {
      institution: 'Commonwealth Bank',
      accountType: 'bank',
      claimInstructions: 'Bereavement Care team. Provide the death certificate and Will.',
    })
    expect(await violations(page), 'dashboard').toEqual([])
    await page.getByRole('button', { name: 'Preview asset schedule' }).click()
    await expect(page.getByTestId('schedule')).toBeVisible()
    expect(await violations(page), 'schedule').toEqual([])

    // At phone width each value gets the card's full width, not a sliver beside a long label.
    await page.setViewportSize({ width: 390, height: 844 })
    const card = page.getByTestId('asset-card').first()
    const cardWidth = (await card.boundingBox())!.width
    for (const dd of await card.locator('dd').all()) {
      expect((await dd.boundingBox())!.width).toBeGreaterThan(cardWidth * 0.8)
    }
  })
})
