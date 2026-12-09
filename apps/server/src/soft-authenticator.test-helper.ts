/**
 * A software WebAuthn authenticator for protocol tests: ES256 key, "none" attestation, user
 * verification always performed, and a simulated PRF extension (HMAC of the salt under a per-credential
 * secret, standing in for the authenticator's hmac-secret). Never used outside tests.
 */
import { createHash, createHmac, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'
import type { WebAuthnResponseJSON } from '@vault/client-core'

type Cbor = number | string | Uint8Array | Map<Cbor, Cbor> | { [k: string]: Cbor }

function head(major: number, n: number): number[] {
  if (n < 24) return [(major << 5) | n]
  if (n < 0x100) return [(major << 5) | 24, n]
  if (n < 0x10000) return [(major << 5) | 25, n >> 8, n & 0xff]
  return [(major << 5) | 26, (n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]
}

function cbor(v: Cbor): Buffer {
  if (typeof v === 'number') return Buffer.from(v >= 0 ? head(0, v) : head(1, -1 - v))
  if (typeof v === 'string') {
    const b = Buffer.from(v, 'utf8')
    return Buffer.concat([Buffer.from(head(3, b.length)), b])
  }
  if (v instanceof Uint8Array) return Buffer.concat([Buffer.from(head(2, v.length)), Buffer.from(v)])
  const entries = v instanceof Map ? [...v.entries()] : Object.entries(v)
  return Buffer.concat([Buffer.from(head(5, entries.length)), ...entries.flatMap(([k, x]) => [cbor(k), cbor(x)])])
}

const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url')
const sha256 = (b: Uint8Array | string) => createHash('sha256').update(b).digest()
const u32 = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}

interface SoftCredential {
  id: Buffer
  privateKey: KeyObject
  cose: Buffer
  prfSecret: Buffer
  rpId: string
  userHandle: string
  counter: number
}

export class SoftAuthenticator {
  private creds: SoftCredential[] = []

  constructor(private origin: string) {}

  private prf(c: SoftCredential, salt: Uint8Array) {
    return new Uint8Array(createHmac('sha256', c.prfSecret).update(salt).digest())
  }

  /** navigator.credentials.create(), with the PRF output evaluated for `prfSalt`. */
  create(options: Record<string, any>, prfSalt: Uint8Array): { response: WebAuthnResponseJSON; prfOutput: Uint8Array } {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const jwk = publicKey.export({ format: 'jwk' })
    const cose = cbor(
      new Map<Cbor, Cbor>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x!, 'base64url')],
        [-3, Buffer.from(jwk.y!, 'base64url')],
      ]),
    )
    const c: SoftCredential = { id: randomBytes(16), privateKey, cose, prfSecret: randomBytes(32), rpId: options.rp.id, userHandle: options.user.id, counter: 0 }
    this.creds.push(c)
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin: this.origin, crossOrigin: false }))
    const authData = Buffer.concat([
      sha256(c.rpId),
      Buffer.from([0x45]), // UP | UV | AT
      u32(c.counter),
      Buffer.alloc(16), // AAGUID
      Buffer.from([0, c.id.length]),
      c.id,
      c.cose,
    ])
    const attestationObject = cbor({ fmt: 'none', attStmt: {}, authData })
    const prfOutput = this.prf(c, prfSalt)
    return {
      prfOutput,
      response: {
        id: b64u(c.id),
        rawId: b64u(c.id),
        type: 'public-key',
        authenticatorAttachment: 'platform',
        response: { clientDataJSON: b64u(clientDataJSON), attestationObject: b64u(attestationObject), transports: ['internal'] },
        clientExtensionResults: { prf: { enabled: true, results: { first: b64u(prfOutput) } } },
      },
    }
  }

  /** navigator.credentials.get() for a discoverable credential on this RP. */
  get(options: Record<string, any>, prfSalt: Uint8Array, which = 0): { response: WebAuthnResponseJSON; prfOutput: Uint8Array } {
    const c = this.creds.filter((x) => x.rpId === options.rpId)[which]
    if (!c) throw new Error('No passkey for this site')
    c.counter++
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin: this.origin, crossOrigin: false }))
    const authenticatorData = Buffer.concat([sha256(c.rpId), Buffer.from([0x05]), u32(c.counter)])
    const signature = sign('sha256', Buffer.concat([authenticatorData, sha256(clientDataJSON)]), c.privateKey)
    const prfOutput = this.prf(c, prfSalt)
    return {
      prfOutput,
      response: {
        id: b64u(c.id),
        rawId: b64u(c.id),
        type: 'public-key',
        authenticatorAttachment: 'platform',
        response: { clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(authenticatorData), signature: b64u(signature), userHandle: c.userHandle },
        clientExtensionResults: { prf: { results: { first: b64u(prfOutput) } } },
      },
    }
  }
}
