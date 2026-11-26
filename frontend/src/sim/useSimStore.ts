import { create } from 'zustand'
import { useWorkspaceStore } from '../workspace/useWorkspaceStore'
import { newId } from '../model/ids'
import type { Assumptions } from './buildProcess'
import { SimulationApiError, SimulationOfflineError, simulationClient } from './client'
import {
  CONTRACT,
  type EngineInfo,
  type SimLogic,
  type SimOverride,
  type SimParamChange,
  type SimProcess,
  type RunSummary,
  type SimRequest,
  type SimRun,
  type SimScenario,
} from './contract'

/**
 * State of the simulation view: configuration (persisted per organisation in
 * the browser), connection to the engine and the runs of this session.
 * Run results are not stored in the browser; the backend keeps them.
 */

export type ChangeKind = 'downtime' | 'time' | 'capacity' | 'failChance' | 'param'

export interface ChangeDraft {
  id: string
  moduleId: string
  kind: ChangeKind
  /** downtime: start and duration in minutes */
  start?: number
  duration?: number
  /** time in s, capacity, failChance in %, param: new parameter value */
  value?: number
  /** param: parameter key of the node logic */
  key?: string
}

export interface ScenarioDraft {
  id: string
  label: string
  changes: ChangeDraft[]
  /** Switched off scenarios stay in the list but are not run. */
  enabled?: boolean
}

export interface SimConfig {
  startId: string | null
  endId: string | null
  useAssumptions: boolean
  assumptions: Assumptions
  parts: number
  interarrival: number
  arrival: 'fixed' | 'exponential'
  replications: number
  seed: number
  scenarios: ScenarioDraft[]
}

export const DEFAULT_CONFIG: SimConfig = {
  startId: null,
  endId: null,
  useAssumptions: true,
  assumptions: { time: 90, capacity: 1, bufferCapacity: 20 },
  parts: 200,
  interarrival: 90,
  arrival: 'fixed',
  replications: 10,
  seed: 1,
  scenarios: [],
}

export const CHANGE_LABELS: Record<ChangeKind, string> = {
  downtime: 'Stillstand',
  time: 'Zeit',
  capacity: 'Plätze',
  failChance: 'Nacharbeit',
  param: 'Parameter',
}

export type EngineState =
  | { status: 'unknown' | 'checking' }
  | { status: 'online'; info: EngineInfo }
  | { status: 'offline'; message: string }

export interface RunEntry {
  run: SimRun
  /** Request that produced the run (for re-export and comparison). */
  request: SimRequest
  /** Assumed values were used for these modules. */
  assumed: string[]
}

interface SimState {
  config: SimConfig
  orgId: string | null
  engine: EngineState
  running: boolean
  runError: { message: string; details: string[] } | null
  runs: RunEntry[]
  activeRunId: string | null
  activeScenarioId: string | null
  /** Saved runs of the open model the user may see (own and shared), newest first. */
  history: RunSummary[]
  loadHistory: (orgId: string, twinId: string) => Promise<void>
  /** Loads a saved run (e.g. from the list or a link) and shows it. */
  openRun: (orgId: string, runId: string) => Promise<void>
  shareRun: (orgId: string, runId: string, visibility: 'private' | 'organization') => Promise<void>
  /** Replaces the editable configuration (e.g. from a saved study). */
  replaceConfig: (config: Partial<SimConfig>) => void

  load: (orgId: string) => void
  setConfig: (patch: Partial<SimConfig>) => void
  addScenario: () => string
  updateScenario: (id: string, patch: Partial<Omit<ScenarioDraft, 'id'>>) => void
  removeScenario: (id: string) => void
  duplicateScenario: (id: string) => void
  addChange: (scenarioId: string, change: Omit<ChangeDraft, 'id'>) => void
  updateChange: (scenarioId: string, changeId: string, patch: Partial<ChangeDraft>) => void
  removeChange: (scenarioId: string, changeId: string) => void
  checkEngine: () => Promise<void>
  run: (orgId: string, schemaVersion: string, process: SimProcess, assumed: string[], label: string, logic?: SimLogic) => Promise<void>
  setActiveRun: (id: string) => void
  setActiveScenario: (id: string) => void
}

const MAX_RUNS = 8
const storageKey = (org: string) => `koralle.sim.config.v1.${org}`

function readConfig(org: string): SimConfig {
  try {
    const raw = globalThis.localStorage?.getItem(storageKey(org))
    if (!raw) return DEFAULT_CONFIG
    const parsed = JSON.parse(raw) as Partial<SimConfig>
    return {
      ...DEFAULT_CONFIG,
      ...parsed,
      assumptions: { ...DEFAULT_CONFIG.assumptions, ...(parsed.assumptions ?? {}) },
      scenarios: Array.isArray(parsed.scenarios) ? parsed.scenarios : [],
    }
  } catch {
    return DEFAULT_CONFIG
  }
}

function writeConfig(org: string | null, config: SimConfig) {
  if (!org) return
  try {
    globalThis.localStorage?.setItem(storageKey(org), JSON.stringify(config))
  } catch {
    // Browser storage can be unavailable; the configuration then lives for this session only.
  }
}

