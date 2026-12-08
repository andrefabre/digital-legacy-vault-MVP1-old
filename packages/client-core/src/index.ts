/**
 * @vault/client-core — the client side of every protocol, shared by the
 * browser app and by the server's integration tests (so the tests exercise
 * the real client code). Every key is generated and used here. The functions
 * hand only ciphertext, sealed shares, OPAQUE messages and verifiers to the API.
 */
import * as opaque from '@serenity-kit/opaque'
import {
  aad,
  createCryptoSdk,
  decryptBytes,
  decryptPayload,
  deriveMasterKey,
  deriveRecoveryKeys,
  encryptBytes,
  encryptPayload,
  fromB64,
  generateKeyPair,
  generateRecoveryKey,
  generateSalt,
  generateVaultKey,
  keyFingerprint,
  openSealed,
  parseRecoveryKey,
  randomId,
  ready as sodiumReady,
  sealToPublicKey,
  sha256,
  toB64,
  unwrapKey,
  utf8,
  fromUtf8,
  wrapKey,
  DEFAULT_KDF_PARAMS,
  type KdfParams,
  type KeyPair,
} from '@vault/crypto-sdk'
import {
  emptyVault,
  type AuthResult,
  type ExecutorCaseView,
  type Mode,
  type PublicTenantConfig,
  type VaultDTO,
  type VaultPayload,
  type VaultStatus,
} from '@vault/shared'

export { DEFAULT_KDF_PARAMS, TEST_KDF_PARAMS, toB64, fromB64, generateKeyPair, keyFingerprint } from '@vault/crypto-sdk'
export type { KeyPair, KdfParams } from '@vault/crypto-sdk'

