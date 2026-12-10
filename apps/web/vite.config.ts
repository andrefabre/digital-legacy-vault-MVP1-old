import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

/** Stamp dist/sw.js with a build id so each deploy replaces the service worker and its cache. */
const stampServiceWorker = (): Plugin => ({
  name: 'stamp-sw',
  apply: 'build',
  closeBundle() {
    const file = resolve(import.meta.dirname, 'dist/sw.js')
    writeFileSync(file, readFileSync(file, 'utf8').replace('__BUILD_ID__', Date.now().toString(36)))
  },
})

// Every tenant is a *.localhost subdomain (browsers resolve these to loopback, so it costs nothing).
// The proxy keeps the original Host header (changeOrigin: false) so the API can resolve the tenant.
export default defineConfig({
  plugins: [react(), stampServiceWorker()],
  server: {
    host: '127.0.0.1',
    port: Number(process.env.WEB_PORT ?? 5173),
    strictPort: true,
    allowedHosts: ['localhost', '.localhost'],
    proxy: {
      '/api': { target: process.env.VAULT_API ?? 'http://127.0.0.1:8787', changeOrigin: false },
    },
  },
  build: { target: 'es2022' },
})
