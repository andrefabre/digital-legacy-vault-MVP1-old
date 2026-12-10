# Digital Legacy Vault v2: Zero-Knowledge Digital Asset & Estate Discovery Registry

An encrypted map of **what digital and financial assets exist, where they are,
and how an executor claims them through official channels**. It never stores
passwords, PINs, seed phrases, private keys or 2FA codes.

One shared cryptographic core runs in two modes:

- **`PERSONAL_ONLY`** is a single-user encrypted registry with multi-device
  sync, device revocation and an offline recovery key.
- **`LAW_FIRM_WHITE_LABEL`** is a per-firm branded portal (`<firm>.localhost`
  locally) for **pre-probate discovery**. The vault key is split 2-of-3:
  Share A goes in the client's printed packet, Share B to the firm, and
  Share C to platform escrow after a 14-day cooling-off. The executor
  reconstructs it in their browser and exports a Digital Asset Discovery
  Schedule.

> **Branch note:** this is the v2 rebuild (`v2-zk-registry`). The earlier
> Next.js prototypes are untouched on `main`, `owner-only-prototype` and
> `prototype-estate-planner-portal`. See [docs/legacy-review.md](docs/legacy-review.md).

## Quick start ($0, local)

Requires Node 20+ (tested on Node 24). No Docker or cloud accounts needed.

```bash
npm install
npm run setup     # local DB + tenants + demo accounts (prints credentials)
npm run dev       # http://localhost:5173 (personal) · http://harbour.localhost:5173 (law firm)
```

See **[docs/local-testing.md](docs/local-testing.md)** for step-by-step
walkthroughs of both modes, including the executor A+B and B+C recovery paths.

## Tests

```bash
npm test          # Vitest: crypto SDK, guardrails, server integration (real crypto, real RLS)
npm run e2e       # Playwright: both modes end to end in Chromium
npm run typecheck
```

## Repository layout

```
packages/crypto-sdk    @vault/crypto-sdk: Argon2id, XChaCha20-Poly1305, X25519, Shamir 2-of-3
packages/shared        @vault/shared: modes/features, asset schemas, anti-custody guardrail, API types
packages/client-core   @vault/client-core: client side of every protocol (web + tests)
apps/server            Hono API + PGlite (Postgres/WASM) with row-level security
apps/web               Vite + React PWA (owner, firm staff, executor)
e2e/                   Playwright specs
docs/                  architecture, threat model, local testing, legacy review
.squad/ .claude/       agentic-workflow framework (decisions, personas, skills)
```

## Docs

- [Architecture](docs/architecture.md): key hierarchy, data model, flows, spec traceability
- [Threat model](docs/threat-model.md): trust boundaries, residual risks, security review findings
- [Local testing guide](docs/local-testing.md)
- [Hosted demo (Render + Neon, private link)](docs/hosted-demo.md)
- [Legacy review](docs/legacy-review.md)
- [Decision log](.squad/DECISIONS.md)

## Status

A working prototype for local evaluation. It is **not production-ready**: the
escrow key is on disk, there's no real email, and nothing has been
pen-tested. See the "Not yet built" list in the architecture doc and the
open issues on GitHub.
