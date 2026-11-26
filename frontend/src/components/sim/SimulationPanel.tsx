import { Columns3, LoaderCircle, Play, RefreshCw, Unplug, X } from 'lucide-react'
import { useEffect } from 'react'
import { useSim } from '../../sim/simContext'
import { useSimStore } from '../../sim/useSimStore'
import { useModelStore } from '../../store/useModelStore'
import { useApiOrgId } from '../../workspace/useWorkspaceStore'
import { useUiStore } from '../../store/useUiStore'
import { useLiveStore, type SimMode } from '../../sim/useLiveStore'
import { useViewPrefs } from '../../store/useViewPrefs'
import { runBatch } from '../../sim/actions'
import { ChainSection } from './ChainSection'
import { LiveSection } from './LiveSection'
import { Guide } from './Guide'
import { RunHistory } from './RunHistory'
import { ResilienceAction, ResilienceSection } from './ResilienceSection'
import { ResultsSection } from './ResultsSection'
import { ScenarioSection, SettingsSection } from './ScenarioSection'

/** Connection to the engine as a dot; name, version and model in the tooltip. */
function EngineStatus() {
  const engine = useSimStore((s) => s.engine)
  const check = useSimStore((s) => s.checkEngine)

  if (engine.status === 'online') {
    const e = engine.info.engine
    return (
      <span
        className="sim-status sim-status--online"
        title={`Verbunden: ${e.name} ${e.version}${engine.info.server === 'devserver' ? ' (Dev-Server)' : ''}\n${e.model}\nDRZ-Modul Diskrete Simulation (AP 4, #8)`}
      >
        <span className="dot" style={{ ['--c' as string]: 'var(--status-good)' }} />
        <span className="sr-only">verbunden</span>
      </span>
    )
  }
  if (engine.status === 'offline') {
    return (
      <button type="button" className="btn btn--small" onClick={() => void check()} title={engine.message}>
        <RefreshCw size={13} aria-hidden="true" />
        Neu verbinden
      </button>
    )
  }
  return (
    <span className="sim-status" title="verbinde …">
      <LoaderCircle size={13} className="spin" aria-hidden="true" />
    </span>
  )
}

function OfflineHint() {
  const engine = useSimStore((s) => s.engine)
  if (engine.status !== 'offline') return null
  return (
    <div className="callout callout--warning" role="status">
      <Unplug size={14} aria-hidden="true" />
      <div>
        <strong>Simulation nicht erreichbar.</strong>{' '}
        {engine.message.startsWith('Simulationsdienst nicht erreichbar') ? '' : `${engine.message} `}Lokal: <code>docker compose up</code>.
      </div>
    </div>
  )
}

function RunBar() {
  const { build } = useSim()
  const engine = useSimStore((s) => s.engine)
  const running = useSimStore((s) => s.running)
  const runError = useSimStore((s) => s.runError)
  const scenarios = useSimStore((s) => s.config.scenarios.filter((x) => x.enabled !== false).length)
  const hasRun = useSimStore((s) => s.runs.length > 0)
  const setModal = useUiStore((s) => s.setModal)
  const org = useModelStore((s) => s.organization)
  const apiOrg = useApiOrgId()
  const schemaVersion = useModelStore((s) => s.schemaVersion)

  const blocked = !build.process
  const offline = engine.status !== 'online'
  const reason = build.steps.length === 0 ? 'Keine Kette' : blocked ? 'Werte fehlen' : offline ? 'Nicht verbunden' : ''

  return (
    <div className="sim-run">
      <button
        type="button"
        className="btn btn--primary sim-run__button"
        disabled={blocked || offline || running}
        onClick={() => void runBatch({ build, orgId: apiOrg, orgName: org.name, schemaVersion })}
        title={reason || 'Simulation starten'}
      >
        {running ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
        {running ? 'Simuliere …' : scenarios > 0 ? `Simulieren (${scenarios + 1} Varianten)` : 'Simulieren'}
      </button>
      {hasRun && scenarios > 0 && (
        <button type="button" className="btn" onClick={() => setModal('compare')} title="Varianten nebeneinander">
          <Columns3 size={14} aria-hidden="true" />
          Vergleich
        </button>
      )}
      {reason && !running && <span className="note">{reason}</span>}
      {runError && (
        <div className="callout callout--error" role="alert">
          <div>
            <strong>{runError.message}</strong>
            {runError.details.length > 0 && (
              <ul>
                {runError.details.slice(0, 6).map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

const MODES: { id: SimMode; label: string; title: string }[] = [
  { id: 'resilience', label: 'Analyse', title: 'Schwachstellen und Resilienz-Score' },
  { id: 'batch', label: 'Szenarien', title: 'Szenarien rechnen und vergleichen' },
  { id: 'live', label: 'Live', title: 'Laufende Simulation' },
]

export function SimulationPanel() {
  const engine = useSimStore((s) => s.engine.status)
  const check = useSimStore((s) => s.checkEngine)
  const open = useUiStore((s) => s.inspectorOpen)
  const setOpen = useUiStore((s) => s.setInspectorOpen)
  const mode = useLiveStore((s) => s.mode)
  const setMode = useLiveStore((s) => s.setMode)
  const expert = useViewPrefs((s) => s.expert)
  const setExpert = useViewPrefs((s) => s.setExpert)

  useEffect(() => {
    if (engine === 'unknown') void check()
  }, [engine, check])
  // Leaving the simulation view stops listening; the session pauses itself when nobody watches.
  useEffect(() => () => useLiveStore.getState().disconnect(), [])

  return (
    <aside className={`panel panel--right panel--sim${open ? ' is-open' : ''}`} aria-label="Simulation">
      <div className="inspector">
        <div className="inspector__head">
          <div className="inspector__type-row">
            <div className="sim-title">
              <span>Simulation</span>
              <EngineStatus />
            </div>
            <div className="sim-head-tools">
              <label className="switch" title="Alle Einstellungen und Kennzahlen anzeigen">
                <input type="checkbox" checked={expert} onChange={(e) => setExpert(e.target.checked)} />
                <span>Details</span>
              </label>
              <button type="button" className="btn btn--icon btn--ghost panel__close" onClick={() => setOpen(false)} aria-label="Schließen">
                <X size={16} />
              </button>
            </div>
          </div>
          <div className="segmented sim-mode" role="group" aria-label="Art der Simulation">
            {MODES.map((m) => (
              <button key={m.id} type="button" aria-pressed={mode === m.id} onClick={() => setMode(m.id)} title={m.title}>
                {m.label}
              </button>
            ))}
          </div>
          {mode === 'batch' && <RunBar />}
          {mode === 'resilience' && <ResilienceAction />}
          <OfflineHint />
        </div>
        <Guide />
        {mode === 'live' ? (
          <>
            <LiveSection />
            <ChainSection />
          </>
        ) : mode === 'resilience' ? (
          <>
            <ResilienceSection />
            <ChainSection />
          </>
        ) : (
          <>
            <ScenarioSection />
            <RunHistory />
            <ResultsSection />
            <SettingsSection />
            <ChainSection />
          </>
        )}
      </div>
    </aside>
  )
}
