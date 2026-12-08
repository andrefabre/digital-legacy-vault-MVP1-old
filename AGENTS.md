# AGENTS.md

Instructions for any AI agent (Claude Code, Copilot CLI or otherwise) working
in this repository. The workflow tooling comes from
[andrefabre/agentic-workflow](https://github.com/andrefabre/agentic-workflow):
personas in `.claude/agents/`, skills in `.claude/skills/`, the `.squad/`
coordination layer, and git guardrail hooks in `.githooks/`.

## Before you change anything

1. Read `README.md`, `docs/architecture.md` and `.squad/DECISIONS.md`.
2. Install the hooks once per clone: `bash scripts/install-aliases.sh` (or
   `git config core.hooksPath .githooks`).
3. Work on a branch. `main` is protected by the hooks, and the legacy
   prototype branches are history: don't rewrite them.

## Non-negotiable invariants (from the spec, §7)

1. **Mode-gated single codebase.** Gate features with `featuresFor(mode)`
   (`packages/shared/src/mode.ts`). Never fork logic per mode outside it.
2. **Zero-knowledge boundary.** All encryption and decryption happens in
   `@vault/client-core` / `@vault/crypto-sdk`. The server must never receive
   plaintext vault content, passwords, MK, VEK, the recovery key, or two
   shares of the same vault. Add a canary assertion when you add a new
   client → server call that touches vault data.
3. **Anti-custody guardrail.** No field may exist for passwords, PINs, seeds,
   private keys or 2FA codes. Run new text inputs through
   `detectCustodialSecrets`.
4. **Threshold release** stays 2-of-3, with reconstruction in the executor's
   browser.
5. **Tenant isolation.** Request-time DB access goes through
   `db.withTenant()`. Use `db.admin` only for migrations, tenant lookup by
   Host, and cross-tenant maintenance, and never with request-controlled
   input beyond a tenant id.

## Working rules

- **Test first** (see the `tdd` skill). `npm test` must stay green, and
  protocol changes need a case in `apps/server/src/app.test.ts` that goes
  through `@vault/client-core`. UI flows need a Playwright spec in `e2e/`.
- **Record lasting decisions** in `.squad/DECISIONS.md`, and challenge
  non-trivial ones first (`grill-me` skill).
- **Security-sensitive changes** (auth, crypto, release state machine, RLS)
  get a pass from the `security-auditor` persona. Track findings as GitHub
  issues labelled `security`.
- **Cross-session work** is tracked in GitHub issues (epic #9) and, for
  agent handoffs, `.squad/tasks` via `bin/squad`.
- Don't commit `.env*`, `apps/server/.data/` or anything containing keys.

## Commands

| | |
| --- | --- |
| `npm run setup` | reset the local DB, seed tenants and demo accounts |
| `npm run dev` | API :8787 + web :5173 |
| `npm test` / `npm run e2e` / `npm run typecheck` | verification |
| `npm run tenant:create -- --slug … --name … --admin-email …` | onboard a law firm tenant |
