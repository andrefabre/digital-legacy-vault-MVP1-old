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
  type VaultCache,
} from '@vault/client-core'
import type { PublicTenantConfig, SessionUser, VaultDTO, VaultPayload } from '@vault/shared'

const TOKEN_KEY = 'dlv.session'
const CONFIG_KEY = 'dlv.config'
const OFFLINE_FLAG = 'dlv.offline.enabled'
const OFFLINE_VAULT = 'dlv.offline.vault'
const OFFLINE_USER = 'dlv.offline.user'

/**
 * Offline copy (opt-in per device). It stores exactly what the server returns for GET /api/vault:
 * ciphertext and wrapped keys. localStorage is per origin, so per tenant; it is also tied to the user
 * and cleared on sign-out or when the session is revoked.
 */
export const offline = {
  enabled: () => localStorage.getItem(OFFLINE_FLAG) === '1',
  enable(user: SessionUser) {
    localStorage.setItem(OFFLINE_FLAG, '1')
    localStorage.setItem(OFFLINE_USER, JSON.stringify(user))
    api.vaultCache = vaultCacheFor(user.id)
  },
  disable() {
    localStorage.removeItem(OFFLINE_FLAG)
    localStorage.removeItem(OFFLINE_VAULT)
    localStorage.removeItem(OFFLINE_USER)
    api.vaultCache = undefined
  },
  cachedUser(): SessionUser | null {
    try {
      return JSON.parse(localStorage.getItem(OFFLINE_USER) ?? 'null')
    } catch {
      return null
    }
  },
}

function vaultCacheFor(userId: string): VaultCache {
  // Re-checked on every use: another tab may have turned offline access off, and during a sign-in
  // or recovery for a different account this object can still be attached. Only this user's own
  // vault, while the flag is on, is ever read or written.
  const owner = () => {
    const u = offline.enabled() ? offline.cachedUser() : null
    return u && u.id === userId ? u : null
  }
  return {
    load() {
      try {
        const u = owner()
        const c = JSON.parse(localStorage.getItem(OFFLINE_VAULT) ?? 'null') as { userId: string; vault: VaultDTO } | null
        return u && c && c.userId === userId && c.vault.vaultId === u.vaultId ? c.vault : null
      } catch {
        return null
      }
    },
    save(vault) {
      const u = owner()
      if (u && vault.vaultId === u.vaultId) localStorage.setItem(OFFLINE_VAULT, JSON.stringify({ userId, vault }))
    },
    clear: () => localStorage.removeItem(OFFLINE_VAULT),
  }
}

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
    offline.disable()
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
        let cfg: PublicTenantConfig
        try {
          cfg = await getConfig(api)
          localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg))
        } catch (e) {
          const cached = localStorage.getItem(CONFIG_KEY)
          if (!(e instanceof ApiError && e.code === 'offline') || !cached) throw e
          cfg = JSON.parse(cached)
        }
        setConfig(cfg)
        applyTheme(cfg)
        const token = localStorage.getItem(TOKEN_KEY)
        if (token) {
          api.token = token
          try {
            const me = await api.get<{ user: SessionUser }>('/api/auth/me')
            setUser(me.user)
            if (offline.enabled()) offline.enable(me.user)
          } catch (e) {
            // Offline: keep the session and, if this device keeps an offline copy, open it read-only.
            const cachedUser = offline.enabled() ? offline.cachedUser() : null
            if (e instanceof ApiError && e.code === 'offline' && cachedUser) {
              api.vaultCache = vaultCacheFor(cachedUser.id)
              setUser(cachedUser)
            } else if (!(e instanceof ApiError && e.code === 'offline')) clearLocal()
          }
        }
      } catch (e) {
        setConfigError(e instanceof ApiError ? e.message : 'Could not reach the vault API. Is the server running (npm run dev)?')
      } finally {
        setBooting(false)
      }
    })()
  }, [clearLocal])

  // Back online: re-check the session (a revoked one gets a 401, which clears everything, including
  // the offline copy), then fetch the latest version so edits work again.
  useEffect(() => {
    if (!user) return
    const onOnline = async () => {
      try {
        await api.get('/api/auth/me')
        if (vault?.offline) setVault(await refreshVault(api, vault))
      } catch {
        /* 401 is handled by onUnauthorized; still offline is fine */
      }
    }
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [user, vault])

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
        // A different account on this device must not inherit the previous offline copy.
        if (offline.enabled() && offline.cachedUser()?.id !== u.id) offline.disable()
        if (offline.enabled()) offline.enable(u)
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
