/**
 * Client session state. The decrypted vault and its VEK live only in this
 * React state (memory). They are never written to storage. A page reload
 * keeps the device session token, which is per-origin and so per tenant, and
 * asks for the password again to unlock.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  Api,
  ApiError,
  DEFAULT_KDF_PARAMS,
  TEST_KDF_PARAMS,
  getConfig,
  ready,
  refreshVault,
  saveVault,
  type FirmAccess,
  type KdfParams,
  type UnlockedVault,
} from '@vault/client-core'
import type { PublicTenantConfig, SessionUser, VaultPayload } from '@vault/shared'

const TOKEN_KEY = 'dlv.session'

export const api = new Api((path, init) => fetch(path, init))

/** Fast (insecure) KDF only when explicitly enabled for automated e2e runs. */
export const kdfParams: KdfParams = import.meta.env.VITE_FAST_KDF === '1' ? TEST_KDF_PARAMS : DEFAULT_KDF_PARAMS

export function deviceLabel(): string {
  const ua = navigator.userAgent
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : ''
  return `${browser}${os ? ` on ${os}` : ''}`
}

interface SessionState {
  config: PublicTenantConfig | null
  configError: string | null
  user: SessionUser | null
  vault: UnlockedVault | null
  /** Firm users: personal key and (if granted) the firm key, unlocked with their password. Memory only. */
  firmAccess: FirmAccess | null
  setFirmAccess(a: FirmAccess | null): void
  booting: boolean
  setAuthenticated(token: string, user: SessionUser): void
  setVault(v: UnlockedVault | null): void
  /** Encrypt and save a new payload; on a version conflict, reload the latest version and rethrow. */
  persist(next: VaultPayload): Promise<void>
  reloadVault(): Promise<void>
  reloadConfig(): Promise<void>
  signOut(): Promise<void>
}

const Ctx = createContext<SessionState | null>(null)

export function SessionProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<PublicTenantConfig | null>(null)
  const [configError, setConfigError] = useState<string | null>(null)
  const [user, setUser] = useState<SessionUser | null>(null)
  const [vault, setVault] = useState<UnlockedVault | null>(null)
  const [firmAccess, setFirmAccess] = useState<FirmAccess | null>(null)
  const [booting, setBooting] = useState(true)

  const clearLocal = useCallback(() => {
    localStorage.removeItem(TOKEN_KEY)
    api.token = null
    setUser(null)
    setVault((v) => {
      v?.vek.fill(0)
      return null
    })
    setFirmAccess((a) => {
      a?.personal.privateKey.fill(0)
      a?.firm?.privateKey.fill(0)
      return null
    })
  }, [])

  useEffect(() => {
    api.onUnauthorized = clearLocal
    ;(async () => {
      try {
        await ready()
        const cfg = await getConfig(api)
        setConfig(cfg)
        applyTheme(cfg)
        const token = localStorage.getItem(TOKEN_KEY)
        if (token) {
          api.token = token
          try {
            const me = await api.get<{ user: SessionUser }>('/api/auth/me')
            setUser(me.user)
          } catch {
            clearLocal()
          }
        }
      } catch (e) {
        setConfigError(e instanceof ApiError ? e.message : 'Could not reach the vault API. Is the server running (npm run dev)?')
      } finally {
        setBooting(false)
      }
    })()
  }, [clearLocal])

  const value = useMemo<SessionState>(
    () => ({
      config,
      configError,
      user,
      vault,
      firmAccess,
      setFirmAccess,
      booting,
      setAuthenticated(token, u) {
        api.token = token
        localStorage.setItem(TOKEN_KEY, token)
        setUser(u)
      },
      setVault,
      async persist(next) {
        if (!vault) throw new Error('Vault is locked')
        try {
          setVault(await saveVault(api, vault, next))
        } catch (e) {
          if (e instanceof ApiError && e.status === 409) setVault(await refreshVault(api, vault))
          throw e
        }
      },
      async reloadVault() {
        if (vault) setVault(await refreshVault(api, vault))
      },
      async reloadConfig() {
        const cfg = await getConfig(api)
        setConfig(cfg)
      },
      async signOut() {
        try {
          if (api.token) await api.post('/api/auth/logout')
        } catch {
          /* already revoked */
        }
        clearLocal()
      },
    }),
    [config, configError, user, vault, firmAccess, booting, clearLocal],
  )
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useSession(): SessionState {
  const s = useContext(Ctx)
  if (!s) throw new Error('useSession outside provider')
  return s
}

function applyTheme(cfg: PublicTenantConfig) {
  const root = document.documentElement
  root.style.setProperty('--primary', cfg.theme.primary)
  root.style.setProperty('--accent', cfg.theme.accent)
  document.title = cfg.theme.logoText
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', cfg.theme.primary)
  root.dataset.mode = cfg.mode
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message
  if (e instanceof Error) return e.message
  return 'Something went wrong'
}
