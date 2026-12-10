/**
 * End-to-end protocol tests: real client-core code against the real Hono app
 * and an in-memory Postgres (PGlite) with RLS. No network, no mocks of crypto.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  Api,
  ApiError,
  TEST_KDF_PARAMS,
  claimCase,
  fetchCase,
  generateKeyPair,
  getConfig,
  issueEstatePacket,
  login,
  markReviewed,
  ready,
  reconstructAndDecrypt,
  recoverWithRecoveryKey,
  refreshVault,
  register,
  releaseShareB,
  rotateRecoveryKey,
  saveVault,
  setupFirmKeys,
  unlockFirmAccess,
  unlockVault,
  grantFirmKey,
  myStaffFingerprint,
  rotateFirmKey,
  checkFirmKey,
  issueAndStorePacket,
  FirmKeyChangedError,
  finishPasskeyRegistration,
  confirmPassword,
  finishPasskeySignIn,
  listPasskeys,
  passkeyPrfSalt,
  passkeyRegistrationOptions,
  passkeySignInOptions,
  removePasskey,
  type KeyPair,
  type UnlockedVault,
} from '@vault/client-core'
import type { Asset, AuditEntryDTO, AuditVerifyDTO, DevMail, ReleaseCaseDTO, StaffDTO, VaultPayload } from '@vault/shared'
import { generateRecoveryKey, keyFingerprint } from '@vault/crypto-sdk'
import { createApp, type App } from './app.ts'
import { createContext, encodeSecrets, generateSecrets, type AppContext } from './context.ts'
import { ALL_TABLES } from './db.ts'
import { onboardFirm, PERSONAL_TENANT, upsertTenant } from './tenants.ts'
import { SoftAuthenticator } from './soft-authenticator.test-helper.ts'

let ctx: AppContext
let app: App
const invites: Record<string, string> = {}

const client = (host: string) => new Api((path, init) => app.request(`http://${host}${path}`, init))

const asset = (title: string, fields: Record<string, string>, category: Asset['category'] = 'crypto'): Asset => ({
  id: crypto.randomUUID(),
  category,
  title,
  fields,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
})

const withAsset = (p: VaultPayload, a: Asset): VaultPayload => ({ ...p, assets: [...p.assets, a] })

async function mailbox(): Promise<DevMail[]> {
  const res = await app.request('http://localhost/api/dev/mailbox', { headers: { 'x-dev-tools': '1' } })
  return ((await res.json()) as { mail: DevMail[] }).mail
}

async function advanceDays(days: number) {
  return (await app.request('http://localhost/api/dev/clock', { method: 'POST', headers: { 'x-dev-tools': '1' }, body: JSON.stringify({ advanceDays: days }) })).json()
}

async function resetClock() {
  await app.request('http://localhost/api/dev/clock', { method: 'POST', headers: { 'x-dev-tools': '1' }, body: JSON.stringify({ reset: true }) })
}

async function expectStatus(p: Promise<unknown>, status: number) {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof ApiError && e.status === status)
}

beforeAll(async () => {
  await ready()
  // Set TEST_DATABASE_URL to run this whole suite against real Postgres (e.g. a throwaway Neon branch).
  // It wipes that database first.
  const databaseUrl = process.env.TEST_DATABASE_URL || undefined
  if (databaseUrl) {
    // This wipes the target. Refuse if it is the hosted demo's database.
    const target = (u: string) => { const x = new URL(u); return `${x.hostname}${x.pathname}` }
    const demoFile = join(import.meta.dirname, '..', '.env.demo')
    const demoUrl = process.env.DATABASE_URL || (existsSync(demoFile) ? (readFileSync(demoFile, 'utf8').match(/^DATABASE_URL=(.+)$/m)?.[1]?.trim().replace(/^['"]|['"]$/g, '') ?? '') : '')
    if (demoUrl && target(demoUrl) === target(databaseUrl)) throw new Error('TEST_DATABASE_URL points at the hosted demo database. Use a separate Neon branch.')
    process.env.PLATFORM_SECRETS = encodeSecrets(generateSecrets())
    const { default: pg } = await import('pg')
    const c = new pg.Client({ connectionString: databaseUrl })
    await c.connect()
    await c.query(`drop table if exists ${ALL_TABLES.join(', ')} cascade`)
    await c.end()
  }
  ctx = await createContext({ databaseUrl, devTools: true, rateLimit: false, allowWeakKdf: true })
  app = createApp(ctx)
  await upsertTenant(ctx, PERSONAL_TENANT)
  for (const [slug, name] of [
    ['harbour', 'Harbour & Co Lawyers'],
    ['summit', 'Summit Estate Law'],
  ] as const) {
    const { invite } = await onboardFirm(ctx, {
      slug,
      domain: `${slug}.localhost`,
      mode: 'LAW_FIRM_WHITE_LABEL',
      name,
      theme: { primary: '#0f766e', accent: '#f59e0b', logoText: name },
      adminEmail: `admin@${slug}.test`,
      adminName: `${name} Admin`,
    })
    invites[slug] = invite.code
  }
})

afterAll(() => ctx?.db.close())

// ---------------------------------------------------------------------------

describe('PERSONAL_ONLY mode', () => {
  const host = 'localhost'
  let device1: Api
  let vault1: UnlockedVault
  const MARKER = 'PLAINTEXT-CANARY-7f3a91'

  it('serves PERSONAL_ONLY config with threshold features off', async () => {
    const cfg = await getConfig(client(host))
    expect(cfg.mode).toBe('PERSONAL_ONLY')
    expect(cfg.features.thresholdRelease).toBe(false)
    expect(cfg.features.openRegistration).toBe(true)
  })

  it('registers with OPAQUE and never sends plaintext vault data (Invariant 2)', async () => {
    device1 = client(host)
    device1.recordBodies = true
    const r = await register(device1, {
      email: 'ada@example.com',
      password: 'correct horse battery staple',
      displayName: 'Ada Owner',
      deviceLabel: 'Laptop',
      createVault: true,
      kdfParams: TEST_KDF_PARAMS,
      mode: 'PERSONAL_ONLY',
    })
    expect(r.recoveryKey).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4})+$/)
    vault1 = r.vault!
    vault1 = await saveVault(device1, vault1, withAsset(vault1.payload, asset(MARKER, { network: 'bitcoin', custodyType: 'exchange' })))
    expect(vault1.version).toBe(2)

    const egress = device1.sent.join('\n')
    expect(egress).not.toContain(MARKER)
    expect(egress).not.toContain('correct horse battery staple')

    // And nothing at rest contains it either.
    for (const table of ['vault_blobs', 'vault_keys', 'vault_metadata', 'users', 'sessions', 'audit_log', 'outbox']) {
      const dump = JSON.stringify((await ctx.db.admin.query(`select * from ${table}`)).rows)
      expect(dump, table).not.toContain(MARKER)
      expect(dump, table).not.toContain('correct horse battery staple')
    }
  })

  it('syncs across devices: a second device signs in and decrypts locally', async () => {
    const device2 = client(host)
    await login(device2, 'ada@example.com', 'correct horse battery staple', 'Phone')
    const v = await unlockVault(device2, 'correct horse battery staple')
    expect(v.payload.assets.map((a) => a.title)).toEqual([MARKER])
  })

  it('rejects a stale write from another device (optimistic concurrency)', async () => {
    const device2 = client(host)
    await login(device2, 'ada@example.com', 'correct horse battery staple', 'Tablet')
    const stale = await unlockVault(device2, 'correct horse battery staple')
    vault1 = await saveVault(device1, vault1, withAsset(vault1.payload, asset('Newer', { network: 'ethereum', custodyType: 'exchange' })))
    await expectStatus(saveVault(device2, stale, stale.payload), 409)
    const fresh = await refreshVault(device2, stale)
    expect(fresh.payload.assets).toHaveLength(2)
  })

  it('rejects the wrong password without revealing whether the account exists', async () => {
    await expectStatus(login(client(host), 'ada@example.com', 'wrong password!!', 'x'), 401)
    await expectStatus(login(client(host), 'nobody@example.com', 'whatever-password', 'x'), 401)
  })

  it('lists device sessions and revokes a lost device', async () => {
    const lost = client(host)
    await login(lost, 'ada@example.com', 'correct horse battery staple', 'Lost phone')
    const { sessions } = await device1.get<{ sessions: { id: string; deviceLabel: string; current: boolean }[] }>('/api/sessions')
    const target = sessions.find((s) => s.deviceLabel === 'Lost phone')!
    expect(sessions.find((s) => s.current)?.deviceLabel).toBe('Laptop')
    await device1.del(`/api/sessions/${target.id}`)
    await expectStatus(lost.get('/api/vault'), 401)
    await expect(device1.get('/api/vault')).resolves.toBeTruthy()
  })

  it('reminds the owner to review their vault when it is due, once per period', async () => {
    expect(vault1.review.intervalMonths).toBe(6)
    const remindersTo = async () => (await mailbox()).filter((m) => m.to === 'ada@example.com' && /Time to review/.test(m.subject)).length
    try {
      await advanceDays(100)
      expect(await remindersTo()).toBe(0)
      await advanceDays(90) // past 6 months
      expect(await remindersTo()).toBe(1)
      await advanceDays(1)
      expect(await remindersTo()).toBe(1) // not repeated
      vault1 = await markReviewed(device1, vault1, 12)
      expect(vault1.review.intervalMonths).toBe(12)
      expect(new Date(vault1.review.nextReviewAt!).getTime() - new Date(vault1.review.lastReviewedAt!).getTime()).toBeGreaterThan(360 * 86_400_000)
      await expectStatus(device1.post('/api/vault/review', { intervalMonths: 7 }), 422)
    } finally {
      await resetClock()
    }
  })

  it('a passkey signs in and unlocks the vault, and its PRF output never reaches the server', async () => {
    const authn = new SoftAuthenticator('http://localhost:5173')
    const me = await device1.get<{ user: { tenantId: string } }>('/api/auth/me')
    const salt = passkeyPrfSalt(me.user.tenantId)

    // A session token alone can't add a passkey: it needs a password sign-in from the last 10 minutes.
    try {
      ctx.sessionClock.advance(11 * 60_000)
      await expect(passkeyRegistrationOptions(device1)).rejects.toSatisfy((e: unknown) => e instanceof ApiError && e.status === 403 && e.code === 'reauth_required')
      await expectStatus(confirmPassword(device1, 'ada@example.com', 'wrong password!!', 'Laptop'), 401)
      await confirmPassword(device1, 'ada@example.com', 'correct horse battery staple', 'Laptop')
      await expect(passkeyRegistrationOptions(device1)).resolves.toBeTruthy()
    } finally {
      ctx.sessionClock.reset()
    }

    // Register: the VEK is wrapped locally under a key derived from the PRF output.
    device1.recordBodies = true
    device1.sent.length = 0
    const { options } = await passkeyRegistrationOptions(device1)
    expect(options.authenticatorSelection.userVerification).toBe('required')
    const created = authn.create(options, salt)
    // Sending the PRF output is refused outright, even by a buggy client.
    await expectStatus(device1.post('/api/passkeys/register/verify', { response: created.response, label: 'x' }), 422)
    const again = authn.create((await passkeyRegistrationOptions(device1)).options, salt)
    const prfCopy = new Uint8Array(again.prfOutput)
    // Labels are free text, so the anti-custody guardrail checks them too.
    await expectStatus(finishPasskeyRegistration(device1, vault1, again.response, 'password: hunter22', null), 422)
    const again2 = authn.create((await passkeyRegistrationOptions(device1)).options, salt)
    const prf2 = new Uint8Array(again2.prfOutput)
    const reg = await finishPasskeyRegistration(device1, vault1, again2.response, 'Laptop Touch ID', again2.prfOutput)
    expect(reg.canUnlockVault).toBe(true)
    expect(again2.prfOutput.every((b) => b === 0)).toBe(true) // zeroed after use
    expect((await mailbox()).some((m) => m.to === 'ada@example.com' && /passkey was added/.test(m.subject))).toBe(true)
    const egress = device1.sent.join('\n')
    for (const prf of [prfCopy, prf2]) {
      expect(egress).not.toContain(Buffer.from(prf).toString('base64url'))
      expect(egress).not.toContain(Buffer.from(prf).toString('base64'))
    }
    expect(egress).not.toContain(Buffer.from(vault1.vek).toString('base64'))
    device1.recordBodies = false
    expect((await listPasskeys(device1)).map((p) => p.label)).toEqual(expect.arrayContaining(['Laptop Touch ID']))

    // One tap on a fresh device: signed in and decrypted, no password.
    const phone = client(host)
    phone.recordBodies = true
    const { requestId, options: getOpts } = await passkeySignInOptions(phone)
    const got = authn.get(getOpts, salt, 2)
    const gotPrf = new Uint8Array(got.prfOutput)
    const { auth, vault } = await finishPasskeySignIn(phone, requestId, got.response, got.prfOutput, 'Phone')
    expect(auth.user.email).toBe('ada@example.com')
    expect(vault!.payload.assets.map((a) => a.title)).toContain(MARKER)
    expect(phone.sent.join('\n')).not.toContain(Buffer.from(gotPrf).toString('base64url'))
    // A passkey session can't add more passkeys (that needs the password).
    await expect(passkeyRegistrationOptions(phone)).rejects.toSatisfy((e: unknown) => e instanceof ApiError && e.code === 'reauth_required')

    // A challenge can't be replayed.
    await expectStatus(finishPasskeySignIn(client(host), requestId, got.response, null, 'x'), 401)
    // The wrong PRF output can't unwrap the VEK.
    const o2 = await passkeySignInOptions(client(host))
    const g2 = authn.get(o2.options, salt, 2)
    await expectStatus(finishPasskeySignIn(client(host), o2.requestId, g2.response, new Uint8Array(32).fill(7), 'x'), 401)
    // A passkey for this site is useless on another tenant's domain.
    const firm = client('harbour.localhost')
    const o3 = await passkeySignInOptions(firm)
    expect(o3.options.rpId).toBe('harbour.localhost')
    await expectStatus(finishPasskeySignIn(firm, o3.requestId, authn.get({ ...o3.options, rpId: 'localhost' }, salt, 2).response, null, 'x'), 401)

    // Removing it stops it working.
    const pk = (await listPasskeys(device1)).find((p) => p.label === 'Laptop Touch ID')!
    await removePasskey(device1, pk.id)
    const o4 = await passkeySignInOptions(client(host))
    await expectStatus(finishPasskeySignIn(client(host), o4.requestId, authn.get(o4.options, salt, 2).response, null, 'x'), 401)
    expect(await listPasskeys(device1)).toHaveLength(0)
  })

  it('hides every law-firm route (404) in PERSONAL_ONLY mode', async () => {
    await expectStatus(device1.post('/api/vault/packet', {}), 404)
    await expectStatus(device1.get('/api/vault/release-cases'), 404)
    await expectStatus(client(host).post('/api/recover/claim', { caseCode: 'x', executorPublicKey: 'x' }), 404)
    await expectStatus(device1.get('/api/firm/clients'), 404)
  })

  it('recovers with the offline recovery key after a forgotten password', async () => {
    const api = client(host)
    const r = await register(api, {
      email: 'forgetful@example.com',
      password: 'original password 1',
      displayName: 'Forgetful',
      deviceLabel: 'Laptop',
      createVault: true,
      kdfParams: TEST_KDF_PARAMS,
      mode: 'PERSONAL_ONLY',
    })
    await saveVault(api, r.vault!, withAsset(r.vault!.payload, asset('Super fund', { institution: 'AustralianSuper', accountType: 'superannuation' }, 'financial')))
    // A passkey on the account (perhaps planted by someone with a stolen session) must not survive recovery.
    const authn = new SoftAuthenticator('http://localhost:5173')
    const salt = passkeyPrfSalt(r.auth.user.tenantId)
    const made = authn.create((await passkeyRegistrationOptions(api)).options, salt)
    await finishPasskeyRegistration(api, r.vault!, made.response, 'Planted', made.prfOutput)

    const wrongKey = (await register(client(host), {
      email: 'other@example.com', password: 'another password 1', displayName: 'Other', deviceLabel: 'x', createVault: true, kdfParams: TEST_KDF_PARAMS, mode: 'PERSONAL_ONLY',
    })).recoveryKey!
    await expectStatus(
      recoverWithRecoveryKey(client(host), { email: 'forgetful@example.com', recoveryKey: wrongKey, newPassword: 'x'.repeat(12), deviceLabel: 'x', kdfParams: TEST_KDF_PARAMS, mode: 'PERSONAL_ONLY' }),
      401,
    )

    const fresh = client(host)
    const rec = await recoverWithRecoveryKey(fresh, {
      email: 'forgetful@example.com',
      recoveryKey: r.recoveryKey!,
      newPassword: 'brand new password 2',
      deviceLabel: 'New laptop',
      kdfParams: TEST_KDF_PARAMS,
      mode: 'PERSONAL_ONLY',
    })
    expect(rec.vault.payload.assets[0]!.title).toBe('Super fund')
    await expectStatus(api.get('/api/vault'), 401) // old sessions revoked
    expect(await listPasskeys(fresh)).toHaveLength(0) // and passkeys removed
    const o = await passkeySignInOptions(client(host))
    await expectStatus(finishPasskeySignIn(client(host), o.requestId, authn.get(o.options, salt).response, null, 'x'), 401)
    const resetMail = (await mailbox()).filter((m) => m.to === 'forgetful@example.com' && /reset with your recovery key/.test(m.subject)).at(-1)!
    expect(resetMail.body).toContain('passkeys were removed')
    await expectStatus(login(client(host), 'forgetful@example.com', 'original password 1', 'x'), 401)
    const again = client(host)
    await login(again, 'forgetful@example.com', 'brand new password 2', 'x')
    expect((await unlockVault(again, 'brand new password 2')).payload.assets).toHaveLength(1)
  })

  it('offline: a cached copy (ciphertext and wrapped keys only) unlocks read-only without the server', async () => {
    let offline = false
    let stored: string | null = null
    const api = new Api((path, init) => (offline ? Promise.reject(new TypeError('Failed to fetch')) : app.request(`http://${host}${path}`, init)))
    api.vaultCache = { load: () => (stored ? JSON.parse(stored) : null), save: (v) => (stored = JSON.stringify(v)), clear: () => (stored = null) }
    await login(api, 'ada@example.com', 'correct horse battery staple', 'Offline laptop')
    const online = await unlockVault(api, 'correct horse battery staple')
    expect(online.offline).toBe(false)
    // The cache holds nothing a server couldn't already see.
    expect(stored).not.toContain(MARKER)
    expect(stored).not.toContain(Buffer.from(online.vek).toString('base64'))

    offline = true
    const v = await unlockVault(api, 'correct horse battery staple')
    expect(v.offline).toBe(true)
    expect(v.payload.assets.map((a) => a.title)).toContain(MARKER)
    await expect(saveVault(api, v, v.payload)).rejects.toSatisfy((e: unknown) => e instanceof ApiError && e.code === 'offline')
    await expectStatus(unlockVault(api, 'wrong password!!'), 401)
    expect((await refreshVault(api, v)).offline).toBe(true)

    // Back online: saving works and refreshes the cached copy to the new version.
    offline = false
    const back = await refreshVault(api, v)
    expect(back.offline).toBe(false)
    const saved = await saveVault(api, back, back.payload)
    expect(JSON.parse(stored!).blob.version).toBe(saved.version)

    // No cache and no network: a clear "offline" error, not a crash.
    api.vaultCache.clear()
    offline = true
    await expect(unlockVault(api, 'correct horse battery staple')).rejects.toSatisfy((e: unknown) => e instanceof ApiError && e.code === 'offline')
    vault1 = await refreshVault(device1, vault1)
  })

  it('rotating the recovery key retires the old one', async () => {
    const api = client(host)
    const r = await register(api, {
      email: 'rotator@example.com', password: 'rotator password 1', displayName: 'Rotator', deviceLabel: 'x', createVault: true, kdfParams: TEST_KDF_PARAMS, mode: 'PERSONAL_ONLY',
    })
    const newKey = await rotateRecoveryKey(api, r.vault!)
    const input = { email: 'rotator@example.com', newPassword: 'rotator password 2', deviceLabel: 'x', kdfParams: TEST_KDF_PARAMS, mode: 'PERSONAL_ONLY' as const }
    await expectStatus(recoverWithRecoveryKey(client(host), { ...input, recoveryKey: r.recoveryKey! }), 401)
    await expect(recoverWithRecoveryKey(client(host), { ...input, recoveryKey: newKey })).resolves.toBeTruthy()
  })
})

// ---------------------------------------------------------------------------

describe('LAW_FIRM_WHITE_LABEL mode', () => {
  const host = 'harbour.localhost'
  let admin: Api
  let staff: Api
  let tenantId: string
  /** The firm key as unlocked in the admin's browser. */
  let firm: KeyPair
  const ADMIN_PW = 'admin password 123'
  const STAFF_PW = 'staff password 123'

  const verifyBody = (kp: KeyPair, ref = 'x') => ({
    deathCertificateRef: `DC-${ref}`,
    willRef: `W-${ref}`,
    deathCertificateSighted: true,
    willUnrevokedConfirmed: true,
    executorKeyFingerprint: keyFingerprint(kp.publicKey),
  })

  /** Admin requests the escrow share; staff (a second person) approves, which starts the cooling-off. */
  async function requestAndApproveShareC(caseId: string, reason?: string) {
    const req = await admin.post<{ case: ReleaseCaseDTO }>(`/api/firm/release-cases/${caseId}/request-share-c`, reason ? { reason } : {})
    expect(req.case.status).toBe('share_c_pending_approval')
    return (await staff.post<{ case: ReleaseCaseDTO }>(`/api/firm/release-cases/${caseId}/approve-share-c`, {})).case
  }

  async function staffList() {
    return (await admin.get<{ staff: StaffDTO[] }>('/api/firm/staff')).staff
  }

  async function onboardClient(email: string, name: string) {
    const { code } = await admin.post<{ code: string }>('/api/firm/invites', { email, displayName: name, role: 'owner' })
    const api = client(host)
    const r = await register(api, {
      email,
      password: `${name} password!`,
      displayName: name,
      deviceLabel: 'Laptop',
      inviteCode: code,
      createVault: true,
      kdfParams: TEST_KDF_PARAMS,
      mode: 'LAW_FIRM_WHITE_LABEL',
    })
    let vault = r.vault!
    vault = await saveVault(api, vault, {
      ...vault.payload,
      assets: [
        asset('Cold storage BTC', { network: 'bitcoin', custodyType: 'self_custody_hardware', publicAddress: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', hardwareLocation: 'Home safe, study' }),
        asset('example.com.au', { assetType: 'domain', identifier: 'example.com.au', registrarOrPlatform: 'VentraIP' }, 'digital_ip'),
      ],
    })
    const packet = await issueEstatePacket(api, vault, await getConfig(api))
    return { api, vault, packet }
  }

  /** Staff open the case (separation of duties: an admin verifies). The code only reaches the executor's inbox. */
  async function openCase(vaultId: string, executorEmail: string) {
    const res = await staff.post<{ case: ReleaseCaseDTO; caseCode?: string }>('/api/firm/release-cases', { vaultId, executorName: 'Eve Executor', executorEmail })
    expect(res.caseCode).toBeUndefined()
    const mail = (await mailbox()).find((m) => m.to === executorEmail && m.subject.includes('estate asset discovery'))!
    const caseCode = mail.body.match(/Case code: (\S+)/)![1]!
    return { case: res.case, caseCode }
  }

  beforeAll(async () => {
    admin = client(host)
    const cfg = await getConfig(admin)
    tenantId = cfg.tenantId
    await register(admin, {
      email: 'admin@harbour.test',
      password: ADMIN_PW,
      displayName: 'Harbour Admin',
      deviceLabel: 'Office PC',
      inviteCode: invites.harbour,
      createVault: false,
      kdfParams: TEST_KDF_PARAMS,
      mode: 'LAW_FIRM_WHITE_LABEL',
    })
    firm = await setupFirmKeys(admin, await unlockFirmAccess(admin, ADMIN_PW, { tenantId, email: 'admin@harbour.test' }))
    const { code } = await admin.post<{ code: string }>('/api/firm/invites', { email: 'staff@harbour.test', displayName: 'Sol Staff', role: 'firm_staff' })
    staff = client(host)
    await register(staff, { email: 'staff@harbour.test', password: STAFF_PW, displayName: 'Sol Staff', deviceLabel: 'x', inviteCode: code, createVault: false, kdfParams: TEST_KDF_PARAMS, mode: 'LAW_FIRM_WHITE_LABEL' })
  })

  it('separation of duties: the case opener cannot verify, and staff cannot request the escrow share', async () => {
    const { vault } = await onboardClient('client.six@example.com', 'Client Six')
    const { case: rc, caseCode } = await openCase(vault.vaultId, 'eve6@example.com')
    const kp = generateKeyPair()
    await claimCase(client(host), caseCode, kp)
    const verify = { deathCertificateRef: 'x', willRef: 'y', deathCertificateSighted: true, willUnrevokedConfirmed: true, executorKeyFingerprint: keyFingerprint(kp.publicKey) }
    await expectStatus(staff.post(`/api/firm/release-cases/${rc.id}/verify`, verify), 403)
    await admin.post(`/api/firm/release-cases/${rc.id}/verify`, verify)
    await expectStatus(staff.post(`/api/firm/release-cases/${rc.id}/request-share-c`, {}), 403)
    await admin.post(`/api/firm/release-cases/${rc.id}/cancel`, {})
  })

  it('an executor claiming "decrypted" cannot remove the owner veto during cooling-off', async () => {
    const { api: owner, vault } = await onboardClient('client.seven@example.com', 'Client Seven')
    const { case: rc, caseCode } = await openCase(vault.vaultId, 'eve7@example.com')
    const executor = client(host)
    const kp = generateKeyPair()
    await claimCase(executor, caseCode, kp)
    await admin.post(`/api/firm/release-cases/${rc.id}/verify`, { deathCertificateRef: 'x', willRef: 'y', deathCertificateSighted: true, willUnrevokedConfirmed: true, executorKeyFingerprint: keyFingerprint(kp.publicKey) })
    await releaseShareB(admin, rc.id, firm)
    await requestAndApproveShareC(rc.id)
    await executor.post('/api/recover/case/events', { event: 'vault_decrypted' })
    expect((await fetchCase(executor)).status).toBe('cooling_off')
    await owner.post(`/api/vault/release-cases/${rc.id}/cancel`, { reason: 'alive' })
    await advanceDays(15)
    expect((await fetchCase(executor)).shareCForExecutor).toBeNull()
    await resetClock()
  })

  it('serves branded LAW_FIRM_WHITE_LABEL config with the firm public key', async () => {
    const cfg = await getConfig(client(host))
    expect(cfg.mode).toBe('LAW_FIRM_WHITE_LABEL')
    expect(cfg.name).toBe('Harbour & Co Lawyers')
    expect(cfg.features).toMatchObject({ thresholdRelease: true, openRegistration: false, auditLog: true })
    expect(cfg.firmKeysConfigured).toBe(true)
  })

  it('is invite-only for clients', async () => {
    await expectStatus(
      register(client(host), { email: 'walkin@example.com', password: 'walk in password', displayName: 'Walk In', deviceLabel: 'x', createVault: true, kdfParams: TEST_KDF_PARAMS, mode: 'LAW_FIRM_WHITE_LABEL' }),
      403,
    )
  })

  it('firm staff cannot open any vault', async () => {
    await expectStatus(admin.get('/api/vault'), 403)
  })

  it('the firm key is per user: a wrong password cannot unlock it, and new staff have no access until granted', async () => {
    await expectStatus(unlockFirmAccess(admin, 'not the password', { tenantId, email: 'admin@harbour.test' }), 401)
    const mine = await unlockFirmAccess(admin, ADMIN_PW, { tenantId, email: 'admin@harbour.test' })
    expect(mine.firm && Buffer.from(mine.firm.privateKey).equals(Buffer.from(firm.privateKey))).toBe(true)
    expect((await unlockFirmAccess(staff, STAFF_PW, { tenantId, email: 'staff@harbour.test' })).firm).toBeNull()
    const sol = (await staffList()).find((u) => u.email === 'staff@harbour.test')!
    expect(sol.hasFirmKeyAccess).toBe(false)
    await expectStatus(staff.post(`/api/firm/staff/${sol.userId}/grant`, {}), 403) // only admins grant
    // Sol reads their fingerprint from their own screen (computed locally, not from the server).
    const solFp = myStaffFingerprint(await unlockFirmAccess(staff, STAFF_PW, { tenantId, email: 'staff@harbour.test' }))
    expect(solFp).toBe(sol.publicKeyFingerprint)
    // A compromised server that swaps in its own key is caught: the fingerprint Sol reads out won't match.
    const attacker = generateKeyPair()
    await expectStatus(grantFirmKey(admin, firm, { userId: sol.userId, publicKey: Buffer.from(attacker.publicKey).toString('base64url') }, solFp), 422)
    await expectStatus(grantFirmKey(admin, firm, { userId: sol.userId, publicKey: sol.publicKey! }, 'AAAA-BBBB-CCCC'), 422)
    expect((await staffList()).find((u) => u.email === 'staff@harbour.test')!.hasFirmKeyAccess).toBe(false)
    await grantFirmKey(admin, firm, { userId: sol.userId, publicKey: sol.publicKey! }, solFp.toLowerCase())
    const solAccess = await unlockFirmAccess(staff, STAFF_PW, { tenantId, email: 'staff@harbour.test' })
    expect(Buffer.from(solAccess.firm!.privateKey).equals(Buffer.from(firm.privateKey))).toBe(true)
    // Nothing at rest holds the firm private key in the clear.
    const dump = JSON.stringify((await ctx.db.admin.query('select * from firm_key_grants')).rows) + JSON.stringify((await ctx.db.admin.query('select * from users')).rows)
    expect(dump).not.toContain(Buffer.from(firm.privateKey).toString('base64url'))
  })

  it('standard path: Share A (packet) + Share B (firm) reconstruct locally after verification', async () => {
    const { vault, packet } = await onboardClient('client.one@example.com', 'Client One')
    expect(packet.shareA).toMatch(/^DLV1-A-/)

    const { case: rc, caseCode } = await openCase(vault.vaultId, 'eve@example.com')
    expect(rc.status).toBe('awaiting_executor')
    const mails = await mailbox()
    expect(mails.some((m) => m.to === 'client.one@example.com' && /release request/i.test(m.subject))).toBe(true)
    expect(mails.some((m) => m.to === 'eve@example.com' && m.body.includes(caseCode))).toBe(true)

    const executor = client(host)
    const kp = generateKeyPair()
    let view = await claimCase(executor, caseCode, kp)
    expect(view.status).toBe('awaiting_verification')
    expect(view.vault).toBeNull() // nothing served before a share is released
    await expectStatus(claimCase(client(host), caseCode, generateKeyPair()), 409) // bound to the first device

    const firmKeys = firm
    await expectStatus(releaseShareB(admin, rc.id, firmKeys), 409) // must verify first
    await expectStatus(admin.post(`/api/firm/release-cases/${rc.id}/verify`, { deathCertificateRef: 'DC-1', willRef: 'W-1' }), 422)
    await admin.post(`/api/firm/release-cases/${rc.id}/verify`, {
      deathCertificateRef: 'WA BDM 2026/12345',
      willRef: 'Will dated 2024-03-01, safe custody #88',
      deathCertificateSighted: true,
      willUnrevokedConfirmed: true,
      executorKeyFingerprint: keyFingerprint(kp.publicKey),
    })
    await releaseShareB(admin, rc.id, firmKeys)

    view = await fetchCase(executor)
    expect(view.status).toBe('share_b_released')
    await expect(reconstructAndDecrypt(view, kp)).rejects.toThrow(/Share A/)
    const result = await reconstructAndDecrypt(view, kp, packet.shareA)
    expect(result.path).toBe('A+B')
    expect(result.payload.assets.map((a) => a.title)).toEqual(['Cold storage BTC', 'example.com.au'])

    await executor.post('/api/recover/case/events', { event: 'vault_decrypted', path: result.path })
    expect((await fetchCase(executor)).status).toBe('completed')

    // A different executor key cannot open the resealed share.
    await expect(reconstructAndDecrypt(view, generateKeyPair(), packet.shareA)).rejects.toThrow()

    const { entries } = await admin.get<{ entries: { action: string }[] }>(`/api/firm/audit?vaultId=${vault.vaultId}`)
    expect(entries.map((e) => e.action)).toEqual([
      'client_vault_created',
      'vault_updated',
      'estate_packet_issued',
      'release_case_opened',
      'executor_device_bound',
      'executor_claim_conflict',
      'death_certificate_and_will_verified',
      'sealed_share_b_fetched',
      'share_b_released_to_executor',
      'executor_vault_decrypted',
    ])
    expect((await admin.get<AuditVerifyDTO>('/api/firm/audit/verify')).ok).toBe(true)
  })

  it('failover path: Share B + Share C after a 14-day cooling-off', async () => {
    const { vault } = await onboardClient('client.two@example.com', 'Client Two')
    const { case: rc, caseCode } = await openCase(vault.vaultId, 'eve2@example.com')
    const executor = client(host)
    const kp = generateKeyPair()
    await claimCase(executor, caseCode, kp)
    await admin.post(`/api/firm/release-cases/${rc.id}/verify`, { deathCertificateRef: 'DC-2', willRef: 'W-2', deathCertificateSighted: true, willUnrevokedConfirmed: true, executorKeyFingerprint: keyFingerprint(kp.publicKey) })
    await releaseShareB(admin, rc.id, firm)
    const approved = await requestAndApproveShareC(rc.id, 'Packet lost in house fire')
    expect(approved.status).toBe('cooling_off')
    expect((await mailbox()).some((m) => m.to === 'client.two@example.com' && /cooling-off/i.test(m.subject))).toBe(true)

    await advanceDays(13)
    let view = await fetchCase(executor)
    expect(view.shareCForExecutor).toBeNull()
    await expect(reconstructAndDecrypt(view, kp)).rejects.toThrow()

    const swept = await advanceDays(1.01)
    expect(swept.sharesReleased).toBe(1)
    view = await fetchCase(executor)
    expect(view.status).toBe('share_c_released')
    const result = await reconstructAndDecrypt(view, kp)
    expect(result.path).toBe('B+C')
    expect(result.payload.owner.displayName).toBe('Client Two')
    await resetClock()
  })

  it('owner who is alive cancels during cooling-off: no Share C, ciphertext withdrawn', async () => {
    const { api: owner, vault } = await onboardClient('client.three@example.com', 'Client Three')
    const { case: rc, caseCode } = await openCase(vault.vaultId, 'eve3@example.com')
    const executor = client(host)
    const kp = generateKeyPair()
    await claimCase(executor, caseCode, kp)
    await admin.post(`/api/firm/release-cases/${rc.id}/verify`, { deathCertificateRef: 'forged', willRef: 'forged', deathCertificateSighted: true, willUnrevokedConfirmed: true, executorKeyFingerprint: keyFingerprint(kp.publicKey) })
    await requestAndApproveShareC(rc.id)

    const { cases } = await owner.get<{ cases: ReleaseCaseDTO[] }>('/api/vault/release-cases')
    expect(cases[0]!.status).toBe('cooling_off_paused') // any owner activity is proof of life
    await owner.post(`/api/vault/release-cases/${rc.id}/cancel`, { reason: 'I am alive' })

    await advanceDays(15)
    const view = await fetchCase(executor)
    expect(view.status).toBe('cancelled')
    expect(view.shareCForExecutor).toBeNull()
    expect(view.vault).toBeNull()
    await resetClock()
  })

  it('an attacker who intercepts the case code and claims first is caught by the fingerprint check', async () => {
    const { vault } = await onboardClient('client.five@example.com', 'Client Five')
    const { case: rc, caseCode } = await openCase(vault.vaultId, 'eve5@example.com')
    const attacker = generateKeyPair()
    await claimCase(client(host), caseCode, attacker) // attacker gets there first
    const realExecutor = generateKeyPair()
    await expectStatus(claimCase(client(host), caseCode, realExecutor), 409)
    // In person, the real executor reads out *their* fingerprint and it doesn't match the bound key.
    await expectStatus(
      admin.post(`/api/firm/release-cases/${rc.id}/verify`, {
        deathCertificateRef: 'DC-5', willRef: 'W-5', deathCertificateSighted: true, willUnrevokedConfirmed: true,
        executorKeyFingerprint: keyFingerprint(realExecutor.publicKey),
      }),
      422,
    )
    expect((await admin.get<{ case: ReleaseCaseDTO }>(`/api/firm/release-cases/${rc.id}`)).case.verifiedAt).toBeNull()
    // Fingerprints are typo-tolerant: case and dashes don't matter.
    const fp = keyFingerprint(attacker.publicKey).toLowerCase().replace(/-/g, ' ')
    const ok = await admin.post<{ case: ReleaseCaseDTO }>(`/api/firm/release-cases/${rc.id}/verify`, {
      deathCertificateRef: 'DC-5', willRef: 'W-5', deathCertificateSighted: true, willUnrevokedConfirmed: true, executorKeyFingerprint: fp,
    })
    expect(ok.case.executorKeyFingerprint).toBe(keyFingerprint(attacker.publicKey))
  })

  it('a reissued packet invalidates the old Share A', async () => {
    const { api, vault, packet: oldPacket } = await onboardClient('client.four@example.com', 'Client Four')
    await issueEstatePacket(api, vault, await getConfig(api)) // new share set
    const { case: rc, caseCode } = await openCase(vault.vaultId, 'eve4@example.com')
    const executor = client(host)
    const kp = generateKeyPair()
    await claimCase(executor, caseCode, kp)
    await admin.post(`/api/firm/release-cases/${rc.id}/verify`, { deathCertificateRef: 'x', willRef: 'y', deathCertificateSighted: true, willUnrevokedConfirmed: true, executorKeyFingerprint: keyFingerprint(kp.publicKey) })
    await releaseShareB(admin, rc.id, firm)
    await expect(reconstructAndDecrypt(await fetchCase(executor), kp, oldPacket.shareA)).rejects.toThrow(/share set/i)
    // The superseded share set is wiped, not just flagged.
    const old = await ctx.db.admin.query<{ sealed_share_b: string; sealed_share_c: string }>('select sealed_share_b, sealed_share_c from vault_shares where vault_id = $1 and superseded_at is not null', [vault.vaultId])
    expect(old.rows).toEqual([{ sealed_share_b: '', sealed_share_c: '' }])
  })

  it("an escrow request can't be approved once its requester has been deactivated", async () => {
    const { code } = await admin.post<{ code: string }>('/api/firm/invites', { email: 'admin2@harbour.test', displayName: 'Ari Admin', role: 'firm_admin' })
    expect((await mailbox()).some((m) => m.to === 'staff@harbour.test' && /new admin invited/.test(m.subject))).toBe(true) // colleagues are told
    const admin2 = client(host)
    await register(admin2, { email: 'admin2@harbour.test', password: 'admin2 password 123', displayName: 'Ari Admin', deviceLabel: 'x', inviteCode: code, createVault: false, kdfParams: TEST_KDF_PARAMS, mode: 'LAW_FIRM_WHITE_LABEL' })
    const { vault } = await onboardClient('client.twelve@example.com', 'Client Twelve')
    const { case: rc, caseCode } = await openCase(vault.vaultId, 'eve12@example.com')
    const kp = generateKeyPair()
    await claimCase(client(host), caseCode, kp)
    await admin.post(`/api/firm/release-cases/${rc.id}/verify`, verifyBody(kp, '12'))
    await admin2.post(`/api/firm/release-cases/${rc.id}/request-share-c`, { reason: 'lost' })
    const ari = (await staffList()).find((u) => u.email === 'admin2@harbour.test')!
    await admin.post(`/api/firm/staff/${ari.userId}/deactivate`, {})
    await expectStatus(staff.post(`/api/firm/release-cases/${rc.id}/approve-share-c`, {}), 409)
    await admin.post(`/api/firm/release-cases/${rc.id}/cancel`, {})
  })

  // --- #10: four-eyes escrow approval and proof-of-life pause -------------------------------

  it('Share C needs a second firm user to approve, and an owner signing in pauses the cooling-off', async () => {
    const { vault } = await onboardClient('client.eight@example.com', 'Client Eight')
    const { case: rc, caseCode } = await openCase(vault.vaultId, 'eve8@example.com')
    const executor = client(host)
    const kp = generateKeyPair()
    await claimCase(executor, caseCode, kp)
    await admin.post(`/api/firm/release-cases/${rc.id}/verify`, verifyBody(kp, '8'))
    await releaseShareB(admin, rc.id, firm)
    await admin.post(`/api/firm/release-cases/${rc.id}/request-share-c`, { reason: 'Packet lost' })
    await expectStatus(admin.post(`/api/firm/release-cases/${rc.id}/approve-share-c`, {}), 403) // can't approve your own request
    expect((await mailbox()).some((m) => m.to === 'staff@harbour.test' && /Approval needed/.test(m.subject))).toBe(true)
    await advanceDays(15) // nothing is released while approval is pending
    expect((await fetchCase(executor)).shareCForExecutor).toBeNull()
    await resetClock()

    const approved = (await staff.post<{ case: ReleaseCaseDTO }>(`/api/firm/release-cases/${rc.id}/approve-share-c`, {})).case
    expect(approved).toMatchObject({ status: 'cooling_off', shareCRequestedBy: 'admin@harbour.test', shareCApprovedBy: 'staff@harbour.test' })

    // The owner signs in: proof of life, so the release goes on hold and the firm is told.
    const owner = client(host)
    await login(owner, 'client.eight@example.com', 'Client Eight password!', 'Phone')
    expect((await admin.get<{ case: ReleaseCaseDTO }>(`/api/firm/release-cases/${rc.id}`)).case.status).toBe('cooling_off_paused')
    expect((await mailbox()).some((m) => m.to === 'admin@harbour.test' && /on hold/.test(m.subject))).toBe(true)
    await advanceDays(15)
    expect((await fetchCase(executor)).shareCForExecutor).toBeNull()

    // The owner chooses to let it continue; the (already elapsed) cooling-off then releases on the next sweep.
    await owner.post(`/api/vault/release-cases/${rc.id}/resume`, {})
    await advanceDays(0.01)
    const view = await fetchCase(executor)
    expect(view.status).toBe('share_c_released')
    expect((await reconstructAndDecrypt(view, kp)).path).toBe('B+C')
    await resetClock()
  })

  // --- #11: session expiry and staff deactivation -----------------------------------------

  it('sessions expire after the idle limit (2h for firm users) and the absolute limit (30 days for owners)', async () => {
    const s2 = client(host)
    await login(s2, 'staff@harbour.test', STAFF_PW, 'Shared PC')
    const { api: owner } = await onboardClient('client.nine@example.com', 'Client Nine')
    try {
      ctx.sessionClock.advance(121 * 60_000)
      const err = (await s2.get('/api/firm/clients').catch((e: unknown) => e)) as ApiError
      expect(err).toBeInstanceOf(ApiError)
      expect(err.code).toBe('session_expired')
      await owner.get('/api/vault') // owners have a 7-day idle window
      for (let i = 0; i < 4; i++) {
        ctx.sessionClock.advance(6 * 86_400_000)
        await owner.get('/api/vault') // regular use keeps it alive, but...
      }
      ctx.sessionClock.advance(6.9 * 86_400_000)
      await expectStatus(owner.get('/api/vault'), 401) // ...31 days after sign-in it's over
    } finally {
      ctx.sessionClock.reset()
    }
  })

  it('a firm admin can deactivate a staff member: sessions die, sign-in is refused, firm-key access is removed', async () => {
    const { code } = await admin.post<{ code: string }>('/api/firm/invites', { email: 'temp@harbour.test', displayName: 'Tia Temp', role: 'firm_staff' })
    const temp = client(host)
    await register(temp, { email: 'temp@harbour.test', password: 'temp password 123', displayName: 'Tia Temp', deviceLabel: 'x', inviteCode: code, createVault: false, kdfParams: TEST_KDF_PARAMS, mode: 'LAW_FIRM_WHITE_LABEL' })
    let tia = (await staffList()).find((u) => u.email === 'temp@harbour.test')!
    await grantFirmKey(admin, firm, { userId: tia.userId, publicKey: tia.publicKey! }, tia.publicKeyFingerprint!)
    expect((await unlockFirmAccess(temp, 'temp password 123', { tenantId, email: 'temp@harbour.test' })).firm).not.toBeNull()

    await expectStatus(staff.post(`/api/firm/staff/${tia.userId}/deactivate`, {}), 403) // staff can't
    const me = (await staffList()).find((u) => u.email === 'admin@harbour.test')!
    await expectStatus(admin.post(`/api/firm/staff/${me.userId}/deactivate`, {}), 409) // nor can you lock yourself out
    await admin.post(`/api/firm/staff/${tia.userId}/deactivate`, {})
    await expectStatus(temp.get('/api/firm/clients'), 401)
    await expectStatus(login(client(host), 'temp@harbour.test', 'temp password 123', 'x'), 403)
    tia = (await staffList()).find((u) => u.email === 'temp@harbour.test')!
    expect(tia).toMatchObject({ hasFirmKeyAccess: false })
    expect(tia.deactivatedAt).not.toBeNull()
    await expectStatus(grantFirmKey(admin, firm, { userId: tia.userId, publicKey: tia.publicKey! }, tia.publicKeyFingerprint!), 409)

    await admin.post(`/api/firm/staff/${tia.userId}/reactivate`, {})
    const back = client(host)
    await login(back, 'temp@harbour.test', 'temp password 123', 'x')
    expect((await unlockFirmAccess(back, 'temp password 123', { tenantId, email: 'temp@harbour.test' })).firm).toBeNull() // needs a fresh grant
    await admin.post(`/api/firm/staff/${tia.userId}/deactivate`, {})
  })

  // --- #12: audit coverage and the owner's own trail ----------------------------------------

  it('records sign-ins, sign-outs, failed recovery attempts and dev clock moves, and owners can read their own trail', async () => {
    const { api: owner, vault } = await onboardClient('client.ten@example.com', 'Client Ten')
    const phone = client(host)
    await login(phone, 'client.ten@example.com', 'Client Ten password!', 'Phone')
    await phone.post('/api/auth/logout', {})
    const wrongKey = generateRecoveryKey().display // well-formed, but not this account's
    await expectStatus(
      recoverWithRecoveryKey(client(host), { email: 'client.ten@example.com', recoveryKey: wrongKey, newPassword: 'x'.repeat(12), deviceLabel: 'x', kdfParams: TEST_KDF_PARAMS, mode: 'LAW_FIRM_WHITE_LABEL' }),
      401,
    )
    await advanceDays(1)
    await resetClock()

    const { entries } = await owner.get<{ entries: AuditEntryDTO[] }>('/api/vault/audit')
    const actions = entries.map((e) => e.action)
    expect(actions).toEqual(expect.arrayContaining(['client_vault_created', 'estate_packet_issued', 'owner_heartbeat_sign_in', 'signed_out', 'recovery_key_attempt_failed']))
    expect(entries.every((e) => e.vaultId === vault.vaultId)).toBe(true) // only their own vault

    const all = (await admin.get<{ entries: AuditEntryDTO[] }>('/api/firm/audit')).entries.map((e) => e.action)
    expect(all).toEqual(expect.arrayContaining(['staff_signed_in', 'dev_clock_moved', 'firm_key_grant_fetched', 'staff_deactivated']))
    await expectStatus(staff.get('/api/vault/audit'), 403)
    expect((await admin.get<AuditVerifyDTO>('/api/firm/audit/verify')).ok).toBe(true)
  })

  // --- #11 + #13: firm key rotation and owner-side pinning ---------------------------------

  it('rotating the firm key reseals every Share B, cuts off old grants, and owners are warned about the new key', async () => {
    const { api: owner, vault: v0 } = await onboardClient('client.eleven@example.com', 'Client Eleven')
    let vault = await issueAndStorePacket(owner, v0, await getConfig(owner)) // pins the current firm key
    const shareA = vault.payload.estatePacket!.shareA
    expect(checkFirmKey(vault.payload, await getConfig(owner))?.state).toBe('match')

    const oldFirm = firm
    const adminAccess = await unlockFirmAccess(admin, ADMIN_PW, { tenantId, email: 'admin@harbour.test' })
    firm = await rotateFirmKey(admin, adminAccess)
    const cfg = await getConfig(owner)
    expect(cfg.firmPublicKey).not.toBe(Buffer.from(oldFirm.publicKey).toString('base64url'))
    const keys = await admin.get<{ history: { retiredAt: string | null }[] }>('/api/firm/keys')
    expect(keys.history.filter((h) => h.retiredAt === null)).toHaveLength(1)

    // Only the rotating admin holds the new key. Colleagues are re-granted one by one, with the
    // fingerprint read out in person, so a server can't slip its own key into the rotation.
    expect((await unlockFirmAccess(staff, STAFF_PW, { tenantId, email: 'staff@harbour.test' })).firm).toBeNull()
    expect((await staffList()).filter((u) => u.hasFirmKeyAccess).map((u) => u.email)).toEqual(['admin@harbour.test'])
    expect((await mailbox()).some((m) => m.to === 'staff@harbour.test' && /firm key was rotated/.test(m.subject))).toBe(true)
    const sol = (await staffList()).find((u) => u.email === 'staff@harbour.test')!
    await grantFirmKey(admin, firm, { userId: sol.userId, publicKey: sol.publicKey! }, myStaffFingerprint(await unlockFirmAccess(staff, STAFF_PW, { tenantId, email: 'staff@harbour.test' })))
    expect(Buffer.from((await unlockFirmAccess(staff, STAFF_PW, { tenantId, email: 'staff@harbour.test' })).firm!.privateKey).equals(Buffer.from(firm.privateKey))).toBe(true)
    // A grant sealed for the old key can't be replayed into the new one.
    await expectStatus(grantFirmKey(admin, oldFirm, { userId: sol.userId, publicKey: sol.publicKey! }, sol.publicKeyFingerprint!), 409)

    // The owner's client notices the change and refuses to seal to it without explicit consent.
    const check = checkFirmKey(vault.payload, cfg)
    expect(check?.state).toBe('changed')
    await expect(issueEstatePacket(owner, vault, cfg)).rejects.toBeInstanceOf(FirmKeyChangedError)

    // The packet issued before rotation still works: Share A is unchanged, Share B was resealed.
    const { case: rc, caseCode } = await openCase(vault.vaultId, 'eve11@example.com')
    const executor = client(host)
    const kp = generateKeyPair()
    await claimCase(executor, caseCode, kp)
    await admin.post(`/api/firm/release-cases/${rc.id}/verify`, verifyBody(kp, '11'))
    await expectStatus(releaseShareB(admin, rc.id, oldFirm), 409) // the old key is useless now
    await releaseShareB(admin, rc.id, firm)
    const result = await reconstructAndDecrypt(await fetchCase(executor), kp, shareA)
    expect(result.payload.owner.displayName).toBe('Client Eleven')
    vault = await refreshVault(owner, vault)
  })

  it('detects tampering with the audit chain', async () => {
    expect((await admin.get<AuditVerifyDTO>('/api/firm/audit/verify')).ok).toBe(true)
    await ctx.db.admin.query(`update audit_log set details = '{"forged":true}'::jsonb where tenant_id = $1 and seq = 3`, [tenantId])
    const v = await admin.get<AuditVerifyDTO>('/api/firm/audit/verify')
    expect(v).toMatchObject({ ok: false, brokenAtSeq: 3 })
  })
})

