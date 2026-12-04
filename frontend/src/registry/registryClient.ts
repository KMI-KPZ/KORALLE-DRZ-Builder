import { API_BASE, authHeaders } from '../sim/client'
import { TwinApiError } from '../workspace/twinClient'
import type { VersionChanges } from '../workspace/twinClient'

/** Registry API (apps.registry): releases of DRZ components and the DRZ instances that run them. */

/** Model; scenarios of one model; evaluation profile (statistics and resilience rules, for every model). */
export type ReleaseKind = 'model' | 'scenarios' | 'profile'

export const KIND_LABEL: Record<ReleaseKind, string> = { model: 'Modell', scenarios: 'Szenarien', profile: 'Bewertungsprofil' }

/** Part of a study configuration ({simulation, resilience}); profiles come with their payload. */
export interface ConfigPart {
  simulation?: Record<string, unknown>
  resilience?: Record<string, unknown>
}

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
  /** Numbers count per series: the twin for models and scenarios, the name for profiles. */
  series: string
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
  payload?: ConfigPart | Record<string, unknown>
  /** Set when releasing found nothing new; the release is the newest one of the series. */
  unchanged?: boolean
}

export interface Activation {
  id: string
  seq: number
  modelRelease: Release
  scenarioRelease: Release | null
  profileRelease: Release | null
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

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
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
  if (res.status === 204) return undefined as T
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
  releaseScenarios: (org: string, study: string, opts: { name?: string; note?: string } = {}) =>
    request<Release>(`${base(org)}releases/`, post({ kind: 'scenarios', study, ...opts })),
  releaseProfile: (org: string, study: string, opts: { profile?: string; note?: string } = {}) =>
    request<Release>(`${base(org)}releases/`, post({ kind: 'profile', study, ...opts })),
  compatibility: (org: string, scenarios: string, model: string) =>
    request<{ sameModel: boolean; issues: string[] }>(`${base(org)}releases/${scenarios}/compatibility/?model=${encodeURIComponent(model)}`),
  compare: (org: string, id: string, against?: string) =>
    request<Comparison>(`${base(org)}releases/${id}/compare/${against ? `?against=${encodeURIComponent(against)}` : ''}`),
  archive: (org: string, id: string, archived: boolean) => request<Release>(`${base(org)}releases/${id}/archive/`, post({ archived })),
  drz: (org: string) => request<{ results: Drz[] }>(`${base(org)}drz/`).then((r) => r.results),
  activate: (org: string, drz: string, body: { modelRelease: string; scenarioRelease?: string | null; profileRelease?: string | null; note?: string }) =>
    request<Drz>(`${base(org)}drz/${drz}/activate/`, post(body)),
  history: (org: string, drz: string) => request<{ results: Activation[] }>(`${base(org)}drz/${drz}/history/`).then((r) => r.results),
  rollback: (org: string, drz: string, activation: string) => request<Drz>(`${base(org)}drz/${drz}/rollback/`, post({ activation })),
}
