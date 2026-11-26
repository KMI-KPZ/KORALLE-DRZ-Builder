import { createContext, useContext, useMemo } from 'react'
import type { ScenarioResult, TaskResult } from './contract'
import type { ProcessBuild } from './buildProcess'

export interface SimDerived {
  build: ProcessBuild
  /** Result of the scenario shown on the canvas, if a run exists. */
  scenario: ScenarioResult | null
  /** Baseline of the same run, for deltas. */
  baseline: ScenarioResult | null
  taskById: Map<string, TaskResult>
  baseTaskById: Map<string, TaskResult>
  bottleneckId: string | null
  /** Highest utilization in the shown scenario (for scaling). */
  maxBlocked: number
}

export const SimContext = createContext<SimDerived | null>(null)

export function useSim(): SimDerived {
  const ctx = useContext(SimContext)
  if (!ctx) throw new Error('useSim must be used inside SimProvider')
  return ctx
}

/** Steps of the chain that only store parts. */
export function useBufferIds(): Set<string> {
  const { build } = useSim()
  return useMemo(() => new Set(build.steps.filter((s) => s.typeId === 'lager' && s.time.value === 0).map((s) => s.moduleId)), [build])
}
