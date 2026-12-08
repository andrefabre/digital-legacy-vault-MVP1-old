/**
 * End-to-end protocol tests: real client-core code against the real Hono app
 * and an in-memory Postgres (PGlite) with RLS. No network, no mocks of crypto.
 */
import { beforeAll, describe, expect, it } from 'vitest'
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
  ready,
  reconstructAndDecrypt,
  recoverWithRecoveryKey,
  refreshVault,
  register,
  releaseShareB,
  rotateRecoveryKey,
  saveVault,
  setupFirmKeys,
  unlockFirmKeys,
  unlockVault,
  type UnlockedVault,
} from '@vault/client-core'
import type { Asset, AuditVerifyDTO, DevMail, ReleaseCaseDTO, VaultPayload } from '@vault/shared'
import { keyFingerprint } from '@vault/crypto-sdk'
import { createApp, type App } from './app.ts'
import { createContext, type AppContext } from './context.ts'
import { onboardFirm, PERSONAL_TENANT, upsertTenant } from './tenants.ts'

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
  ctx = await createContext({ devTools: true, rateLimit: false, allowWeakKdf: true })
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
    await expectStatus(login(client(host), 'forgetful@example.com', 'original password 1', 'x'), 401)
    const again = client(host)
    await login(again, 'forgetful@example.com', 'brand new password 2', 'x')
    expect((await unlockVault(again, 'brand new password 2')).payload.assets).toHaveLength(1)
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
  const CUSTODY = 'firm custody passphrase 2026'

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
      password: 'admin password 123',
      displayName: 'Harbour Admin',
      deviceLabel: 'Office PC',
      inviteCode: invites.harbour,
      createVault: false,
      mode: 'LAW_FIRM_WHITE_LABEL',
    })
    await setupFirmKeys(admin, tenantId, CUSTODY, TEST_KDF_PARAMS)
    const { code } = await admin.post<{ code: string }>('/api/firm/invites', { email: 'staff@harbour.test', displayName: 'Sol Staff', role: 'firm_staff' })
    staff = client(host)
    await register(staff, { email: 'staff@harbour.test', password: 'staff password 123', displayName: 'Sol Staff', deviceLabel: 'x', inviteCode: code, createVault: false, mode: 'LAW_FIRM_WHITE_LABEL' })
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
    await releaseShareB(admin, rc.id, await unlockFirmKeys(admin, tenantId, CUSTODY))
    await admin.post(`/api/firm/release-cases/${rc.id}/request-share-c`, {})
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

  it('wrong custody passphrase cannot unlock the firm key', async () => {
    await expectStatus(unlockFirmKeys(admin, tenantId, 'not the passphrase'), 401)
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

    const firmKeys = await unlockFirmKeys(admin, tenantId, CUSTODY)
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
      'death_certificate_and_will_verified',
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
    await releaseShareB(admin, rc.id, await unlockFirmKeys(admin, tenantId, CUSTODY))
    const req = await admin.post<{ case: ReleaseCaseDTO }>(`/api/firm/release-cases/${rc.id}/request-share-c`, { reason: 'Packet lost in house fire' })
    expect(req.case.status).toBe('cooling_off')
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
    await admin.post(`/api/firm/release-cases/${rc.id}/request-share-c`, {})

    const { cases } = await owner.get<{ cases: ReleaseCaseDTO[] }>('/api/vault/release-cases')
    expect(cases[0]!.status).toBe('cooling_off')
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
    await releaseShareB(admin, rc.id, await unlockFirmKeys(admin, tenantId, CUSTODY))
    await expect(reconstructAndDecrypt(await fetchCase(executor), kp, oldPacket.shareA)).rejects.toThrow(/share set/i)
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

  it('dev tools refuse requests without the dev header (CSRF) or from non-local hosts', async () => {
    expect((await app.request('http://localhost/api/dev/mailbox')).status).toBe(404)
    expect((await app.request('http://localhost/api/dev/clock', { method: 'POST', body: '{"advanceDays":365}' })).status).toBe(404)
    expect((await app.request('http://evil.example/api/dev/mailbox', { headers: { 'x-dev-tools': '1' } })).status).toBe(404)
  })

  it('unknown domains get no tenant', async () => {
    await expectStatus(getConfig(client('evil.localhost')), 404)
  })
})
