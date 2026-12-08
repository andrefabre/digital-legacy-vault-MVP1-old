/**
 * API contract shared by client and server. Every field named `enc*`,
 * `sealed*` or `envelope` is ciphertext produced client-side; the server
 * stores it opaquely and never has the key to read it.
 */
import type { Mode, Role } from './mode.ts'

export interface EnvelopeDTO {
  v: 1
  alg: 'xchacha20poly1305-ietf'
  nonce: string
  ct: string
}

export interface KdfParamsDTO {
  alg: 'argon2id13'
  opsLimit: number
  memLimit: number
}

export interface NewVaultDTO {
  vaultId: string
  kdfSalt: string
  kdfParams: KdfParamsDTO
  /** VEK wrapped under the password-derived master key. */
  encMkVek: EnvelopeDTO
  /** VEK wrapped under the offline recovery key. */
  encRkVek: EnvelopeDTO
  /** base64url(SHA-256(recovery auth key)). The server compares, never learns the key. */
  recoveryVerifier: string
  blob: EnvelopeDTO
}

export interface SessionUser {
  id: string
  email: string
  role: Role
  displayName: string
  tenantId: string
  vaultId: string | null
}

export interface AuthResult {
  token: string
  sessionId: string
  user: SessionUser
}

export interface RegisterStartReq {
  email: string
  registrationRequest: string
  inviteCode?: string
}
export interface RegisterFinishReq {
  email: string
  displayName: string
  registrationRecord: string
  deviceLabel: string
  inviteCode?: string
  /** Required for vault owners; omitted for firm staff. */
  vault?: NewVaultDTO
}

export interface LoginStartReq {
  email: string
  startLoginRequest: string
}
export interface LoginStartRes {
  loginId: string
  loginResponse: string
}
export interface LoginFinishReq {
  loginId: string
  finishLoginRequest: string
  deviceLabel: string
}

export interface RecoverStartReq {
  email: string
  recoveryAuthKey: string
  registrationRequest: string
}
export interface RecoverStartRes {
  ticket: string
  registrationResponse: string
  vaultId: string
  encRkVek: EnvelopeDTO
}
export interface RecoverFinishReq {
  ticket: string
  registrationRecord: string
  kdfSalt: string
  kdfParams: KdfParamsDTO
  encMkVek: EnvelopeDTO
  deviceLabel: string
}

export type VaultStatus = 'active' | 'packet_issued' | 'release_in_progress' | 'released'

export interface VaultDTO {
  vaultId: string
  mode: Mode
  status: VaultStatus
  keys: { kdfSalt: string; kdfParams: KdfParamsDTO; encMkVek: EnvelopeDTO }
  blob: { version: number; envelope: EnvelopeDTO; updatedAt: string }
  packet: { shareSetId: string; issuedAt: string } | null
}

export interface PutBlobReq {
  expectedVersion: number
  envelope: EnvelopeDTO
}

export interface DeviceSessionDTO {
  id: string
  deviceLabel: string
  createdAt: string
  lastSeenAt: string
  current: boolean
}

export interface IssuePacketReq {
  shareSetId: string
  /** Share B sealed to the firm's X25519 public key. */
  sealedShareB: string
  /** Share C sealed to the platform escrow X25519 public key. */
  sealedShareC: string
}

export type ReleaseCaseStatus =
  | 'awaiting_executor'
  | 'awaiting_verification'
  | 'verified'
  | 'share_b_released'
  | 'cooling_off'
  | 'share_c_released'
  | 'cancelled'
  | 'completed'

export interface ReleaseCaseDTO {
  id: string
  vaultId: string
  ownerName: string
  ownerEmail: string
  executorName: string
  executorEmail: string
  status: ReleaseCaseStatus
  executorKeyBound: boolean
  /** Fingerprint of the executor's device key, confirmed in person before verification. */
  executorKeyFingerprint: string | null
  deathCertificateRef: string | null
  willRef: string | null
  verifiedBy: string | null
  verifiedAt: string | null
  shareBReleasedAt: string | null
  shareCRequestedAt: string | null
  coolingOffEndsAt: string | null
  shareCReleasedAt: string | null
  cancelledAt: string | null
  cancelReason: string | null
  completedAt: string | null
  createdAt: string
}

export interface ExecutorCaseView {
  caseId: string
  firmName: string
  ownerName: string
  executorName: string
  status: ReleaseCaseStatus
  executorKeyBound: boolean
  executorKeyFingerprint: string | null
  coolingOffEndsAt: string | null
  /** Share B resealed to the executor's ephemeral public key (once released). */
  shareBForExecutor: string | null
  /** Share C resealed to the executor's ephemeral public key (after cooling-off). */
  shareCForExecutor: string | null
  /** The encrypted vault blob. Only served once a share has been released. */
  vault: { vaultId: string; envelope: EnvelopeDTO } | null
}

export interface FirmClientDTO {
  userId: string
  email: string
  displayName: string
  vaultId: string | null
  vaultStatus: VaultStatus | null
  packetIssuedAt: string | null
  lastSeenAt: string | null
  createdAt: string
}

export interface InviteDTO {
  id: string
  email: string
  displayName: string
  role: Role
  createdAt: string
  acceptedAt: string | null
}

export interface AuditEntryDTO {
  seq: number
  at: string
  actor: string
  action: string
  vaultId: string | null
  details: Record<string, unknown>
  prevHash: string
  hash: string
}

export interface AuditVerifyDTO {
  ok: boolean
  entries: number
  brokenAtSeq: number | null
  headHash: string | null
}

export interface DevMail {
  id: string
  tenantSlug: string
  to: string
  subject: string
  body: string
  createdAt: string
}

export interface ApiError {
  error: string
  code?: string
}
