# Legacy prototype review (pre-v2)

Reviewed 2026-12-08, before the v2 redesign started. Every branch below still
exists on GitHub. v2 lives on `v2-zk-registry` and **does not delete or
rewrite any legacy branch**.

## Branch inventory

| Branch | What it is | State |
| --- | --- | --- |
| `main` | Next.js 14 + Prisma (SQLite) + NextAuth MVP. Owner / Executor / Admin roles, K1/K2 "two-key" CryptoJS encryption, executor portal, admin panel, MFA setup, onboarding modals, How It Works page. | Last commit Oct 2025 |
| `owner-only-prototype` | `main` cut down to a single-owner vault. Guided **chat-style "Add asset" flow**, TOTP MFA, a client-held single key (`VaultEncryption` + `KeyManager`), seed data. | 2 commits ahead of `main` |
| `prototype-estate-planner-portal` | Re-pitch of `main` for **estate-planning firms**: firm dashboard, client intake, executor flow, and a `PrototypeScenarioSelector` for demo narratives (baseline / intake in progress / release ready). | 1 commit ahead of `main` (Aug 2026) |
| `ICT171-MVP` | Static marketing/landing site (`public/index.html` + CSS/JS) for a university unit. | Diverged; no app code |
| `law-firm-prototype`, `code-review`, `refactor-onboarding-modal` | Identical to `main` (no extra commits). | Empty |

## Why v2 is a fresh codebase

The legacy crypto model can't be refactored into the redesign spec's
zero-knowledge model:

- **Server sees plaintext.** On `main`, encryption runs in API routes
  (`lib/encryption.ts`, CryptoJS AES) with a hard-coded `TEMP_K2_PLACEHOLDER`.
  "K2" is generated and stored by the admin, so the platform can decrypt
  everything. That breaks spec Invariant 2.
- **No threshold release.** K1+K2 hashed together is a 2-of-2 scheme that the
  server effectively holds. The spec needs 2-of-3 Shamir with an executor
  reconstructing in the browser.
- **No tenant isolation.** One SQLite schema, no `tenant_id`, no RLS
  (Invariant 5). SQLite can't do RLS at all.
- **Custodial fields.** "Access instructions" free text invited passwords.
  The owner-only branch only had a soft password regex (Invariant 3).
- **Roles fit the old model.** Executor accounts with KYC and paid flags,
  plus a global `release_key_K2_available` flag on the user.

## What carried forward (ideas, not code)

| Legacy idea | Where it lives in v2 |
| --- | --- |
| Estate-planning-firm positioning (`prototype-estate-planner-portal`) | `LAW_FIRM_WHITE_LABEL` mode: firm portal, client invites, release cases |
| Demo narrative switching (`PrototypeScenarioSelector`) | `npm run seed:demo` plus the dev bar (clock time-travel and mailbox) to walk through scenarios for real |
| Password-slip warning in chat add-asset (`owner-only-prototype`) | Became a hard client-side guardrail (`packages/shared/src/guardrails.ts`) that blocks seeds, keys, passwords, PINs and 2FA codes |
| Asset type list (crypto, email, cloud, financial, domain…) | Structured discovery schemas (`packages/shared/src/assets.ts`) in the spec's three categories, plus online accounts and physical locations |
| TOTP MFA (`owner-only-prototype`) | Replaced by OPAQUE password auth. Passkeys/TOTP are future work (see architecture doc) |
| Admin verifies death certificate | Firm staff verify the Certified Death Certificate and Will with explicit attestations, recorded in the hash-chained audit log |
| Executor portal | Executor `/recover` page with no account: a one-time case code and an ephemeral device key |

## Deliberately not carried forward

- Paid/KYC gating flags. Commercial and billing concerns are out of scope for
  the local prototype.
- File upload of death certificates to the server. v2 records document
  references and staff attestations instead of storing sensitive documents.
- The guided chat add-asset UI. v2 uses structured forms because the
  guardrail and schedule export need typed fields. A chat-style wrapper over
  the same schema would be a good UX follow-up.
