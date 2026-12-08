import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Every tenant is a *.localhost subdomain (browsers resolve these to loopback, so it costs nothing).
// The proxy keeps the original Host header (changeOrigin: false) so the API can resolve the tenant.
export default defineConfig({
  plugins: [react()],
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
