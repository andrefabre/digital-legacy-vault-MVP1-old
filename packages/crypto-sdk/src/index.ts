/**
 * @vault/crypto-sdk — the single shared client-side cryptographic core.
 *
 * Everything in here runs in the browser (or in Node for tests). Nothing in
 * this module ever sends data anywhere: callers hand the resulting ciphertext
 * to the API. The server only ever sees envelopes, wrapped keys, sealed shares
 * and hashes of high-entropy auth tokens.
 *
 * Key hierarchy (spec §2.2):
 *   MK  = Argon2id(password, salt)                 — never leaves the client
 *   VEK = random 256-bit key                        — encrypts the vault blob
 *   Enc_MK(VEK), Enc_RK(VEK)                        — stored server-side
 *   RK  = offline recovery key (both modes)
 *   Shares A/B/C = 2-of-3 Shamir split of VEK       — LAW_FIRM_WHITE_LABEL only
 */
import _sodium from 'libsodium-wrappers-sumo'
import { split, combine } from 'shamir-secret-sharing'

export type Mode = 'PERSONAL_ONLY' | 'LAW_FIRM_WHITE_LABEL'

let sodium: typeof _sodium
let readyPromise: Promise<void> | null = null

/** Must be awaited once before calling anything else. */
export function ready(): Promise<void> {
  if (!readyPromise) {
    readyPromise = _sodium.ready.then(() => {
      sodium = _sodium
    })
  }
  return readyPromise
}

function s(): typeof _sodium {
  if (!sodium) throw new Error('crypto-sdk not initialised: await ready() first')
  return sodium
}

// ---------------------------------------------------------------------------
// Encoding helpers
// ---------------------------------------------------------------------------

export function toB64(bytes: Uint8Array): string {
  return s().to_base64(bytes, s().base64_variants.URLSAFE_NO_PADDING)
}

