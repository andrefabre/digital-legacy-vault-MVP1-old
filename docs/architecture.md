# v2 Architecture: Zero-Knowledge Digital Asset & Estate Discovery Registry

Source spec: *Product Architecture & Commercial Specification* (redesign doc).
Decision log: [`.squad/DECISIONS.md`](../.squad/DECISIONS.md). Threat model:
[`threat-model.md`](threat-model.md).

## 1. Shape of the system

```
┌──────────────────────── browser (PWA) ────────────────────────┐
│ apps/web (React)                                               │
│   └── @vault/client-core   ← every protocol's client side      │
│         ├── @vault/crypto-sdk  (libsodium WASM, Shamir)        │
│         └── @serenity-kit/opaque (WASM)                        │
│ Keys (MK, VEK, firm SK, executor SK) exist only here.          │
└───────────────┬────────────────────────────────────────────────┘
                │ ciphertext, sealed shares, OPAQUE messages,
                │ verifiers, operational metadata
┌───────────────▼──────────── apps/server (Hono) ────────────────┐
│ Host → tenant → mode → featuresFor(mode) route gates           │
│ withTenant(): SET LOCAL ROLE app_user + app.tenant_id (RLS)    │
│ PGlite (Postgres in WASM, in-process, $0)                      │
└────────────────────────────────────────────────────────────────┘
```

| Package | Role |
| --- | --- |
| `packages/crypto-sdk` (`@vault/crypto-sdk`) | Spec §2.4 / Phase 2. Argon2id, XChaCha20-Poly1305 envelopes, recovery key, X25519 sealing, 2-of-3 Shamir (mode-gated), share text encoding |
| `packages/shared` (`@vault/shared`) | Modes and feature flags, discovery schemas, anti-custody guardrail, probate schedule and CSV, API types |
| `packages/client-core` (`@vault/client-core`) | Register/login (OPAQUE), unlock, save, recovery, firm keys, packet issue, Share B release, executor reconstruct. Used by the web app **and** the server integration tests |
| `apps/server` (`@vault/server`) | API, RLS database, release state machine, audit chain, dev tools, seed/onboarding scripts |
| `apps/web` (`@vault/web`) | Tenant-branded PWA for owners, firm staff and executors |

## 2. Modes (Invariant 1)

One codebase, and mode is a **tenant property**:

| | `PERSONAL_ONLY` | `LAW_FIRM_WHITE_LABEL` |
| --- | --- | --- |
| Local domain | `localhost` | `<slug>.localhost` (prod: `vault.<firm>.com.au`) |
| Registration | Open | Invite-only (firm issues invites) |
| Recovery | Offline recovery key | Offline recovery key **+** 2-of-3 threshold release |
| Firm portal, `/recover`, packets, audit log | 404 on server, absent in client | ✓ |

`featuresFor(mode)` (`packages/shared/src/mode.ts`) is the single switch. The
server gates routes with `requireFeature()`, which returns 404, not 403, so
personal deployments don't even advertise release endpoints. The client
gates routes with `<Feature>`. `createCryptoSdk(mode)` throws
`ModeNotPermittedError` for split/reconstruct/seal-share in personal mode.
`ALLOWED_MODES` can pin a deployment to a single mode.

## 3. Key hierarchy (spec §2.2)

```
password ──Argon2id(salt, ops=3, mem=64MiB)──▶ MK ──wraps──▶ Enc_MK(VEK)  (server)
                                                          VEK (random 256-bit)
offline RK (32B + checksum, base32) ─KDF─▶ RK_wrap ──wraps──▶ Enc_RK(VEK)  (server)
                                    └─KDF─▶ RK_auth ──SHA-256──▶ verifier   (server)
VEK ──XChaCha20-Poly1305(AAD = vault id + purpose)──▶ vault blob  (server)
passkey PRF(salt = SHA-256(tenant id)) ─KDF─▶ passkey wrap key ──wraps──▶ Enc_PRF(VEK)  (server, per passkey)

LAW_FIRM_WHITE_LABEL only:
VEK ──Shamir 2-of-3 GF(2^8)──▶ Share A  → printed packet (never uploaded)
                             ├─ Share B  → sealed to firm X25519 pk         (server)
                             └─ Share C  → sealed to platform escrow pk     (server)
staff password ──Argon2id──▶ staff KEK ──wraps──▶ staff SK          (server, users row)
firm SK ──sealed to each authorised staff pk──▶ firm_key_grants     (server)
```

