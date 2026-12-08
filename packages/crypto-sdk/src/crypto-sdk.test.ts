import { beforeAll, describe, expect, it } from 'vitest'
import {
  ready,
  createCryptoSdk,
  generateSalt,
  deriveMasterKey,
  generateVaultKey,
  encryptPayload,
  decryptPayload,
  wrapKey,
  unwrapKey,
  generateRecoveryKey,
  parseRecoveryKey,
  deriveRecoveryKeys,
  generateKeyPair,
  sealToPublicKey,
  openSealed,
  encodeShare,
  decodeShare,
  toB64,
  fromB64,
  TEST_KDF_PARAMS,
  ModeNotPermittedError,
} from './index.ts'

beforeAll(async () => {
  await ready()
})

describe('master key derivation (Argon2id)', () => {
  it('is deterministic for the same password and salt', async () => {
    const salt = generateSalt()
    const a = await deriveMasterKey('correct horse battery staple', salt, TEST_KDF_PARAMS)
    const b = await deriveMasterKey('correct horse battery staple', salt, TEST_KDF_PARAMS)
    expect(a).toHaveLength(32)
    expect(toB64(a)).toBe(toB64(b))
  })

  it('differs for a different salt or password', async () => {
    const salt = generateSalt()
    const a = await deriveMasterKey('pw-one', salt, TEST_KDF_PARAMS)
    const b = await deriveMasterKey('pw-one', generateSalt(), TEST_KDF_PARAMS)
    const c = await deriveMasterKey('pw-two', salt, TEST_KDF_PARAMS)
    expect(toB64(a)).not.toBe(toB64(b))
    expect(toB64(a)).not.toBe(toB64(c))
  })
})

describe('payload encryption (XChaCha20-Poly1305)', () => {
  it('round-trips a JSON payload and never contains plaintext', () => {
    const vek = generateVaultKey()
    const secret = { assets: [{ title: 'PLAINTEXT-MARKER-123' }] }
    const env = encryptPayload(vek, secret, 'vault:abc:blob')
    expect(JSON.stringify(env)).not.toContain('PLAINTEXT-MARKER-123')
    expect(decryptPayload(vek, env, 'vault:abc:blob')).toEqual(secret)
  })

  it('rejects the wrong key, wrong AAD, and tampered ciphertext', () => {
    const vek = generateVaultKey()
    const env = encryptPayload(vek, { a: 1 }, 'vault:abc:blob')
    expect(() => decryptPayload(generateVaultKey(), env, 'vault:abc:blob')).toThrow()
    expect(() => decryptPayload(vek, env, 'vault:OTHER:blob')).toThrow()
    const ct = fromB64(env.ct)
    ct[0] = (ct[0] ?? 0) ^ 0xff
    expect(() => decryptPayload(vek, { ...env, ct: toB64(ct) }, 'vault:abc:blob')).toThrow()
  })

  it('wraps and unwraps a vault key under a master key', async () => {
    const mk = await deriveMasterKey('pw', generateSalt(), TEST_KDF_PARAMS)
    const vek = generateVaultKey()
    const wrapped = wrapKey(mk, vek, 'vault:abc:vek-mk')
    expect(toB64(unwrapKey(mk, wrapped, 'vault:abc:vek-mk'))).toBe(toB64(vek))
    expect(() => unwrapKey(generateVaultKey(), wrapped, 'vault:abc:vek-mk')).toThrow()
  })
})

describe('offline recovery key', () => {
  it('displays as grouped text and parses back (case/space-insensitive)', () => {
    const rk = generateRecoveryKey()
    expect(rk.display).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4})+$/)
    const parsed = parseRecoveryKey(rk.display.toLowerCase().replace(/-/g, ' '))
    expect(toB64(parsed)).toBe(toB64(rk.bytes))
  })

  it('rejects a recovery key with a typo (checksum)', () => {
    const rk = generateRecoveryKey()
    const chars = rk.display.split('')
    chars[0] = chars[0] === 'A' ? 'B' : 'A'
    expect(() => parseRecoveryKey(chars.join(''))).toThrow(/checksum|invalid/i)
  })

  it('derives independent wrap and auth keys', () => {
    const rk = generateRecoveryKey()
    const { wrapKey: w, authKey: a } = deriveRecoveryKeys(rk.bytes)
    expect(w).toHaveLength(32)
    expect(a).toHaveLength(32)
    expect(toB64(w)).not.toBe(toB64(a))
  })
})

