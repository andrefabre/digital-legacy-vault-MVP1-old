import crypto from 'crypto'

/**
 * Minimal RFC 6238 TOTP implementation (30s step, 6 digits, SHA-1) —
 * compatible with Google Authenticator / Authy / Microsoft Authenticator.
 */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export function generateSecret(byteLength = 20): string {
  return base32Encode(crypto.randomBytes(byteLength))
}

export function buildOtpAuthUrl(secret: string, email: string, issuer = 'MyDigitalLegacy Vault'): string {
  const label = encodeURIComponent(`${issuer}:${email}`)
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: '6',
    period: '30',
  })
  return `otpauth://totp/${label}?${params.toString()}`
}

export function verifyToken(secret: string, token: string, window = 1): boolean {
  const cleaned = token.replace(/\D/g, '')
  if (cleaned.length !== 6) return false

  const counter = Math.floor(Date.now() / 1000 / 30)
  for (let errorWindow = -window; errorWindow <= window; errorWindow++) {
    if (generateTotp(secret, counter + errorWindow) === cleaned) {
      return true
    }
  }
  return false
}

function generateTotp(secret: string, counter: number): string {
  const key = base32Decode(secret)
  const counterBuffer = Buffer.alloc(8)
  counterBuffer.writeBigUInt64BE(BigInt(counter))

  const hmac = crypto.createHmac('sha1', key).update(counterBuffer).digest()
  const offset = hmac[hmac.length - 1] & 0x0f
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff)

  return (binary % 1_000_000).toString().padStart(6, '0')
}

function base32Encode(buffer: Buffer): string {
  let bits = 0
  let value = 0
  let output = ''

  for (let i = 0; i < buffer.length; i++) {
    value = (value << 8) | buffer[i]
    bits += 8
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31]
  }
  return output
}

function base32Decode(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/[^A-Z2-7]/g, '')
  let bits = 0
  let value = 0
  const bytes: number[] = []

  for (const char of cleaned) {
    value = (value << 5) | BASE32_ALPHABET.indexOf(char)
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Buffer.from(bytes)
}
