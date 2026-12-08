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

LAW_FIRM_WHITE_LABEL only:
VEK ──Shamir 2-of-3 GF(2^8)──▶ Share A  → printed packet (never uploaded)
                             ├─ Share B  → sealed to firm X25519 pk         (server)
                             └─ Share C  → sealed to platform escrow pk     (server)
firm SK ──wrapped under Argon2id(custody passphrase)──▶ (server, tenants row)
```

- **Authentication is separate from encryption.** OPAQUE proves the password
  to the server without revealing it. Argon2id with a per-vault salt derives
  the MK that unwraps the VEK. Reloading the page keeps the device session
  but locks the vault: the VEK is held only in React state.
- **AAD binding.** Every envelope's AAD names the vault id and its purpose
  (`blob`, `vek-mk`, `vek-rk`, `firm-sk`), so ciphertext can't be swapped
  between vaults or slots.
- **Shares** are encoded as `DLV1-<label>-<base32>` with a share-set id and a
  checksum, so typos and mismatched packets are detected before combining.
  Reissuing a packet creates a new share set, which retires the old Share A.

## 4. Data model (spec Phase 1)

| Table | Holds | RLS |
| --- | --- | --- |
| `tenants` | domain, mode, theme, firm public key, *wrapped* firm private key | No (looked up by Host; read-only to `app_user`) |
| `users` | email, display name, role, OPAQUE record | ✓ |
| `sessions` | SHA-256(token), device label, revoked_at | ✓ |
| `invites` | SHA-256(code), role | ✓ |
| `vault_metadata` | vault id, owner, mode, share set id, packet issued at | ✓ |
| `vault_keys` | salt, KDF params, `Enc_MK(VEK)`, `Enc_RK(VEK)`, recovery verifier | ✓ |
| `vault_blobs` | `Enc_VEK(payload)`, version (optimistic concurrency) | ✓ |
| `vault_shares` | sealed Share B, sealed Share C, superseded_at | ✓ |
| `release_cases` | SHA-256(case code), executor pk, verification refs, timestamps, resealed shares | ✓ |
| `audit_log` | hash-chained entries (no UPDATE grant) | ✓ |
| `outbox` | dev "emails" | ✓ |

Every tenant table has `ENABLE` and `FORCE ROW LEVEL SECURITY` with
`tenant_id = current_setting('app.tenant_id')`. Request handlers only touch
data through `db.withTenant()`. The superuser handle is used for migrations,
Host → tenant lookup, firm-key setup on the `tenants` row, and listing
tenants for the cooling-off sweeper.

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
  F->>F: unwrap firm SK with custody passphrase; open B; reseal B → executor pk
  F->>S: release-share-b {B sealed to executor}
  E->>E: open B, combine with typed Share A → VEK → decrypt blob → schedule (CSV/PDF)
  Note over F,S: Lost packet: request Share C → 14-day cooling-off, owner emailed and can cancel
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
- **OIDC/SAML for firm staff** (staff use OPAQUE today). Per-staff wrapping of
  the firm key instead of a shared custody passphrase.
- **Hosted deployment** (managed Postgres with the same SQL, KMS/HSM for the
  escrow key, real email, CSP headers on static hosting).
- **Merkle tree** over the audit chain with external anchoring. Today it's a
  linear hash chain, which is tamper-evident but not anchored outside the
  database.
- **Service worker / offline mode** for the PWA (it has a manifest only).
- A chat-style add-asset UX on top of the structured schema.