describe('X25519 sealing (tenant/executor/escrow shares)', () => {
  it('seals to a public key and only the matching private key opens it', () => {
    const kp = generateKeyPair()
    const other = generateKeyPair()
    const sealed = sealToPublicKey(kp.publicKey, new Uint8Array([1, 2, 3]))
    expect(Array.from(openSealed(kp, sealed))).toEqual([1, 2, 3])
    expect(() => openSealed(other, sealed)).toThrow()
  })
})

describe('mode gating', () => {
  it('PERSONAL_ONLY cannot split or reconstruct vault keys', async () => {
    const sdk = createCryptoSdk('PERSONAL_ONLY')
    await expect(sdk.splitVaultKey(generateVaultKey(), 'set1')).rejects.toBeInstanceOf(ModeNotPermittedError)
    expect(() => sdk.encryptShareForTenant(generateKeyPair().publicKey, 'x')).toThrow(ModeNotPermittedError)
  })

  it('PERSONAL_ONLY still provides core encryption and recovery keys', () => {
    const sdk = createCryptoSdk('PERSONAL_ONLY')
    expect(typeof sdk.encryptPayload).toBe('function')
    expect(sdk.generateRecoveryKey().display.length).toBeGreaterThan(20)
  })
})

describe('2-of-3 Shamir threshold (LAW_FIRM_WHITE_LABEL)', () => {
  const sdk = createCryptoSdk('LAW_FIRM_WHITE_LABEL')

  it('any 2 of 3 shares reconstruct the VEK', async () => {
    const vek = generateVaultKey()
    const { shareA, shareB, shareC } = await sdk.splitVaultKey(vek, 'set-1')
    for (const pair of [[shareA, shareB], [shareA, shareC], [shareB, shareC], [shareC, shareA]]) {
      const out = await sdk.reconstructVaultKey(pair as [string, string])
      expect(toB64(out)).toBe(toB64(vek))
    }
  })

  it('a single share is rejected and carries no recoverable key', async () => {
    const vek = generateVaultKey()
    const { shareA } = await sdk.splitVaultKey(vek, 'set-1')
    await expect(sdk.reconstructVaultKey([shareA] as unknown as [string, string])).rejects.toThrow()
    expect(toB64(decodeShare(shareA).share)).not.toContain(toB64(vek))
  })

  it('refuses to combine shares from different share sets', async () => {
    const vek = generateVaultKey()
    const s1 = await sdk.splitVaultKey(vek, 'set-1')
    const s2 = await sdk.splitVaultKey(vek, 'set-2')
    await expect(sdk.reconstructVaultKey([s1.shareA, s2.shareB])).rejects.toThrow(/share set/i)
  })

  it('refuses two copies of the same share', async () => {
    const { shareA } = await sdk.splitVaultKey(generateVaultKey(), 'set-1')
    await expect(sdk.reconstructVaultKey([shareA, shareA])).rejects.toThrow(/distinct/i)
  })

  it('share text encoding round-trips and detects typos', async () => {
    const { shareA } = await sdk.splitVaultKey(generateVaultKey(), 'set-xyz')
    const decoded = decodeShare(shareA)
    expect(decoded.label).toBe('A')
    expect(decoded.shareSetId).toBe('set-xyz')
    expect(encodeShare(decoded)).toBe(shareA)
    const broken = shareA.slice(0, -3) + (shareA.endsWith('AAA') ? 'BBB' : 'AAA')
    expect(() => decodeShare(broken)).toThrow()
  })

  it('a share sealed for the tenant opens with the tenant key', async () => {
    const firm = generateKeyPair()
    const { shareB } = await sdk.splitVaultKey(generateVaultKey(), 'set-1')
    const sealed = sdk.encryptShareForTenant(firm.publicKey, shareB)
    expect(sealed).not.toContain(shareB)
    expect(sdk.decryptTenantShare(firm, sealed)).toBe(shareB)
  })
})
