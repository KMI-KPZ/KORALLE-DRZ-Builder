import { accessToken, useAuthStore } from '../auth/useAuthStore'
import type { ApiErrorBody, EngineInfo, LiveChange, LiveState, ResilienceCheck, RunSummary, SimProcess, SimRequest, SimRun, Study } from './contract'

/**
 * HTTP client for the simulation endpoints of the backend.
 *
 * Same origin by default (nginx or the Vite dev server proxy `/api`), or
 * `VITE_API_BASE` at build time. The client already polls runs that are
 * queued or running, so the Django/Celery version can answer with 202.
 */
export const API_BASE = ((import.meta.env.VITE_API_BASE as string | undefined) ?? '').replace(/\/$/, '')

const POLL_MS = 800
const RUN_TIMEOUT_MS = 10 * 60 * 1000
const REQUEST_TIMEOUT_MS = 120 * 1000

export class SimulationApiError extends Error {
  readonly status: number
  readonly code: string
  readonly details: ApiErrorBody['details']

  constructor(status: number, body: Partial<ApiErrorBody> | undefined, fallback: string) {
    super(body?.message ?? fallback)
    this.status = status
    this.code = body?.code ?? 'http_error'
    this.details = body?.details ?? []
  }
}

/** The service could not be reached at all (not started, wrong proxy, offline preview). */
export class SimulationOfflineError extends Error {}

/** Authorization header with the Keycloak access token, if signed in. */
export async function authHeaders(): Promise<Record<string, string>> {
  const token = await accessToken()
  return token ? { Authorization: `Bearer ${token}` } : {}
}

async function call(path: string, init: RequestInit = {}, timeout = REQUEST_TIMEOUT_MS): Promise<Response> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeout)
  let res: Response
  try {
    const auth = await authHeaders()
    res = await fetch(`${API_BASE}${path}`, {
      credentials: 'include',
      ...init,
      headers: { Accept: 'application/json', ...auth, ...(init.headers ?? {}) },
      signal: ctrl.signal,
    })
  } catch (err) {
    const aborted = err instanceof DOMException && err.name === 'AbortError'
    throw new SimulationOfflineError(aborted ? 'Zeitüberschreitung beim Simulationsdienst.' : 'Simulationsdienst nicht erreichbar.')
  } finally {
    clearTimeout(timer)
  }
  // A proxy without upstream answers 502/503/504; a static host without API answers HTML.
  if ([502, 503, 504].includes(res.status)) throw new SimulationOfflineError('Simulationsdienst nicht erreichbar.')
  if (res.status === 401) useAuthStore.getState().expired()
  if (!res.ok) {
    let body: { error?: ApiErrorBody } | undefined
    try {
      body = await res.json()
    } catch {
      body = undefined
    }
    if (!body?.error && res.status === 404) throw new SimulationOfflineError('Simulationsdienst nicht gefunden.')
    throw new SimulationApiError(res.status, body?.error, `Fehler ${res.status}`)
  }
  return res
}

