import { useModelStore } from '../store/useModelStore'
import type { ProcessBuild } from './buildProcess'
import { CONTRACT, type SimRequest } from './contract'
import { useLiveStore } from './useLiveStore'
import { useResilienceStore } from './useResilienceStore'
import { useSimStore } from './useSimStore'

/**
 * Actions that connect the views: a weak point becomes a disruption scenario, a comparison with an extra
 * slot, or a disruption in the live run. Components pass what they already know (chain, organization).
 */

export interface RunContext {
  build: ProcessBuild
  orgId: string
  orgName: string
  schemaVersion: string
}

const MAX_PARTS = 20_000

/** Starts a batch run of the current chain with base and all scenarios. */
export function runBatch({ build, orgId, orgName, schemaVersion }: RunContext): Promise<void> {
  if (!build.process) return Promise.resolve()
  const assumed = build.steps.filter((s) => s.time.assumed || s.capacity.assumed).map((s) => s.moduleId)
  return useSimStore.getState().run(orgId, schemaVersion, build.process, assumed, `${orgName}: ${build.steps.length} Schritte`, build.logic)
}

/** Request for a live session of the current chain. */
export function liveRequest({ build, orgId, orgName, schemaVersion }: RunContext): SimRequest | null {
  if (!build.process) return null
  const c = useSimStore.getState().config
  return {
    contract: CONTRACT,
    label: `${orgName}: live`,
    model: { organization: orgId, schemaVersion },
    process: build.process,
    settings: { parts: 1, interarrival: c.interarrival, arrival: c.arrival, replications: 1, seed: c.seed },
    scenarios: [{ id: 'live', label: 'Live' }],
    ...(build.logic ? { logic: build.logic } : {}),
  }
}

function durationLabel(minutes: number): string {
  return minutes % 60 === 0 ? `${minutes / 60} h` : `${minutes} min`
}

/** Creates or replaces a scenario with the given label (so repeated clicks do not pile up scenarios). */
function upsertScenario(label: string, changes: Parameters<ReturnType<typeof useSimStore.getState>['addChange']>[1][]): string {
  const sim = useSimStore.getState()
  const existing = sim.config.scenarios.find((s) => s.label === label)
  const id = existing?.id ?? sim.addScenario()
  sim.updateScenario(id, { label, changes: [] })
  for (const c of changes) useSimStore.getState().addChange(id, c)
  return id
}

/** Enough parts that the run covers the disruption and a good stretch after it. */
function coverDisruption(endMinutes: number) {
  const sim = useSimStore.getState()
  const { observeHours } = useResilienceStore.getState().config
  const needed = Math.ceil((endMinutes * 60 + observeHours * 3600) / sim.config.interarrival)
  if (sim.config.parts < needed) {
    const parts = Math.min(MAX_PARTS, needed)
    sim.setConfig({ parts })
    useModelStore.getState().notify(`Teile auf ${parts.toLocaleString('de-DE')} erhöht, damit der Lauf den Ausfall abdeckt.`, 'info')
  }
}

/**
 * Disruption scenario for a step ("fällt 2 h aus"), optionally a second one with an extra slot to compare,
 * then a run. Duration and start come from the resilience settings.
 */
export async function simulateOutage(ctx: RunContext, moduleId: string, opts: { compareExtraSlot?: boolean } = {}) {
  const step = ctx.build.steps.find((s) => s.moduleId === moduleId)
  if (!step) return
  const { disruptionMinutes, disruptionStartMinutes } = useResilienceStore.getState().config
  const outage = { moduleId, kind: 'downtime' as const, start: disruptionStartMinutes, duration: disruptionMinutes }
  const name = `Ausfall ${step.label} ${durationLabel(disruptionMinutes)}`
  const ids = [upsertScenario(name, [outage])]
  if (opts.compareExtraSlot) {
    const capacity = (step.capacity.value ?? 1) + 1
    ids.push(upsertScenario(`${name} + ${capacity}. Platz`, [outage, { moduleId, kind: 'capacity', value: capacity }]))
  }
  coverDisruption(disruptionStartMinutes + disruptionMinutes)
  useLiveStore.getState().setMode('batch')
  await runBatch(ctx)
  useSimStore.getState().setActiveScenario(ids[ids.length - 1])
}

/** Simulated time after which a new live run has filled enough to show a disruption. */
const LIVE_FILL_SECONDS = 30 * 60

