/**
 * Database layer: PGlite (real Postgres compiled to WASM, in-process, $0).
 *
 * Tenant isolation (Invariant 5): every tenant-scoped table has `tenant_id`
 * and a FORCE'd row-level-security policy. All request-time queries run inside
 * withTenant(), which switches to the non-superuser `app_user` role and sets
 * `app.tenant_id` for the transaction, so Postgres itself filters every read
 * and rejects every cross-tenant write, whatever the application code does.
 * The superuser connection is only used for migrations, tenant lookup by
 * domain, and the cooling-off sweeper's "which tenants have due cases" scan.
 */
import { PGlite, type Transaction } from '@electric-sql/pglite'

export type Q = Pick<Transaction, 'query' | 'exec'>

const TENANT_TABLES = [
  'users',
  'invites',
  'sessions',
  'vault_metadata',
  'vault_keys',
  'vault_blobs',
  'vault_shares',
  'release_cases',
  'audit_log',
  'outbox',
  'firm_keys',
  'firm_key_grants',
  'webauthn_credentials',
] as const

/** Bump when the schema changes. Prototype policy: no migrations, `npm run setup` rebuilds the local DB. */
export const SCHEMA_VERSION = 4

const SCHEMA = /* sql */ `
create table if not exists tenants (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  domain text unique not null,
  mode text not null check (mode in ('PERSONAL_ONLY','LAW_FIRM_WHITE_LABEL')),
  name text not null,
  theme jsonb not null default '{}'::jsonb,
  firm_public_key text,
  created_at timestamptz not null default now()
);

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  email text not null,
  display_name text not null,
  role text not null check (role in ('owner','firm_admin','firm_staff')),
  opaque_record text not null,
  -- Firm users only: personal X25519 key, private half wrapped client-side under Argon2id(password).
  key_public text,
  key_wrapped jsonb,
  key_kdf jsonb,
  deactivated_at timestamptz,
  created_at timestamptz not null default now(),
  unique (tenant_id, email)
);

-- History of the firm's public keys (rotation leaves a trail clients can check against).
create table if not exists firm_keys (
  tenant_id uuid not null references tenants(id),
  public_key text not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  retired_at timestamptz,
  primary key (tenant_id, public_key)
);

-- The firm private key sealed to each authorised firm user's personal public key.
create table if not exists firm_key_grants (
  tenant_id uuid not null references tenants(id),
  user_id uuid not null references users(id) on delete cascade,
  firm_public_key text not null,
  sealed_private_key text not null,
  granted_by uuid,
  created_at timestamptz not null default now(),
  primary key (user_id, firm_public_key)
);

create table if not exists invites (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  code_hash text unique not null,
  email text not null,
  display_name text not null,
  role text not null check (role in ('owner','firm_admin','firm_staff')),
  created_by uuid,
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  accepted_user_id uuid
);

create table if not exists sessions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  user_id uuid not null references users(id) on delete cascade,
  token_hash text unique not null,
  device_label text not null,
  -- How this session was created: 'password', 'recovery' or 'passkey'. Adding a passkey needs a fresh password session.
  auth_method text not null default 'password',
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  revoked_at timestamptz
);

-- Operational metadata only: no key material, no plaintext.
create table if not exists vault_metadata (
  vault_id uuid primary key,
  tenant_id uuid not null references tenants(id),
  owner_user_id uuid unique not null references users(id) on delete cascade,
  mode text not null,
  share_set_id text,
  packet_issued_at timestamptz,
  -- Review reminders: cadence and dates only, never what was reviewed.
  review_interval_months integer not null default 6,
  last_reviewed_at timestamptz,
  next_review_at timestamptz,
  review_reminder_sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Passkeys (WebAuthn). For owners, enc_prf_vek is the VEK wrapped under a key derived from the
-- authenticator's PRF output in the browser; the server never sees the PRF output.
create table if not exists webauthn_credentials (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  user_id uuid not null references users(id) on delete cascade,
  credential_id text not null,
  public_key text not null,
  counter bigint not null default 0,
  transports jsonb not null default '[]'::jsonb,
  label text not null,
  enc_prf_vek jsonb,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  unique (tenant_id, credential_id)
);

-- Wrapped keys (opaque to the server).
create table if not exists vault_keys (
  vault_id uuid primary key references vault_metadata(vault_id) on delete cascade,
  tenant_id uuid not null references tenants(id),
  kdf_salt text not null,
  kdf_params jsonb not null,
  enc_mk_vek jsonb not null,
  enc_rk_vek jsonb not null,
  recovery_verifier text not null,
  updated_at timestamptz not null default now()
);

-- Client-encrypted ciphertext (Enc_VEK(payload)).
create table if not exists vault_blobs (
  vault_id uuid primary key references vault_metadata(vault_id) on delete cascade,
  tenant_id uuid not null references tenants(id),
  version integer not null,
  envelope jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists vault_shares (
  id uuid primary key default gen_random_uuid(),
  vault_id uuid not null references vault_metadata(vault_id) on delete cascade,
  tenant_id uuid not null references tenants(id),
  share_set_id text not null,
  sealed_share_b text not null,
  sealed_share_c text not null,
  -- Which firm public key Share B is sealed to (changes on rotation).
  firm_public_key text not null,
  created_at timestamptz not null default now(),
  superseded_at timestamptz
);

create table if not exists release_cases (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  vault_id uuid not null references vault_metadata(vault_id) on delete cascade,
  case_code_hash text unique not null,
  executor_name text not null,
  executor_email text not null,
  executor_public_key text,
  death_certificate_ref text,
  will_ref text,
  verified_by uuid,
  verified_at timestamptz,
  share_b_for_executor text,
  share_b_released_at timestamptz,
  share_c_requested_at timestamptz,
  share_c_requested_by uuid,
  share_c_reason text,
  share_c_approved_at timestamptz,
  share_c_approved_by uuid,
  cooling_off_ends_at timestamptz,
  cooling_off_paused_at timestamptz,
  share_c_for_executor text,
  share_c_released_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text,
  completed_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now()
);

-- Hash-chained, append-only audit log (probate chain of custody).
create table if not exists audit_log (
  tenant_id uuid not null references tenants(id),
  seq integer not null,
  at text not null,
  actor text not null,
  action text not null,
  vault_id uuid,
  details jsonb not null default '{}'::jsonb,
  prev_hash text not null,
  hash text not null,
  primary key (tenant_id, seq)
);

-- Local dev "email" outbox (no external email service, $0).
create table if not exists outbox (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  to_email text not null,
  subject text not null,
  body text not null,
  created_at timestamptz not null default now()
);

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'app_user') then
    create role app_user nologin;
  end if;
end $$;

grant usage on schema public to app_user;
grant select on tenants to app_user;
`

