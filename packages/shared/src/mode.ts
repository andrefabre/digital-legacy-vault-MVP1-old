/**
 * Mode configuration (Invariant 1: one codebase, mode-gated features).
 * The server resolves a tenant's mode from the Host header; the client receives
 * it from GET /api/config. Both sides gate behaviour through featuresFor().
 */
export const MODES = ['PERSONAL_ONLY', 'LAW_FIRM_WHITE_LABEL'] as const
export type Mode = (typeof MODES)[number]

export function isMode(value: unknown): value is Mode {
  return typeof value === 'string' && (MODES as readonly string[]).includes(value)
}

export interface Features {
  /** 2-of-3 Shamir split, estate packet (Share A/B/C). */
  thresholdRelease: boolean
  /** Law firm staff portal (clients, invites, release cases). */
  firmPortal: boolean
  /** Executor /recover workflow. */
  executorRecovery: boolean
  /** Hash-chained audit log for probate chain-of-custody. */
  auditLog: boolean
  /** Per-tenant branding + custom domain. */
  whiteLabelBranding: boolean
  /** Anyone can self-register (personal) vs invite-only (firm clients and staff). */
  openRegistration: boolean
  /** Offline recovery key — always on. */
  offlineRecoveryKey: boolean
  /** Device session listing/revocation — always on. */
  deviceSessions: boolean
}

export function featuresFor(mode: Mode): Features {
  const firm = mode === 'LAW_FIRM_WHITE_LABEL'
  return {
    thresholdRelease: firm,
    firmPortal: firm,
    executorRecovery: firm,
    auditLog: firm,
    whiteLabelBranding: firm,
    openRegistration: !firm,
    offlineRecoveryKey: true,
    deviceSessions: true,
  }
}

/** How often an owner can choose to be reminded to review their vault. */
export const REVIEW_INTERVALS = [3, 6, 12] as const
export type ReviewInterval = (typeof REVIEW_INTERVALS)[number]
export const DEFAULT_REVIEW_INTERVAL: ReviewInterval = 6

export function addMonths(d: Date, months: number): Date {
  const x = new Date(d)
  x.setUTCMonth(x.getUTCMonth() + months)
  return x
}

/** Share C failover cooling-off period (spec §2.2). */
export const COOLING_OFF_DAYS = 14

/**
 * Session lifetimes. Idle: time since the session was last used. Absolute: time since sign-in.
 * Firm users get short sessions because their sessions can release shares; owners get long ones
 * because their vault still needs the password (or a passkey) on every reload.
 */
export const SESSION_POLICY: Record<'owner' | 'firm_admin' | 'firm_staff', { idleMinutes: number; absoluteHours: number }> = {
  owner: { idleMinutes: 7 * 24 * 60, absoluteHours: 30 * 24 },
  firm_admin: { idleMinutes: 120, absoluteHours: 12 },
  firm_staff: { idleMinutes: 120, absoluteHours: 12 },
}

export type Role = 'owner' | 'firm_admin' | 'firm_staff'

export interface TenantTheme {
  primary: string
  accent: string
  logoText: string
  tagline?: string
}

export interface PublicTenantConfig {
  tenantId: string
  slug: string
  name: string
  mode: Mode
  features: Features
  theme: TenantTheme
  firmKeysConfigured: boolean
  firmPublicKey: string | null
  platformEscrowPublicKey: string
  devTools: boolean
}