/**
 * Shows the disruption in the live run. In a running session the step stops now; otherwise a run starts and
 * the step stops once the line has filled, so the queue building up is visible.
 */
export async function showOutageLive(ctx: RunContext, moduleId: string) {
  const live = useLiveStore.getState()
  const { disruptionMinutes, disruptionStartMinutes } = useResilienceStore.getState().config
  const change = { kind: 'downtime' as const, task: moduleId, duration: disruptionMinutes * 60 }
  live.setMode('live')
  if (live.state && (live.status === 'running' || live.status === 'paused')) {
    await live.change(change)
    return
  }
  const request = liveRequest(ctx)
  if (!request) return
  await useLiveStore.getState().start(ctx.orgId, request)
  if (!useLiveStore.getState().state) return
  useLiveStore.getState().schedule(change, Math.min(disruptionStartMinutes * 60, LIVE_FILL_SECONDS) || LIVE_FILL_SECONDS)
}

// ── scenario templates ───────────────────────────────────────────────

type ChangeInput = Parameters<ReturnType<typeof useSimStore.getState>['addChange']>[1]

export interface ScenarioTemplate {
  id: 'outage' | 'shift' | 'supply' | 'slot' | 'faster'
  label: string
  hint: string
  /** Changes for the given station; null if the template does not apply. */
  build: (b: ProcessBuild, moduleId: string) => { label: string; changes: ChangeInput[] } | null
}

const stepOf = (b: ProcessBuild, id: string) => b.steps.find((s) => s.moduleId === id)

export const SCENARIO_TEMPLATES: ScenarioTemplate[] = [
  {
    id: 'outage',
    label: 'Ausfall',
    hint: 'Station steht (Dauer wie unter Prüfen eingestellt)',
    build: (b, id) => {
      const st = stepOf(b, id)
      if (!st) return null
      const { disruptionMinutes: d, disruptionStartMinutes: start } = useResilienceStore.getState().config
      return { label: `Ausfall ${st.label} ${durationLabel(d)}`, changes: [{ moduleId: id, kind: 'downtime', start, duration: d }] }
    },
  },
  {
    id: 'shift',
    label: 'Schichtausfall 8 h',
    hint: 'Station fehlt eine ganze Schicht',
    build: (b, id) => {
      const st = stepOf(b, id)
      return st ? { label: `Schichtausfall ${st.label}`, changes: [{ moduleId: id, kind: 'downtime', start: 60, duration: 480 }] } : null
    },
  },
  {
    id: 'supply',
    label: 'Lieferverzug 1 h',
    hint: 'Am Anfang der Kette kommt eine Stunde nichts an',
    build: (b) =>
      b.entry.length > 0 ? { label: 'Lieferverzug 1 h', changes: b.entry.map((e) => ({ moduleId: e, kind: 'downtime' as const, start: 60, duration: 60 })) } : null,
  },
  {
    id: 'slot',
    label: '+1 Platz',
    hint: 'Ein Platz mehr an der Station',
    build: (b, id) => {
      const st = stepOf(b, id)
      if (!st) return null
      const cap = (st.capacity.value ?? 1) + 1
      return { label: `${st.label} mit ${cap} Plätzen`, changes: [{ moduleId: id, kind: 'capacity', value: cap }] }
    },
  },
  {
    id: 'faster',
    label: '10 % schneller',
    hint: 'Bearbeitungszeit der Station −10 %',
    build: (b, id) => {
      const st = stepOf(b, id)
      if (!st || !st.time.value) return null
      return { label: `${st.label} 10 % schneller`, changes: [{ moduleId: id, kind: 'time', value: Math.round(st.time.value * 0.9 * 10) / 10 }] }
    },
  },
]

/** Adds a scenario from a template (replacing one with the same name); optionally runs right away. */
export async function applyTemplate(ctx: RunContext, template: ScenarioTemplate, moduleId: string, run = false): Promise<string | null> {
  const made = template.build(ctx.build, moduleId)
  if (!made) return null
  const id = upsertScenario(made.label, made.changes)
  const downtimes = made.changes.filter((c) => c.kind === 'downtime')
  if (downtimes.length > 0) coverDisruption(Math.max(...downtimes.map((c) => (c.start ?? 0) + (c.duration ?? 0))))
  if (run) {
    useLiveStore.getState().setMode('batch')
    await runBatch(ctx)
    useSimStore.getState().setActiveScenario(id)
  }
  return id
}
