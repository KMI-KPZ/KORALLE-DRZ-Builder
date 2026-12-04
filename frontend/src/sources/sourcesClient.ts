import { request } from '../registry/registryClient'
import { API_BASE, authHeaders } from '../sim/client'
import { TwinApiError } from '../workspace/twinClient'

/** Data sources of the organization (apps.data_sources): connection, mapping, imports, identifier catalog. */

export interface IngestReport {
  read: number
  written: number
  duplicates: number
  skipped: Record<string, number>
  unmatched: { ref: string; count: number }[]
  unmatchedTotal: number
  signals: Record<string, number>
  assets: number
  from: string | null
  to: string | null
  preview?: { time: string; signal: string; value: number | null; text: string; asset: string | null; ref: string }[]
}

export interface DataSource {
  id: string
  name: string
  kind: string
  config: { connector?: Record<string, unknown>; mapping?: Record<string, unknown> }
  drz: string | null
  enabled: boolean
  hasToken: boolean
  last_import_at: string | null
  last_report: Partial<IngestReport>
}

export interface SourceMeta {
  connectors: { kind: string; label: string; mode: string }[]
  presets: { id: string; label: string; kind: string }[]
}

/** An identifier a source has delivered (catalog). */
export interface SourceRef {
  source: string
  sourceName: string
  scheme: string
  value: string
  label: string
  count: number
  lastSeen: string | null
}

export interface LinkSuggestion extends SourceRef {
  node: string
  nodeLabel: string
  score: number
}

const base = (org: string) => `/api/organizations/${encodeURIComponent(org)}/data-sources/`
const json = (method: string, body?: unknown): RequestInit => ({ method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })

/** Uploads go as multipart, so they do not use the JSON helper. */
async function upload<T>(path: string, file: File): Promise<T> {
  const form = new FormData()
  form.append('file', file)
  const res = await fetch(`${API_BASE}${path}`, { method: 'POST', body: form, headers: { Accept: 'application/json', ...(await authHeaders()) } })
  const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } } & T
  if (!res.ok) throw new TwinApiError(res.status, body.error?.code ?? 'http_error', body.error?.message ?? `HTTP ${res.status}`)
  return body
}

type GraphPart = { nodes: unknown[]; edges: unknown[] }

export const sourcesClient = {
  list: (org: string) => request<{ results: DataSource[] }>(base(org)).then((r) => r.results),
  meta: (org: string) => request<SourceMeta>(`${base(org)}meta/`),
  create: (org: string, body: { name: string; preset?: string; kind?: string; config?: DataSource['config']; drz?: string | null }) =>
    request<DataSource>(base(org), json('POST', body)),
  update: (org: string, id: string, body: Partial<Pick<DataSource, 'name' | 'config' | 'drz' | 'enabled'>>) => request<DataSource>(`${base(org)}${id}/`, json('PATCH', body)),
  remove: (org: string, id: string) => request<void>(`${base(org)}${id}/`, json('DELETE')),
  upload: (org: string, id: string, file: File) => upload<IngestReport>(`${base(org)}${id}/upload/`, file),
  test: (org: string, id: string, file: File) => upload<IngestReport>(`${base(org)}${id}/test/`, file),
  token: (org: string, id: string) => request<{ token: string; header: string; url: string }>(`${base(org)}${id}/token/`, json('POST')),
  refs: (org: string, query: { source?: string; q?: string }) => {
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v) as [string, string][]).toString()
    return request<{ results: SourceRef[] }>(`${base(org)}refs/${q ? `?${q}` : ''}`).then((r) => r.results)
  },
  suggestions: (org: string, body: GraphPart & { node?: string; source?: string }) =>
    request<{ results: LinkSuggestion[] }>(`${base(org)}suggestions/`, json('POST', body)).then((r) => r.results),
}
