# Decision Log

Append-only. Newest entries at the bottom. One entry per decision that
has lasting consequences for the architecture, process, or guardrails —
not a log of every action taken.

Format:

```
## YYYY-MM-DD — <short title>
**Decided by:** <role/agent or human>
**Context:** why this came up
**Decision:** what was decided
**Alternatives considered:** what else was on the table and why it lost
```

---

## 2026-12-08 — Fresh v2 codebase on branch `v2-zk-registry`
**Decided by:** architect (Claude Code session, at the owner's request)
**Context:** Old branches (`main`, `owner-only-prototype`, `prototype-estate-planner-portal`, `ICT171-MVP`) are Next.js + Prisma + NextAuth prototypes built around server-side CryptoJS AES with a K1/K2 "two-key" scheme that isn't zero-knowledge (the server sees plaintext at write time and holds K2). The redesign spec needs client-side crypto, threshold release and tenant RLS, and none of that fits the old structure.
**Decision:** Start a new npm-workspaces monorepo in the same repository on a new branch. Legacy code stays intact on `main` and the other branches. See `docs/legacy-review.md` for what carries forward (UX ideas, not code).
**Alternatives considered:** Incrementally refactoring the Next.js app. Rejected: almost every layer (auth, crypto, schema, roles) changes, so it would be a rewrite done in a harder way.

## 2026-12-08 — $0 local stack: PGlite + Hono + Vite/React
**Decided by:** architect
**Context:** Both modes have to be testable locally at $0. Docker isn't installed on the dev machine. Invariant 5 requires PostgreSQL RLS.
**Decision:** Use PGlite (Postgres compiled to WASM, in-process) as the database. A spike confirmed it enforces `FORCE ROW LEVEL SECURITY` under `SET LOCAL ROLE app_user`. Use Hono on Node for the API and Vite + React + TypeScript for the PWA client. The SQL is plain Postgres, so moving to a hosted Postgres later is a driver swap.
**Alternatives considered:** SQLite (no RLS, which fails Invariant 5); Docker Postgres (not installed, adds setup friction); Next.js (its server-first mental model fights a zero-knowledge client).

## 2026-12-08 — Crypto primitives
**Decided by:** architect
**Context:** Spec §2.4.
**Decision:**
- `libsodium-wrappers-sumo` for Argon2id (`crypto_pwhash`), XChaCha20-Poly1305 (AEAD) and X25519 sealed boxes (`crypto_box_seal`).
- `shamir-secret-sharing` (Privy; audited by Cure53 and Zellic; GF(2^8)) for 2-of-3 splitting.
- `@serenity-kit/opaque` for OPAQUE password authentication, so the server never receives the password.
- `@scure/bip39` wordlist for seed-phrase detection.

The Master Key (MK) is derived with Argon2id from the password plus a per-vault salt, separately from OPAQUE. OPAQUE authenticates the session; MK unwraps the VEK.
**Alternatives considered:** Using the OPAQUE export key as MK (elegant, but it couples the key hierarchy to the auth library and diverges from the spec's Argon2id requirement); SRP-6a (weaker than OPAQUE, and no maintained WASM library). WebAuthn PRF is deferred and documented as future work.

## 2026-12-08 — Mode is resolved per tenant from the Host header
**Decided by:** architect
**Context:** Invariant 1 requires one codebase with clean mode gating. White-label tenants need custom domains.
**Decision:** The `tenants` table maps `domain → mode, branding`. `localhost` is the built-in PERSONAL_ONLY tenant. Law firms are `<slug>.localhost` locally (browsers resolve `*.localhost` to loopback at no cost) and `vault.<firm>.com.au` in production. A single `featuresFor(mode)` in `@vault/shared` drives both server route guards and client UI. An optional `ALLOWED_MODES` env var can pin a deployment to one mode.
**Alternatives considered:** A build-time `VITE_MODE` flag (needs two builds and can't host many firms from one deployment).

## 2026-12-08 — Release-share transport and trust boundaries
**Decided by:** architect
**Context:** Spec §3.2. Shares must never cross the server in plaintext on their way to the executor.
**Decision:**
- At release time the executor's browser generates an ephemeral X25519 key pair and registers the public key against a release case, identified by a one-time case code that the firm hands over.
- **Share B** is sealed to the firm's public key at packet time. Firm staff open it in their browser (firm private key, wrapped under a firm custody passphrase) and reseal it to the executor's key.
- **Share C** is sealed to the platform escrow public key. After the 14-day cooling-off, the server opens it and reseals it to the executor's key.
- Residual risk: the firm and the platform colluding (B+C) could reconstruct a VEK. Cooling-off, owner alerts and the hash-chained audit log are the mitigations; this is documented in `docs/threat-model.md`.
**Alternatives considered:** The firm handing Share B to the executor in person (no chain of custody); per-staff wrapping of the firm private key (better long term; the custody passphrase is a simpler first step).

## 2026-12-08 — Security review fixes: separation of duties and identity binding
**Decided by:** security-auditor review, accepted by architect
**Context:** The review found that one firm user could open, verify and release a case to themselves; that an executor "decrypted" event could block the owner's veto; that dev tools could be reached cross-site; and that a server could substitute keys (see docs/threat-model.md).
**Decision:**
- The case opener cannot verify, and only a firm admin other than the opener can request Share C.
- Case codes go only to the executor's email.
- Verification requires the executor's device-key fingerprint, read out in person.
- The estate packet prints the firm-key fingerprint.
- Owners can cancel any uncancelled case.
- Dev tools are opt-in and guarded by a header plus a local-host check.
- Argon2id params are bounded to 64–256 MiB with at least 2 passes.
**Alternatives considered:** a full two-approver workflow and signed firm keys. They are deferred to #10 and #13 because they need more UI and key-management work than this prototype round allows.

## 2026-12-09 — Firm key held per user, not behind a shared passphrase
**Decided by:** architect (owner asked for "credible" security first)
**Context:** #11. A shared custody passphrase can't be revoked from one person, and rotating it means telling everyone the new one.
**Decision:** Each firm user gets a personal X25519 key pair at registration, with the private half wrapped under Argon2id(their password), the same model as an owner's MK. The firm private key is sealed to each authorised user's public key (`firm_key_grants`). Admins grant per person; deactivation revokes sessions and deletes the grant; rotation happens in an admin's browser (reseal every current Share B, grant only active users). `register/start` now returns the invite's role so the browser knows whether to make a vault or a staff key.
**Alternatives considered:** Using the OPAQUE export key as the wrapping key (couples the key hierarchy to the auth library, same as the owner MK decision); keeping the custody passphrase alongside grants (two mechanisms to explain to firms, and the shared secret was the problem).

## 2026-12-09 — Four-eyes escrow release, and owner sign-in pauses it
**Decided by:** architect
**Context:** #10.
**Decision:** A firm admin who didn't open the case requests Share C; any *other* active firm user approves, which starts the 14-day cooling-off. The case opener may approve, so a two-person firm can still use the failover path. If the owner signs in during the cooling-off, the case is paused (the sweeper skips it); only the owner can resume, and the firm can cancel and reopen.
**Alternatives considered:** Approver must also differ from the opener (needs three people, too strict for small firms); auto-cancel on owner sign-in (a relative using the owner's password would kill a legitimate release with no way back).

## 2026-12-09 — Session expiry uses its own clock
**Decided by:** architect
**Context:** #11 adds idle and absolute session limits. The dev clock jumps 14 days to demo the cooling-off.
**Decision:** `ctx.sessionClock` drives session expiry and is separate from the estate `ctx.clock`. The dev "+14 days" button doesn't sign people out; tests advance the session clock directly.
**Alternatives considered:** One clock (demoing the failover path would sign out every window mid-demo).

## 2026-12-09 — Local DB schema version instead of migrations
**Decided by:** architect
**Context:** Prototype schema changes often, and the local DB is disposable demo data.
**Decision:** A `meta.schema_version` row. If it doesn't match, the server refuses to start and says to run `npm run setup`. Real migrations come with the hosted deployment.
**Alternatives considered:** A migration tool now (cost with no users to protect).

## 2026-12-09 — Staff keys are trusted only after an in-person fingerprint check
**Decided by:** security-auditor review (round 2), accepted by architect
**Context:** Sealing the firm key to a server-supplied staff public key lets a compromised server obtain it, and with Share C open every vault.
**Decision:** Granting firm-key access requires the admin to type the colleague's key fingerprint, which the colleague reads from their own screen (computed locally). Rotation grants the new key only to the rotating admin; everyone else is re-granted the same way. This mirrors the executor fingerprint check.
**Alternatives considered:** Admin-signed staff keys (better UX after the first check, but needs a signing-key hierarchy; revisit with #13); trusting server fingerprints (no protection at all).

## 2026-12-09 — Executor guidance is general information, generated client-side
**Decided by:** architect
**Context:** #16. Executors need practical next steps, but the platform must not give legal advice or learn what is in the vault.
**Decision:** Guidance rules live in `@vault/shared` and run in the executor's (or owner's) browser over the decrypted payload. Owner-written claim instructions come first; generic steps name the official channel instead of linking to URLs that go stale. Checklist ticks stay in the browser's localStorage.
**Alternatives considered:** Server-side guidance (would need plaintext); an LLM assistant (cost, and the payload must not leave the browser).

## 2026-12-09 — Passkeys sign in on the server and unlock in the browser (WebAuthn PRF)
**Decided by:** architect
**Context:** #15. Typing a long password on every device is the main friction for owners, but the server must never hold anything that opens the VEK.
**Decision:** Owners can register discoverable passkeys (user verification required, RP ID = tenant domain). The server verifies sign-in with `@simplewebauthn/server`. With the PRF extension, the browser derives a wrap key from the PRF output (salt bound to the tenant) and stores a per-passkey copy of the VEK, AAD-bound to vault and credential. The PRF output is stripped before anything is sent, and the server rejects responses that still contain it. Without PRF, a passkey is sign-in only. Passkeys are owner-only for now. Firm staff keep password unlock for the firm key, because a PRF-wrapped firm key would add another path to every vault.
**Alternatives considered:** Passkey as sign-in only (half the friction remains); storing a password-derived key in the browser (persists key material at rest); WebAuthn largeBlob (worse browser support than PRF).

## 2026-12-10 — Guided setup is a fixed interview, not a chatbot
**Decided by:** architect
**Context:** #18. New owners stall at an empty vault. The setup must cost $0, run offline, and never send answers anywhere in plaintext.
**Decision:** Five yes/no questions (one per category), quick picks, one follow-up per pick; comma-separated answers become one asset each. The interview definition and `draftsFromInterview` live in `@vault/shared` and every draft goes through `validateAsset` (the anti-custody guardrail). The review screen saves everything in a single encrypted write. Drafts carry only the basics; owners add claim instructions afterwards (vault health prompts for them).
**Alternatives considered:** An LLM assistant (cost, and answers would leave the browser); a long multi-page form (what the full asset form already is).

## 2026-12-10 — Offline access is opt-in per device and stores only what the server holds
**Decided by:** architect
**Context:** #19. Owners and executors may need the vault where there is no connection, but a device copy is new data at rest.
**Decision:** A hand-written service worker caches the app shell and never handles `/api/`. The vault copy is an explicit, opt-in per-device cache of the `GET /api/vault` response (ciphertext and wrapped keys only), tied to the user, refreshed on every fetch and save, and deleted on sign-out or a 401. Unlocking offline uses the password (Argon2id runs locally) or a passkey (PRF is local). A vault opened offline is read-only; client-core refuses to save it.
**Alternatives considered:** Always caching (a stolen laptop would then allow offline password guessing against the wrapped key even for owners who never wanted offline use); IndexedDB with Workbox (more moving parts for the same result); offline edits with later sync (conflict handling the prototype doesn't need).

## 2026-12-10 — Private hosted demo on Render + Neon behind an access link
**Decided by:** user (hosting, database, mailbox, audience), architect (design)
**Context:** Group 3. A shareable demo for the owner to tailor the UX and test with selected people, at about $0.
**Decision:** One free Render web service serves the API and the built PWA; Neon Postgres replaces PGlite when `DATABASE_URL` is set (same `Db` interface, RLS unchanged, plus an owner-only maintenance policy because Neon's owner isn't a superuser). Tenants live at `<slug>.<DEMO_BASE_DOMAIN>` under one wildcard custom domain. A shared access code (`DEMO_ACCESS_CODE`) gates every request via an HttpOnly cookie on the parent domain. The on-screen mailbox (scoped to the site) and estate clock stay on, allowed only behind the gate. Platform secrets come from `PLATFORM_SECRETS` because Render's disk is ephemeral. No automatic resets: the owner's test data persists until `npm run demo:reset`.
**Alternatives considered:** Render free Postgres (expires after 30 days); a real email service (unneeded for a link-only demo and an abuse risk); HTTP basic auth (prompts per subdomain); nightly resets (would wipe the owner's own testing).