function rlsSql(): string {
  return TENANT_TABLES.map(
    (t) => /* sql */ `
alter table ${t} enable row level security;
alter table ${t} force row level security;
drop policy if exists tenant_isolation on ${t};
create policy tenant_isolation on ${t}
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
grant select, insert, update on ${t} to app_user;`,
  ).join('\n')
}

export interface Db {
  /** 'pglite' locally and in tests, 'postgres' for the hosted demo (DATABASE_URL, e.g. Neon). */
  kind: 'pglite' | 'postgres'
  /** Run fn in a transaction as app_user, scoped to one tenant by RLS. */
  withTenant<T>(tenantId: string, fn: (q: Q) => Promise<T>): Promise<T>
  /** Owner access: migrations, tenant lookup, cross-tenant maintenance only. */
  admin: Q
  close(): Promise<void>
}

async function checkSchemaVersion(q: Q) {
  await q.exec('create table if not exists meta (key text primary key, value text not null)')
  const v = await q.query<{ value: string }>(`select value from meta where key = 'schema_version'`)
  const existing = await q.query(`select 1 from information_schema.tables where table_schema = current_schema() and table_name = 'users'`)
  const current = v.rows[0]?.value ?? (existing.rows.length ? '1' : null)
  if (current !== null && current !== String(SCHEMA_VERSION)) {
    throw new Error(
      `The database uses schema v${current}, but this code needs v${SCHEMA_VERSION}. Locally: stop the server and run \`npm run setup\`. Hosted demo: run \`npm run demo:reset\` (see docs/hosted-demo.md).`,
    )
  }
  await q.query(`insert into meta (key, value) values ('schema_version', $1) on conflict (key) do nothing`, [String(SCHEMA_VERSION)])
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v)

