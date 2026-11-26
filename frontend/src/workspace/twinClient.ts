import type { KoralleModel } from '../model/types'
import { API_BASE, authHeaders } from '../sim/client'

/** Twin API of the backend: the organization's saved model, validated by Pydantic on the server. */
export interface TwinSummary {
  id: string
  name: string
  revision: number
  updated_at: string
  updated_by: string | null
}

export interface TwinDetail extends TwinSummary {
  model: KoralleModel
}

export interface ApiErrorDetail {
  path: string
  message: string
}

export interface ChangeGroup {
  count: number
  names: string[]
}

export interface VersionChanges {
  created?: boolean
  nodes?: number | Partial<Record<'added' | 'removed' | 'changed' | 'moved', ChangeGroup>>
  edges?: number | Partial<Record<'added' | 'removed' | 'changed', ChangeGroup>>
}

export interface TwinVersion {
  revision: number
  saved_by: string | null
  saved_at: string
  started_at: string
  note: string
  changes: VersionChanges
  nodes: number
}

export class TwinApiError extends Error {
  readonly status: number
  readonly code: string
  readonly details: ApiErrorDetail[]

  constructor(status: number, code: string, message: string, details: ApiErrorDetail[] = []) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(await authHeaders()), ...(init.headers ?? {}) },
  })
  if (!res.ok) {
    let body: { error?: { code?: string; message?: string; details?: ApiErrorDetail[] }; detail?: string } = {}
    try {
      body = await res.json()
    } catch {
      // not JSON
    }
    const err = body.error
    throw new TwinApiError(res.status, err?.code ?? 'http_error', err?.message ?? body.detail ?? `HTTP ${res.status}`, err?.details ?? [])
  }
  return (await res.json()) as T
}

const base = (org: string) => `/api/organizations/${encodeURIComponent(org)}/twins/`

export const twinClient = {
  list: (org: string) => request<{ results: TwinSummary[] }>(base(org)).then((r) => r.results),
  get: (org: string, id: string) => request<TwinDetail>(`${base(org)}${id}/`),
  create: (org: string, name: string, model: KoralleModel) =>
    request<TwinDetail>(base(org), { method: 'POST', body: JSON.stringify({ name, model }) }),
  versions: (org: string, id: string) =>
    request<{ results: TwinVersion[] }>(`${base(org)}${id}/versions/`).then((r) => r.results),
  /** Saves an earlier version as the newest; `current` is the revision the editor shows. */
  restore: (org: string, id: string, revision: number, current: number) =>
    request<TwinDetail>(`${base(org)}${id}/versions/${revision}/restore/`, {
      method: 'POST',
      body: JSON.stringify({ revision: current }),
    }),
  /** `revision`: the revision the edit is based on; omit to overwrite whatever is saved. */
  save: (org: string, id: string, model: KoralleModel, revision?: number) =>
    request<TwinDetail>(`${base(org)}${id}/`, {
      method: 'PUT',
      body: JSON.stringify(revision === undefined ? { model } : { model, revision }),
    }),
}