async function json<T>(res: Response): Promise<T> {
  const type = res.headers.get('Content-Type') ?? ''
  if (!type.includes('json')) throw new SimulationOfflineError('Unerwartete Antwort, kein Simulationsdienst unter /api.')
  return (await res.json()) as T
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export const simulationClient = {
  async info(): Promise<EngineInfo> {
    return json<EngineInfo>(await call('/api/simulations/engine/', {}, 5000))
  },

  async run(org: string, request: SimRequest, onStatus?: (run: SimRun) => void): Promise<SimRun> {
    const res = await call(`/api/organizations/${encodeURIComponent(org)}/simulations/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    })
    let run = await json<SimRun>(res)
    const started = Date.now()
    while (run.status === 'queued' || run.status === 'running') {
      onStatus?.(run)
      if (Date.now() - started > RUN_TIMEOUT_MS) throw new Error('Der Lauf dauert länger als 10 Minuten.')
      await wait(POLL_MS)
      run = await json<SimRun>(await call(`/api/organizations/${encodeURIComponent(org)}/simulations/${run.id}/`))
    }
    if (run.status === 'failed') {
      throw new SimulationApiError(500, run.error, 'Der Lauf ist fehlgeschlagen.')
    }
    return run
  },

  runs: {
    base: (org: string) => `/api/organizations/${encodeURIComponent(org)}/simulations/`,
    async list(org: string, twin: string): Promise<RunSummary[]> {
      const res = await call(`${simulationClient.runs.base(org)}?twin=${encodeURIComponent(twin)}`)
      return (await json<{ results: RunSummary[] }>(res)).results
    },
    async get(org: string, id: string): Promise<SimRun> {
      return json<SimRun>(await call(`${simulationClient.runs.base(org)}${id}/`))
    },
    async share(org: string, id: string, visibility: 'private' | 'organization'): Promise<RunSummary> {
      return json<RunSummary>(
        await call(`${simulationClient.runs.base(org)}${id}/share/`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visibility }) }),
      )
    },
    async rename(org: string, id: string, label: string): Promise<SimRun> {
      return json<SimRun>(
        await call(`${simulationClient.runs.base(org)}${id}/`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label }) }),
      )
    },
    async remove(org: string, id: string): Promise<void> {
      await call(`${simulationClient.runs.base(org)}${id}/`, { method: 'DELETE' })
    },
  },

  studies: {
    base: (org: string) => `/api/organizations/${encodeURIComponent(org)}/simulations/studies/`,
    async list(org: string, twin: string): Promise<Study[]> {
      const res = await call(`${simulationClient.studies.base(org)}?twin=${encodeURIComponent(twin)}`)
      return (await json<{ results: Study[] }>(res)).results
    },
    async get(org: string, id: string): Promise<Study> {
      return json<Study>(await call(`${simulationClient.studies.base(org)}${id}/`))
    },
    async create(org: string, body: { twin: string; name: string; config: Study['config'] }): Promise<Study> {
      return json<Study>(await call(simulationClient.studies.base(org), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }))
    },
    async update(org: string, id: string, body: { name?: string; config?: Study['config'] }): Promise<Study> {
      return json<Study>(
        await call(`${simulationClient.studies.base(org)}${id}/`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      )
    },
    async share(org: string, id: string, visibility: 'private' | 'organization'): Promise<Study> {
      return json<Study>(
        await call(`${simulationClient.studies.base(org)}${id}/share/`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visibility }) }),
      )
    },
    async remove(org: string, id: string): Promise<void> {
      await call(`${simulationClient.studies.base(org)}${id}/`, { method: 'DELETE' })
    },
  },

  resilience: {
    base: (org: string) => `/api/organizations/${encodeURIComponent(org)}/simulations/resilience/`,
    async check(org: string, request: SimRequest): Promise<ResilienceCheck> {
      return json<ResilienceCheck>(
        await call(
          simulationClient.resilience.base(org),
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) },
          RUN_TIMEOUT_MS,
        ),
      )
    },
    async share(org: string, id: string, visibility: 'private' | 'organization'): Promise<ResilienceCheck> {
      return json<ResilienceCheck>(
        await call(`${simulationClient.resilience.base(org)}${id}/share/`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visibility }) }),
      )
    },
    async history(org: string, twin: string): Promise<ResilienceCheck[]> {
      const res = await call(`${simulationClient.resilience.base(org)}?twin=${encodeURIComponent(twin)}`)
      return (await json<{ results: ResilienceCheck[] }>(res)).results
    },
  },

  live: {
    base: (org: string) => `/api/organizations/${encodeURIComponent(org)}/simulations/live/`,
    async create(org: string, request: SimRequest & { live?: { speed: number; running?: boolean } }): Promise<LiveState> {
      return json<LiveState>(
        await call(simulationClient.live.base(org), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        }),
      )
    },
    async advance(org: string, id: string, until: number): Promise<LiveState> {
      return json<LiveState>(
        await call(`${simulationClient.live.base(org)}${id}/advance/`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ until }),
        }),
      )
    },
    async change(org: string, id: string, change: LiveChange): Promise<LiveState> {
      return json<LiveState>(
        await call(`${simulationClient.live.base(org)}${id}/changes/`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(change),
        }),
      )
    },
    async control(org: string, id: string, command: { action: 'pause' | 'resume' | 'speed'; speed?: number }): Promise<LiveState> {
      return json<LiveState>(
        await call(`${simulationClient.live.base(org)}${id}/control/`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(command),
        }),
      )
    },
    async get(org: string, id: string): Promise<LiveState> {
      return json<LiveState>(await call(`${simulationClient.live.base(org)}${id}/`))
    },
    streamUrl: (org: string, id: string) => `${API_BASE}${simulationClient.live.base(org)}${id}/stream/`,
    async remove(org: string, id: string): Promise<void> {
      try {
        await call(`${simulationClient.live.base(org)}${id}/`, { method: 'DELETE' })
      } catch {
        // An expired session is gone anyway.
      }
    },
  },

  async exportBpmn(org: string, process: SimProcess, name: string): Promise<Blob> {
    const res = await call(`/api/organizations/${encodeURIComponent(org)}/simulations/bpmn/export/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/xml' },
      body: JSON.stringify({ process, name }),
    })
    return res.blob()
  },
}
