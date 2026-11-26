import { API_BASE } from '../sim/client'

/**
 * Login settings (Keycloak, OpenID Connect).
 *
 * Build-time values win (`VITE_AUTH_ISSUER`, `VITE_AUTH_CLIENT_ID`); otherwise the
 * backend announces them at /api/auth/config/. Without either, the Builder runs
 * without login (engine dev server, offline preview).
 */
export interface AuthConfig {
  issuer: string
  clientId: string
  /** The app shows nothing but the login until the user is signed in. */
  required: boolean
}

const env = import.meta.env as Record<string, string | undefined>

export function configFromEnv(values: Record<string, string | undefined> = env): AuthConfig | null | undefined {
  if (values.VITE_AUTH === 'off') return null
  const issuer = values.VITE_AUTH_ISSUER?.trim().replace(/\/$/, '')
  const clientId = values.VITE_AUTH_CLIENT_ID?.trim()
  if (!issuer || !clientId) return undefined // not set: ask the backend
  return { issuer, clientId, required: values.VITE_AUTH_REQUIRED !== 'false' }
}

interface ServerConfig {
  enabled?: boolean
  required?: boolean
  issuer?: string | null
  clientId?: string | null
}

export async function loadAuthConfig(): Promise<AuthConfig | null> {
  const fromEnv = configFromEnv()
  if (fromEnv !== undefined) return fromEnv
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 4000)
  try {
    const res = await fetch(`${API_BASE}/api/auth/config/`, { headers: { Accept: 'application/json' }, signal: ctrl.signal })
    if (!res.ok || !(res.headers.get('Content-Type') ?? '').includes('json')) return null
    const data = (await res.json()) as ServerConfig
    if (!data.enabled || !data.issuer || !data.clientId) return null
    return { issuer: data.issuer.replace(/\/$/, ''), clientId: data.clientId, required: data.required !== false }
  } catch {
    // No backend with login (engine dev server, static preview): run without.
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** Address the identity provider sends the user back to: this page without query and hash. */
export function appUrl(location: Pick<Location, 'origin' | 'pathname'> = window.location): string {
  return `${location.origin}${location.pathname.replace(/index\.html$/, '')}`
}
