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

/** The PLATFORM_SECRETS value: base64url JSON of the OPAQUE server setup and escrow key pair. */
export function encodeSecrets(s: PlatformSecrets): string {
  const json = JSON.stringify({ opaqueServerSetup: s.opaqueServerSetup, escrowPublicKey: toB64(s.escrow.publicKey), escrowPrivateKey: toB64(s.escrow.privateKey) })
  return Buffer.from(json).toString('base64url')
}

export function generateSecrets(): PlatformSecrets {
  return { opaqueServerSetup: opaque.server.createSetup(), escrow: generateKeyPair() }
}

function loadOrCreateSecrets(dataDir?: string, hosted = false): PlatformSecrets {
  // Hosted: the disk is ephemeral, so the secrets must come from the environment. Losing them would
  // break every password login (OPAQUE) and make every Share C unopenable.
  // Only when hosted: a shell left over from seeding the demo must not seal local data to its escrow key.
  const env = hosted ? process.env.PLATFORM_SECRETS : undefined
  if (env) {
    const raw = JSON.parse(Buffer.from(env, 'base64url').toString('utf8'))
    return { opaqueServerSetup: raw.opaqueServerSetup, escrow: { publicKey: fromB64(raw.escrowPublicKey), privateKey: fromB64(raw.escrowPrivateKey) } }
  }
  if (hosted) throw new Error('PLATFORM_SECRETS must be set when DATABASE_URL is used. Generate it with `npm run demo:secrets` (see docs/hosted-demo.md).')
  const file = dataDir ? join(dataDir, 'platform-secrets.json') : null
  if (file && existsSync(file)) {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    return {
      opaqueServerSetup: raw.opaqueServerSetup,
      escrow: { publicKey: fromB64(raw.escrowPublicKey), privateKey: fromB64(raw.escrowPrivateKey) },
    }
  }
  const secrets = generateSecrets()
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
  /** Hosted Postgres (e.g. Neon). When set, dataDir is not used for the database. */
  databaseUrl?: string
  /** Persist data here; omit for an in-memory database (tests). */
  dataDir?: string
  devTools?: boolean
  allowedModes?: Mode[]
  /** Public origin template used in emailed links, e.g. http://{domain}:5173 */
  publicOrigin?: string
  rateLimit?: boolean
  /** Accept weak Argon2id params (tests/e2e only). */
  allowWeakKdf?: boolean
  /** Private hosted demo: a shared access code gates every request (see demo.ts). */
  demo?: DemoOptions
  /** Serve the built web app from this directory (hosted: one service for API and app). */
  webDist?: string
}

export interface DemoOptions {
  accessCode: string
  /** Parent domain for the access cookie, e.g. demo.example.com, so one link covers every tenant subdomain. */
  cookieDomain?: string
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
  demo: DemoOptions | null
  webDist: string | null
}

const CLOCK_KEY = 'clock_offset_ms'

/** The dev clock offset is stored so a restart (or a hosted service waking from sleep) keeps it. */
export async function saveClockOffset(ctx: AppContext) {
  await ctx.db.admin.query(`insert into meta (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value`, [CLOCK_KEY, String(ctx.clock.offsetMs)])
}

export async function createContext(opts: AppOptions = {}): Promise<AppContext> {
  await Promise.all([opaque.ready, sodiumReady()])
  if (opts.dataDir) mkdirSync(opts.dataDir, { recursive: true })
  const db = await openDb(opts.databaseUrl ? { url: opts.databaseUrl } : { dataDir: opts.dataDir ? join(opts.dataDir, 'pg') : undefined })
  const clock = createClock()
  const saved = await db.admin.query<{ value: string }>(`select value from meta where key = $1`, [CLOCK_KEY])
  if (opts.devTools && saved.rows[0]) clock.advance(Number(saved.rows[0].value) || 0)
  return {
    db,
    demo: opts.demo ?? null,
    webDist: opts.webDist ?? null,
    clock,
    sessionClock: createClock(),
    secrets: loadOrCreateSecrets(opts.dataDir, !!opts.databaseUrl),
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
