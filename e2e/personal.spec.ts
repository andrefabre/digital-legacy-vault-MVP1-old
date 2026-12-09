import { expect, test } from '@playwright/test'
import { acceptRecoveryKit, addAsset, login, registerViaForm, url } from './helpers'

const HOST = 'localhost'
const EMAIL = 'pat@personal.test'
const PASSWORD = 'pat personal password'
const CANARY = 'CANARY-PERSONAL-91f2'

test.describe.serial('PERSONAL_ONLY mode', () => {
  let recoveryKey = ''

  test('register, see recovery kit, add assets: nothing leaves the browser in plaintext', async ({ page }) => {
    const bodies: string[] = []
    page.on('request', (r) => {
      if (r.url().includes('/api/')) bodies.push(r.postData() ?? '')
    })

    await page.goto(url(HOST))
    await expect(page.getByTestId('mode-pill')).toHaveText('Personal')
    await page.getByRole('link', { name: 'Create my vault' }).click()
    await registerViaForm(page, { name: 'Pat Personal', email: EMAIL, password: PASSWORD })
    recoveryKey = await acceptRecoveryKit(page)
    expect(recoveryKey).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4})+$/)

    await addAsset(page, 'financial', `Everyday account ${CANARY}`, {
      institution: 'Westpac',
      accountType: 'bank',
      accountReference: 'acct ending 1234',
    })
    await addAsset(page, 'crypto', 'Hardware wallet', {
      network: 'bitcoin',
      custodyType: 'self_custody_hardware',
      publicAddress: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
      hardwareLocation: 'Safe in the study',
    })
    await expect(page.getByTestId('asset-count')).toHaveText('2')

    // Vault health points at real gaps, and the owner can set how often they're reminded to review.
    const health = page.getByTestId('vault-health')
    await expect(health).toContainText('Every asset says how to claim it')
    await expect(health).toContainText('without claim instructions')
    await health.locator('select[name=reviewInterval]').selectOption('12')
    await expect(health.locator('select[name=reviewInterval]')).toHaveValue('12')
    await expect(page.getByTestId('review-row')).toContainText('Last reviewed')

    // The owner can preview exactly what their executor will be told.
    await page.getByRole('button', { name: /Preview asset schedule/ }).click()
    await expect(page.getByTestId('executor-checklist')).toContainText('What your executor will see')
    await expect(page.getByTestId('executor-checklist')).toContainText('Westpac')

    const egress = bodies.join('\n')
    expect(egress).not.toContain(CANARY)
    expect(egress).not.toContain(PASSWORD)
    expect(egress).not.toContain('Safe in the study')
  })

  test('anti-custody guardrail blocks seed phrases and passwords', async ({ page }) => {
    await login(page, HOST, EMAIL, PASSWORD)
    await page.getByTestId('add-asset').click()
    const form = page.getByTestId('asset-form')
    await form.locator('select[name=category]').selectOption('crypto')
    await form.locator('input[name=title]').fill('Bad entry')
    await form.locator('select[name=network]').selectOption('bitcoin')
    await form.locator('select[name=custodyType]').selectOption('self_custody_software')
    await form.locator('textarea[name=notes]').fill('abandon ability able about above absent absorb abstract absurd abuse access accident')
    await expect(form.getByText(/looks like a wallet seed/i)).toBeVisible()
    await expect(form.getByRole('button', { name: 'Encrypt & save' })).toBeDisabled()
    await form.locator('textarea[name=notes]').fill('password: hunter2')
    await expect(form.getByText(/looks like a password/i)).toBeVisible()
    await form.locator('textarea[name=notes]').fill('Backup kept with my sister')
    await expect(form.getByRole('button', { name: 'Encrypt & save' })).toBeEnabled()
  })

  test('second device signs in, decrypts, and can be revoked', async ({ browser }) => {
    const laptop = await (await browser.newContext()).newPage()
    const phone = await (await browser.newContext()).newPage()
    await login(laptop, HOST, EMAIL, PASSWORD)
    await login(phone, HOST, EMAIL, PASSWORD)
    await expect(phone.getByTestId('asset-card')).toHaveCount(2)

    await laptop.getByRole('link', { name: 'Devices & recovery' }).click() // in-app: a full reload would lock the vault
    await expect(laptop.getByTestId('device-row').first()).toBeVisible()
    const others = laptop.getByTestId('device-row').filter({ has: laptop.getByRole('button', { name: 'Revoke' }) })
    const count = await others.count()
    for (let i = 0; i < count; i++) await others.first().getByRole('button', { name: 'Revoke' }).click()
    await expect(others).toHaveCount(0)

    // The revoked phone's next API call fails, and it drops back to signed-out.
    await phone.reload()
    await expect(phone.getByRole('link', { name: 'Sign in' })).toBeVisible()
  })

  test('reload locks the vault, and the password unlocks it again', async ({ page }) => {
    await login(page, HOST, EMAIL, PASSWORD)
    await expect(page.getByTestId('asset-card')).toHaveCount(2)
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible()
    await page.fill('input[name=password]', PASSWORD)
    await page.getByRole('button', { name: 'Unlock', exact: true }).click()
    await expect(page.getByTestId('asset-card')).toHaveCount(2)
  })

  test('a passkey signs in and unlocks the vault with one tap, and its PRF output stays in the browser', async ({ page }) => {
    // A virtual platform authenticator with the PRF extension (like Touch ID / Windows Hello).
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('WebAuthn.enable')
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true },
    })
    const bodies: string[] = []
    page.on('request', (r) => {
      if (r.url().includes('/api/') && r.postData()) bodies.push(r.postData()!)
    })

    await login(page, HOST, EMAIL, PASSWORD)
    await expect(page.getByTestId('asset-card')).toHaveCount(2)
    await page.getByRole('link', { name: 'Devices & recovery' }).click()
    await page.fill('input[name=passkeyLabel]', 'E2E Touch ID')
    await page.getByRole('button', { name: 'Add a passkey' }).click()
    await expect(page.getByText('Passkey added. You can now sign in and unlock your vault with it')).toBeVisible()
    await expect(page.getByTestId('passkey-row').filter({ hasText: 'E2E Touch ID' })).toContainText('Yes')

    // Reload locks the vault; the passkey unlocks it without the password.
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible()
    await page.getByRole('button', { name: 'Unlock with passkey' }).click()
    await expect(page.getByTestId('asset-card')).toHaveCount(2)

    // Signed out completely: one tap signs in and decrypts.
    await page.getByRole('button', { name: 'Sign out' }).click()
    await page.goto(url(HOST, '/login'))
    await page.getByRole('button', { name: 'Sign in with a passkey' }).click()
    await expect(page.getByTestId('asset-card')).toHaveCount(2)

    // The PRF output (which derives the key that opens the vault key) was never sent to the server.
    const prfSent = bodies.filter((b) => /"prf":\{[^}]*"results"/.test(b))
    expect(prfSent).toEqual([])
    expect(bodies.some((b) => b.includes('encPrfVek'))).toBe(true)

    // Remove it again so later tests start without one.
    await page.getByRole('link', { name: 'Devices & recovery' }).click()
    page.once('dialog', (d) => d.accept())
    await page.getByTestId('passkey-row').filter({ hasText: 'E2E Touch ID' }).getByRole('button', { name: 'Remove' }).click()
    await expect(page.getByTestId('passkey-row')).toHaveCount(0)
  })

  test('offline: an opted-in device unlocks and reads its encrypted copy without a connection', async ({ page, context }) => {
    await login(page, HOST, EMAIL, PASSWORD)
    await expect(page.getByTestId('asset-card')).toHaveCount(2)
    await page.getByRole('link', { name: 'Devices & recovery' }).click()
    await page.getByTestId('offline-toggle').check()
    await expect(page.getByTestId('offline-toggle')).toBeChecked()
    await expect.poll(() => page.evaluate(() => localStorage.getItem('dlv.offline.vault'))).not.toBeNull()
    const cached = await page.evaluate(() => localStorage.getItem('dlv.offline.vault') ?? '')
    expect(cached).toContain('"ct"')
    expect(cached).not.toContain(CANARY) // ciphertext only

    // Let the service worker take control and cache the app shell.
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible()
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)

    await context.setOffline(true)
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible()
    await page.fill('input[name=password]', PASSWORD)
    await page.getByRole('button', { name: 'Unlock', exact: true }).click()
    await expect(page.getByTestId('offline-banner')).toBeVisible()
    await expect(page.getByTestId('asset-card')).toHaveCount(2)

    // Back online: the latest version is fetched and the banner goes.
    await context.setOffline(false)
    await expect(page.getByTestId('offline-banner')).toHaveCount(0)

    // Signing out removes the offline copy.
    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect.poll(() => page.evaluate(() => [localStorage.getItem('dlv.offline.vault'), localStorage.getItem('dlv.offline.user')])).toEqual([null, null])
  })

  test('law-firm features do not exist in personal mode', async ({ page }) => {
    await page.goto(url(HOST, '/recover'))
    await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible()
    await page.goto(url(HOST, '/firm'))
    await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible()
    const res = await page.request.post(url(HOST, '/api/recover/claim'), { data: {} })
    expect(res.status()).toBe(404)
  })

  test('forgotten password: offline recovery key restores access', async ({ page }) => {
    await page.goto(url(HOST, '/forgot'))
    await page.fill('input[name=email]', EMAIL)
    await page.fill('textarea[name=recoveryKey]', recoveryKey.toLowerCase())
    await page.fill('input[name=password]', 'a brand new password')
    await page.getByRole('button', { name: 'Recover vault' }).click()
    await expect(page.getByTestId('asset-card')).toHaveCount(2)
  })
})
