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
  derivePasskeyWrapKey,
  passkeyPrfSalt,
  deriveRecoveryKeys,
  encryptBytes,
  encryptPayload,
  fromB64,
  generateKeyPair,
  generateRecoveryKey,
  generateSalt,
  generateVaultKey,
  keyFingerprint,
  keyPairMatches,
  normaliseFingerprint,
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
  addMonths,
  DEFAULT_REVIEW_INTERVAL,
  emptyVault,
  type AuthResult,
  type EnvelopeDTO,
  type PasskeyDTO,
  type ExecutorCaseView,
  type Mode,
  type MyFirmKeyDTO,
  type RotationMaterialDTO,
  type StaffKeyDTO,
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

/**
 * Device-local copy of the last-synced vault for offline use. It holds exactly what GET /api/vault
 * returns: ciphertext and wrapped keys, never plaintext or the VEK.
 */
export interface VaultCache {
  load(): VaultDTO | null
  save(v: VaultDTO): void
  clear(): void
}

export class Api {
  token: string | null = null
  /** Opt-in offline copy of the vault (see VaultCache). */
  vaultCache?: VaultCache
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
    let res: Response
    try {
      res = await this.fetchFn(path, { method, headers, body: bodyText })
    } catch {
      throw new ApiError(0, "You're offline. Reconnect to save changes.", 'offline')
    }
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
  review: VaultDTO['review']
  /** Passkeys that can unlock this vault on this or other devices (wrapped VEK per credential). */
  passkeys: VaultDTO['passkeys']
  /** Opened from the device's offline copy: read-only until the connection is back. */
  offline?: boolean
}

/** Fetch the vault; with no network, fall back to the device's offline copy if there is one. */
async function fetchVault(api: Api): Promise<{ v: VaultDTO; offline: boolean }> {
  try {
    const v = await api.get<VaultDTO>('/api/vault')
    api.vaultCache?.save(v)
    return { v, offline: false }
  } catch (e) {
    const cached = e instanceof ApiError && e.code === 'offline' ? api.vaultCache?.load() : null
    if (cached) return { v: cached, offline: true }
    throw e
  }
}

export interface RegisterInput {
  email: string
  password: string
  displayName: string
  deviceLabel: string
  inviteCode?: string
  /** Firm staff accounts have no vault. Only a fallback: the server reports the invite's role. */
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
  const { registrationResponse, role } = await api.post<{ registrationResponse: string; role?: string }>('/api/auth/register/start', {
    email,
    registrationRequest,
    inviteCode: input.inviteCode,
  })
  const { registrationRecord } = opaque.client.finishRegistration({ clientRegistrationState, registrationResponse, password: input.password })

