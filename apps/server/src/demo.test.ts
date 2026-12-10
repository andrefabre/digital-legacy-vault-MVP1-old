/**
 * Hosted-demo plumbing: the private access gate, the scoped on-screen mailbox, and serving the built
 * web app from the API process.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { ready } from '@vault/client-core'
import { createApp, type App } from './app.ts'
import { sameSitePath } from './demo.ts'
import { createContext, sendMail, type AppContext } from './context.ts'
import { upsertTenant } from './tenants.ts'

const CODE = 'demo-access-code-123'
let ctx: AppContext
let app: App
let dist: string

const theme = { primary: '#000000', accent: '#ffffff', logoText: 'x' }

beforeAll(async () => {
  await ready()
  dist = mkdtempSync(join(tmpdir(), 'dlv-dist-'))
  mkdirSync(join(dist, 'assets'))
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>app</title>')
  writeFileSync(join(dist, 'assets', 'index-abc123.js'), 'console.log(1)')
  writeFileSync(join(dist, 'sw.js'), '// sw')
  writeFileSync(join(dist, 'manifest.webmanifest'), '{}')
  writeFileSync(join(dist.replace(/dlv-dist-.*$/, ''), 'dlv-secret.txt'), 'outside')
  ctx = await createContext({ devTools: true, rateLimit: false, demo: { accessCode: CODE, cookieDomain: 'demo.example.com' }, webDist: dist, publicOrigin: 'https://{domain}' })
  app = createApp(ctx)
  const personal = await upsertTenant(ctx, { slug: 'personal', domain: 'personal.demo.example.com', mode: 'PERSONAL_ONLY', name: 'P', theme })
  const firm = await upsertTenant(ctx, { slug: 'harbour', domain: 'harbour.demo.example.com', mode: 'LAW_FIRM_WHITE_LABEL', name: 'H', theme })
  await ctx.db.withTenant(personal.id, (q) => sendMail(q, personal.id, 'p@x.test', 'Personal mail', 'p'))
  await ctx.db.withTenant(firm.id, (q) => sendMail(q, firm.id, 'h@x.test', 'Firm mail', 'h'))
})

const req = (url: string, headers: Record<string, string> = {}) => app.request(url, { headers })

async function cookie(): Promise<string> {
  const res = await req(`https://personal.demo.example.com/vault?access=${CODE}`)
  expect(res.status).toBe(303)
  expect(res.headers.get('location')).toBe('/vault')
  const set = res.headers.get('set-cookie')!
  expect(set).toMatch(/HttpOnly/)
  expect(set).toMatch(/Secure/)
  expect(set).toMatch(/SameSite=Lax/)
  expect(set).toMatch(/Domain=demo\.example\.com/)
  expect(set).not.toContain(CODE) // the cookie is derived from the code, not the code itself
  return set.split(';')[0]!
}

describe('private demo gate', () => {
  it('locks the API and the app without the access link, except the health check', async () => {
    const api = await req('https://personal.demo.example.com/api/config')
    expect(api.status).toBe(401)
    expect(await api.json()).toMatchObject({ code: 'demo_locked' })
    const page = await req('https://personal.demo.example.com/')
    expect(page.status).toBe(401)
    expect(await page.text()).toContain('Private demo')
    expect((await req('https://personal.demo.example.com/api/health')).status).toBe(200)
    const wrong = await req('https://personal.demo.example.com/?access=nope')
    expect(wrong.status).toBe(401)
    expect(await wrong.text()).toContain("isn't right")
    expect((await req('https://personal.demo.example.com/api/config', { cookie: 'dlv_demo=forged' })).status).toBe(401)
  })

  it('the access link sets a cookie that opens every tenant subdomain', async () => {
    const c = await cookie()
    expect((await req('https://personal.demo.example.com/api/config', { cookie: c })).status).toBe(200)
    const firm = await req('https://harbour.demo.example.com/api/config', { cookie: c })
    expect(((await firm.json()) as { mode: string }).mode).toBe('LAW_FIRM_WHITE_LABEL')
  })

  it("the on-screen mailbox needs the gate and the dev header, and shows only this site's mail", async () => {
    const c = await cookie()
    expect((await req('https://personal.demo.example.com/api/dev/mailbox', { 'x-dev-tools': '1' })).status).toBe(401)
    expect((await req('https://personal.demo.example.com/api/dev/mailbox', { cookie: c })).status).toBe(404)
    const mine = await req('https://personal.demo.example.com/api/dev/mailbox', { cookie: c, 'x-dev-tools': '1' })
    expect(((await mine.json()) as { mail: { subject: string }[] }).mail.map((m) => m.subject)).toEqual(['Personal mail'])
    // A forged X-Forwarded-Host can't switch the site (Render passes the real Host).
    const forged = await req('https://personal.demo.example.com/api/dev/mailbox', { cookie: c, 'x-dev-tools': '1', 'x-forwarded-host': 'harbour.demo.example.com' })
    expect(((await forged.json()) as { mail: { subject: string }[] }).mail.map((m) => m.subject)).toEqual(['Personal mail'])
  })

  it('after a correct code, only redirects within the site', async () => {
    expect(sameSitePath('//evil.example/x', '')).toBe('/evil.example/x')
    expect(sameSitePath('/\\evil.example', '?a=1')).toBe('/evil.example?a=1')
    const res = await req(`https://personal.demo.example.com//evil.example/?access=${CODE}`)
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('/evil.example/')
  })
})

describe('serving the built web app', () => {
  it('serves files with the right caching, falls back to the app for routes, and stays inside dist', async () => {
    const c = await cookie()
    const html = await req('https://personal.demo.example.com/vault/security', { cookie: c })
    expect(html.status).toBe(200)
    expect(html.headers.get('content-type')).toContain('text/html')
    expect(html.headers.get('cache-control')).toBe('no-cache')
    expect(html.headers.get('content-security-policy')).toContain("script-src 'self' 'wasm-unsafe-eval'")
    const js = await req('https://personal.demo.example.com/assets/index-abc123.js', { cookie: c })
    expect(js.headers.get('cache-control')).toContain('immutable')
    expect(js.headers.get('content-type')).toContain('javascript')
    expect((await req('https://personal.demo.example.com/sw.js', { cookie: c })).headers.get('cache-control')).toBe('no-cache')
    expect((await req('https://personal.demo.example.com/assets/missing.js', { cookie: c })).status).toBe(404)
    for (const p of ['/../dlv-secret.txt', '/%2e%2e/dlv-secret.txt', '/assets/..%2f..%2fdlv-secret.txt']) {
      const r = await req(`https://personal.demo.example.com${p}`, { cookie: c })
      expect(await r.text()).not.toContain('outside')
    }
    // The manifest is reachable without the cookie (browsers fetch it without credentials).
    expect((await req('https://personal.demo.example.com/manifest.webmanifest')).status).toBe(200)
  })
})