export function fromB64(text: string): Uint8Array {
  return s().from_base64(text, s().base64_variants.URLSAFE_NO_PADDING)
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += CROCKFORD[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += CROCKFORD[(value << (5 - bits)) & 31]
  return out
}

export function base32Decode(text: string): Uint8Array {
  const clean = text
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
  let bits = 0
  let value = 0
  const out: number[] = []
  for (const ch of clean) {
    const idx = CROCKFORD.indexOf(ch)
    if (idx === -1) throw new Error(`invalid character "${ch}"`)
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return new Uint8Array(out)
}

function checksum(bytes: Uint8Array, len = 3): Uint8Array {
  return s().crypto_generichash(32, bytes, null).slice(0, len)
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.length
  }
  return out
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && s().memcmp(a, b)
}

function group(text: string, size = 4): string {
  return text.match(new RegExp(`.{1,${size}}`, 'g'))?.join('-') ?? text
}

// ---------------------------------------------------------------------------
// Master key derivation (Argon2id, RFC 9106)
// ---------------------------------------------------------------------------

export interface KdfParams {
  alg: 'argon2id13'
  opsLimit: number
  memLimit: number
}

/** Production defaults: libsodium "moderate" (3 passes, 256 MiB is too heavy for phones; 64 MiB). */
export const DEFAULT_KDF_PARAMS: KdfParams = { alg: 'argon2id13', opsLimit: 3, memLimit: 64 * 1024 * 1024 }
/** Deliberately weak — only for unit tests and e2e speed. */
export const TEST_KDF_PARAMS: KdfParams = { alg: 'argon2id13', opsLimit: 1, memLimit: 64 * 1024 }

export function generateSalt(): Uint8Array {
  return s().randombytes_buf(s().crypto_pwhash_SALTBYTES)
}

export async function deriveMasterKey(
  password: string,
  salt: Uint8Array,
  params: KdfParams = DEFAULT_KDF_PARAMS,
): Promise<Uint8Array> {
  if (params.alg !== 'argon2id13') throw new Error(`unsupported KDF ${params.alg}`)
  return s().crypto_pwhash(32, password, salt, params.opsLimit, params.memLimit, s().crypto_pwhash_ALG_ARGON2ID13)
}

// ---------------------------------------------------------------------------
// Symmetric encryption (XChaCha20-Poly1305 IETF, AEAD)
// ---------------------------------------------------------------------------

export interface Envelope {
  v: 1
  alg: 'xchacha20poly1305-ietf'
  nonce: string
  ct: string
}

export function generateVaultKey(): Uint8Array {
  return s().crypto_aead_xchacha20poly1305_ietf_keygen()
}

export function encryptBytes(key: Uint8Array, plaintext: Uint8Array, aad: string): Envelope {
  const nonce = s().randombytes_buf(s().crypto_aead_xchacha20poly1305_ietf_NPUBBYTES)
  const ct = s().crypto_aead_xchacha20poly1305_ietf_encrypt(plaintext, aad, null, nonce, key)
  return { v: 1, alg: 'xchacha20poly1305-ietf', nonce: toB64(nonce), ct: toB64(ct) }
}

export function decryptBytes(key: Uint8Array, env: Envelope, aad: string): Uint8Array {
  if (env.v !== 1 || env.alg !== 'xchacha20poly1305-ietf') throw new Error('unsupported envelope')
  try {
    return s().crypto_aead_xchacha20poly1305_ietf_decrypt(null, fromB64(env.ct), aad, fromB64(env.nonce), key)
  } catch {
    throw new Error('decryption failed (wrong key, wrong context, or tampered data)')
  }
}

export function encryptPayload(key: Uint8Array, payload: unknown, aad: string): Envelope {
  return encryptBytes(key, s().from_string(JSON.stringify(payload)), aad)
}

export function decryptPayload<T = unknown>(key: Uint8Array, env: Envelope, aad: string): T {
  return JSON.parse(s().to_string(decryptBytes(key, env, aad))) as T
}

export const wrapKey = encryptBytes
export const unwrapKey = decryptBytes

/** Standard AAD strings bind ciphertext to its vault and purpose (no swapping between slots). */
export const aad = {
  blob: (vaultId: string) => `dlv:v1:${vaultId}:blob`,
  vekUnderMk: (vaultId: string) => `dlv:v1:${vaultId}:vek-mk`,
  vekUnderRk: (vaultId: string) => `dlv:v1:${vaultId}:vek-rk`,
  /** The VEK wrapped under one passkey's PRF-derived key. */
  vekUnderPasskey: (vaultId: string, credentialId: string) => `dlv:v1:${vaultId}:vek-passkey:${credentialId}`,
  /** A firm user's personal private key, wrapped under Argon2id(their password). */
  staffPrivateKey: (tenantId: string, email: string) => `dlv:v1:${tenantId}:${email}:staff-sk`,
}

// ---------------------------------------------------------------------------
// Offline recovery key (both modes)
// ---------------------------------------------------------------------------

export interface RecoveryKey {
  bytes: Uint8Array
  /** e.g. "7K2Q-9XWM-..." — 32 bytes + 3-byte checksum, Crockford base32. */
  display: string
}

export function generateRecoveryKey(): RecoveryKey {
  const bytes = s().randombytes_buf(32)
  return { bytes, display: group(base32Encode(concat(bytes, checksum(bytes)))) }
}

export function parseRecoveryKey(text: string): Uint8Array {
  let raw: Uint8Array
  try {
    raw = base32Decode(text)
  } catch (e) {
    throw new Error(`invalid recovery key: ${(e as Error).message}`)
  }
  if (raw.length !== 35) throw new Error('invalid recovery key length')
  const bytes = raw.slice(0, 32)
  if (!equalBytes(checksum(bytes), raw.slice(32))) throw new Error('recovery key checksum mismatch — check for typos')
  return bytes
}

/** wrapKey encrypts the VEK; authKey proves possession to the server (server stores only its hash). */
export function deriveRecoveryKeys(rk: Uint8Array): { wrapKey: Uint8Array; authKey: Uint8Array } {
  return {
    wrapKey: s().crypto_kdf_derive_from_key(32, 1, 'dlvrecov', rk),
    authKey: s().crypto_kdf_derive_from_key(32, 2, 'dlvrecov', rk),
  }
}

// ---------------------------------------------------------------------------
// Passkeys (WebAuthn PRF)
// ---------------------------------------------------------------------------

/**
 * The PRF input ("salt") for a tenant. It isn't secret: the authenticator mixes it with a per-credential
 * secret that never leaves the device, so each passkey yields its own 32-byte output.
 */
export function passkeyPrfSalt(tenantId: string): Uint8Array {
  return sha256(utf8(`dlv:v1:prf-salt:${tenantId}`))
}

/** Key that wraps the VEK for one passkey, derived from that passkey's PRF output. */
export function derivePasskeyWrapKey(prfOutput: Uint8Array): Uint8Array {
  if (prfOutput.length < 32) throw new Error('PRF output too short')
  return s().crypto_kdf_derive_from_key(32, 1, 'dlvpasky', prfOutput.slice(0, 32))
}

// ---------------------------------------------------------------------------
// Asymmetric sealing (X25519 + XSalsa20-Poly1305 sealed boxes)
// ---------------------------------------------------------------------------

export interface KeyPair {
  publicKey: Uint8Array
  privateKey: Uint8Array
}

export function generateKeyPair(): KeyPair {
  const kp = s().crypto_box_keypair()
  return { publicKey: kp.publicKey, privateKey: kp.privateKey }
}

/** True when the private key really belongs to the public key (X25519 base-point multiplication). */
export function keyPairMatches(kp: KeyPair): boolean {
  const derived = s().crypto_scalarmult_base(kp.privateKey)
  return s().memcmp(derived, kp.publicKey)
}

export function sealToPublicKey(publicKey: Uint8Array | string, message: Uint8Array): string {
  const pk = typeof publicKey === 'string' ? fromB64(publicKey) : publicKey
  return toB64(s().crypto_box_seal(message, pk))
}

export function openSealed(kp: KeyPair, sealed: string): Uint8Array {
  try {
    return s().crypto_box_seal_open(fromB64(sealed), kp.publicKey, kp.privateKey)
  } catch {
    throw new Error('could not open sealed message with this key')
  }
}

// ---------------------------------------------------------------------------
// Shamir 2-of-3 shares, encoded as human-transcribable text
// ---------------------------------------------------------------------------

export type ShareLabel = 'A' | 'B' | 'C'

export interface DecodedShare {
  label: ShareLabel
  shareSetId: string
  share: Uint8Array
}

const SHARE_PREFIX = 'DLV1'

export function encodeShare(d: DecodedShare): string {
  const setId = s().from_string(d.shareSetId)
  if (setId.length > 255) throw new Error('shareSetId too long')
  const payload = concat(new Uint8Array([setId.length]), setId, d.share)
  const body = concat(payload, checksum(concat(s().from_string(d.label), payload)))
  return `${SHARE_PREFIX}-${d.label}-${group(base32Encode(body), 5)}`
}

export function decodeShare(text: string): DecodedShare {
  const m = text.trim().toUpperCase().match(/^DLV1-([ABC])-([0-9A-Z\s-]+)$/)
  if (!m) throw new Error('not a recognised vault share (expected DLV1-A/B/C-...)')
  const label = m[1] as ShareLabel
  const raw = base32Decode(m[2]!)
  if (raw.length < 5) throw new Error('share too short')
  const payload = raw.slice(0, raw.length - 3)
  if (!equalBytes(checksum(concat(s().from_string(label), payload)), raw.slice(raw.length - 3))) {
    throw new Error('share checksum mismatch — check for typos')
  }
  const setLen = payload[0]!
  const shareSetId = s().to_string(payload.slice(1, 1 + setLen))
  const share = payload.slice(1 + setLen)
  if (share.length !== 33) throw new Error('invalid share length')
  return { label, shareSetId, share }
}

async function splitVaultKey(
  vek: Uint8Array,
  shareSetId: string,
): Promise<{ shareA: string; shareB: string; shareC: string }> {
  if (vek.length !== 32) throw new Error('VEK must be 32 bytes')
  const [a, b, c] = await split(vek, 3, 2)
  return {
    shareA: encodeShare({ label: 'A', shareSetId, share: a! }),
    shareB: encodeShare({ label: 'B', shareSetId, share: b! }),
    shareC: encodeShare({ label: 'C', shareSetId, share: c! }),
  }
}

async function reconstructVaultKey(shares: [string, string]): Promise<Uint8Array> {
  if (!Array.isArray(shares) || shares.length < 2) throw new Error('at least 2 shares are required')
  const decoded = shares.map(decodeShare)
  const [first, second] = decoded as [DecodedShare, DecodedShare]
  if (first.shareSetId !== second.shareSetId) {
    throw new Error('shares come from different share sets — use shares from the same estate packet')
  }
  if (first.label === second.label || equalBytes(first.share, second.share)) {
    throw new Error('two distinct shares are required')
  }
  return combine([first.share, second.share])
}

// ---------------------------------------------------------------------------
// Mode-gated facade (Invariant 1 + 4)
// ---------------------------------------------------------------------------

export class ModeNotPermittedError extends Error {
  constructor(op: string, mode: Mode) {
    super(`${op} is only available in LAW_FIRM_WHITE_LABEL mode (current mode: ${mode})`)
    this.name = 'ModeNotPermittedError'
  }
}

export function createCryptoSdk(mode: Mode) {
  const threshold = mode === 'LAW_FIRM_WHITE_LABEL'
  const gate = (op: string) => {
    if (!threshold) throw new ModeNotPermittedError(op, mode)
  }
  return {
    mode,
    // core — both modes
    deriveMasterKey,
    generateSalt,
    generateVaultKey,
    encryptPayload,
    decryptPayload,
    wrapKey,
    unwrapKey,
    generateRecoveryKey,
    parseRecoveryKey,
    deriveRecoveryKeys,
    // threshold release — LAW_FIRM_WHITE_LABEL only
    async splitVaultKey(vek: Uint8Array, shareSetId: string) {
      gate('splitVaultKey')
      return splitVaultKey(vek, shareSetId)
    },
    async reconstructVaultKey(shares: [string, string]) {
      gate('reconstructVaultKey')
      return reconstructVaultKey(shares)
    },
    encryptShareForTenant(tenantPublicKey: Uint8Array | string, shareText: string): string {
      gate('encryptShareForTenant')
      return sealToPublicKey(tenantPublicKey, s().from_string(shareText))
    },
    decryptTenantShare(kp: KeyPair, sealed: string): string {
      gate('decryptTenantShare')
      return s().to_string(openSealed(kp, sealed))
    },
  }
}

export type CryptoSdk = ReturnType<typeof createCryptoSdk>

export function randomId(bytes = 16): string {
  return toB64(s().randombytes_buf(bytes))
}

/**
 * Short human-comparable fingerprint of a public key (60 bits, Crockford base32, e.g. "7K2Q-9XWM-AB3D").
 * The executor reads it from their screen and the firm types it in, which binds the in-person
 * identity check to the device key the shares get sealed to.
 */
export function keyFingerprint(publicKey: Uint8Array | string): string {
  const pk = typeof publicKey === 'string' ? fromB64(publicKey) : publicKey
  return group(base32Encode(s().crypto_hash_sha256(pk)).slice(0, 12))
}

export function normaliseFingerprint(text: string): string {
  return group(text.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1'))
}

/** SHA-256, used for the recovery verifier (server stores base64url(SHA-256(authKey))). */
export function sha256(bytes: Uint8Array): Uint8Array {
  return s().crypto_hash_sha256(bytes)
}

export function utf8(text: string): Uint8Array {
  return s().from_string(text)
}

export function fromUtf8(bytes: Uint8Array): string {
  return s().to_string(bytes)
}
