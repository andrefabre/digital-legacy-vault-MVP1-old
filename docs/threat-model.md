# Threat model and security review

Scope: the v2 prototype on `v2-zk-registry`. The review was run on 2026-12-08
with the agentic-workflow `security-auditor` persona; findings and their
status are below.

## Assets and who must never see them

| Asset | Platform (server/DB) | Firm staff | Executor (before release) |
| --- | --- | --- | --- |
| Vault plaintext (asset map) | ✗ never | ✗ never | ✗ |
| Password / MK | ✗ (OPAQUE + client-side Argon2id) | ✗ | ✗ |
| VEK | ✗ (only wrapped forms) | ✗ | ✗ |
| Offline recovery key | ✗ (only SHA-256 of a derived auth key) | ✗ | ✗ |
| Share A | ✗ (printed only) | ✗ | holds the paper packet |
| Share B | sealed only | firm users with a key grant can open it (each with their own password) | sealed to their device key after verification |
| Share C | can open with the escrow key | ✗ | sealed to their device key after cooling-off |

**Operational metadata that is visible on purpose:** account email and
display name, role, vault id and status, packet issue date, device labels,
release-case parties and timestamps, and audit entries. Firms need these to
run the practice, and the emails need them for alerts.

## Trust boundaries and residual risks

1. **Collusion of two share holders.**
   - The firm plus the platform (B+C) can reconstruct a VEK.
   - Mitigations: the 14-day cooling-off, owner alerts with a one-click
     cancel that also withdraws the ciphertext, separation of duties inside
     the firm, and the hash-chained audit log.
   - Residual risk: a platform operator who bypasses its own code could
     release C early. Production needs the escrow key in an HSM, with the
     release policy enforced there.
