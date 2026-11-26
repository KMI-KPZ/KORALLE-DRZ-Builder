import { Panel } from '@xyflow/react'
import { Activity, Pause, Play, Radio, Users } from 'lucide-react'
import { useSim } from '../../sim/simContext'
import { useLiveStore } from '../../sim/useLiveStore'
import { activeRun, useSimStore } from '../../sim/useSimStore'
import { fmtClock } from './format'

function LiveBar() {
  const now = useLiveStore((s) => s.state?.now ?? 0)
  const status = useLiveStore((s) => s.status)
  const viewers = useLiveStore((s) => s.state?.viewers ?? 0)
  const { pause, resume } = useLiveStore.getState()
  return (
    <Panel position="top-center" className="analysis-bar sim-bar" role="region" aria-label="Live-Simulation">
      <Radio size={16} aria-hidden="true" className={status === 'running' ? 'live-pulse' : undefined} />
      <div>
        <div className="analysis-bar__title">
          Live · {fmtClock(now)}
          {viewers > 1 && (
            <span className="live-viewers" title={`${viewers} schauen zu`}>
              <Users size={12} aria-hidden="true" /> {viewers}
            </span>
          )}
        </div>
        <div className="analysis-bar__scale">
          <span className="legend__item">
            <span className="sim-legend-bar" data-level="low" /> belegt
          </span>
          <span className="legend__item">
            <span className="dot" style={{ ['--c' as string]: 'var(--status-serious)' }} /> Stau
          </span>
          <span className="legend__item">
            <span className="dot" style={{ ['--c' as string]: 'var(--status-critical)' }} /> Stillstand
          </span>
        </div>
      </div>
      {status === 'running' ? (
        <button type="button" className="btn btn--small" onClick={pause} aria-label="Pause">
          <Pause size={13} />
        </button>
      ) : status === 'paused' ? (
        <button type="button" className="btn btn--small" onClick={resume} aria-label="Weiter">
          <Play size={13} />
        </button>
      ) : null}
    </Panel>
  )
}

/** Canvas overlay legend and scenario switch in the simulation view. */
export function SimCanvasBar() {
  const live = useLiveStore((s) => s.mode === 'live' && s.state !== null)
  return live ? <LiveBar /> : <BatchBar />
}

function BatchBar() {
  const { build, scenario } = useSim()
  const entry = useSimStore((s) => activeRun(s))
  const setActiveScenario = useSimStore((s) => s.setActiveScenario)
  const scenarios = entry?.run.result?.scenarios ?? []

  return (
    <Panel position="top-center" className="analysis-bar sim-bar" role="region" aria-label="Simulation">
      <Activity size={16} aria-hidden="true" />
      <div>
        <div className="analysis-bar__title">
          {scenario ? `Ergebnis: ${scenario.label}` : `Prozesskette: ${build.steps.length} Schritte`}
        </div>
        <div className="analysis-bar__scale">
          {scenario ? (
            <>
              <span className="legend__item">
                <span className="sim-legend-bar" data-level="low" /> Auslastung
              </span>
              <span className="legend__item">
                <span className="sim-legend-bar" data-level="high" /> ≥ 90 %
              </span>
              <span className="legend__item">
                <span className="dot" style={{ ['--c' as string]: 'var(--status-serious)' }} /> Rückstau auf dem Materialfluss
              </span>
            </>
          ) : (
            <span>Grau = Annahme</span>
          )}
        </div>
      </div>
      {scenarios.length > 1 && (
        <div className="segmented" role="group" aria-label="Szenario">
          {scenarios.map((s) => (
            <button key={s.id} type="button" aria-pressed={s.id === scenario?.id} onClick={() => setActiveScenario(s.id)} title={s.label}>
              {s.label.length > 22 ? `${s.label.slice(0, 21)}…` : s.label}
            </button>
          ))}
        </div>
      )}
    </Panel>
  )
}