/**
 * Turns the scenario drafts into contract scenarios. Changes on modules outside the chain are skipped,
 * parameter changes need the parameter in the logic (`nodeId.key`).
 */
export function toScenarios(drafts: ScenarioDraft[], taskIds: Set<string>, logicParams: Set<string> = new Set()): SimScenario[] {
  const base: SimScenario = { id: 'base', label: 'Basis', overrides: [] }
  return [
    base,
    ...drafts.filter((d) => d.enabled !== false).map((d) => {
      const overrides: SimOverride[] = []
      const params: SimParamChange[] = []
      for (const c of d.changes) {
        if (c.kind === 'param') {
          if (c.key && logicParams.has(`${c.moduleId}.${c.key}`) && c.value !== undefined && Number.isFinite(c.value)) {
            params.push({ node: c.moduleId, key: c.key, value: c.value })
          }
          continue
        }
        if (!taskIds.has(c.moduleId)) continue
        if (c.kind === 'downtime') {
          if (c.duration === undefined || c.duration <= 0) continue
          overrides.push({ task: c.moduleId, downtimes: [{ start: Math.max(0, c.start ?? 0) * 60, duration: c.duration * 60 }] })
        } else if (c.value !== undefined && Number.isFinite(c.value)) {
          if (c.kind === 'time') overrides.push({ task: c.moduleId, time: Math.max(0, c.value) })
          if (c.kind === 'capacity') overrides.push({ task: c.moduleId, capacity: Math.max(1, Math.round(c.value)) })
          if (c.kind === 'failChance') overrides.push({ task: c.moduleId, failChance: Math.min(0.99, Math.max(0, c.value / 100)) })
        }
      }
      return { id: d.id, label: d.label || 'Szenario', overrides, ...(params.length > 0 ? { params } : {}) }
    }),
  ]
}

