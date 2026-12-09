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
  /** Required for firm staff and admins: their personal key pair, private half wrapped under their password. */
  staffKey?: StaffKeyDTO
}

/** A firm user's personal X25519 key. The private half is wrapped client-side under Argon2id(password). */
export interface StaffKeyDTO {
  publicKey: string
  wrappedPrivateKey: EnvelopeDTO
  kdf: { salt: string; params: KdfParamsDTO }
}

/** GET /api/firm/me/key: the caller's own wrapped key, plus the firm private key sealed to it (if granted). */
export interface MyFirmKeyDTO extends StaffKeyDTO {
  grant: { firmPublicKey: string; sealedFirmPrivateKey: string } | null
}

export interface StaffDTO {
  userId: string
  email: string
  displayName: string
  role: Role
  /** The user's personal public key, which the firm key is sealed to. */
  publicKey: string | null
  publicKeyFingerprint: string | null
  /** True when this user holds a grant for the current firm key. */
  hasFirmKeyAccess: boolean
  deactivatedAt: string | null
  lastSeenAt: string | null
  createdAt: string
}

export interface FirmKeyHistoryDTO {
  fingerprint: string
  createdAt: string
  retiredAt: string | null
}

/** GET /api/firm/keys/rotation: everything an admin's browser needs to rotate the firm key. */
export interface RotationMaterialDTO {
  currentPublicKey: string
  shares: { id: string; sealedShareB: string }[]
  staff: { userId: string; publicKey: string }[]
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
  review: VaultReviewDTO
  /** Passkeys on this account that can unlock the vault locally (VEK wrapped under their PRF output). */
  passkeys: PasskeyUnlockDTO[]
}

export interface VaultReviewDTO {
  intervalMonths: number
  lastReviewedAt: string | null
  nextReviewAt: string | null
}

export interface PasskeyUnlockDTO {
  credentialId: string
  encPrfVek: EnvelopeDTO
}

export interface PasskeyDTO {
  id: string
  label: string
  canUnlockVault: boolean
  createdAt: string
  lastUsedAt: string | null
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
  | 'share_c_pending_approval'
  | 'cooling_off'
  | 'cooling_off_paused'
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
  shareCRequestedBy: string | null
  shareCReason: string | null
  /** Four-eyes: a second firm user must approve the escrow request before the cooling-off starts. */
  shareCApprovedAt: string | null
  shareCApprovedBy: string | null
  coolingOffEndsAt: string | null
  /** Set when the owner signed in during the cooling-off: the release is on hold until they decide. */
  coolingOffPausedAt: string | null
  shareCReleasedAt: string | null
  cancelledAt: string | null
  cancelReason: string | null
  completedAt: string | null
  createdAt: string
  createdBy: string | null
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
  lastReviewedAt: string | null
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