export async function ready() {
  await Promise.all([sodiumReady(), opaque.ready])
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

export type FetchLike = (path: string, init: RequestInit) => Response | Promise<Response>

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export class Api {
  token: string | null = null
  caseCode: string | null = null
  onUnauthorized?: () => void
  /** Every request body this client sends, for zero-plaintext-egress tests. */
  readonly sent: string[] = []
  recordBodies = false

  constructor(private fetchFn: FetchLike) {}

  async request<T>(method: string, path: string, data?: unknown): Promise<T> {
    const headers: Record<string, string> = {}
    let bodyText: string | undefined
    if (data !== undefined) {
      headers['content-type'] = 'application/json'
      bodyText = JSON.stringify(data)
      if (this.recordBodies) this.sent.push(bodyText)
    }
    if (this.token) headers.authorization = `Bearer ${this.token}`
    if (this.caseCode) headers['x-case-code'] = this.caseCode
    const res = await this.fetchFn(path, { method, headers, body: bodyText })
    const text = await res.text()
    let json: any = null
    try {
      json = text ? JSON.parse(text) : null
    } catch {
      /* non-JSON error page */
    }
    if (!res.ok) {
      if (res.status === 401 && this.token) this.onUnauthorized?.()
      throw new ApiError(res.status, json?.error ?? `Request failed (${res.status})`, json?.code)
    }
    return json as T
  }
  get = <T>(p: string) => this.request<T>('GET', p)
  post = <T>(p: string, d: unknown = {}) => this.request<T>('POST', p, d)
  put = <T>(p: string, d: unknown) => this.request<T>('PUT', p, d)
  del = <T>(p: string) => this.request<T>('DELETE', p)
}

export const getConfig = (api: Api) => api.get<PublicTenantConfig>('/api/config')

// ---------------------------------------------------------------------------
// Accounts (OPAQUE) + vault key hierarchy
// ---------------------------------------------------------------------------

export interface UnlockedVault {
  vaultId: string
  mode: Mode
  vek: Uint8Array
  payload: VaultPayload
  version: number
  status: VaultStatus
  packet: VaultDTO['packet']
}

export interface RegisterInput {
  email: string
  password: string
  displayName: string
  deviceLabel: string
  inviteCode?: string
  /** Firm staff accounts have no vault. */
  createVault: boolean
  kdfParams?: KdfParams
  mode: Mode
}

export interface RegisterOutput {
  auth: AuthResult
  vault: UnlockedVault | null
  /** Shown once. The user must store it offline. */
  recoveryKey: string | null
}

function newUuid(): string {
  // Works in browsers (secure contexts) and Node 19+.
  return globalThis.crypto.randomUUID()
}

export async function register(api: Api, input: RegisterInput): Promise<RegisterOutput> {
  const email = input.email.trim().toLowerCase()
  const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({ password: input.password })
  const { registrationResponse } = await api.post<{ registrationResponse: string }>('/api/auth/register/start', {
    email,
    registrationRequest,
    inviteCode: input.inviteCode,
  })
  const { registrationRecord } = opaque.client.finishRegistration({ clientRegistrationState, registrationResponse, password: input.password })

  let vaultBody: unknown
  let vault: UnlockedVault | null = null
  let recoveryKey: string | null = null
  if (input.createVault) {
    const params = input.kdfParams ?? DEFAULT_KDF_PARAMS
    const vaultId = newUuid()
    const salt = generateSalt()
    const mk = await deriveMasterKey(input.password, salt, params)
    const vek = generateVaultKey()
    const rk = generateRecoveryKey()
    const rkKeys = deriveRecoveryKeys(rk.bytes)
    const payload = emptyVault(input.displayName)
    vaultBody = {
      vaultId,
      kdfSalt: toB64(salt),
      kdfParams: params,
      encMkVek: wrapKey(mk, vek, aad.vekUnderMk(vaultId)),
      encRkVek: wrapKey(rkKeys.wrapKey, vek, aad.vekUnderRk(vaultId)),
      recoveryVerifier: toB64(sha256(rkKeys.authKey)),
      blob: encryptPayload(vek, payload, aad.blob(vaultId)),
    }
    mk.fill(0)
    vault = { vaultId, mode: input.mode, vek, payload, version: 1, status: 'active', packet: null }
    recoveryKey = rk.display
  }
  const auth = await api.post<AuthResult>('/api/auth/register/finish', {
    email,
    displayName: input.displayName,
    registrationRecord,
    deviceLabel: input.deviceLabel,
    inviteCode: input.inviteCode,
    vault: vaultBody,
  })
  api.token = auth.token
  return { auth, vault, recoveryKey }
}

export async function login(api: Api, email: string, password: string, deviceLabel: string): Promise<AuthResult> {
  const mail = email.trim().toLowerCase()
  const { clientLoginState, startLoginRequest } = opaque.client.startLogin({ password })
  const { loginId, loginResponse } = await api.post<{ loginId: string; loginResponse: string }>('/api/auth/login/start', {
    email: mail,
    startLoginRequest,
  })
  const finished = opaque.client.finishLogin({ clientLoginState, loginResponse, password })
  if (!finished) throw new ApiError(401, 'Email or password is incorrect.')
  const auth = await api.post<AuthResult>('/api/auth/login/finish', { loginId, finishLoginRequest: finished.finishLoginRequest, deviceLabel })
  api.token = auth.token
  return auth
}

/** Fetch the encrypted vault and decrypt it locally with the password-derived MK. */
export async function unlockVault(api: Api, password: string): Promise<UnlockedVault> {
  const v = await api.get<VaultDTO>('/api/vault')
  const mk = await deriveMasterKey(password, fromB64(v.keys.kdfSalt), v.keys.kdfParams)
  let vek: Uint8Array
  try {
    vek = unwrapKey(mk, v.keys.encMkVek, aad.vekUnderMk(v.vaultId))
  } catch {
    throw new ApiError(401, 'Wrong password for this vault.')
  } finally {
    mk.fill(0)
  }
  const payload = decryptPayload<VaultPayload>(vek, v.blob.envelope, aad.blob(v.vaultId))
  return { vaultId: v.vaultId, mode: v.mode, vek, payload, version: v.blob.version, status: v.status, packet: v.packet }
}

/** Re-fetch metadata and ciphertext (e.g. after another device saved) and decrypt with the in-memory VEK. */
export async function refreshVault(api: Api, current: UnlockedVault): Promise<UnlockedVault> {
  const v = await api.get<VaultDTO>('/api/vault')
  const payload = decryptPayload<VaultPayload>(current.vek, v.blob.envelope, aad.blob(v.vaultId))
  return { ...current, payload, version: v.blob.version, status: v.status, packet: v.packet }
}

export async function saveVault(api: Api, vault: UnlockedVault, payload: VaultPayload): Promise<UnlockedVault> {
  const envelope = encryptPayload(vault.vek, payload, aad.blob(vault.vaultId))
  const { version } = await api.put<{ version: number }>('/api/vault/blob', { expectedVersion: vault.version, envelope })
  return { ...vault, payload, version }
}

/** Forgotten password: the offline recovery key unwraps the VEK, then a new password is set. */
export async function recoverWithRecoveryKey(
  api: Api,
  input: { email: string; recoveryKey: string; newPassword: string; deviceLabel: string; kdfParams?: KdfParams; mode: Mode },
): Promise<{ auth: AuthResult; vault: UnlockedVault }> {
  const email = input.email.trim().toLowerCase()
  const rkBytes = parseRecoveryKey(input.recoveryKey)
  const rkKeys = deriveRecoveryKeys(rkBytes)
  const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({ password: input.newPassword })
  const start = await api.post<{ ticket: string; registrationResponse: string; vaultId: string; encRkVek: any }>(
    '/api/auth/recover/start',
    { email, recoveryAuthKey: toB64(rkKeys.authKey), registrationRequest },
  )
  const vek = unwrapKey(rkKeys.wrapKey, start.encRkVek, aad.vekUnderRk(start.vaultId))
  const { registrationRecord } = opaque.client.finishRegistration({
    clientRegistrationState,
    registrationResponse: start.registrationResponse,
    password: input.newPassword,
  })
  const params = input.kdfParams ?? DEFAULT_KDF_PARAMS
  const salt = generateSalt()
  const mk = await deriveMasterKey(input.newPassword, salt, params)
  const auth = await api.post<AuthResult>('/api/auth/recover/finish', {
    ticket: start.ticket,
    registrationRecord,
    kdfSalt: toB64(salt),
    kdfParams: params,
    encMkVek: wrapKey(mk, vek, aad.vekUnderMk(start.vaultId)),
    deviceLabel: input.deviceLabel,
  })
  mk.fill(0)
  api.token = auth.token
  const vault = await refreshVault(api, { vaultId: start.vaultId, mode: input.mode, vek, payload: emptyVault(''), version: 0, status: 'active', packet: null })
  return { auth, vault }
}

/** Generate a new offline recovery key; the previous one stops working. Returns the new display string. */
export async function rotateRecoveryKey(api: Api, vault: UnlockedVault): Promise<string> {
  const rk = generateRecoveryKey()
  const rkKeys = deriveRecoveryKeys(rk.bytes)
  await api.put('/api/vault/recovery-key', {
    encRkVek: wrapKey(rkKeys.wrapKey, vault.vek, aad.vekUnderRk(vault.vaultId)),
    recoveryVerifier: toB64(sha256(rkKeys.authKey)),
  })
  return rk.display
}

// ---------------------------------------------------------------------------
// LAW_FIRM_WHITE_LABEL: firm keys
// ---------------------------------------------------------------------------

export async function setupFirmKeys(api: Api, tenantId: string, custodyPassphrase: string, kdfParams: KdfParams = DEFAULT_KDF_PARAMS) {
  const kp = generateKeyPair()
  const salt = generateSalt()
  const kek = await deriveMasterKey(custodyPassphrase, salt, kdfParams)
  const wrappedPrivateKey = encryptBytes(kek, kp.privateKey, aad.firmPrivateKey(tenantId))
  kek.fill(0)
  await api.post('/api/firm/keys', { publicKey: toB64(kp.publicKey), wrappedPrivateKey, kdf: { salt: toB64(salt), params: kdfParams } })
  return kp
}

export async function unlockFirmKeys(api: Api, tenantId: string, custodyPassphrase: string): Promise<KeyPair> {
  const k = await api.get<{ publicKey: string | null; wrappedPrivateKey: any; kdf: { salt: string; params: KdfParams } | null }>('/api/firm/keys')
  if (!k.publicKey || !k.kdf) throw new ApiError(409, 'Firm keys are not set up yet.')
  const kek = await deriveMasterKey(custodyPassphrase, fromB64(k.kdf.salt), k.kdf.params)
  try {
    return { publicKey: fromB64(k.publicKey), privateKey: decryptBytes(kek, k.wrappedPrivateKey, aad.firmPrivateKey(tenantId)) }
  } catch {
    throw new ApiError(401, 'Incorrect firm custody passphrase.')
  } finally {
    kek.fill(0)
  }
}

// ---------------------------------------------------------------------------
// LAW_FIRM_WHITE_LABEL: estate packet (2-of-3 split)
// ---------------------------------------------------------------------------

export interface EstatePacket {
  shareSetId: string
  /** Share A: printed into the physical Estate Recovery Packet. Never sent to the server. */
  shareA: string
  issuedAt: string
  /** Fingerprint of the firm key Share B was sealed to, printed on the packet so a substituted key is detectable. */
  firmKeyFingerprint: string
}

export async function issueEstatePacket(api: Api, vault: UnlockedVault, config: PublicTenantConfig): Promise<EstatePacket> {
  const sdk = createCryptoSdk(config.mode)
  if (!config.firmPublicKey) throw new ApiError(409, `${config.name} has not finished setting up its firm keys yet.`)
  const shareSetId = randomId(12)
  const { shareA, shareB, shareC } = await sdk.splitVaultKey(vault.vek, shareSetId)
  const res = await api.post<{ issuedAt: string }>('/api/vault/packet', {
    shareSetId,
    sealedShareB: sdk.encryptShareForTenant(config.firmPublicKey, shareB),
    sealedShareC: sdk.encryptShareForTenant(config.platformEscrowPublicKey, shareC),
  })
  return { shareSetId, shareA, issuedAt: res.issuedAt, firmKeyFingerprint: keyFingerprint(config.firmPublicKey) }
}

/** Issue a packet and keep a copy of Share A inside the encrypted payload so the owner can reprint it. */
export async function issueAndStorePacket(api: Api, vault: UnlockedVault, config: PublicTenantConfig): Promise<UnlockedVault> {
  const packet = await issueEstatePacket(api, vault, config)
  const saved = await saveVault(api, vault, { ...vault.payload, estatePacket: packet })
  return refreshVault(api, saved)
}

/** Firm staff: open Share B with the firm key and reseal it to the executor's ephemeral key. */
export async function releaseShareB(api: Api, caseId: string, firmKeys: KeyPair) {
  const detail = await api.get<{ executorPublicKey: string | null; sealedShareB: string | null }>(`/api/firm/release-cases/${caseId}`)
  if (!detail.executorPublicKey) throw new ApiError(409, 'The executor has not opened their recovery link yet.')
  if (!detail.sealedShareB) throw new ApiError(409, 'No estate packet on file for this client.')
  const shareB = openSealed(firmKeys, detail.sealedShareB)
  const shareBForExecutor = sealToPublicKey(detail.executorPublicKey, shareB)
  shareB.fill(0)
  return api.post(`/api/firm/release-cases/${caseId}/release-share-b`, { shareBForExecutor })
}

// ---------------------------------------------------------------------------
// Executor recovery
// ---------------------------------------------------------------------------

export function serializeKeyPair(kp: KeyPair): string {
  return JSON.stringify({ pk: toB64(kp.publicKey), sk: toB64(kp.privateKey) })
}
export function deserializeKeyPair(s: string): KeyPair {
  const o = JSON.parse(s)
  return { publicKey: fromB64(o.pk), privateKey: fromB64(o.sk) }
}

export async function claimCase(api: Api, caseCode: string, kp: KeyPair): Promise<ExecutorCaseView> {
  api.caseCode = caseCode
  return api.post<ExecutorCaseView>('/api/recover/claim', { caseCode, executorPublicKey: toB64(kp.publicKey) })
}

export const fetchCase = (api: Api) => api.get<ExecutorCaseView>('/api/recover/case')

export interface ReconstructResult {
  payload: VaultPayload
  path: 'A+B' | 'B+C' | 'A+C'
}

/** Combine two shares locally, rebuild the VEK in memory, and decrypt the vault. */
export async function reconstructAndDecrypt(view: ExecutorCaseView, kp: KeyPair, shareAText?: string): Promise<ReconstructResult> {
  if (!view.vault) throw new ApiError(409, 'No share has been released yet.')
  const sdk = createCryptoSdk('LAW_FIRM_WHITE_LABEL')
  const open = (sealed: string | null) => (sealed ? fromUtf8(openSealed(kp, sealed)) : null)
  const shareB = open(view.shareBForExecutor)
  const shareC = open(view.shareCForExecutor)
  const shareA = shareAText?.trim() || null
  let pair: [string, string]
  let path: ReconstructResult['path']
  if (shareA && shareB) [pair, path] = [[shareA, shareB], 'A+B']
  else if (shareB && shareC) [pair, path] = [[shareB, shareC], 'B+C']
  else if (shareA && shareC) [pair, path] = [[shareA, shareC], 'A+C']
  else throw new ApiError(409, shareB ? 'Enter Share A from the Estate Recovery Packet, or wait for the escrow share.' : 'Waiting for the firm to release its share.')
  const vek = await sdk.reconstructVaultKey(pair)
  try {
    return { payload: decryptPayload<VaultPayload>(vek, view.vault.envelope, aad.blob(view.vault.vaultId)), path }
  } catch {
    throw new ApiError(422, 'These shares do not open this vault. Check that Share A comes from the latest Estate Recovery Packet.')
  } finally {
    vek.fill(0)
  }
}

export { utf8 }
