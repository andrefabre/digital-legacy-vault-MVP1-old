import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as opaque from '@serenity-kit/opaque'
import { ready as sodiumReady, generateKeyPair, toB64, fromB64, base32Encode, type KeyPair } from '@vault/crypto-sdk'
import { isMode, type Mode } from '@vault/shared'
import { openDb, type Db, type Q } from './db.ts'

// ---------------------------------------------------------------------------
// Clock with dev-only time travel (to exercise the 14-day cooling-off locally)
// ---------------------------------------------------------------------------

export interface Clock {
  now(): Date
  offsetMs: number
  advance(ms: number): void
  reset(): void
}

export function createClock(): Clock {
  return {
    offsetMs: 0,
    now() {
      return new Date(Date.now() + this.offsetMs)
    },
    advance(ms) {
      this.offsetMs += ms
    },
    reset() {
      this.offsetMs = 0
    },
  }
}

// ---------------------------------------------------------------------------
// Platform secrets: OPAQUE server setup + Share C escrow key pair
// ---------------------------------------------------------------------------

export interface PlatformSecrets {
  opaqueServerSetup: string
  escrow: KeyPair
}

function loadOrCreateSecrets(dataDir?: string): PlatformSecrets {
  const file = dataDir ? join(dataDir, 'platform-secrets.json') : null
  if (file && existsSync(file)) {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    return {
      opaqueServerSetup: raw.opaqueServerSetup,
      escrow: { publicKey: fromB64(raw.escrowPublicKey), privateKey: fromB64(raw.escrowPrivateKey) },
    }
  }
  const secrets: PlatformSecrets = { opaqueServerSetup: opaque.server.createSetup(), escrow: generateKeyPair() }
  if (file) {
    // Local prototype only. Production: KMS/HSM-held escrow key, never on disk.
    writeFileSync(
      file,
      JSON.stringify({
        opaqueServerSetup: secrets.opaqueServerSetup,
        escrowPublicKey: toB64(secrets.escrow.publicKey),
        escrowPrivateKey: toB64(secrets.escrow.privateKey),
      }),
      { mode: 0o600 },
    )
  }
  return secrets
}

// ---------------------------------------------------------------------------
// App context
// ---------------------------------------------------------------------------

export interface AppOptions {
  /** Persist data here; omit for an in-memory database (tests). */
  dataDir?: string
  devTools?: boolean
  allowedModes?: Mode[]
  /** Public origin template used in emailed links, e.g. http://{domain}:5173 */
  publicOrigin?: string
  rateLimit?: boolean
  /** Accept weak Argon2id params (tests/e2e only). */
  allowWeakKdf?: boolean
}

export interface AppContext {
  db: Db
  /** Estate time: cooling-off, case timestamps, audit. The dev clock moves this one. */
  clock: Clock
  /**
   * Session time: idle and absolute session expiry. Kept separate so the dev "+14 days" button
   * doesn't sign everyone out mid-demo. Tests advance it directly.
   */
  sessionClock: Clock
  secrets: PlatformSecrets
  devTools: boolean
  allowedModes: Mode[]
  publicOrigin: string
  rateLimit: boolean
  allowWeakKdf: boolean
}

export async function createContext(opts: AppOptions = {}): Promise<AppContext> {
  await Promise.all([opaque.ready, sodiumReady()])
  if (opts.dataDir) mkdirSync(opts.dataDir, { recursive: true })
  const db = await openDb(opts.dataDir ? join(opts.dataDir, 'pg') : undefined)
  return {
    db,
    clock: createClock(),
    sessionClock: createClock(),
    secrets: loadOrCreateSecrets(opts.dataDir),
    devTools: opts.devTools ?? false,
    allowedModes: opts.allowedModes ?? ['PERSONAL_ONLY', 'LAW_FIRM_WHITE_LABEL'],
    publicOrigin: opts.publicOrigin ?? 'http://{domain}:5173',
    rateLimit: opts.rateLimit ?? true,
    allowWeakKdf: opts.allowWeakKdf ?? false,
  }
}

export function parseAllowedModes(raw: string | undefined): Mode[] | undefined {
  if (!raw) return undefined
  const modes = raw.split(',').map((m) => m.trim()).filter(isMode)
  return modes.length ? modes : undefined
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

export const sha256b64 = (input: string | Uint8Array) => createHash('sha256').update(input).digest('base64url')
export const sha256hex = (input: string) => createHash('sha256').update(input).digest('hex')

export function newToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url')
}

/** Human-typeable one-time code (invites, release cases). 100 bits of entropy. */
export function newHumanCode(): string {
  return base32Encode(new Uint8Array(randomBytes(13))).slice(0, 20).match(/.{4}/g)!.join('-')
}

export function normaliseCode(code: string): string {
  return code.trim().toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

export function linkFor(ctx: AppContext, domain: string, path: string): string {
  return ctx.publicOrigin.replace('{domain}', domain) + path
}

export async function sendMail(q: Q, tenantId: string, to: string, subject: string, body: string) {
  await q.query('insert into outbox (tenant_id, to_email, subject, body) values ($1,$2,$3,$4)', [tenantId, to, subject, body])
}
