# Testing both modes locally ($0)

Everything runs on your machine: no Docker, no cloud, no email service.
Postgres runs in-process (PGlite), "emails" go to a dev mailbox page, and a
dev clock lets you skip the 14-day cooling-off.

## 1. One-time setup

```bash
git switch v2-zk-registry
npm install
npm run setup          # wipes apps/server/.data, creates tenants + demo accounts
npm run dev            # API on :8787, web on :5173
```

`npm run setup` prints the demo credentials. All demo passwords are
`demo password 123`.

| Tenant | URL | Mode |
| --- | --- | --- |
| Personal | http://localhost:5173 | `PERSONAL_ONLY` |
| Harbour & Co Lawyers | http://harbour.localhost:5173 | `LAW_FIRM_WHITE_LABEL` |
| Summit Estate Law | http://summit.localhost:5173 | `LAW_FIRM_WHITE_LABEL` (no accounts yet, for isolation checks) |

`*.localhost` resolves to your own machine in Chrome, Edge and Firefox with no
hosts-file changes. Each subdomain is a separate origin, so sessions don't
leak between tenants. Use separate browser profiles or private windows when
you want to be the owner, firm staff and executor at the same time.

Dev tools are only enabled by `npm run dev` (`--dev-tools`); `npm start`
leaves them off. The black **DEV TOOLS** bar at the bottom of every page links to the
**Mailbox** (http://localhost:5173/dev/mailbox) and has clock buttons
(**+1 day**, **+14 days**, **reset**).

> PGlite allows one process at a time. Stop `npm run dev` before running
> `npm run setup`, `npm run seed` or `npm run tenant:create`.

## 2. PERSONAL_ONLY walkthrough

1. Open http://localhost:5173 and sign in as `demo@personal.test`, or click
   **Create my vault** to start fresh.
2. On a new account you'll see the **recovery kit**. Copy the key; you'll
   need it in step 8.
   On an empty vault, **Start guided setup** asks five yes/no questions
   (money, crypto, domains and business, online accounts, physical items),
   turns the answers into structured assets and saves them in one encrypted
   write. It's also on the dashboard as **Guided setup**. Try typing
   `combination 4821` as a location: it's refused.
3. **Add asset → Cryptocurrency & Web3.** Try pasting a seed phrase into
   *Other notes* (for example
   `abandon ability able about above absent absorb abstract absurd abuse access accident`)
   or `password: hunter2`. The save button is disabled and the guardrail
   explains why. Enter a public address like
   `bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq` and save.
4. Open DevTools → Network and save another asset. Request bodies only contain
   `{"v":1,"alg":"xchacha20poly1305-ietf","nonce":…,"ct":…}`.
5. **Multi-device:** sign in from a private window, which counts as a second
   device. Back in the first window, go to **Devices & recovery** and
   **Revoke** it. The private window drops back to signed-out on its next
   request. Reloading any tab locks the vault until you re-enter the password.
6. **Passkeys:** in **Devices & recovery → Add a passkey**, use Windows
   Hello, Touch ID or a phone. Reload the tab and choose **Unlock with
   passkey**, or sign out and use **Sign in with a passkey**: one tap signs in
   and decrypts. Passkeys work on `localhost` without HTTPS. If the table says
   *Sign-in only*, the authenticator has no PRF support (some older security
   keys and browsers), so the password is still needed to decrypt. In
   DevTools you can also add a virtual authenticator (⋮ → More tools →
   WebAuthn, tick *Supports PRF*).
7. **Offline:** the service worker is off in normal dev (it would serve
   stale code), so start with it on: `VITE_SW=1 npm run dev` (PowerShell:
   `$env:VITE_SW='1'; npm run dev`). In **Devices & recovery**, tick **Keep
   an encrypted copy on this device**, reload once, then tick DevTools →
   Network → *Offline* and reload again. Unlock with your password or
   passkey: the vault opens read-only with an *offline* banner. Untick
   *Offline* and it refreshes. Signing out deletes the copy.
8. **Forgot password:** sign out → **Sign in → Use your offline recovery key**,
   then enter the email, recovery key and a new password.
9. **Vault health** on the dashboard lists real gaps (assets without claim
   instructions, wallets without a location, no passkey). Choose how often to
   be reminded to review, or click **Everything's up to date**. To see the
   reminder email, click **+14 days** on the dev bar a dozen times (or use the
   API) to pass the due date; it appears in the mailbox.
10. **Preview asset schedule** also shows *What your executor will see*: the
   practical next steps generated for each asset.
11. Confirm law-firm features don't exist: http://localhost:5173/recover and
   `/firm` show *Not found*, and `POST /api/recover/claim` returns 404.

## 3. LAW_FIRM_WHITE_LABEL walkthrough

Use four browser windows (normal plus private windows or profiles): **Firm
staff** (`staff@harbour.test`), **Firm admin** (`admin@harbour.test`),
**Client** and **Executor**. Releases need **separation of duties**: the
person who opens a case can't verify it, and only an admin who didn't open
the case can request the escrow share.

### a) Firm onboarding (already done by the demo seed)

- **Firm:** sign in at http://harbour.localhost:5173 as `admin@harbour.test`.
  The firm key pair already exists, and both the admin and `staff@harbour.test`
  have been granted access to it. There's no shared passphrase: each firm
  user's own password unlocks their copy. After a page reload the portal asks
  for your password again (**Unlock firm access**), because keys live only in
  memory.
- To see onboarding from scratch, use **Summit** instead. Open the
  *Firm admin invite for summit* link that `npm run setup` printed (it's also
  in the mailbox), register, then **Generate firm keys**.
- **Firm users** panel (admins): invite a staff member, then **Grant access**
  once they've registered. You'll be asked for their **key fingerprint**: they
  read it from the top of *their* portal (in real life, in person or by
  phone). A wrong fingerprint is refused, which is what stops a compromised
  server from swapping in its own key. **Deactivate** signs them out
  everywhere and removes their access. **Firm key → Rotate firm key** issues a
  new key and reseals every client's Share B. Only you hold the new key
  afterwards, so re-grant colleagues the same way. Clients then see a *firm
  key has changed* notice the next time they unlock.
- To create another firm: stop `npm run dev`, then run
  `npm run tenant:create -- --slug acme --name "Acme Legal" --admin-email admin@acme.test --primary "#4338ca"`.

### b) Client maps assets and issues the estate packet

- **Client:** sign in as `alice@client.test`, or open Bob's invite link that
  `setup` printed to onboard a new client.
- Add assets, then open **Estate packet → Create my estate packet**. The
  packet shows the firm key fingerprint, which should match the one at the
  top of the firm portal. The page
  shows **Share A** as text and a QR code. **Print** it, or just copy the
  `DLV1-A-…` text. For Alice, the seed already issued a packet and saved
  Share A to `apps/server/.data/demo-share-A-alice.txt`.

### c) Standard path: Share A + Share B

1. **Firm staff:** in the Clients table, click **Open release case** for
   Alice and enter any executor name and email. The one-time case code goes
   **only** to the executor's email. Staff never see it.
2. **Mailbox:** the executor got an email with a `/recover?code=…` link, and
   Alice got a *release request* alert.
3. **Executor:** open that link. The page waits for verification and shows a
   **device fingerprint** (e.g. `7K2Q-9XWM-AB3D`).
4. **Client** (optional): reload and unlock. A red banner offers *I'm alive:
   cancel this release*. Don't click it on this path.
5. **Firm admin:** open the case. Enter the Death Certificate and Will
   references, type the executor's device fingerprint (in real life the
   executor reads it out in person), and tick both attestations. Then click
   **Release Share B to executor** (unlock firm access with your password
   first if asked). A wrong fingerprint is rejected, which is what stops
   someone who intercepted the link.
