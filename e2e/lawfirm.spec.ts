import { expect, test, type Browser, type Page } from '@playwright/test'
import { acceptRecoveryKit, addAsset, linkFromMail, login, registerViaForm, url } from './helpers'

const HOST = 'harbour.localhost'
const ADMIN = { email: 'admin@harbour.test', password: 'harbour admin password' }

async function newPage(browser: Browser): Promise<Page> {
  return (await browser.newContext()).newPage()
}

/** Firm invites a client, and the client registers, adds an asset and issues an estate packet. Returns Share A. */
async function onboardClient(admin: Page, browser: Browser, name: string, email: string): Promise<{ client: Page; shareA: string }> {
  await admin.goto(url(HOST, '/firm'))
  await admin.fill('input[name=inviteName]', name)
  await admin.fill('input[name=inviteEmail]', email)
  await admin.getByRole('button', { name: 'Send invite' }).click()
  const link = await admin.getByTestId('invite-link').textContent()

  const client = await newPage(browser)
  await client.goto(link!)
  await expect(client.getByRole('heading', { name: /Join Harbour/ })).toBeVisible()
  await registerViaForm(client, { name, password: `${name} secret pw` })
  await acceptRecoveryKit(client)
  await expect(client.getByText(/haven't created your/)).toBeVisible()
  await addAsset(client, 'crypto', `${name} BTC cold storage`, {
    network: 'bitcoin',
    custodyType: 'self_custody_hardware',
    publicAddress: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
    hardwareLocation: 'Ledger in the home safe',
  })
  await addAsset(client, 'digital_ip', `${name} domain`, { assetType: 'domain', identifier: 'example.com.au' })
  await client.getByRole('link', { name: 'Estate packet', exact: true }).click()
  await client.getByTestId('issue-packet').click()
  const shareA = (await client.getByTestId('share-a').textContent())!.trim()
  expect(shareA).toMatch(/^DLV1-A-/)
  // The packet pins the firm key fingerprint; it must match what the firm portal shows.
  const printed = (await client.getByTestId('packet-firm-fingerprint').textContent())!.trim()
  await expect(admin.getByTestId('firm-key-fingerprint')).toContainText(printed)
  return { client, shareA }
}

/** Staff open a release case. The one-time code only reaches the executor's inbox, so read it from the dev mailbox. */
async function openReleaseCase(staffPage: Page, clientName: string, executorEmail: string): Promise<string> {
  await staffPage.goto(url(HOST, '/firm'))
  await staffPage.getByTestId('client-row').filter({ hasText: clientName }).getByRole('button', { name: 'Open release case' }).click()
  await staffPage.fill('input[name=executorName]', 'Eve Executor')
  await staffPage.fill('input[name=executorEmail]', executorEmail)
  await staffPage.getByRole('button', { name: /Open case/ }).click()
  await expect(staffPage.getByText(/went only to the executor/)).toBeVisible()
  const link = await linkFromMail(staffPage.request, executorEmail, '/recover?code=')
  return decodeURIComponent(new URL(link).searchParams.get('code')!)
}

/** A full page load forgets the in-memory firm key, by design. The admin's password unlocks it again. */
async function unlockFirmIfPrompted(admin: Page) {
  const prompt = admin.getByTestId('firm-unlock')
  await expect(prompt.or(admin.getByTestId('firm-access-ok')).or(admin.getByRole('button', { name: 'Release Share B to executor' })).first()).toBeVisible()
  if (await prompt.isVisible()) {
    await prompt.locator('input[name=unlockPassword]').fill(ADMIN.password)
    await prompt.getByRole('button', { name: 'Unlock', exact: true }).click()
    await expect(prompt).toHaveCount(0)
  }
}

async function verifyAndReleaseB(admin: Page, clientName: string, executor: Page) {
  const fingerprint = (await executor.getByTestId('device-fingerprint').textContent())!.trim()
  await admin.goto(url(HOST, '/firm'))
  await admin.getByRole('row').filter({ hasText: clientName }).getByRole('link', { name: /View case|Manage/ }).first().click()
  await admin.fill('input[name=dcRef]', 'WA BDM 2026/000123')
  await admin.fill('input[name=willRef]', 'Will dated 1 March 2024')
  await admin.fill('input[name=fingerprint]', fingerprint)
  await admin.check('input[name=dcSighted]')
  await admin.check('input[name=willOk]')
  await admin.getByRole('button', { name: 'Record verification' }).click()
  await expect(admin.getByRole('heading', { name: /Release the firm's share/ })).toBeVisible()
  await unlockFirmIfPrompted(admin)
  await admin.getByRole('button', { name: 'Release Share B to executor' }).click()
  await expect(admin.getByText('Share B released', { exact: true })).toBeVisible()
}

test.describe.serial('LAW_FIRM_WHITE_LABEL mode', () => {
  let admin: Page
  let staff: Page

  test('firm admin joins from the onboarding invite and generates firm keys in the browser', async ({ browser, request }) => {
    admin = await newPage(browser)
    const link = await linkFromMail(request, ADMIN.email, '/register?invite=')
    await admin.goto(link)
    await expect(admin.getByTestId('mode-pill')).toHaveText('Law firm portal')
    await expect(admin.locator('.brand')).toContainText('Harbour & Co Lawyers')
    await registerViaForm(admin, { name: 'Hana Harbour', password: ADMIN.password })
    await expect(admin.getByRole('heading', { name: /firm portal/ })).toBeVisible()
    // No custody passphrase: the firm key is sealed to the admin's own password-protected key.
    await admin.getByRole('button', { name: 'Generate firm keys' }).click()
    await expect(admin.getByTestId('firm-key-setup')).toHaveCount(0)
    await expect(admin.getByTestId('firm-access-ok')).toBeVisible()

    // Invite a staff member: separation of duties needs a second person to open cases.
    await admin.fill('input[name=inviteName]', 'Sol Staff')
    await admin.fill('input[name=inviteEmail]', 'staff@harbour.test')
    await admin.locator('select[name=inviteRole]').selectOption('firm_staff')
    await admin.getByRole('button', { name: 'Send invite' }).click()
    staff = await newPage(browser)
    await staff.goto((await admin.getByTestId('invite-link').textContent())!)
    await registerViaForm(staff, { name: 'Sol Staff', password: 'staff password 123' })
    await expect(staff.getByRole('heading', { name: /firm portal/ })).toBeVisible()
    await expect(staff.getByTestId('firm-access-pending')).toBeVisible()
    const solFingerprint = (await staff.getByTestId('my-fingerprint').first().textContent())!.trim() // Sol reads this out in person

    // The admin grants Sol access to the firm key (sealed to Sol's personal key in the admin's browser).
    await admin.reload()
    await admin.fill('input[name=unlockPassword]', ADMIN.password) // a reload forgets keys; the password unlocks them again
    await admin.getByRole('button', { name: 'Unlock', exact: true }).click()
    const solRow = admin.getByTestId('staff-row').filter({ hasText: 'Sol Staff' })
    await solRow.getByRole('button', { name: 'Grant access' }).click()
    const grant = admin.getByTestId('grant-form')
    await grant.locator('input[name=grantFingerprint]').fill('AAAA-BBBB-CCCC') // a wrong (or substituted) key is refused
    await grant.getByRole('button', { name: /Confirm/ }).click()
    await expect(admin.getByText(/doesn't match this person's key/)).toBeVisible()
    await grant.locator('input[name=grantFingerprint]').fill(solFingerprint)
    await grant.getByRole('button', { name: /Confirm/ }).click()
    await expect(solRow.getByText('Has access')).toBeVisible()
  })

  test('clients are invite-only', async ({ page }) => {
    await page.goto(url(HOST, '/register'))
    await expect(page.getByText(/invite-only/)).toBeVisible()
  })

  test('standard path: executor combines Share A (packet) + Share B (firm) in the browser', async ({ browser, request }) => {
    const { client, shareA } = await onboardClient(admin, browser, 'Alice Client', 'alice@client.test')
    const code = await openReleaseCase(staff, 'Alice Client', 'eve@exec.test')

    // The client is alerted in-app and by email.
    await client.reload()
    await client.fill('input[name=password]', 'Alice Client secret pw')
    await client.getByRole('button', { name: 'Unlock', exact: true }).click()
    await expect(client.getByTestId('release-alert')).toBeVisible()
    expect((await linkFromMail(request, 'eve@exec.test', '/recover?code='))).toContain(encodeURIComponent(code))

    const executor = await newPage(browser)
    const bodies: string[] = []
    executor.on('request', (r) => {
      if (r.url().includes('/api/')) bodies.push(r.postData() ?? '')
    })
    await executor.goto(url(HOST, `/recover?code=${encodeURIComponent(code)}`))
    await expect(executor.getByRole('heading', { name: 'Waiting for verification' })).toBeVisible()

    await verifyAndReleaseB(admin, 'Alice Client', executor)

    await expect(executor.getByTestId('enter-share-a')).toBeVisible({ timeout: 20_000 })
    await executor.fill('textarea[name=shareA]', shareA)
    await executor.getByRole('button', { name: 'Open the asset schedule' }).click()
    const schedule = executor.getByTestId('schedule')
    await expect(schedule).toContainText('Alice Client BTC cold storage')
    await expect(schedule).toContainText('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq')
    await expect(executor.getByText(/Share A\+B/)).toBeVisible()
    expect(bodies.join('\n')).not.toContain(shareA) // Share A never leaves the executor's browser

    // Practical next steps for the executor, ticked off locally.
    const checklist = executor.getByTestId('executor-checklist')
    await expect(checklist).toContainText('Never type a seed phrase')
    await expect(checklist).toContainText('example.com.au')
    await checklist.getByRole('checkbox').first().check()
    await expect(executor.getByTestId('checklist-progress')).toHaveText(/^1\/\d+ done$/)

    const download = executor.waitForEvent('download')
    await executor.getByRole('button', { name: 'Export CSV' }).click()
    expect((await download).suggestedFilename()).toBe('asset-schedule-alice-client.csv')

    await admin.goto(url(HOST, '/firm'))
    await admin.getByTestId('verify-audit').click()
    await expect(admin.getByText(/Chain intact/)).toBeVisible()
  })

  test('failover: lost packet → Share C after the 14-day cooling-off → B+C', async ({ browser }) => {
    await onboardClient(admin, browser, 'Bob Client', 'bob@client.test')
    const code = await openReleaseCase(staff, 'Bob Client', 'eve2@exec.test')
    const executor = await newPage(browser)
    await executor.goto(url(HOST, `/recover?code=${encodeURIComponent(code)}`))
    await expect(executor.getByRole('heading', { name: 'Waiting for verification' })).toBeVisible()

    await verifyAndReleaseB(admin, 'Bob Client', executor)
    await admin.fill('input[name=shareCReason]', 'Packet destroyed in a flood')
    await admin.getByRole('button', { name: /Request Share C/ }).click()
    await expect(admin.getByText('Escrow: awaiting approval', { exact: true })).toBeVisible()
    await expect(admin.getByText(/Waiting for a second firm user/)).toBeVisible()

    // Four-eyes: a second firm user approves.
    await staff.goto(admin.url())
    await staff.getByRole('button', { name: /Approve/ }).click()
    await expect(staff.getByText('Cooling-off', { exact: true })).toBeVisible()

    await expect(executor.getByText(/14-day cooling-off, ending/)).toBeVisible({ timeout: 20_000 })
    admin.once('dialog', (d) => d.accept())
    await admin.getByTestId('advance-14').click()
    await executor.reload()
    await executor.getByTestId('decrypt-bc').click()
    await expect(executor.getByTestId('schedule')).toContainText('Bob Client domain')
    await expect(executor.getByText(/Share B\+C/)).toBeVisible()
    await admin.request.post(url('localhost', '/api/dev/clock'), { data: { reset: true }, headers: { 'x-dev-tools': '1' } })
  })

  test('key rotation: the client is told the firm key changed, and can see every event in their activity log', async ({ browser }) => {
    const { client } = await onboardClient(admin, browser, 'Cara Client', 'cara@client.test')
    await admin.goto(url(HOST, '/firm'))
    await unlockFirmIfPrompted(admin)
    admin.once('dialog', (d) => d.accept())
    await admin.getByTestId('rotate-firm-key').click()
    await expect(admin.getByText(/Rotated. New fingerprint/)).toBeVisible()

    await client.reload()
    await client.fill('input[name=password]', 'Cara Client secret pw')
    await client.getByRole('button', { name: 'Unlock', exact: true }).click()
    await expect(client.getByTestId('firm-key-changed')).toBeVisible()
    await client.getByRole('button', { name: /trust the new key/ }).click()
    await expect(client.getByTestId('firm-key-changed')).toHaveCount(0)

    await client.getByRole('link', { name: 'Activity' }).click()
    const activity = client.getByTestId('activity')
    await expect(activity).toContainText('Estate packet issued')
    await expect(activity).toContainText('Vault updated')
    await expect(activity).toContainText('Vault created')
  })

  test('tenant isolation: another firm domain has its own branding and none of this data', async ({ page }) => {
    await page.goto(url('summit.localhost'))
    await expect(page.locator('.brand')).toContainText('Summit Estate Law')
    await login(page, 'summit.localhost', ADMIN.email, ADMIN.password)
    await expect(page.getByRole('alert')).toContainText(/incorrect/i)
  })
})