/** Every table this app creates, for resetting a hosted demo database. */
export const ALL_TABLES = [...TENANT_TABLES, 'tenants', 'meta'] as const

async function migrate(q: Q) {
  await checkSchemaVersion(q)
  await q.exec(SCHEMA)
  // The migrating role must be able to `set role app_user`. On PGlite it is a superuser; on hosted
  // Postgres (Neon) it is the database owner, which created app_user and may grant it to itself.
  await q.exec(`do $$ begin execute format('grant app_user to %I', current_user); exception when others then null; end $$;`)
  await q.exec(rlsSql())
  // A non-superuser owner is subject to FORCE'd RLS too. Give the owner role (used only by `admin`)
  // its own policy; request code switches to app_user, which this policy doesn't apply to.
  await q.exec(
    TENANT_TABLES.map(
      (t) => `drop policy if exists maintenance_owner on ${t};
do $$ begin execute format('create policy maintenance_owner on ${t} to %I using (true) with check (true)', current_user); end $$;`,
    ).join('\n'),
  )
  // audit_log is append-only for the app role: no UPDATE.
  await q.exec('revoke update on audit_log from app_user;')
  // The tenants row is read by Host with the owner handle. Inside a request, app_user may only see
  // and change its own row, and only the firm public key (setup and rotation commit atomically with
  // their grants and reseals, under a row lock).
  await q.exec(`
    alter table tenants enable row level security;
    drop policy if exists tenant_self on tenants;
    create policy tenant_self on tenants
      using (id = nullif(current_setting('app.tenant_id', true), '')::uuid)
      with check (id = nullif(current_setting('app.tenant_id', true), '')::uuid);
    grant update (firm_public_key) on tenants to app_user;`)
  // Grants are deleted on deactivation and rotation; owners remove passkeys.
  await q.exec('grant delete on firm_key_grants, webauthn_credentials to app_user;')
}

async function scoped<T>(q: Q, tenantId: string, fn: (q: Q) => Promise<T>): Promise<T> {
  await q.exec('set local role app_user')
  await q.query(`select set_config('app.tenant_id', $1, true)`, [tenantId])
  return fn(q)
}

export async function openDb(opts: { dataDir?: string; url?: string } = {}): Promise<Db> {
  if (opts.url) return openPostgres(opts.url)
  const pg = opts.dataDir ? new PGlite(opts.dataDir) : new PGlite()
  await pg.waitReady
  await migrate(pg)
  return {
    kind: 'pglite',
    admin: pg,
    async withTenant(tenantId, fn) {
      if (!isUuid(tenantId)) throw new Error('invalid tenant id')
      return pg.transaction((tx) => scoped(tx, tenantId, fn))
    },
    close: () => pg.close(),
  }
}

async function openPostgres(url: string): Promise<Db> {
  const { default: pgmod } = await import('pg')
  const pool = new pgmod.Pool({ connectionString: url, max: Number(process.env.DB_POOL_MAX ?? 5) })
  const wrap = (c: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> }): Q => ({
    async query(sql: string, params?: unknown[]) {
      const r = await c.query(sql, params as unknown[])
      return { rows: r.rows, affectedRows: r.rowCount ?? 0, fields: [] }
    },
    async exec(sql: string) {
      await c.query(sql)
      return []
    },
  }) as unknown as Q
  const admin = wrap(pool)
  await migrate(admin)
  return {
    kind: 'postgres',
    admin,
    async withTenant(tenantId, fn) {
      if (!isUuid(tenantId)) throw new Error('invalid tenant id')
      const client = await pool.connect()
      let broken = false
      try {
        await client.query('begin')
        const out = await scoped(wrap(client), tenantId, fn)
        await client.query('commit')
        return out
      } catch (e) {
        // A connection whose rollback failed is discarded, not returned to the pool.
        broken = await client.query('rollback').then(
          () => false,
          () => true,
        )
        throw e
      } finally {
        client.release(broken || undefined)
      }
    },
    close: () => pool.end(),
  }
}
