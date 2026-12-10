/**
 * Hosted demo support.
 *
 * 1. Access gate. A private demo is shared by link: https://personal.demo.example.com/?access=CODE.
 *    The code is swapped for an HttpOnly cookie on the parent domain, so one link covers every tenant
 *    subdomain. Without it, the API answers 401 and pages show a "private demo" screen.
 * 2. Static web app. One service serves the API and the built PWA (apps/web/dist), with long-lived
 *    caching for hashed assets and no-cache for index.html and sw.js.
 */
import { createHash, createHmac } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join, normalize, resolve, sep } from 'node:path'
import type { MiddlewareHandler } from 'hono'
import { safeEqual } from './context.ts'
import { checkLimit, clientIp, type Env } from './http.ts'

const COOKIE = 'dlv_demo'
const COOKIE_DAYS = 30

/**
 * The cookie is keyed with a server secret as well as the code, so a leaked cookie can't be used to
 * guess the code offline. Changing the code still invalidates every cookie.
 */
const cookieValue = (serverSecret: string, code: string) =>
  createHmac('sha256', createHash('sha256').update(serverSecret).digest()).update(`dlv-demo-access-v1:${code}`).digest('base64url')

const LOCKED_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"

/** Redirect target after a correct code: always a path on this site ('//x' or '/\x' would leave it). */
export const sameSitePath = (pathname: string, search: string) => '/' + pathname.replace(/^[/\\]+/, '') + search

function readCookie(header: string | undefined, name: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === name) return v.join('=')
  }
  return null
}

const lockedPage = (wrong: boolean) => `<!doctype html>
<html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Private demo</title>
<style>body{font-family:system-ui,sans-serif;max-width:28rem;margin:15vh auto;padding:0 1rem;color:#0f172a}
input,button{font:inherit;padding:.6rem .8rem;border-radius:.5rem;border:1px solid #cbd5e1}button{background:#1e3a8a;color:#fff;border:0;cursor:pointer}
.err{color:#b91c1c}</style></head>
<body><h1>Private demo</h1><p>This prototype is only open to people who have been sent the link.</p>
${wrong ? '<p class="err">That access code isn\'t right.</p>' : ''}
<form method="get"><label>Access code <input name="access" autocomplete="off" required autofocus></label> <button>Open</button></form></body></html>`

export function demoGate(): MiddlewareHandler<Env> {
  return async (c, next) => {
    const demo = c.get('ctx').demo
    if (!demo) return next()
    const url = new URL(c.req.url)
    // Render's health check, and the manifest/icon a browser may fetch without cookies.
    if (url.pathname === '/api/health' || url.pathname === '/manifest.webmanifest' || url.pathname === '/icon.svg') return next()

    const expected = cookieValue(c.get('ctx').secrets.opaqueServerSetup, demo.accessCode)
    const cookie = readCookie(c.req.header('cookie'), COOKIE)
    if (cookie && safeEqual(cookie, expected)) return next()

    const offered = url.searchParams.get('access')
    if (offered !== null) {
      if (!checkLimit(`demo-gate:${clientIp(c)}`, 10)) return c.text('Too many attempts. Wait a minute and try again.', 429)
      if (safeEqual(offered.trim(), demo.accessCode)) {
        url.searchParams.delete('access')
        const attrs = [`${COOKIE}=${expected}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${COOKIE_DAYS * 86_400}`]
        if (url.protocol === 'https:' || c.req.header('x-forwarded-proto') === 'https') attrs.push('Secure')
        if (demo.cookieDomain) attrs.push(`Domain=${demo.cookieDomain}`)
        c.header('Set-Cookie', attrs.join('; '))
        return c.redirect(sameSitePath(url.pathname, url.search), 303)
      }
    }
    if (url.pathname.startsWith('/api/')) return c.json({ error: 'This demo is private. Open the link you were sent.', code: 'demo_locked' }, 401)
    c.header('Cache-Control', 'no-store')
    c.header('Content-Security-Policy', LOCKED_CSP)
    return c.html(lockedPage(offered !== null), 401)
  }
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
}

/**
 * The built PWA. index.html must not be cached by the browser (a deploy must take effect), nor sw.js
 * (so a new service worker is picked up); hashed assets are immutable. Content-Security-Policy keeps
 * scripts to this origin; 'wasm-unsafe-eval' is needed for libsodium and OPAQUE.
 */
export function serveWeb(distDir: string): MiddlewareHandler<Env> {
  const root = resolve(distDir)
  const indexPath = join(root, 'index.html')
  if (!existsSync(indexPath)) throw new Error(`WEB_DIST has no index.html: ${root}. Run \`npm run build -w @vault/web\` first.`)
  const csp = [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')

  return async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return next()
    const path = decodeURIComponent(new URL(c.req.url).pathname)
    if (path.startsWith('/api/')) return next()
    const candidate = normalize(join(root, path))
    const inside = candidate === root || candidate.startsWith(root + sep)
    let file = indexPath
    if (inside && existsSync(candidate) && statSync(candidate).isFile()) file = candidate
    else if (extname(path)) return c.text('Not found', 404) // a missing asset, not an app route
    const name = file.slice(root.length).replace(/\\/g, '/')
    const isHtml = file === indexPath
    c.header('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream')
    c.header('Cache-Control', name.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache')
    if (isHtml || name === '/sw.js') c.header('Content-Security-Policy', csp)
    if (name === '/sw.js') c.header('Service-Worker-Allowed', '/')
    if (c.req.method === 'HEAD') return c.body(null)
    return c.body(new Uint8Array(readFileSync(file)))
  }
}