6. **Executor:** within a few seconds the page asks for Share A. Paste it and
   click **Open the asset schedule**. The Digital Asset Discovery Schedule
   appears with **Export CSV** and **Print / save PDF**.
7. **Firm:** click **Verify chain** in the audit log; it should show *Chain intact*.

### d) Lost packet path: Share B + Share C after cooling-off

1. Onboard a second client (Bob) and issue his packet, then open a release
   case and have the executor open the link. Verify the documents and
   release Share B.
2. **Firm admin:** on the case page, **Request Share C**. It now needs a
   second person.
3. **Firm staff** (`staff@harbour.test`): open the same case and click
   **Approve & start cooling-off**. Bob is emailed that a 14-day cooling-off
   has started.
4. **Dev bar:** click **+14 days**. The sweeper releases Share C sealed to the
   executor's key. (Sessions use a separate clock, so nobody gets signed out.)
5. **Executor:** reload the page, then click **Open the asset schedule
   (Share B + C)**.
6. Variation, proof of life: before step 4, sign in as Bob. The release goes
   **on hold** (the firm sees *On hold: owner signed in* and gets an email).
   Bob can **cancel** it, or **Let it continue**. After +14 days a cancelled or
   paused case releases nothing.
7. Bob's **Activity** tab lists every recorded event on his vault, including
   each time the firm accessed his share.

### e) Tenant isolation

- http://summit.localhost:5173 shows Summit branding. Harbour's admin
  credentials fail there, because accounts are per tenant.
- A Harbour session token sent to the Summit host gets a 401 (covered by
  `app.test.ts`).

## 4. Automated tests

```bash
npm test               # unit + server integration (Vitest), ~10 s
npm run e2e            # Playwright, both modes in Chromium, ~1 min
npm run typecheck
```

E2E runs on ports 8788/5174 with its own throwaway database
(`apps/server/.e2e/.data`), so it doesn't touch your dev data. Run
`npx playwright install chromium` once beforehand.

## 5. Troubleshooting

| Symptom | Fix |
| --- | --- |
| "Could not reach the vault API" | Start `npm run dev` (the API must be up on :8787) |
| "No vault is configured for X" | Run `npm run setup`, or use one of the hosts above |
| Seed or tenant script errors about the database | Stop `npm run dev` first (single-process PGlite) |
| "Unlock with passkey" says it can't unlock | That passkey is sign-in only (no PRF). Use your password, or add a passkey from a device that supports PRF |
| Vault asks for the password after a reload | That's by design: the VEK is only held in memory |
| Executor sees "already opened on another device" | The case is bound to the first browser that opened it. Open a new case from the firm portal |
