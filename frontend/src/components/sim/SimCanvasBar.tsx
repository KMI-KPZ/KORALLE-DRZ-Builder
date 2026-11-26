import { Panel } from '@xyflow/react'
import { Activity, Pause, Play, Radio, ShieldCheck, SlidersHorizontal, Users } from 'lucide-react'
import { useState } from 'react'
import { useDismiss } from '../useDismiss'
import { LIVE_KPIS, liveRecovery, useLiveKpiStore, type LiveKpiContext } from '../../sim/liveKpis'
import { useBufferIds, useSim } from '../../sim/simContext'
import { useLiveStore } from '../../sim/useLiveStore'
import { BAND_COLOR, BAND_LABEL, SEVERITY_COLOR, SEVERITY_LABEL, useResilienceStore } from '../../sim/useResilienceStore'
import { activeRun, useSimStore } from '../../sim/useSimStore'
import { fmtClock, fmtDuration, fmtNumber, fmtPercent } from './format'

const FORMAT: LiveKpiContext['format'] = { number: fmtNumber, percent: fmtPercent, duration: fmtDuration }

/** Figures of the live run as tiles; which ones are shown can be chosen. */
function LiveKpiTiles() {
  const state = useLiveStore((s) => s.state)
  const history = useLiveStore((s) => s.history)
  const selected = useLiveKpiStore((s) => s.selected)
  const toggle = useLiveKpiStore((s) => s.toggle)
  const bufferIds = useBufferIds()
  const [menu, setMenu] = useState(false)
  const menuRef = useDismiss<HTMLDivElement>(menu, () => setMenu(false))
  if (!state) return null
  const ctx: LiveKpiContext = { state, bufferIds, recovery: liveRecovery(history, state.changes, state.now), format: FORMAT }
  const tiles = LIVE_KPIS.filter((k) => selected.includes(k.id))
  return (
    <div className="kpi-strip">
      {tiles.map((k) => {
        const tone = k.tone?.(ctx)
        const sub = k.sub?.(ctx)
        return (
          <div key={k.id} className="kpi-tile" data-tone={tone} title={k.hint}>
            <span className="kpi-tile__label">{k.label}</span>
            <span className="kpi-tile__value">{k.value(ctx)}</span>
            {sub && <span className="kpi-tile__sub">{sub}</span>}
          </div>
        )
      })}
      <div className="kpi-strip__menu" ref={menuRef}>
        <button type="button" className="btn btn--small btn--ghost" aria-expanded={menu} aria-label="Kennzahlen wählen" title="Kennzahlen wählen" onClick={() => setMenu(!menu)}>
          <SlidersHorizontal size={13} />
        </button>
        {menu && (
          <div className="kpi-menu" role="group" aria-label="Kennzahlen">
            {LIVE_KPIS.map((k) => (
              <label key={k.id} className="check-row">
                <input type="checkbox" checked={selected.includes(k.id)} onChange={() => toggle(k.id)} />
                {k.label}
              </label>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function ResilienceBar() {
  const result = useResilienceStore((s) => s.result)
  return (
    <Panel position="top-center" className="analysis-bar sim-bar" role="region" aria-label="Resilienz">
      <ShieldCheck size={16} aria-hidden="true" />
      <div>
        <div className="analysis-bar__title">
          {result ? (
            <>
              Resilienz {result.score.value}/100 ·{' '}
              <span className="res-bar__band">
                <span className="dot" style={{ ['--c' as string]: `var(${BAND_COLOR[result.score.band]})` }} /> {BAND_LABEL[result.score.band]}
              </span>
            </>
          ) : (
            'Resilienz: nicht geprüft'
          )}
        </div>
        <div className="analysis-bar__scale">
          {result ? (
            (['critical', 'high', 'medium'] as const).map((sev) => (
              <span key={sev} className="legend__item">
                <span className="dot" style={{ ['--c' as string]: `var(${SEVERITY_COLOR[sev]})` }} />
                {SEVERITY_LABEL[sev]}: {result.weakPoints.filter((w) => w.severity === sev).length}
              </span>
            ))
          ) : (
            <span>rechts „Schwachstellen prüfen“</span>
          )}
        </div>
      </div>
    </Panel>
  )
}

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
      <LiveKpiTiles />
    </Panel>
  )
}

/** Canvas overlay legend and scenario switch in the simulation view. */
export function SimCanvasBar() {
  const mode = useLiveStore((s) => s.mode)
  const live = useLiveStore((s) => s.state !== null)
  if (mode === 'resilience') return <ResilienceBar />
  return mode === 'live' && live ? <LiveBar /> : <BatchBar />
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
          {scenario ? `Ergebnis: ${scenario.label}` : `Kette: ${build.steps.length} Stationen`}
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
                <span className="dot" style={{ ['--c' as string]: 'var(--status-serious)' }} /> Rückstau
              </span>
            </>
          ) : (
            <span>grau = geschätzt</span>
          )}
        </div>
      </div>
      {scenarios.length > 1 && (
        <select className="select sim-bar__select" aria-label="Szenario auf der Canvas" value={scenario?.id} onChange={(e) => setActiveScenario(e.target.value)}>
          {scenarios.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      )}
    </Panel>
  )
}