- **Authentication is separate from encryption.** OPAQUE proves the password
  to the server without revealing it. Argon2id with a per-vault salt derives
  the MK that unwraps the VEK. Reloading the page keeps the device session
  but locks the vault: the VEK is held only in React state.
- **Passkeys (owners).** Sign-in uses a discoverable WebAuthn credential
  with user verification required, checked by the server
  (`@simplewebauthn/server`; RP ID = the tenant's domain, so a passkey can't
  be used on another firm's site). Unlocking stays local: the authenticator's
  PRF extension output derives a key that unwraps that passkey's copy of the
  VEK (AAD = vault id + credential id). The PRF output is stripped from every
  WebAuthn response before it is sent, and the server rejects a response that
  still carries it. Authenticators without PRF get a sign-in-only passkey;
  the password still unlocks.
- **Offline (opt-in per device).** A service worker caches the app shell;
  the last-synced `GET /api/vault` response (ciphertext and wrapped keys) is
  kept in localStorage for that user. With no network, unlock falls back to
  it and the vault opens read-only. Sign-out clears it.
- **AAD binding.** Every envelope's AAD names the vault id and its purpose
  (`blob`, `vek-mk`, `vek-rk`) or the firm user (`staff-sk`), so ciphertext
  can't be swapped between vaults, users or slots.
- **Firm users hold the firm key individually.** Each firm user's browser
  makes a personal X25519 key pair at registration, wrapped under
  Argon2id(their password). The firm private key is sealed to each authorised
  user's public key ("grants"). Signing in unlocks it in memory; a reload asks
  for the password again. Admins grant access per person, deactivation deletes
  the grant, and **rotation** (admin's browser) reseals every current Share B
  to a new firm key and re-grants only active users. Printed packets keep
  working, because Share A never changes.
- **Firm-key pinning (TOFU).** The owner's encrypted payload stores the firm
  key fingerprint they accepted. If the server serves a different key, the
  client warns and won't seal a new Share B to it without explicit consent.
- **Shares** are encoded as `DLV1-<label>-<base32>` with a share-set id and a
  checksum, so typos and mismatched packets are detected before combining.
  Reissuing a packet creates a new share set, which retires the old Share A.

## 4. Data model (spec Phase 1)

| Table | Holds | RLS |
| --- | --- | --- |
| `tenants` | domain, mode, theme, current firm public key | No (looked up by Host; read-only to `app_user`) |
| `users` | email, display name, role, OPAQUE record; firm users: public key, *wrapped* private key, deactivated_at | ✓ |
| `firm_keys` | firm public key history (created, retired) | ✓ |
| `firm_key_grants` | firm private key *sealed* to one firm user's public key | ✓ |
| `sessions` | SHA-256(token), device label, created/last seen, revoked_at | ✓ |
| `invites` | SHA-256(code), role | ✓ |
| `vault_metadata` | vault id, owner, mode, share set id, packet issued at | ✓ |
| `vault_keys` | salt, KDF params, `Enc_MK(VEK)`, `Enc_RK(VEK)`, recovery verifier | ✓ |
| `vault_blobs` | `Enc_VEK(payload)`, version (optimistic concurrency) | ✓ |
| `vault_shares` | sealed Share B, sealed Share C, which firm key B is sealed to, superseded_at | ✓ |
| `release_cases` | SHA-256(case code), executor pk, verification refs, Share C requester/approver, pause, timestamps, resealed shares | ✓ |
| `audit_log` | hash-chained entries (no UPDATE grant) | ✓ |
| `outbox` | dev "emails" | ✓ |

Every tenant table has `ENABLE` and `FORCE ROW LEVEL SECURITY` with
`tenant_id = current_setting('app.tenant_id')`. Request handlers only touch
data through `db.withTenant()`. The superuser handle is used for migrations,
Host → tenant lookup, and listing tenants for the cooling-off sweeper. Firm
key setup and rotation update the caller's own `tenants` row inside the same
`withTenant()` transaction (`db.updateOwnTenant`), so the key, its grants and
the resealed shares commit together.

**Sessions** expire after an idle and an absolute limit (`SESSION_POLICY`:
firm users 2 h idle / 12 h absolute, owners 7 days / 30 days). They use a
separate clock from the dev "+14 days" button, so time-travelling the
cooling-off doesn't sign everyone out. The local DB carries a schema version;
after a schema change the server refuses to start until `npm run setup`.

## 5. Flows

### PERSONAL_ONLY (spec §3.1)

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as Server
  B->>B: salt, MK=Argon2id(pw), VEK, RK; wrap VEK under MK & RK; encrypt empty vault
  B->>S: OPAQUE registration + {Enc_MK(VEK), Enc_RK(VEK), verifier, blob}
  S-->>B: session token (per device)
  B->>S: PUT /vault/blob {expectedVersion, envelope}  (409 if another device saved first)
  Note over B,S: Other device: OPAQUE login → GET /vault → derive MK → unwrap VEK → decrypt
  Note over B,S: Lost device: DELETE /sessions/:id from any other device
  Note over B,S: Forgot password: RK → RK_auth proves possession, RK_wrap unwraps VEK, new OPAQUE record + Enc_MK(VEK), all sessions revoked
```

### LAW_FIRM_WHITE_LABEL (spec §3.2)

```mermaid
sequenceDiagram
  participant O as Owner browser
  participant F as Firm staff browser
  participant S as Server
  participant E as Executor browser
  O->>O: split VEK → A,B,C; seal B→firm pk, C→escrow pk
  O->>S: POST /vault/packet {sealedB, sealedC}  (A printed, never sent)
  F->>S: open release case → one-time case code emailed to executor, owner alerted
  E->>E: generate ephemeral X25519 key (localStorage)
  E->>S: POST /recover/claim {code, pk}  (first device wins)
  F->>S: verify Death Certificate + Will (attestations, refs) → audit
  F->>F: password → staff SK → open firm-key grant; GET share-b (audited); open B; reseal B → executor pk
  F->>S: release-share-b {B sealed to executor}
  E->>E: open B, combine with typed Share A → VEK → decrypt blob → schedule (CSV/PDF)
  Note over F,S: Lost packet: admin requests Share C, a second firm user approves → 14-day cooling-off, owner emailed
  Note over O,S: Owner signs in during cooling-off → release on hold until the owner cancels or lets it continue
  S->>S: after expiry: open C with escrow SK, reseal → executor pk
  E->>E: combine B + C → VEK → decrypt
```

The case status is **derived from timestamps** (`release.ts:deriveStatus`),
so the A+B and B+C paths can run concurrently without contradicting each
other. Cancelling a case also withdraws the ciphertext, so the server stops
serving the blob to the executor.

## 6. Spec traceability (§7 checklist)

| Invariant | Implementation | Verified by |
| --- | --- | --- |
| 1. Mode-gated single codebase | `featuresFor`, `requireFeature`, `<Feature>`, `createCryptoSdk(mode)` | `app.test.ts` "hides every law-firm route", `crypto-sdk.test.ts` "mode gating", `personal.spec.ts` |
| 2. Zero-knowledge boundary | client-core does all crypto; server stores envelopes only | `app.test.ts` egress + at-rest canary scan; `personal.spec.ts` / `lawfirm.spec.ts` network-level canary checks |
| 3. Anti-custody guardrail | `guardrails.ts`, `AssetForm` blocks before encrypting | `guardrails.test.ts`, `personal.spec.ts` guardrail test |
| 4. Threshold release | crypto-sdk Shamir, `release.ts`, firm and recover routes, `/recover` UI | `app.test.ts` A+B, B+C, cancellation, stale packet; `lawfirm.spec.ts` |
| 5. Strict tenant isolation | FORCE RLS + `withTenant`, Host-scoped sessions | `app.test.ts` "tenant isolation" (raw SQL cross-tenant read and write blocked) |

## 7. Not yet built (deliberate, documented)

- **WebAuthn passkey PRF** as an alternative MK source, and TOTP as a second
  factor.
- **OIDC/SAML for firm staff** (staff use OPAQUE today).
- **Signed firm keys** (Ed25519 endorsement of each rotation by the previous
  key) or a key transparency log (#13). Today clients pin on first use.
- **Hosted deployment** (managed Postgres with the same SQL, KMS/HSM for the
  escrow key, real email, CSP headers on static hosting).
- **Merkle tree** over the audit chain with external anchoring. Today it's a
  linear hash chain, which is tamper-evident but not anchored outside the
  database.
- **Service worker / offline mode** for the PWA (it has a manifest only).
- A chat-style add-asset UX on top of the structured schema.