// ---------------------------------------------------------------------------

describe('tenant isolation (Invariant 5)', () => {
  it('a session from one firm is useless on another firm domain', async () => {
    const summitAdmin = client('summit.localhost')
    await register(summitAdmin, {
      email: 'admin@summit.test', password: 'summit admin password', displayName: 'Summit Admin', deviceLabel: 'x', inviteCode: invites.summit, createVault: false, mode: 'LAW_FIRM_WHITE_LABEL',
    })
    const stolen = client('harbour.localhost')
    stolen.token = summitAdmin.token
    await expectStatus(stolen.get('/api/firm/clients'), 401)
    const { clients } = await summitAdmin.get<{ clients: unknown[] }>('/api/firm/clients')
    expect(clients).toEqual([]) // Harbour's clients are invisible to Summit
  })

  it('Postgres RLS filters reads and rejects cross-tenant writes even for raw SQL', async () => {
    const t = (await ctx.db.admin.query<{ id: string; slug: string }>('select id, slug from tenants')).rows
    const harbour = t.find((x) => x.slug === 'harbour')!.id
    const summit = t.find((x) => x.slug === 'summit')!.id
    const total = (await ctx.db.admin.query<{ n: number }>('select count(*)::int as n from vault_blobs')).rows[0]!.n
    expect(total).toBeGreaterThan(0)
    const seenBySummit = await ctx.db.withTenant(summit, async (q) => (await q.query('select * from vault_blobs')).rows)
    expect(seenBySummit).toEqual([])
    const seenByHarbour = await ctx.db.withTenant(harbour, async (q) => (await q.query<{ tenant_id: string }>('select tenant_id from vault_blobs')).rows)
    expect(seenByHarbour.length).toBeGreaterThan(0)
    expect(seenByHarbour.every((r) => r.tenant_id === harbour)).toBe(true)
    await expect(
      ctx.db.withTenant(summit, (q) => q.query(`insert into outbox (tenant_id, to_email, subject, body) values ($1,'a@b.c','x','y')`, [harbour])),
    ).rejects.toThrow(/row-level security/)
    await expect(ctx.db.withTenant(summit, (q) => q.query('update audit_log set actor = $1', ['x']))).rejects.toThrow(/permission denied/)
  })

  it('inside a request, a tenant can only change its own firm key, and nothing else on the tenants row', async () => {
    const t = (await ctx.db.admin.query<{ id: string; slug: string; firm_public_key: string | null }>('select id, slug, firm_public_key from tenants')).rows
    const harbour = t.find((x) => x.slug === 'harbour')!
    const summit = t.find((x) => x.slug === 'summit')!.id
    const r = await ctx.db.withTenant(summit, (q) => q.query('update tenants set firm_public_key = $1 where id = $2', ['hijack', harbour.id]))
    expect(r.affectedRows ?? 0).toBe(0) // RLS hides other tenants' rows
    const after = (await ctx.db.admin.query<{ firm_public_key: string }>('select firm_public_key from tenants where id = $1', [harbour.id])).rows[0]!
    expect(after.firm_public_key).toBe(harbour.firm_public_key)
    await expect(ctx.db.withTenant(summit, (q) => q.query(`update tenants set domain = 'evil.example' where id = $1`, [summit]))).rejects.toThrow(/permission denied/)
  })

  it('dev tools refuse requests without the dev header (CSRF) or from non-local hosts', async () => {
    expect((await app.request('http://localhost/api/dev/mailbox')).status).toBe(404)
    expect((await app.request('http://localhost/api/dev/clock', { method: 'POST', body: '{"advanceDays":365}' })).status).toBe(404)
    expect((await app.request('http://evil.example/api/dev/mailbox', { headers: { 'x-dev-tools': '1' } })).status).toBe(404)
  })

  it('unknown domains get no tenant', async () => {
    await expectStatus(getConfig(client('evil.localhost')), 404)
  })
})
