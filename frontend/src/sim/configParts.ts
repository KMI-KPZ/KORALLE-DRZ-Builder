import type { ResilienceConfig } from './contract'
import { DEFAULT_RESILIENCE, useResilienceStore } from './useResilienceStore'
import { DEFAULT_CONFIG, useSimStore, type SimConfig } from './useSimStore'

/**
 * A study holds everything; the registry keeps two parts (same split as apps/registry/services.split_config):
 * the scenarios of one model and the evaluation profile, which judges every model by the same rules.
 */
export const PROFILE_SIMULATION_KEYS = ['replications', 'seed'] as const
export const SCENARIO_RESILIENCE_KEYS = ['targets'] as const

export interface ProfilePart {
  simulation: Pick<SimConfig, (typeof PROFILE_SIMULATION_KEYS)[number]>
  resilience: Omit<ResilienceConfig, (typeof SCENARIO_RESILIENCE_KEYS)[number]>
}

/** The evaluation profile of the current settings. */
export function currentProfile(): ProfilePart {
  const sim = useSimStore.getState().config
  const { targets: _targets, ...resilience } = useResilienceStore.getState().config
  return { simulation: { replications: sim.replications, seed: sim.seed }, resilience }
}

/** Fills a stored profile with today's defaults (older profiles may lack newer settings). */
function complete(payload: unknown): ProfilePart {
  const p = (payload ?? {}) as { simulation?: Partial<SimConfig>; resilience?: Partial<ResilienceConfig> }
  const r = p.resilience ?? {}
  const { targets: _t, ...resilience } = {
    ...DEFAULT_RESILIENCE,
    ...r,
    weights: { ...DEFAULT_RESILIENCE.weights, ...(r.weights ?? {}) },
    bands: { ...DEFAULT_RESILIENCE.bands, ...(r.bands ?? {}) },
    severity: { ...DEFAULT_RESILIENCE.severity, ...(r.severity ?? {}) },
  }
  return {
    simulation: { replications: p.simulation?.replications ?? DEFAULT_CONFIG.replications, seed: p.simulation?.seed ?? DEFAULT_CONFIG.seed },
    resilience,
  }
}

/** JSON with sorted keys, so equal settings compare equal whatever order they were written in. */
const stable = (v: unknown): string =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`
    : JSON.stringify(v)

/** Whether the current settings follow a profile. */
export function followsProfile(payload: unknown): boolean {
  return stable(complete(payload)) === stable(currentProfile())
}

/** Takes over a profile; scenarios, arrivals and target stations stay as they are. */
export function applyProfile(payload: unknown) {
  const p = complete(payload)
  useSimStore.getState().setConfig(p.simulation)
  useResilienceStore.getState().setConfig(p.resilience)
}