export const useSimStore = create<SimState>()((set, get) => {
  const patchConfig = (fn: (c: SimConfig) => SimConfig) => {
    const config = fn(get().config)
    set({ config })
    writeConfig(get().orgId, config)
  }
  const patchScenario = (id: string, fn: (s: ScenarioDraft) => ScenarioDraft) =>
    patchConfig((c) => ({ ...c, scenarios: c.scenarios.map((s) => (s.id === id ? fn(s) : s)) }))

  return {
    config: DEFAULT_CONFIG,
    orgId: null,
    engine: { status: 'unknown' },
    running: false,
    runError: null,
    runs: [],
    activeRunId: null,
    activeScenarioId: null,
    history: [],

    load: (orgId) => {
      if (get().orgId === orgId) return
      set({ orgId, config: readConfig(orgId), runs: [], history: [], activeRunId: null, activeScenarioId: null, runError: null })
    },

    loadHistory: async (orgId, twinId) => {
      try {
        set({ history: await simulationClient.runs.list(orgId, twinId) })
      } catch {
        set({ history: [] }) // dev server without persistence, offline
      }
    },

    openRun: async (orgId, runId) => {
      const existing = get().runs.find((r) => r.run.id === runId)
      if (existing) return get().setActiveRun(runId)
      try {
        const run = await simulationClient.runs.get(orgId, runId)
        const request = run.request ?? ({ contract: CONTRACT, process: { tasks: [], flows: [] }, settings: { parts: 0, interarrival: 1, replications: 1, seed: 1 }, scenarios: [] } as SimRequest)
        const assumed = Array.isArray(request.model?.assumedModules) ? (request.model.assumedModules as string[]) : []
        set({ runs: [{ run, request, assumed }, ...get().runs].slice(0, MAX_RUNS) })
        get().setActiveRun(runId)
      } catch (err) {
        set({ runError: { message: err instanceof Error ? err.message : String(err), details: [] } })
      }
    },

    shareRun: async (orgId, runId, visibility) => {
      try {
        const s = await simulationClient.runs.share(orgId, runId, visibility)
        set({
          history: get().history.map((h) => (h.id === runId ? { ...h, ...s } : h)),
          runs: get().runs.map((r) => (r.run.id === runId ? { ...r, run: { ...r.run, visibility: s.visibility, canShare: s.canShare, canEdit: s.canEdit } } : r)),
        })
      } catch (err) {
        set({ runError: { message: err instanceof Error ? err.message : String(err), details: [] } })
      }
    },

    replaceConfig: (config) => patchConfig((c) => ({ ...DEFAULT_CONFIG, ...c, ...config, assumptions: { ...DEFAULT_CONFIG.assumptions, ...(config.assumptions ?? c.assumptions) } })),

    setConfig: (patch) => patchConfig((c) => ({ ...c, ...patch })),

    addScenario: () => {
      const id = newId('s')
      const n = get().config.scenarios.length + 1
      patchConfig((c) => ({ ...c, scenarios: [...c.scenarios, { id, label: `Szenario ${n}`, changes: [] }] }))
      return id
    },
    updateScenario: (id, patch) => patchScenario(id, (s) => ({ ...s, ...patch })),
    removeScenario: (id) => patchConfig((c) => ({ ...c, scenarios: c.scenarios.filter((s) => s.id !== id) })),
    duplicateScenario: (id) =>
      patchConfig((c) => {
        const i = c.scenarios.findIndex((s) => s.id === id)
        if (i < 0) return c
        const src = c.scenarios[i]
        const copy: ScenarioDraft = { ...src, id: newId('s'), label: `${src.label} (Kopie)`, changes: src.changes.map((ch) => ({ ...ch, id: newId('c') })) }
        return { ...c, scenarios: [...c.scenarios.slice(0, i + 1), copy, ...c.scenarios.slice(i + 1)] }
      }),
    addChange: (scenarioId, change) =>
      patchScenario(scenarioId, (s) => ({ ...s, changes: [...s.changes, { ...change, id: newId('c') }] })),
    updateChange: (scenarioId, changeId, patch) =>
      patchScenario(scenarioId, (s) => ({ ...s, changes: s.changes.map((c) => (c.id === changeId ? { ...c, ...patch } : c)) })),
    removeChange: (scenarioId, changeId) =>
      patchScenario(scenarioId, (s) => ({ ...s, changes: s.changes.filter((c) => c.id !== changeId) })),

    checkEngine: async () => {
      if (get().engine.status === 'checking') return
      set({ engine: { status: 'checking' } })
      try {
        const info = await simulationClient.info()
        set({ engine: { status: 'online', info } })
      } catch (err) {
        set({ engine: { status: 'offline', message: err instanceof Error ? err.message : String(err) } })
      }
    },

    run: async (orgId, schemaVersion, process, assumed, label, logic) => {
      const { config } = get()
      const taskIds = new Set(process.tasks.map((t) => t.id))
      const logicParams = new Set(logic?.nodes.flatMap((n) => Object.keys(n.params).map((k) => `${n.id}.${k}`)) ?? [])
      const request: SimRequest = {
        contract: CONTRACT,
        label,
        model: { organization: orgId, schemaVersion, assumedModules: assumed },
        process,
        settings: {
          parts: config.parts,
          interarrival: config.interarrival,
          arrival: config.arrival,
          replications: config.replications,
          seed: config.seed,
        },
        scenarios: toScenarios(config.scenarios, taskIds, logicParams),
        ...(logic ? { logic } : {}),
        ...savedTwin(),
      }
      set({ running: true, runError: null })
      try {
        const run = await simulationClient.run(orgId, request)
        const entry: RunEntry = { run, request, assumed }
        const prevScenario = get().activeScenarioId
        const scenarioIds = run.result?.scenarios.map((s) => s.id) ?? []
        const summary: RunSummary = {
          id: run.id,
          status: run.status,
          label: run.label,
          twin: run.twin ?? null,
          twinRevision: run.twinRevision,
          createdAt: run.createdAt,
          finishedAt: run.finishedAt,
          visibility: run.visibility,
          mine: run.mine ?? true,
          canShare: run.canShare,
          canEdit: run.canEdit,
          canDelete: run.canDelete,
          scenarios: (run.result?.scenarios ?? []).map((s) => ({ id: s.id, label: s.label, throughputPerHour: s.kpis.throughputPerHour.mean, leadTime: s.kpis.leadTime.mean })),
        }
        set({
          history: run.twin ? [summary, ...get().history.filter((h) => h.id !== run.id)] : get().history,
          runs: [entry, ...get().runs].slice(0, MAX_RUNS),
          activeRunId: run.id,
          activeScenarioId: prevScenario && scenarioIds.includes(prevScenario) ? prevScenario : (scenarioIds[0] ?? null),
          running: false,
        })
      } catch (err) {
        if (err instanceof SimulationOfflineError) {
          set({ engine: { status: 'offline', message: err.message } })
        }
        const details = err instanceof SimulationApiError ? err.details.map((d) => `${d.path}: ${d.message}`) : []
        set({ running: false, runError: { message: err instanceof Error ? err.message : String(err), details } })
      }
    },

    setActiveRun: (id) => {
      const entry = get().runs.find((r) => r.run.id === id)
      const ids = entry?.run.result?.scenarios.map((s) => s.id) ?? []
      const current = get().activeScenarioId
      set({ activeRunId: id, activeScenarioId: current && ids.includes(current) ? current : (ids[0] ?? null) })
    },
    setActiveScenario: (id) => set({ activeScenarioId: id }),
  }
})

/** The run shown in the panel and on the canvas. */
export function activeRun(state: Pick<SimState, 'runs' | 'activeRunId'>): RunEntry | undefined {
  return state.runs.find((r) => r.run.id === state.activeRunId) ?? state.runs[0]
}

/**
 * Link the run to the open model. A run on unpublished draft changes is marked as such: it belongs to the model
 * (and is listed with it) but not to a published revision.
 */
export function savedTwin(): { twin?: string; draft?: boolean } {
  const ws = useWorkspaceStore.getState()
  if (!ws.twin) return {}
  if (ws.draft || (ws.sync === 'dirty' && ws.twin.visibility === 'organization')) return { twin: ws.twin.id, draft: true }
  return ws.sync === 'saved' || ws.sync === 'readonly' ? { twin: ws.twin.id } : {}
}
