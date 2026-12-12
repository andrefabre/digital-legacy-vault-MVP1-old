# UI review: current state and proposed direction

Brief: crisp and professional. The app does the grunt work, so each screen tells
the user what's done, what's next, and offers a single button to do it.

Mockups: `design/mockups/` (run `node design/render-mockups.mjs`, then open `index.html`).
Screens: `design/screens/current/index.html`. Regenerate them with `npm run screens`,
which uses its own throwaway database and ports. Accessibility results are in `axe.json`
in the same folder.

## What was broken (fixed 12 Dec 2026; `e2e/a11y.spec.ts` guards it)

| # | Screens | Problem |
| --- | --- | --- |
| B1 | 10, 19, 12, 33 (mobile) | Asset cards keep their two-column label/value grid at 390px, so values wrap one or two letters per line. Mobile asset views are unreadable. |
| B2 | 22, 23 | In the firm users table the action column slips out of the rows: "Deactivate" sits under a stray empty cell. |
| B3 | 26 of 33 | Text contrast fails WCAG AA. The muted grey on white is the main cause, plus the mode pill and some badges. |
| B4 | 12, 33 | The asset schedule scrolls but can't be reached by keyboard. |
| B5 | 13, 22–25 | Table headers have no text (action columns). |
| B6 | 01, 16, 20, 05, 33 | Headings skip levels, or the page has no `h1`. |

## What holds it back

1. **The dashboard is a list, not an overview.** Dana's vault is a 2,000px scroll of every field of every asset.
   Vault health, the best "grunt work" feature, sits between the header and three stat cards. The third card,
   "Owner-only (no third-party release)", doesn't need to be a statistic.
2. **The firm portal is one long page.** Clients, invitations, users, firm key and a 15-row audit log are
   stacked with equal weight. What staff should do next (open cases, clients without a packet,
   pending access grants) isn't brought to the top.
3. **Raw data leaks through.** Values like `23000` and `firm_admin:admin@harbour.test`, full-width hashes,
   and many identical "12 Dec 2026, 12:26 pm" timestamps.
4. **Generic kit tells.** Emoji feature icons, ALL-CAPS badges and table headers, `·` separators in
   meta lines, `→` appended to links, and the same white card for everything.
5. **No sense of progress in the release flow, except on the case page** (which does it well). The executor
   and the client can't see where they are in the steps.

## Proposed system

**Palette.** Personal mode uses these. Law-firm mode swaps Accent for the tenant's primary colour and
keeps everything else.

| Role | Hex | Use |
| --- | --- | --- |
| Ink | `#16202E` | text, primary buttons, header |
| Slate | `#5A6475` | secondary text (AA on white and Canvas) |
| Canvas | `#F5F6F8` | page background |
| Line | `#DDE1E7` | borders and dividers; most separation is by spacing, not boxes |
| Accent | `#1D5FD1` | links, focus, progress |
| Done / To do | `#1E7A4C` / `#A35A00` | status only, always paired with an icon and a word |

**Type.** IBM Plex Sans for UI text and IBM Plex Mono for keys, fingerprints, addresses and hashes.
Both are self-hosted, so the CSP stays tight. A scale of 13/15/18/24/32. Sentence case everywhere,
including badges and table headers.

**Principles**
- Every screen answers "what's left?" first. Status and next actions go at the top; reference data goes below.
- One primary action per screen. Everything else is secondary or behind a menu.
- Summaries first, details on demand. Asset rows expand, or open in a side panel. No wall of fields.
- Format everything: currency, relative dates ("2 hours ago", with the full date on hover), friendly actor
  names, shortened hashes with copy buttons.
- Bold in one place only: the readiness panel. The rest stays quiet.

## Owner dashboard concept (from the legacy "Complete your setup" + "Account status" idea)

```
┌ Dana Demo's vault ─────────────────────────────── [ + Add asset ] ┐
│                                                                    │
│ ┌ Ready for your executor  5 of 8 ──────────┐ ┌ At a glance ──────┐│
│ │ ✓ Recovery key saved                       │ │ 7 assets          ││
│ │ ✓ Every kind of asset recorded             │ │ AUD 73,500 est.   ││
│ │ ✓ Wallet locations recorded                │ │ Last change 2h    ││
│ │ ! 3 assets have no claim instructions [Fix]│ │ Next review Jun 27││
│ │ ! No passkey on this device       [Add]    │ └───────────────────┘│
│ │ ✓ Estate packet issued       (firm only)   │                      │
│ │ ✓ Firm key confirmed         (firm only)   │                      │
│ │ ○ Review due 12 Jun 2027   [Mark reviewed] │                      │
│ └────────────────────────────────────────────┘                      │
│                                                                    │
│ Assets   [All 7] [Financial 2] [Crypto 2] [Digital 1] [Online 1] … │
│ ───────────────────────────────────────────────────────────────── │
│ Everyday + savings   Commonwealth Bank   AUD 23,000   ⚠ claim  ›  │
│ Superannuation       AustralianSuper     —            ✓        ›  │
│ Bitcoin cold storage Ledger Nano X       AUD 42,000   ✓        ›  │
│ …                                                                  │
└────────────────────────────────────────────────────────────────────┘
```

Every "!" row's button goes straight to the fix. For example, [Fix] opens the first asset without claim
instructions with that field focused. On mobile the readiness panel and asset list stack, and rows become two lines.

Firm portal, same idea: a "Needs attention" strip (open cases, clients with no packet,
staff waiting for key access, firm key changed), then tabs for Clients / Team / Firm key / Audit.

## Questions for you

1. Identity verification from the legacy version has no counterpart in v2. In firm mode it could become "Identity confirmed by
   Harbour & Co" (staff tick it after sighting ID). In personal mode there's no-one to verify against. Do you want it?
2. Asset detail: expand in place, or open a side panel (on mobile, a full-screen sheet)?
3. Would you like 2–3 rendered mockups of the dashboard to compare before anything is built?
