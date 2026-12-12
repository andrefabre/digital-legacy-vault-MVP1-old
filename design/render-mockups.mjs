// Renders design/mockups/*.html to PNG (desktop + mobile): node design/render-mockups.mjs
import { chromium } from '@playwright/test'
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const dir = join(import.meta.dirname, 'mockups')
const pages = readdirSync(dir).filter((f) => f.endsWith('.html') && f !== 'index.html').sort()
const browser = await chromium.launch()
const cards = []
for (const f of pages) {
  const name = f.replace('.html', '')
  for (const [vp, size] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
    const page = await browser.newPage({ viewport: size, deviceScaleFactor: vp === 'mobile' ? 2 : 1 })
    await page.goto(pathToFileURL(join(dir, f)).href, { waitUntil: 'networkidle' })
    await page.screenshot({ path: join(dir, `${name}-${vp}.png`), fullPage: true })
    if (vp === 'desktop') cards.push({ name, title: await page.title() })
    await page.close()
  }
}
await browser.close()
writeFileSync(join(dir, 'index.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Mockups</title><style>
body{font:15px/1.5 system-ui,sans-serif;margin:0;padding:2rem;background:#eef0f3}article{background:#fff;border:1px solid #dde;border-radius:8px;padding:1rem 1.25rem;margin-bottom:1.5rem}
.pair{display:flex;gap:1rem;align-items:flex-start}.pair a:first-child{flex:1}img{width:100%;border:1px solid #ccd;border-radius:4px}.m{width:220px}</style></head><body><h1>Mockups</h1>
${cards.map((c) => `<article><h2>${c.title}</h2><div class="pair"><a href="${c.name}-desktop.png" target="_blank"><img src="${c.name}-desktop.png" alt="${c.title}, desktop"></a><a href="${c.name}-mobile.png" target="_blank"><img class="m" src="${c.name}-mobile.png" alt="${c.title}, mobile"></a></div><p><a href="${c.name}.html">Open the live HTML</a> (resize the window to see it respond)</p></article>`).join('\n')}
</body></html>`)
console.log(`rendered ${pages.length} mockups`)
