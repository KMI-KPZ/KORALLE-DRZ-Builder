import { create } from 'zustand'
import { SimulationApiError, SimulationOfflineError, simulationClient } from './client'
import { CONTRACT, type ResilienceCheck, type ResilienceConfig, type ResilienceResult, type SimLogic, type SimProcess } from './contract'
import { savedTwin, useSimStore } from './useSimStore'

/**
 * Resilience check: weak points of the chain, stress tests and a score from 0 to 100, computed by the engine
 * (`engine/resilience.py`). The settings live per organization in the browser; the backend stores each check
 * with the twin revision it was made for, so versions can be compared.
 */

/** Same defaults as the engine; only values that differ are sent. */
export const DEFAULT_RESILIENCE: ResilienceConfig = {
  disruptionMinutes: 120,
  disruptionStartMinutes: 60,
  observeHours: 8,
  stressTests: 3,
  replications: 5,
  targets: [],
  reserveWarning: 0.15,
  reserveCritical: 0.05,
  targetReserve: 0.2,
  failWarning: 0.05,
  recoveryTargetFactor: 3,
  recoveryTolerance: 0.05,
  bufferDistance: 3,
  downstreamFill: 0.5,
  weights: { redundancy: 30, buffers: 20, reserve: 20, recovery: 30 },
  bands: { good: 75, medium: 50 },
  severity: { critical: 0.7, high: 0.45, medium: 0.2 },
}

type Status = 'idle' | 'running' | 'error'

interface ResilienceState {
  orgId: string | null
  config: ResilienceConfig
  status: Status
  error: { message: string; details: string[] } | null
  result: ResilienceResult | null
  /** Process and settings the result was computed for (to tell when it is out of date). */
  fingerprint: string | null
  check: ResilienceCheck | null
  /** Earlier checks of the saved twin, newest first. */
  history: ResilienceCheck[]
  load: (orgId: string) => void
  setConfig: (patch: Partial<ResilienceConfig>) => void
  resetConfig: () => void
  run: (orgId: string, schemaVersion: string, process: SimProcess, label: string, logic?: SimLogic) => Promise<void>
  loadHistory: (orgId: string, twinId: string) => Promise<void>
  share: (orgId: string, visibility: 'private' | 'organization') => Promise<void>
}

const storageKey = (org: string) => `koralle.resilience.config.v1.${org}`

function readConfig(org: string): ResilienceConfig {
  try {
    const raw = globalThis.localStorage?.getItem(storageKey(org))
    if (!raw) return DEFAULT_RESILIENCE
    const p = JSON.parse(raw) as Partial<ResilienceConfig>
    return {
      ...DEFAULT_RESILIENCE,
      ...p,
      weights: { ...DEFAULT_RESILIENCE.weights, ...(p.weights ?? {}) },
      bands: { ...DEFAULT_RESILIENCE.bands, ...(p.bands ?? {}) },
      severity: { ...DEFAULT_RESILIENCE.severity, ...(p.severity ?? {}) },
      targets: Array.isArray(p.targets) ? p.targets.filter((t) => typeof t === 'string') : [],
    }
  } catch {
    return DEFAULT_RESILIENCE
  }
}

function writeConfig(org: string | null, config: ResilienceConfig) {
  if (!org) return
  try {
    globalThis.localStorage?.setItem(storageKey(org), JSON.stringify(config))
  } catch {
    // Browser storage unavailable: the settings live for this session only.
  }
}

/** Identifies what a check was computed from; a different value means the result is out of date. */
export function fingerprintOf(process: SimProcess | null, interarrival: number, arrival: string, config: ResilienceConfig): string {
  return JSON.stringify([process, interarrival, arrival, config])
}

export const useResilienceStore = create<ResilienceState>()((set, get) => ({
  orgId: null,
  config: DEFAULT_RESILIENCE,
  status: 'idle',
  error: null,
  result: null,
  fingerprint: null,
  check: null,
  history: [],

  load: (orgId) => {
    if (get().orgId === orgId) return
    set({ orgId, config: readConfig(orgId), result: null, fingerprint: null, check: null, history: [], error: null, status: 'idle' })
  },

  setConfig: (patch) => {
    const config = { ...get().config, ...patch }
    set({ config })
    writeConfig(get().orgId, config)
  },

  resetConfig: () => {
    set({ config: DEFAULT_RESILIENCE })
    writeConfig(get().orgId, DEFAULT_RESILIENCE)
  },

  run: async (orgId, schemaVersion, process, label, logic) => {
    const sim = useSimStore.getState().config
    const config = get().config
    const taskIds = new Set(process.tasks.map((t) => t.id))
    const resilience = { ...config, targets: config.targets.filter((t) => taskIds.has(t)) }
    set({ status: 'running', error: null })
    try {
      const check = await simulationClient.resilience.check(orgId, {
        contract: CONTRACT,
        label,
        model: { organization: orgId, schemaVersion },
        process,
        settings: { parts: sim.parts, interarrival: sim.interarrival, arrival: sim.arrival, replications: sim.replications, seed: sim.seed },
        scenarios: [{ id: 'base', label: 'Basis' }],
        ...(logic ? { logic } : {}),
        ...savedTwin(),
        resilience,
      })
      set({
        status: 'idle',
        result: check.result ?? null,
        check,
        fingerprint: fingerprintOf(process, sim.interarrival, sim.arrival, config),
        history: check.twin ? [check, ...get().history.filter((h) => h.id !== check.id)] : get().history,
      })
    } catch (err) {
      const details = err instanceof SimulationApiError ? err.details.map((d) => `${d.path}: ${d.message}`) : []
      if (err instanceof SimulationOfflineError) void useSimStore.getState().checkEngine()
      set({ status: 'error', error: { message: err instanceof Error ? err.message : String(err), details } })
    }
  },

  share: async (orgId, visibility) => {
    const check = get().check
    if (!check) return
    try {
      const s = await simulationClient.resilience.share(orgId, check.id, visibility)
      const merged = { ...check, visibility: s.visibility, canShare: s.canShare }
      set({ check: merged, history: get().history.map((h) => (h.id === check.id ? { ...h, visibility: s.visibility, canShare: s.canShare } : h)) })
    } catch (err) {
      set({ error: { message: err instanceof Error ? err.message : String(err), details: [] } })
    }
  },

  loadHistory: async (orgId, twinId) => {
    try {
      const history = await simulationClient.resilience.history(orgId, twinId)
      set({ history })
    } catch {
      // History is optional (dev server without persistence, offline): keep what we have.
    }
  },
}))

/** Severity colour token, shared by the panel and the canvas. */
export const SEVERITY_COLOR = { critical: '--status-critical', high: '--status-serious', medium: '--status-warning' } as const
export const SEVERITY_LABEL = { critical: 'kritisch', high: 'hoch', medium: 'mittel' } as const
export const BAND_LABEL = { good: 'robust', medium: 'mittel', poor: 'anfällig' } as const
export const BAND_COLOR = { good: '--status-good', medium: '--status-warning', poor: '--status-critical' } as const