2. **Malicious or compromised server (key substitution).**
   - The client trusts the server-supplied firm public key, and staff trust
     the server-relayed executor key.
   - Mitigations shipped: the executor's device-key **fingerprint is
     confirmed in person** at verification (the server enforces it), and the
     **firm key fingerprint is printed on the estate packet** and shown in
     the firm portal for comparison.
   - Also shipped: the owner's client pins the firm key fingerprint inside the
     encrypted payload (trust on first use) and warns if it changes.
   - Still open: rotations endorsed by the previous key, or a transparency
     log (#13). A server that substitutes the key *before* first use is only
     caught by comparing the printed fingerprint with the firm.
3. **Executor device.** The ephemeral private key lives in `localStorage` on
   the executor's browser. XSS on the tenant origin would expose it. No XSS
   sinks were found (no `dangerouslySetInnerHTML`; links are scheme-checked).
4. **Owner device.** The session token is in `localStorage`. The VEK is in
   memory only and is re-derived from the password after a reload.
5. **Audit log.** It is tamper-evident against the application role (no
   UPDATE grant, chained hashes). It is *not* proof against a database
   superuser, who could rewrite the whole chain. External anchoring is
   tracked in #14.
6. **Guardrail.** Heuristics catch honest mistakes, not deliberate
   obfuscation (for example a seed phrase spelled with typos).

## Security review findings (2026-12-08)

| # | Finding | Severity | Status |
| --- | --- | --- | --- |
| 1 | Executor-reported "decrypted" event closed the case, which blocked the owner's cancel while the sweep still released Share C | High | **Fixed.** The event is informational and never closes a case with C cooling off; owners can cancel any uncancelled case; the sweep skips completed cases. Regression test added |
| 2 | One firm user could open, verify and release a case to themselves (and saw the case code) | High | **Fixed.** The opener can't verify; only an admin who didn't open the case can request Share C, and a different firm user must approve it (#10) before the cooling-off starts; an owner signing in puts the cooling-off on hold; the case code goes only to the executor's email |
| 3 | Dev tools on by default and reachable by CSRF / DNS rebinding (mailbox leaks invite and case codes; clock releases every Share C) | High | **Fixed.** Opt-in (`--dev-tools` / `DEV_TOOLS=1`); every request needs an `x-dev-tools: 1` header (forces a CORS preflight that is never granted) and a `*.localhost` Host. Test added |
| 4 | Rate limit keyed on client-controlled `X-Forwarded-For`; unbounded pending-state maps | Medium | **Fixed.** XFF is only trusted with `TRUST_PROXY=1`; per-account limits on login and recovery; maps are bounded |
| 5 | KDF params accepted down to 8 KiB/1 pass (weak wrapping of the shared firm key) or up to 1 GiB (unusable for other staff) | Medium | **Fixed.** Floor of 64 MiB and 2 passes, ceiling of 256 MiB (tests opt into weak params via `ALLOW_WEAK_KDF`). The shared custody passphrase is gone: the firm key is sealed to each firm user's own key, and admins can rotate it (#11) |
| 6 | Sessions never expire; staff can't be deactivated | Medium | **Fixed (#11).** Idle and absolute session limits per role; admins deactivate firm users (sessions revoked, key grant deleted) and rotate the firm key |
| 7 | Audit gaps (staff sign-in, wrapped-key and Share B fetches, claim conflicts, revocations, dev clock); no owner view of their own audit trail | Low–Med | **Fixed (#12).** All listed events are logged (failures in their own transaction so they survive the refusal); owners see their own trail on the Activity page |
| 8 | `register/start` revealed existing accounts before checking the invite | Low | **Fixed.** The invite is checked first on invite-only tenants |
| 9 | CSV formula guard missed leading whitespace, newlines, `%` and fullwidth forms | Low | **Fixed.** Values are NFKC-normalised and trimmed before the check. Test added |
| 10 | Server key substitution (firm key / executor key) | High (design) | **Mostly fixed:** executor fingerprint (enforced), firm fingerprint on the packet, and the owner's client pins the firm key inside the encrypted vault and refuses to seal to a changed key without consent (#13). Still open: signed rotations or a transparency log |
| 11 | Audit chain rewritable by a DB superuser | Design | Open: #14 |
| 12 | Escrow key on disk, tokens in localStorage, repeated case reopening | Accepted for the prototype | Documented in the architecture doc's "Not yet built" section |

## Security review, round 2 (2026-12-09)

A `security-auditor` pass over the per-user firm keys, four-eyes escrow,
session expiry and pinning changes (commit `f1581f0`).

| # | Finding | Severity | Status |
| --- | --- | --- | --- |
| R2-1 | A compromised server could hand an admin a substituted staff public key during a grant or rotation and receive the firm private key. With Share C it already holds, that opens every vault | High | **Fixed.** Grants need the colleague's key fingerprint, read from *their* screen and typed by the admin (checked in the admin's browser against the key being sealed to). Rotation grants the new key only to the rotating admin; colleagues are re-granted one by one the same way |
| R2-2 | One admin can create a second firm account and use it to satisfy the four-eyes rule | Medium-High | **Mitigated.** Every new firm account, deactivation and rotation is emailed to all active firm users and logged; the owner alert and cooling-off still apply. Admin-quorum for user management is tracked in #20 |
| R2-3 | Packet issue and grants checked the firm key outside the transaction (race with rotation) | Medium | **Fixed.** Both read the tenant row `FOR UPDATE` inside the transaction, as rotation does |
| R2-4 | A bad or malicious rotation request could overwrite every Share B with garbage | Medium | **Partly fixed.** The browser test-opens every reseal and its own grant before posting. Second-admin approval of rotation is tracked in #20 |
| R2-5 | Superuser helper used inside request transactions to update `tenants` | Low-Med | **Fixed.** Removed. `tenants` has RLS for `app_user` (own row only) and a column grant on `firm_public_key` only. Test added |
| R2-6 | Cooling-off only paused on a full sign-in, and only when the audit flag was on | Low | **Fixed.** Any authenticated owner request pauses it |
| R2-7 | A deactivated requester's Share C request could still be approved | Low | **Fixed.** Approval checks the requester is active. Test added |
| R2-8 | Firm users didn't check that the unlocked firm private key matches the public key | Low | **Fixed.** Fails closed on a mismatched personal key or grant |
| R2-9 | Superseded shares stayed sealed to a retired firm key | Info | **Fixed.** Superseded share ciphertext is wiped |

## Passkey review (2026-12-10, #15)

| # | Finding | Severity | Status |
| --- | --- | --- | --- |
| P-H1 | A stolen session token could register the attacker's own passkey: permanent sign-in that survived revocation and recovery, and sign-ins that kept pausing the estate release | High | **Fixed.** Adding a passkey needs a password (or recovery-key) sign-in from the last 10 minutes; passkey sessions can't add passkeys. The owner is emailed when one is added. A recovery-key reset deletes every passkey and says so in its email. Tests added |
| P-M1 | Flooding the public `/auth/passkey/options` endpoint could clear every pending challenge | Medium | **Fixed.** The store evicts the oldest entries, never all of them; separate rate-limit buckets for options and verify; with `TRUST_PROXY=1` the right-most `X-Forwarded-For` hop is used |
| P-M2 | Removing a passkey doesn't revoke its ability to decrypt a vault copy it already has, because the VEK never rotates | Medium | **Open: #21** (VEK rotation). The removal dialog tells the owner to treat a lost device as compromised |
| P-M3 | Duplicate credential ids caused a 500; library errors were echoed to the client | Low-Med | **Fixed.** 409 for duplicates, generic error text, detail logged on the server |
| P-L1..L8 | Distinguishable "not registered" error; user handle unchecked; client trusted the server's credential id; PRF buffers not zeroed; plain-http origin allowed in production; labels unchecked by the guardrail; challenges keyed per user; unconditional counter update | Low | **Fixed.** One generic sign-in error; user handle must match; client uses its own credential id; PRF output zeroed after use; server refuses a non-https `PUBLIC_ORIGIN` without dev tools; labels go through `detectCustodialSecrets`; challenges keyed per session; counter update is conditional |

Confirmed by the review: the PRF output, VEK and password never reach the server (the browser drops PRF results, client-core strips them again, and the server rejects any response that still has them); challenges are single-use, expire after 5 minutes and are tenant-bound; RP ID and origin come from configuration per tenant, not the Host header.

## Offline copy (2026-12-10, #19)

Opting a device into offline access stores, in that origin's localStorage,
the vault ciphertext, the password-wrapped VEK (`encMkVek` with its salt and
KDF parameters) and any passkey-wrapped copies (`encPrfVek`). The
recovery-key copy is not stored. The service worker caches only the app
shell, never API responses.

- **What a thief gets:** what a server breach gives: an unthrottled offline
  password oracle, where Argon2id (64 MiB, 3 passes) is the only control.
  Passkey copies need the authenticator too.
- **Clearing:** the copy is deleted on sign-out, when turned off, and on
  session revocation *once the device reconnects* (the next API call gets a
  401). A device kept offline keeps its copy, and a later password reset
  doesn't reach it: the old password still opens that snapshot. Treat a
  lost device that had offline access as holding your vault encrypted under
  your password at that time.
- **Signing out while offline** clears the device but can't reach the
  server; revoke the session from another device.
- **Stale code:** each build stamps the worker's cache name, so a deploy
  replaces the shell. An offline device keeps running the last shell it
  saw until it reconnects. Serve `sw.js` with `Cache-Control: no-cache`.

Hence: opt-in, warned against on shared computers. Owner-initiated VEK
rotation (#21) is the eventual remedy for a stolen device.

Before any real client data is entered, plan an independent penetration test
and cryptographic design review. The spec suggests funding this through the
WA Innovation Booster Grant.
