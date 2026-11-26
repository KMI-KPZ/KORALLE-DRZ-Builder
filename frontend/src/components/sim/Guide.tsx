import { ArrowRight, Database } from 'lucide-react'
import type { ReactNode } from 'react'
import { simulateOutage, type RunContext } from '../../sim/actions'
import { useSim } from '../../sim/simContext'
import { useLiveStore } from '../../sim/useLiveStore'
import { useResilienceStore } from '../../sim/useResilienceStore'
import { useSimStore } from '../../sim/useSimStore'
import { useModelStore } from '../../store/useModelStore'
import { useApiOrgId } from '../../workspace/useWorkspaceStore'
import { editStationValues } from './editValues'

/** How much of the chain runs on values from the model instead of assumptions. */
function DataBasis() {
  const { build } = useSim()
  const total = build.steps.length
  if (total === 0) return null
  const real = total - build.missingCount
  if (real === total) return null
  return (
    <div className="guide guide--data">
      <Database size={14} aria-hidden="true" />
      <div className="guide__body guide__body--stack">
        <span>
          Daten: <strong>{real} von {total}</strong> Stationen mit echten Werten
        </span>
        <span className="sim-util__track guide__meter" aria-hidden="true">
          <span className="sim-util__fill" data-level={real === 0 ? 'high' : 'mid'} style={{ width: `${(real / total) * 100}%` }} />
        </span>
      </div>
      <button type="button" className="btn btn--small" onClick={editStationValues}>
        Eintragen
      </button>
    </div>
  )
}

interface Step {
  text: ReactNode
  action?: { label: string; run: () => void }
}

/** The one most useful next step for the current state. */
function useNextStep(): Step | null {
  const { build } = useSim()
  const mode = useLiveStore((s) => s.mode)
  const live = useLiveStore((s) => s.state)
  const result = useResilienceStore((s) => s.result)
  const checking = useResilienceStore((s) => s.status === 'running')
  const runs = useSimStore((s) => s.runs.length)
  const scenarios = useSimStore((s) => s.config.scenarios.filter((x) => x.enabled !== false).length)
  const engine = useSimStore((s) => s.engine.status)
  const orgId = useApiOrgId()
  const orgName = useModelStore((s) => s.organization.name)
  const schemaVersion = useModelStore((s) => s.schemaVersion)
  const ctx: RunContext = { build, orgId, orgName, schemaVersion }

  if (build.candidates.length === 0)
    return { text: 'Noch keine Kette: Stationen im Baukasten mit Materialfluss verbinden.', action: { label: 'Zum Baukasten', run: () => useModelStore.getState().setView('canvas') } }
  if (!build.process || engine !== 'online') return null
  if (mode === 'resilience') {
    if (!result || checking) return null
    const top = result.weakPoints.find((w) => build.stepIds.has(w.moduleId ?? w.task))
    if (top) return { text: <>Größtes Risiko: <strong>{top.label}</strong>. Was passiert bei einem Ausfall?</>, action: { label: 'Ausfall testen', run: () => void simulateOutage(ctx, top.moduleId ?? top.task) } }
    return null
  }
  if (mode === 'batch') {
    if (runs === 0) return { text: 'Tipp: Rechtsklick auf eine Station legt ein Szenario an.' }
    if (scenarios > 0) return null
    return { text: 'Rechtsklick auf eine Station: Ausfall oder Zusatzplatz testen.' }
  }
  if (mode === 'live' && live && live.changes.length === 0) return { text: 'Rechtsklick auf eine Station oder das Quadrat am Knoten stoppt sie.' }
  return null
}

/** Data basis and next step, shown above every mode of the simulation panel. */
export function Guide() {
  const next = useNextStep()
  return (
    <>
      <DataBasis />
      {next && (
        <div className="guide">
          <ArrowRight size={14} aria-hidden="true" />
          <span className="guide__body">{next.text}</span>
          {next.action && (
            <button type="button" className="btn btn--small" onClick={next.action.run}>
              {next.action.label}
            </button>
          )}
        </div>
      )}
    </>
  )
}