  let vaultBody: unknown
  let staffKey: StaffKeyDTO | undefined
  let vault: UnlockedVault | null = null
  let recoveryKey: string | null = null
  // The invite decides the role; the server says which one so we prepare the right keys.
  const createVault = role ? role === 'owner' : input.createVault
  if (!createVault) {
    // Firm users get a personal key pair. The firm key is later sealed to its public half.
    const { tenantId } = await getConfig(api)
    staffKey = await wrapStaffKey(generateKeyPair(), input.password, tenantId, email, input.kdfParams ?? DEFAULT_KDF_PARAMS)
  }
  if (createVault) {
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
    const now = new Date()
    vault = {
      vaultId,
      mode: input.mode,
      vek,
      payload,
      version: 1,
      status: 'active',
      packet: null,
      review: { intervalMonths: DEFAULT_REVIEW_INTERVAL, lastReviewedAt: now.toISOString(), nextReviewAt: addMonths(now, DEFAULT_REVIEW_INTERVAL).toISOString() },
      passkeys: [],
    }
    recoveryKey = rk.display
  }
  const auth = await api.post<AuthResult>('/api/auth/register/finish', {
    email,
    displayName: input.displayName,
    registrationRecord,
    deviceLabel: input.deviceLabel,
    inviteCode: input.inviteCode,
    vault: vaultBody,
    staffKey,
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
  const { v, offline } = await fetchVault(api)
  const mk = await deriveMasterKey(password, fromB64(v.keys.kdfSalt), v.keys.kdfParams)
  let vek: Uint8Array
  try {
    vek = unwrapKey(mk, v.keys.encMkVek, aad.vekUnderMk(v.vaultId))
  } catch {
    throw new ApiError(401, 'Wrong password for this vault.')
  } finally {
    mk.fill(0)
  }
  return openVaultWithVek(v, vek, offline)
}

/** Decrypt a fetched vault with a VEK obtained any way (password, passkey, recovery key). */
export function openVaultWithVek(v: VaultDTO, vek: Uint8Array, offline = false): UnlockedVault {
  const payload = decryptPayload<VaultPayload>(vek, v.blob.envelope, aad.blob(v.vaultId))
  return { vaultId: v.vaultId, mode: v.mode, vek, payload, version: v.blob.version, status: v.status, packet: v.packet, review: v.review, passkeys: v.passkeys, offline }
}

/** Re-fetch metadata and ciphertext (e.g. after another device saved) and decrypt with the in-memory VEK. */
export async function refreshVault(api: Api, current: UnlockedVault): Promise<UnlockedVault> {
  const { v, offline } = await fetchVault(api)
  const payload = decryptPayload<VaultPayload>(current.vek, v.blob.envelope, aad.blob(v.vaultId))
  return { ...current, payload, version: v.blob.version, status: v.status, packet: v.packet, review: v.review, passkeys: v.passkeys, offline }
}

// ---------------------------------------------------------------------------
// Passkeys. Browser WebAuthn calls live in the web app; these functions only
// handle the PRF output, which never leaves the device.
// ---------------------------------------------------------------------------

export { passkeyPrfSalt }

/** Wrap the VEK for a newly registered passkey, using that passkey's PRF output. */
export function wrapVekForPasskey(vault: UnlockedVault, credentialId: string, prfOutput: Uint8Array) {
  const key = derivePasskeyWrapKey(prfOutput)
  try {
    return wrapKey(key, vault.vek, aad.vekUnderPasskey(vault.vaultId, credentialId))
  } finally {
    key.fill(0)
  }
}

/** Unwrap the VEK with a passkey's PRF output. Throws if this passkey can't open this vault. */
export function unwrapVekWithPasskey(vaultId: string, credentialId: string, encPrfVek: any, prfOutput: Uint8Array): Uint8Array {
  const key = derivePasskeyWrapKey(prfOutput)
  try {
    return unwrapKey(key, encPrfVek, aad.vekUnderPasskey(vaultId, credentialId))
  } catch {
    throw new ApiError(401, "This passkey can't unlock this vault. Use your password.")
  } finally {
    key.fill(0)
  }
}

/** Unlock with a passkey (already signed in): the server is only asked for ciphertext. */
export async function unlockVaultWithPasskey(api: Api, getPrf: (credentialIds: string[]) => Promise<{ credentialId: string; prfOutput: Uint8Array }>): Promise<UnlockedVault> {
  const { v, offline } = await fetchVault(api)
  if (!v.passkeys.length) throw new ApiError(409, 'No passkey can unlock this vault yet. Use your password.')
  const { credentialId, prfOutput } = await getPrf(v.passkeys.map((p) => p.credentialId))
  try {
    const pk = v.passkeys.find((p) => p.credentialId === credentialId)
    if (!pk) throw new ApiError(401, "That passkey isn't set up to unlock this vault.")
    return openVaultWithVek(v, unwrapVekWithPasskey(v.vaultId, credentialId, pk.encPrfVek, prfOutput), offline)
  } finally {
    prfOutput.fill(0)
  }
}

/** WebAuthn response JSON as produced by the browser (shape kept loose: the server validates it). */
export interface WebAuthnResponseJSON {
  id: string
  rawId: string
  type: string
  response: Record<string, unknown>
  clientExtensionResults: Record<string, unknown>
  authenticatorAttachment?: string | null
}

/** Remove PRF output from a WebAuthn response so it is never sent to the server. */
export function stripPrf<T extends WebAuthnResponseJSON>(r: T): T {
  const ext = { ...r.clientExtensionResults }
  if (ext.prf && typeof ext.prf === 'object') {
    const { results: _drop, ...rest } = ext.prf as Record<string, unknown>
    ext.prf = rest
  }
  return { ...r, clientExtensionResults: ext }
}

export const passkeyRegistrationOptions = (api: Api) => api.post<{ options: Record<string, any> }>('/api/passkeys/register/options', {})

/**
 * Save a new passkey. Pass its PRF output when the authenticator gave one: the VEK is then wrapped
 * for it locally so the passkey can unlock the vault, not just sign in.
 */
export async function finishPasskeyRegistration(
  api: Api,
  vault: UnlockedVault,
  response: WebAuthnResponseJSON,
  label: string,
  prfOutput: Uint8Array | null,
): Promise<{ id: string; canUnlockVault: boolean }> {
  const encPrfVek = prfOutput ? wrapVekForPasskey(vault, response.id, prfOutput) : undefined
  prfOutput?.fill(0)
  return api.post('/api/passkeys/register/verify', { response: stripPrf(response), label, encPrfVek })
}

/**
 * Adding a passkey needs a password sign-in from the last few minutes (the server answers 403
 * `reauth_required` otherwise). This signs in again with the password and retires the old session.
 */
export async function confirmPassword(api: Api, email: string, password: string, deviceLabel: string): Promise<AuthResult> {
  const old = api.token
  const oldSession = old ? await api.get<{ sessions: { id: string; current: boolean }[] }>('/api/sessions').then((r) => r.sessions.find((x) => x.current)?.id) : undefined
  const auth = await login(api, email, password, deviceLabel)
  if (oldSession) await api.del(`/api/sessions/${oldSession}`).catch(() => {})
  return auth
}

export const listPasskeys = (api: Api) => api.get<{ passkeys: PasskeyDTO[] }>('/api/passkeys').then((r) => r.passkeys)
export const removePasskey = (api: Api, id: string) => api.del<{ ok: true }>(`/api/passkeys/${id}`)

export const passkeySignInOptions = (api: Api) => api.post<{ requestId: string; options: Record<string, any> }>('/api/auth/passkey/options', {})

/**
 * Finish a passkey sign-in. With PRF output from the same assertion the vault is unlocked too,
 * so one tap signs in and decrypts; otherwise `vault` is null and the password is still needed.
 */
export async function finishPasskeySignIn(
  api: Api,
  requestId: string,
  response: WebAuthnResponseJSON,
  prfOutput: Uint8Array | null,
  deviceLabel: string,
): Promise<{ auth: AuthResult; vault: UnlockedVault | null }> {
  const r = await api.post<AuthResult & { credentialId: string; encPrfVek: EnvelopeDTO | null }>('/api/auth/passkey/verify', {
    requestId,
    response: stripPrf(response),
    deviceLabel,
  })
  const auth: AuthResult = { token: r.token, sessionId: r.sessionId, user: r.user }
  api.token = auth.token
  try {
    if (!prfOutput || !r.encPrfVek || r.user.role !== 'owner') return { auth, vault: null }
    // The credential id comes from our own authenticator response, not from the server.
    if (r.credentialId !== response.id) throw new ApiError(401, 'The server answered for a different passkey.')
    const v = await api.get<VaultDTO>('/api/vault')
    return { auth, vault: openVaultWithVek(v, unwrapVekWithPasskey(v.vaultId, response.id, r.encPrfVek, prfOutput)) }
  } finally {
    prfOutput?.fill(0)
  }
}

/** The owner confirms the vault is current (optionally changing the reminder cadence). */
export async function markReviewed(api: Api, vault: UnlockedVault, intervalMonths?: number): Promise<UnlockedVault> {
  const { review } = await api.post<{ review: VaultDTO['review'] }>('/api/vault/review', intervalMonths ? { intervalMonths } : {})
  return { ...vault, review }
}

export async function saveVault(api: Api, vault: UnlockedVault, payload: VaultPayload): Promise<UnlockedVault> {
  if (vault.offline) throw new ApiError(0, "You're offline. Reconnect to save changes.", 'offline')
  const envelope = encryptPayload(vault.vek, payload, aad.blob(vault.vaultId))
  const { version } = await api.put<{ version: number }>('/api/vault/blob', { expectedVersion: vault.version, envelope })
  // Keep the offline copy current (still only ciphertext).
  const cached = api.vaultCache?.load()
  if (cached && cached.vaultId === vault.vaultId) api.vaultCache!.save({ ...cached, blob: { version, envelope, updatedAt: new Date().toISOString() } })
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
  const vault = await refreshVault(api, {
    vaultId: start.vaultId,
    mode: input.mode,
    vek,
    payload: emptyVault(''),
    version: 0,
    status: 'active',
    packet: null,
    review: { intervalMonths: DEFAULT_REVIEW_INTERVAL, lastReviewedAt: null, nextReviewAt: null },
    passkeys: [],
  })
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
// LAW_FIRM_WHITE_LABEL: firm users' personal keys and the firm key
//
// Each firm user has a personal X25519 key pair whose private half is wrapped
// under Argon2id(their password), exactly like an owner's master key. The firm
// private key is sealed to each authorised user's personal public key, so there
// is no shared custody passphrase, deactivating someone removes their grant, and
// rotation re-grants only to active users.
// ---------------------------------------------------------------------------

async function wrapStaffKey(kp: KeyPair, password: string, tenantId: string, email: string, params: KdfParams): Promise<StaffKeyDTO> {
  const salt = generateSalt()
  const kek = await deriveMasterKey(password, salt, params)
  const wrappedPrivateKey = encryptBytes(kek, kp.privateKey, aad.staffPrivateKey(tenantId, email))
  kek.fill(0)
  return { publicKey: toB64(kp.publicKey), wrappedPrivateKey, kdf: { salt: toB64(salt), params } }
}

export interface FirmAccess {
  /** The signed-in firm user's personal key pair. */
  personal: KeyPair
  /** The firm key pair, or null until an admin grants access (or before the firm key exists). */
  firm: KeyPair | null
}

/** Unlock the caller's personal key with their password, then open their firm-key grant (if any). */
export async function unlockFirmAccess(api: Api, password: string, me: { tenantId: string; email: string }): Promise<FirmAccess> {
  const k = await api.get<MyFirmKeyDTO>('/api/firm/me/key')
  const kek = await deriveMasterKey(password, fromB64(k.kdf.salt), k.kdf.params)
  let personal: KeyPair
  try {
    personal = { publicKey: fromB64(k.publicKey), privateKey: decryptBytes(kek, k.wrappedPrivateKey, aad.staffPrivateKey(me.tenantId, me.email)) }
  } catch {
    throw new ApiError(401, 'Incorrect password.')
  } finally {
    kek.fill(0)
  }
  if (!keyPairMatches(personal)) throw new ApiError(409, 'Your stored key is corrupt. Contact a firm admin.')
  let firm: KeyPair | null = null
  if (k.grant) {
    firm = { publicKey: fromB64(k.grant.firmPublicKey), privateKey: openSealed(personal, k.grant.sealedFirmPrivateKey) }
    // Fail closed on a bad grant: a mismatched pair would reseal shares nobody can open.
    if (!keyPairMatches(firm)) throw new ApiError(409, "Your firm-key grant doesn't match the firm's public key. Ask an admin to grant access again.")
  }
  return { personal, firm }
}

/** The fingerprint a firm user reads out to an admin, computed from their own unlocked key, not from the server. */
export const myStaffFingerprint = (access: FirmAccess) => keyFingerprint(access.personal.publicKey)

/** First firm admin: generate the firm key pair in the browser and grant it to themselves. */
export async function setupFirmKeys(api: Api, access: FirmAccess): Promise<KeyPair> {
  const kp = generateKeyPair()
  await api.post('/api/firm/keys', { publicKey: toB64(kp.publicKey), sealedFirmPrivateKey: sealToPublicKey(access.personal.publicKey, kp.privateKey) })
  return kp
}

/**
 * Admin: give a firm user access to the firm key by sealing it to their personal public key.
 * The public key comes from the server, so the admin must type the fingerprint the colleague reads out
 * from their own screen. A substituted key (a compromised server trying to get the firm key) won't match.
 */
export async function grantFirmKey(api: Api, firm: KeyPair, staff: { userId: string; publicKey: string }, confirmedFingerprint: string) {
  if (normaliseFingerprint(confirmedFingerprint) !== keyFingerprint(staff.publicKey)) {
    throw new ApiError(422, "That fingerprint doesn't match this person's key. Ask them to read it from their own screen. Don't grant access until it matches.")
  }
  return api.post(`/api/firm/staff/${staff.userId}/grant`, {
    firmPublicKey: toB64(firm.publicKey),
    sealedFirmPrivateKey: sealToPublicKey(staff.publicKey, firm.privateKey),
  })
}

/**
 * Admin: rotate the firm key. Every current Share B is opened with the old key and resealed to the new
 * one in this browser, then test-opened again before anything is sent, so a bug can't destroy shares.
 * The new key is granted only to the rotating admin: colleagues are re-granted one by one with
 * in-person fingerprint confirmation, so a server can't slip in a key of its own during rotation.
 */
export async function rotateFirmKey(api: Api, access: FirmAccess): Promise<KeyPair> {
  const oldFirm = access.firm
  if (!oldFirm) throw new ApiError(409, "You don't have access to the firm key.")
  const m = await api.get<RotationMaterialDTO>('/api/firm/keys/rotation')
  if (m.currentPublicKey !== toB64(oldFirm.publicKey)) throw new ApiError(409, 'Your unlocked firm key is out of date. Sign in again.')
  const next = generateKeyPair()
  const reseals = m.shares.map((s) => {
    const share = openSealed(oldFirm, s.sealedShareB)
    const sealedShareB = sealToPublicKey(next.publicKey, share)
    const check = openSealed(next, sealedShareB)
    const ok = check.length === share.length && check.every((b, i) => b === share[i])
    share.fill(0)
    check.fill(0)
    if (!ok) throw new ApiError(500, 'Resealing check failed. Nothing was changed.')
    return { id: s.id, sealedShareB }
  })
  const mine = sealToPublicKey(access.personal.publicKey, next.privateKey)
  if (!keyPairMatches({ publicKey: next.publicKey, privateKey: openSealed(access.personal, mine) })) throw new ApiError(500, 'Grant check failed. Nothing was changed.')
  const me = m.staff.find((u) => u.publicKey === toB64(access.personal.publicKey))
  if (!me) throw new ApiError(409, 'Your account is not listed as an active firm user.')
  await api.post('/api/firm/keys/rotate', {
    oldPublicKey: m.currentPublicKey,
    newPublicKey: toB64(next.publicKey),
    reseals,
    grants: [{ userId: me.userId, sealedFirmPrivateKey: mine }],
  })
  return next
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

export class FirmKeyChangedError extends ApiError {
  constructor(
    public pinned: string,
    public current: string,
  ) {
    super(409, `The firm key has changed since you last confirmed it (was ${pinned}, now ${current}).`, 'firm_key_changed')
    this.name = 'FirmKeyChangedError'
  }
}

export type FirmKeyCheck =
  | { state: 'unpinned'; current: string }
  | { state: 'match'; current: string; pinnedAt: string }
  | { state: 'changed'; current: string; pinned: string; pinnedAt: string }

/**
 * Compare the firm key the server is serving now with the one this owner pinned (trust on first use).
 * The pin lives inside the encrypted payload, so a server can't change both at once.
 */
export function checkFirmKey(payload: VaultPayload, config: PublicTenantConfig): FirmKeyCheck | null {
  if (!config.firmPublicKey) return null
  const current = keyFingerprint(config.firmPublicKey)
  const pin = payload.pinnedFirmKey ?? (payload.estatePacket?.firmKeyFingerprint ? { fingerprint: payload.estatePacket.firmKeyFingerprint, pinnedAt: payload.estatePacket.issuedAt } : null)
  if (!pin) return { state: 'unpinned', current }
  if (pin.fingerprint === current) return { state: 'match', current, pinnedAt: pin.pinnedAt }
  return { state: 'changed', current, pinned: pin.fingerprint, pinnedAt: pin.pinnedAt }
}

/** Accept (pin) the firm key currently served. */
export async function pinFirmKey(api: Api, vault: UnlockedVault, config: PublicTenantConfig): Promise<UnlockedVault> {
  if (!config.firmPublicKey) return vault
  return saveVault(api, vault, { ...vault.payload, pinnedFirmKey: { fingerprint: keyFingerprint(config.firmPublicKey), pinnedAt: new Date().toISOString() } })
}

export async function issueEstatePacket(
  api: Api,
  vault: UnlockedVault,
  config: PublicTenantConfig,
  opts: { acceptChangedFirmKey?: boolean } = {},
): Promise<EstatePacket> {
  const sdk = createCryptoSdk(config.mode)
  if (!config.firmPublicKey) throw new ApiError(409, `${config.name} has not finished setting up its firm keys yet.`)
  const check = checkFirmKey(vault.payload, config)
  if (check?.state === 'changed' && !opts.acceptChangedFirmKey) throw new FirmKeyChangedError(check.pinned, check.current)
  const shareSetId = randomId(12)
  const { shareA, shareB, shareC } = await sdk.splitVaultKey(vault.vek, shareSetId)
  const res = await api.post<{ issuedAt: string }>('/api/vault/packet', {
    shareSetId,
    sealedShareB: sdk.encryptShareForTenant(config.firmPublicKey, shareB),
    sealedShareC: sdk.encryptShareForTenant(config.platformEscrowPublicKey, shareC),
    firmPublicKey: config.firmPublicKey,
  })
  return { shareSetId, shareA, issuedAt: res.issuedAt, firmKeyFingerprint: keyFingerprint(config.firmPublicKey) }
}

/** Issue a packet and keep a copy of Share A inside the encrypted payload so the owner can reprint it. */
export async function issueAndStorePacket(
  api: Api,
  vault: UnlockedVault,
  config: PublicTenantConfig,
  opts: { acceptChangedFirmKey?: boolean } = {},
): Promise<UnlockedVault> {
  const packet = await issueEstatePacket(api, vault, config, opts)
  const saved = await saveVault(api, vault, {
    ...vault.payload,
    estatePacket: packet,
    pinnedFirmKey: { fingerprint: packet.firmKeyFingerprint, pinnedAt: packet.issuedAt },
  })
  return refreshVault(api, saved)
}

/** Firm staff: open Share B with the firm key and reseal it to the executor's ephemeral key. */
export async function releaseShareB(api: Api, caseId: string, firmKeys: KeyPair) {
  const detail = await api.get<{ executorPublicKey: string | null; sealedShareB: string; firmPublicKey: string }>(`/api/firm/release-cases/${caseId}/share-b`)
  if (!detail.executorPublicKey) throw new ApiError(409, 'The executor has not opened their recovery link yet.')
  if (detail.firmPublicKey !== toB64(firmKeys.publicKey)) throw new ApiError(409, 'This share is sealed to a different firm key. Sign in again to load the current key.')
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
