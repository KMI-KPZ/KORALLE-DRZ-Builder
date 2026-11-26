import { API_BASE, authHeaders } from '../sim/client'
import { TwinApiError } from '../workspace/twinClient'
import type { VersionChanges } from '../workspace/twinClient'

/** Registry API (apps.registry): releases of DRZ components and the DRZ instances that run them. */

export type ReleaseKind = 'model' | 'config'

export interface ConfigChanges {
  created?: boolean
  scenarios?: number | Partial<Record<'added' | 'removed' | 'changed', { count: number; names: string[] }>>
  settings?: { count: number; names: string[] }
  resilience?: { count: number; names: string[] }
}

export interface Release {
  id: string
  kind: ReleaseKind
  twin: string | null
  seriesName: string
  number: number
  name: string
  note: string
  twinRevision: number | null
  study: string | null
  summary: { changes?: VersionChanges & ConfigChanges; nodes?: number; edges?: number; scenarios?: number; study?: string }
  status: 'released' | 'archived'
  createdBy: string | null
  createdAt: string
  active: boolean
}

export interface Activation {
  id: string
  seq: number
  modelRelease: Release
  configRelease: Release | null
  engineVersion: string
  note: string
  rollbackOf: number | null
  activatedBy: string | null
  activatedAt: string
}

export interface Drz {
  id: string
  name: string
  description: string
  current: Activation | null
  /** How far the published model has moved on since the active release. */
  modelState?: { twinRevision: number; behind: boolean; changes: VersionChanges }
}

export interface Comparison {
  from: Release
  to: Partial<Release> & { current?: boolean; twinRevision?: number }
  changes: VersionChanges & ConfigChanges
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(await authHeaders()), ...(init.headers ?? {}) },
  })
  if (!res.ok) {
    let body: { error?: { code?: string; message?: string }; detail?: string } = {}
    try {
      body = await res.json()
    } catch {
      // not JSON
    }
    throw new TwinApiError(res.status, body.error?.code ?? 'http_error', body.error?.message ?? body.detail ?? `HTTP ${res.status}`)
  }
  return (await res.json()) as T
}

const base = (org: string) => `/api/organizations/${encodeURIComponent(org)}/registry/`
const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) })

export const registryClient = {
  releases: (org: string, query: { kind?: ReleaseKind; twin?: string } = {}) => {
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v) as [string, string][]).toString()
    return request<{ results: Release[] }>(`${base(org)}releases/${q ? `?${q}` : ''}`).then((r) => r.results)
  },
  releaseModel: (org: string, twin: string, opts: { revision?: number; name?: string; note?: string } = {}) =>
    request<Release>(`${base(org)}releases/`, post({ kind: 'model', twin, ...opts })),
  releaseConfig: (org: string, study: string, opts: { name?: string; note?: string } = {}) =>
    request<Release>(`${base(org)}releases/`, post({ kind: 'config', study, ...opts })),
  compare: (org: string, id: string, against?: string) =>
    request<Comparison>(`${base(org)}releases/${id}/compare/${against ? `?against=${encodeURIComponent(against)}` : ''}`),
  archive: (org: string, id: string, archived: boolean) => request<Release>(`${base(org)}releases/${id}/archive/`, post({ archived })),
  drz: (org: string) => request<{ results: Drz[] }>(`${base(org)}drz/`).then((r) => r.results),
  activate: (org: string, drz: string, body: { modelRelease: string; configRelease?: string | null; note?: string }) =>
    request<Drz>(`${base(org)}drz/${drz}/activate/`, post(body)),
  history: (org: string, drz: string) => request<{ results: Activation[] }>(`${base(org)}drz/${drz}/history/`).then((r) => r.results),
  rollback: (org: string, drz: string, activation: string) => request<Drz>(`${base(org)}drz/${drz}/rollback/`, post({ activation })),
}
