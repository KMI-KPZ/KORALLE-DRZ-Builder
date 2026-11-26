import { User, UserManager, WebStorageStateStore } from 'oidc-client-ts'
import { create } from 'zustand'
import { API_BASE } from '../sim/client'
import { appUrl, loadAuthConfig, type AuthConfig } from './config'

/**
 * Login with Keycloak (Authorization Code + PKCE, public client), like the diary study app.
 *
 * Tokens live in sessionStorage (per tab, gone when the tab closes) and are renewed with the
 * refresh token shortly before they expire. API calls get the access token from `accessToken()`.
 */
export type AuthStatus = 'init' | 'disabled' | 'signedOut' | 'signedIn' | 'error'

export interface AuthUser {
  name: string
  username: string
  email?: string
}

export interface OrgAccess {
  slug: string
  name: string
  role: 'ADMIN' | 'MANAGER' | 'EMPLOYEE'
  /** False for organizations a platform admin can open without being a member. */
  member?: boolean
}

interface AuthStore {
  status: AuthStatus
  required: boolean
  user: AuthUser | null
  /** Organizations and roles from the backend; null while unknown or without backend. */
  organizations: OrgAccess[] | null
  /** Keycloak role `admin`: access to every organization, no membership needed. */
  platformAdmin: boolean
  error: string | null
  init: () => Promise<void>
  login: () => Promise<void>
  logout: () => Promise<void>
  /** The API rejected the token: show the login again. */
  expired: () => void
}

const RENEW_MARGIN_S = 30
const AUTO_LOGIN_KEY = 'koralle.auth.autoLogin'

let manager: UserManager | null = null
let initPromise: Promise<void> | null = null

function toAuthUser(user: User): AuthUser {
  const p = user.profile
  const username = (p.preferred_username as string | undefined) ?? p.sub
  return { name: (p.name as string | undefined) || username, username, email: p.email as string | undefined }
}

function createManager(config: AuthConfig): UserManager {
  const url = appUrl()
  return new UserManager({
    authority: config.issuer,
    client_id: config.clientId,
    redirect_uri: url,
    post_logout_redirect_uri: url,
    response_type: 'code',
    scope: 'openid profile email',
    automaticSilentRenew: true, // uses the refresh token, no iframe needed
    userStore: new WebStorageStateStore({ store: window.sessionStorage }),
    monitorSession: false,
  })
}

function isCallback(): boolean {
  const params = new URLSearchParams(window.location.search)
  return (params.has('code') || params.has('error')) && params.has('state')
}

/** Removes the OIDC parameters from the address bar and goes back to where the login started. */
function restoreUrl(target: unknown) {
  try {
    const back = typeof target === 'string' ? new URL(target) : new URL(appUrl())
    if (back.origin !== window.location.origin) return
    window.history.replaceState(null, '', back)
  } catch {
    // Address bar not writable (sandboxed preview).
  }
}

export const useAuthStore = create<AuthStore>()((set, get) => {
  const loadAccess = async (user: User) => {
    try {
      const res = await fetch(`${API_BASE}/api/auth/me/`, {
        headers: { Accept: 'application/json', Authorization: `Bearer ${user.access_token}` },
      })
      if (res.status === 401) {
        set({ error: 'Das Backend hat die Anmeldung nicht akzeptiert.' })
        return
      }
      if (!res.ok || !(res.headers.get('Content-Type') ?? '').includes('json')) return
      const me = (await res.json()) as { organizations?: OrgAccess[]; platformAdmin?: boolean }
      set({ organizations: me.organizations ?? [], platformAdmin: me.platformAdmin === true })
    } catch {
      // Backend not reachable: the Builder still works locally.
    }
  }

  const signedIn = (user: User) => {
    try {
      sessionStorage.removeItem(AUTO_LOGIN_KEY)
    } catch {
      // storage unavailable
    }
    const first = get().status !== 'signedIn'
    set({ status: 'signedIn', user: toAuthUser(user), error: null })
    if (first) void loadAccess(user)
  }

  const run = async () => {
    const config = await loadAuthConfig()
    if (!config) {
      set({ status: 'disabled' })
      return
    }
    manager = createManager(config)
    set({ required: config.required })

    try {
      await initialSignIn(manager)
    } finally {
      // Registered only now: during the callback the user is loaded before the address bar is
      // restored, and the app must not start with the callback URL (share links would be lost).
      manager.events.addUserLoaded(signedIn)
      manager.events.addUserSignedOut(() => set({ status: 'signedOut', user: null }))
      manager.events.addSilentRenewError(() => {
        // Refresh token expired (idle too long): sign in again.
        void manager?.removeUser()
        set({ status: 'signedOut', user: null, error: 'Die Sitzung ist abgelaufen. Bitte erneut anmelden.' })
      })
    }
    autoLoginForLink()
  }

  const initialSignIn = async (manager: UserManager) => {
    try {
      if (isCallback()) {
        const user = await manager.signinCallback()
        restoreUrl(user?.state)
        if (user) {
          signedIn(user)
          return
        }
      }
      const user = await manager.getUser()
      if (user && !user.expired) {
        signedIn(user)
        return
      }
      if (user?.refresh_token) {
        const renewed = await manager.signinSilent().catch(() => null)
        if (renewed) {
          signedIn(renewed)
          return
        }
      }
      await manager.removeUser()
      set({ status: 'signedOut', user: null })
    } catch (err) {
      restoreUrl(undefined)
      set({ status: 'error', error: err instanceof Error ? err.message : String(err) })
    }
  }

  /** A shared live link goes straight to the login and back to the session. */
  const autoLoginForLink = () => {
    if (get().status !== 'signedOut' || !get().required) return
    if (!new URLSearchParams(window.location.search).has('live')) return
    try {
      if (sessionStorage.getItem(AUTO_LOGIN_KEY)) return // tried once in this tab: show the button
      sessionStorage.setItem(AUTO_LOGIN_KEY, '1')
    } catch {
      return
    }
    void get().login()
  }

  return {
    status: 'init',
    required: true,
    user: null,
    organizations: null,
    platformAdmin: false,
    error: null,

    init: () => {
      // StrictMode mounts twice; the authorization code may only be redeemed once.
      initPromise ??= run()
      return initPromise
    },

    login: async () => {
      if (!manager) return
      set({ error: null })
      try {
        await manager.signinRedirect({ state: window.location.href })
      } catch (err) {
        set({ status: 'error', error: err instanceof Error ? err.message : String(err) })
      }
    },

    logout: async () => {
      if (!manager) return
      const user = await manager.getUser()
      await manager.removeUser()
      set({ status: 'signedOut', user: null, organizations: null, platformAdmin: false })
      // Ends the Keycloak session too, otherwise the next login would be silent.
      await manager.signoutRedirect({ id_token_hint: user?.id_token }).catch(() => undefined)
    },

    expired: () => {
      if (get().status !== 'signedIn') return
      void manager?.removeUser()
      set({ status: 'signedOut', user: null, error: 'Die Sitzung ist abgelaufen. Bitte erneut anmelden.' })
    },
  }
})

/** Current access token, renewed if it is about to expire; null without login. */
export async function accessToken(): Promise<string | null> {
  if (!manager) return null
  let user = await manager.getUser()
  if (!user) return null
  if ((user.expires_in ?? 0) < RENEW_MARGIN_S) {
    user = await manager.signinSilent().catch(() => null)
  }
  return user?.access_token ?? null
}
