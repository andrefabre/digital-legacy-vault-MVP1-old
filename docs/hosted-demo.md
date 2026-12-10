# Hosted demo (Render + Neon, private link)

A private, shareable copy of the prototype for testing and showing people.
It costs about $0 a month:

- one free Render web service, which serves both the API and the app;
- a free Neon Postgres database;
- one wildcard custom domain on a domain you already own.

The trade-off is that the free Render service sleeps after about 15 minutes
without traffic. The first visit after that takes 30 to 60 seconds to wake.

It is **not** production. It runs the on-screen mailbox and the time
controls (to demo the 14-day cooling-off), and anyone with the link can use
them. Only enter made-up data.

## How it fits together

```
https://personal.demo.example.com   ─┐
https://harbour.demo.example.com    ─┼─▶ Render web service (Node) ──▶ Neon Postgres
https://summit.demo.example.com     ─┘     API + built PWA              (RLS per tenant)
```

- **Tenants by subdomain.** `DEMO_BASE_DOMAIN=demo.example.com` puts the
  personal vault at `personal.demo.example.com` and the law firms at
  `harbour.` and `summit.`. One wildcard custom domain (`*.demo.example.com`)
  covers them all, so it uses one of Render's two free custom domains.
- **Private link.** Every request needs a cookie that the access link sets:
  `https://personal.demo.example.com/?access=YOUR_CODE`. The cookie is set on
  `demo.example.com`, so the same link also opens the firm sites. Without it,
  people see a "Private demo" page where they can type the code.
- **Secrets.** The OPAQUE server setup and the Share C escrow key come from
  `PLATFORM_SECRETS`, because Render's disk is wiped on every deploy and
  restart. If that value changes, every password login and every Share C
  stops working.

## One-time setup

### 1. Neon

1. Create a project at neon.tech. Pick the AWS **Singapore** region, which is
   closest to Render's Singapore region.
2. Copy the **pooled** connection string. It looks like
   `postgresql://user:pass@ep-...-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`.
3. Optional but recommended: create a branch called `test` and copy its
   connection string too (see "Checking Postgres" below).

### 2. Secrets (on your machine)

```powershell
npm run demo:secrets
```

This prints one long value: that's `PLATFORM_SECRETS`. Save it in your
password manager. Don't commit it.

Also pick a `DEMO_ACCESS_CODE` of at least 12 characters, for example three
random words.

### 3. Render

1. **New → Blueprint**, choose this repository and the `v2-zk-registry`
   branch. Render reads `render.yaml`.
2. Fill in the values it asks for:

   | Variable | Value |
   | --- | --- |
   | `DATABASE_URL` | the Neon pooled connection string |
   | `PLATFORM_SECRETS` | from step 2 |
   | `DEMO_ACCESS_CODE` | your access code |
   | `DEMO_BASE_DOMAIN` | e.g. `demo.example.com` |
   | `DEMO_COOKIE_DOMAIN` | the same as `DEMO_BASE_DOMAIN` |

3. Deploy. On the first start the server creates the tables in Neon.

### 4. Domain

1. In the Render service, go to **Settings → Custom domains** and add
   `*.demo.example.com`.
2. Render shows the DNS records to add at your DNS provider: a wildcard
   CNAME plus the `_acme-challenge` and `_cf-custom-hostname` records it
   needs for wildcard certificates.
3. Wait until Render shows the certificate as issued.

### 5. Demo data (on your machine, pointing at Neon)

Put the demo's settings in **`apps/server/.env.demo`**. Git ignores it.
Create it in an editor rather than typing the values into a terminal,
because PowerShell saves every command in a plain-text history file.

```ini
DATABASE_URL=<Neon pooled connection string>
PLATFORM_SECRETS=<the value from step 2>
DEMO_BASE_DOMAIN=demo.example.com
```

Then run:

```powershell
npm run demo:seed
```

The seed script loads that file itself, so nothing is left in your shell.
It creates the two law firms and the demo accounts and prints the links. The
password for every demo account is `demo password 123`, as it is locally.
Both firm-admin invites are claimed straight away; see "Mailbox and clock"
for why. Alice's Share A is written to
`apps/server/.data/demo-share-A-alice.txt` on your machine.

Keep `.env.demo` only while you need it, or keep the values in your password
manager instead. With the database and `PLATFORM_SECRETS` together, someone
could open every Share C on the demo.

### 6. Share it

Send `https://personal.demo.example.com/?access=YOUR_CODE` (or the firm
site's equivalent). To cut everyone off, change `DEMO_ACCESS_CODE` in Render:
existing cookies stop working on the next request.

## Day to day

- **Deploys.** Every push to `v2-zk-registry` redeploys.
- **Schema changes.** When the server log says the database schema version
  doesn't match, wipe and re-seed:

  ```powershell
  npm run demo:reset -- --yes   # reads apps/server/.env.demo
  npm run demo:seed
  ```

  Passkeys registered on the demo are tied to the domain, so they keep
  working across deploys but not across a reset.
- **Mailbox and clock.** The dev bar at the bottom of each page links to the
  on-screen mailbox and moves the estate clock.
  - Each mailbox page lists that site's mail. But the access cookie opens
    every demo site, so **anyone with the link can read every site's mail**,
    including invite links and recovery notices. That's why the seed claims
    both firm-admin invites. Only invite people you trust, and only use
    made-up data.
  - The clock offset is shared by everyone, survives the service sleeping,
    and is limited to 10 moves a minute.

## Checking Postgres

The protocol tests normally run on PGlite. To run all of them against real
Postgres (worth doing once against a Neon branch, because Neon's owner role
isn't a superuser, unlike PGlite's):

```powershell
$env:TEST_DATABASE_URL = '<connection string of a throwaway Neon branch>'
npx vitest run apps/server/src/app.test.ts
Remove-Item Env:TEST_DATABASE_URL
```

**This wipes that database first.** Never point it at the demo database
(the test run refuses if it matches `apps/server/.env.demo`).

To try the hosted setup locally (production build, access gate, CSP and
service worker; PGlite instead of Neon): `npm run e2e:hosted`.

## Security notes

- The access gate is a convenience lock for a private demo. It is not
  authentication: the vault's own sign-in, encryption and tenant isolation
  are unchanged behind it.
- The dev mailbox and clock are open to everyone who has the link (see
  "Mailbox and clock" above). That's why the server refuses to start with
  `DEV_TOOLS=1` on Postgres without `DEMO_ACCESS_CODE`.
- The server also refuses to start without a proper `DEMO_BASE_DOMAIN`, and
  if `DEMO_COOKIE_DOMAIN` differs from it. Use a subdomain you use only for
  this demo, because the access cookie is sent to all of its subdomains.
- `PUBLIC_ORIGIN` must be `https://` when `DATABASE_URL` is set.
- `TRUST_PROXY=1` makes rate limits key on Cloudflare's `CF-Connecting-IP`
  (Render runs behind Cloudflare), falling back to the last
  `X-Forwarded-For` hop. If people get "Too many attempts" when they
  shouldn't, check the server logs.
- `X-Forwarded-Host` is ignored unless `TRUST_FORWARDED_HOST=1`. Render
  passes the real `Host` header, so leave it off.
- If `.env.demo` is still in place when you run the Postgres tests, the test
  run refuses to wipe the database it points at.
