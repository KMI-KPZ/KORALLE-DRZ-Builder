import { Link2, LogOut, Pause, Play, RotateCcw, Users, Zap } from 'lucide-react'
import { useEffect, useState, type PointerEvent } from 'react'
import { CONTRACT, type LiveChange, type LiveChangeKind, type LiveChangeRecord } from '../../sim/contract'
import { useSim } from '../../sim/simContext'
import { liveRecovery } from '../../sim/liveKpis'
import { TypeIcon } from '../Icon'
import { SPEEDS, useLiveStore, type LivePoint } from '../../sim/useLiveStore'
import { useSimStore } from '../../sim/useSimStore'
import { useModelStore } from '../../store/useModelStore'
import { useApiOrgId } from '../../workspace/useWorkspaceStore'
import { fmtClock, fmtDuration, fmtNumber, fmtPercent, utilLevel } from './format'
import { NumberField } from './ScenarioSection'

const SPEED_LABEL: Record<number, string> = { 1: 'Echtzeit', 10: '10×', 60: '1 min/s', 600: '10 min/s', 3600: '1 h/s' }

/** One measure over simulated time, with a hover readout. Single series, so no legend. */
function Trend({ points, value, label, format, color }: { points: LivePoint[]; value: (p: LivePoint) => number; label: string; format: (v: number) => string; color: string }) {
  const [hover, setHover] = useState<number | null>(null)
  const W = 300
  const H = 56
  if (points.length < 2) return null
  const t0 = points[0].t
  const t1 = points[points.length - 1].t || 1
  const max = Math.max(1, ...points.map(value))
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W
  const y = (v: number) => H - 4 - (v / max) * (H - 10)
  const d = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.t).toFixed(1)},${y(value(p)).toFixed(1)}`).join('')
  const shown = hover !== null ? points[hover] : points[points.length - 1]
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    const t = t0 + ((e.clientX - box.left) / box.width) * (t1 - t0)
    let best = 0
    for (let i = 1; i < points.length; i++) if (Math.abs(points[i].t - t) < Math.abs(points[best].t - t)) best = i
    setHover(best)
  }
  return (
    <figure className="live-trend">
      <figcaption>
        <span>{label}</span>
        <span className="live-trend__value">
          {format(value(shown))}
          {hover !== null && <span className="note"> · {fmtClock(shown.t)}</span>}
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${label} über die Simulationszeit`} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        <line x1="0" x2={W} y1={H - 4} y2={H - 4} className="live-trend__axis" />
        <path d={d} fill="none" stroke={`var(${color})`} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        {hover !== null && (
          <>
            <line x1={x(shown.t)} x2={x(shown.t)} y1="0" y2={H} className="live-trend__cursor" vectorEffect="non-scaling-stroke" />
            <circle cx={x(shown.t)} cy={y(value(shown))} r="3.5" fill={`var(${color})`} stroke="var(--surface)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          </>
        )}
      </svg>
    </figure>
  )
}

const KIND_LABEL: Record<LiveChangeKind, string> = {
  downtime: 'Stillstand',
  resume: 'Stillstand beenden',
  capacity: 'Kapazität',
  time: 'Bearbeitungszeit',
  failChance: 'Ausfallrate',
  interarrival: 'Ankunftsabstand',
}

function describe(c: LiveChangeRecord): string {
  const what = c.label ?? 'Zulauf'
  if (c.kind === 'downtime') return `Stillstand ${what}${c.duration ? ` ${fmtDuration(c.duration)}` : ' bis auf Weiteres'}`
  if (c.kind === 'resume') return `${what} läuft wieder`
  if (c.kind === 'capacity') return `Kapazität ${what} → ${c.value}`
  if (c.kind === 'time') return `Bearbeitungszeit ${what} → ${fmtDuration(c.value ?? 0)}`
  if (c.kind === 'failChance') return `Ausfallrate ${what} → ${fmtNumber((c.value ?? 0) * 100, 1)} %`
  return `Ankunftsabstand → ${fmtDuration(c.value ?? 0)}`
}

function Intervention() {
  const { build } = useSim()
  const state = useLiveStore((s) => s.state)
  const change = useLiveStore((s) => s.change)
  const [kind, setKind] = useState<LiveChangeKind>('downtime')
  const [task, setTask] = useState<string>('')
  const [value, setValue] = useState<number | undefined>(15)
  const taskId = task && build.stepIds.has(task) ? task : (build.steps[Math.floor(build.steps.length / 2)]?.moduleId ?? '')
  const live = state?.tasks.find((t) => (t.moduleId ?? t.id) === taskId)

  const pickKind = (k: LiveChangeKind) => {
    setKind(k)
    if (k === 'downtime') setValue(15)
    if (k === 'capacity') setValue((live?.capacity ?? 1) + 1)
    if (k === 'time') setValue(live?.time)
    if (k === 'failChance') setValue(Math.round((live?.failChance ?? 0) * 100) + 10)
    if (k === 'interarrival') setValue(state?.interarrival)
  }

  const submit = () => {
    const task = state?.tasks.find((t) => (t.moduleId ?? t.id) === taskId)?.id
    const c: LiveChange = { kind }
    if (kind !== 'interarrival') c.task = task
    if (kind === 'downtime') {
      if (value !== undefined && value > 0) c.duration = value * 60
    } else if (kind === 'failChance') c.value = (value ?? 0) / 100
    else if (kind !== 'resume') c.value = value
    void change(c)
  }

  return (
    <div className="live-intervention">
      <div className="sim-grid">
        <label className="field" htmlFor="live-kind">
          <span className="field__label">Störung / Änderung</span>
          <select id="live-kind" className="select" value={kind} onChange={(e) => pickKind(e.target.value as LiveChangeKind)}>
            {(Object.keys(KIND_LABEL) as LiveChangeKind[]).map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
        {kind !== 'interarrival' && (
          <label className="field" htmlFor="live-task">
            <span className="field__label">Schritt</span>
            <select id="live-task" className="select" value={taskId} onChange={(e) => setTask(e.target.value)}>
              {build.steps.map((s) => (
                <option key={s.moduleId} value={s.moduleId}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {kind === 'downtime' && <NumberField id="live-dur" label="Dauer (leer = offen)" unit="min" value={value} min={0} onChange={setValue} />}
        {kind === 'capacity' && <NumberField id="live-cap" label={`Kapazität (jetzt ${live?.capacity ?? '–'})`} value={value} min={1} step={1} onChange={setValue} />}
        {kind === 'time' && <NumberField id="live-time" label={`Zeit (jetzt ${live ? fmtDuration(live.time) : '–'})`} unit="s" value={value} min={0} onChange={setValue} />}
        {kind === 'failChance' && (
          <NumberField id="live-fail" label={`Ausfallrate (jetzt ${fmtNumber((live?.failChance ?? 0) * 100, 1)} %)`} unit="%" value={value} min={0} max={99} onChange={setValue} />
        )}
        {kind === 'interarrival' && (
          <NumberField id="live-ia" label={`Ankunftsabstand (jetzt ${state ? fmtDuration(state.interarrival) : '–'})`} unit="s" value={value} min={1} onChange={setValue} />
        )}
      </div>
      <button type="button" className="btn btn--small" onClick={submit} disabled={!state || (kind !== 'interarrival' && !taskId)}>
        <Zap size={13} aria-hidden="true" />
        Jetzt einwerfen
      </button>
    </div>
  )
}

/** Every step of the chain: utilization since start, occupancy now, waiting parts, status. */
function StationTable() {
  const { build } = useSim()
  const state = useLiveStore((s) => s.state)
  const select = useModelStore((s) => s.select)
  if (!state) return null
  const byId = new Map(state.tasks.map((t) => [t.moduleId ?? t.id, t]))
  return (
    <div className="sim-table-wrap">
      <table className="sim-table sim-table--steps sim-table--live">
        <colgroup>
          <col />
          <col className="sim-col-util" />
          <col className="sim-col-short" />
          <col className="sim-col-short" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Station</th>
            <th scope="col" title="Auslastung seit Start; bei Puffern: belegte Plätze jetzt">
              Auslastung
            </th>
            <th scope="col" title="belegte Plätze / Kapazität">
              belegt
            </th>
            <th scope="col" title="wartende und gestaute Teile">
              Stau
            </th>
          </tr>
        </thead>
        <tbody>
          {build.steps.map((step) => {
            const t = byId.get(step.moduleId)
            if (!t) return null
            const isBuffer = step.typeId === 'lager' && step.time.value === 0
            const fill = isBuffer ? t.occupied / Math.max(1, t.capacity) : t.utilization
            const waiting = t.queue + t.blocked
            return (
              <tr key={step.moduleId}>
                <th scope="row">
                  <button type="button" className="sim-step" onClick={() => select({ nodeId: step.moduleId })}>
                    <TypeIcon typeId={step.typeId} size="small" />
                    <span>{step.label}</span>
                    {t.down && <span className="chip chip--down">Stillstand</span>}
                  </button>
                </th>
                <td>
                  <span className="sim-util">
                    <span className="sim-util__track" aria-hidden="true">
                      <span className="sim-util__fill" data-level={t.down ? 'down' : isBuffer ? 'buffer' : utilLevel(fill)} style={{ width: `${Math.min(100, fill * 100)}%` }} />
                    </span>
                    {fmtPercent(fill)}
                  </span>
                </td>
                <td>
                  {t.occupied}/{t.capacity}
                </td>
                <td>{waiting > 0 ? <span className="sim-delta sim-delta--bad">{waiting}</span> : '–'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function RecoveryNote() {
  const state = useLiveStore((s) => s.state)
  const history = useLiveStore((s) => s.history)
  if (!state) return null
  const r = liveRecovery(history, state.changes, state.now)
  if (!r || r.peak <= 0) return null
  const down = r.end === null || state.now < r.end
  return (
    <p className={`live-recovery${r.recoveredAfter !== null ? ' is-recovered' : ''}`}>
      {down
        ? `${r.label} steht: ${fmtNumber(r.backlog, 0)} Teile Rückstand.`
        : r.recoveredAfter !== null
          ? `Nach dem Stillstand von ${r.label} wieder aufgeholt nach ${fmtDuration(r.recoveredAfter)} (Rückstand max. ${fmtNumber(r.peak, 0)} Teile).`
          : `${r.label} läuft wieder, ${fmtNumber(r.backlog, 0)} Teile Rückstand (max. ${fmtNumber(r.peak, 0)}).`}
    </p>
  )
}

export function LiveSection() {
  const { build } = useSim()
  const config = useSimStore((s) => s.config)
  const engine = useSimStore((s) => s.engine)
  const org = useModelStore((s) => s.organization)
  const apiOrg = useApiOrgId()
  const schemaVersion = useModelStore((s) => s.schemaVersion)
  const { status, state, history, speed, error, behind, animate, joined, sessionId } = useLiveStore()
  const { start, pause, resume, reset, setSpeed, setAnimate, connect, shareUrl } = useLiveStore.getState()
  const notify = useModelStore((s) => s.notify)

  // Coming back to the view: listen to the session again.
  useEffect(() => {
    if (sessionId) connect()
  }, [sessionId, connect])

  // Steps of a shared session that this browser's model does not have (each viewer shows their own model).
  const unknown = state ? state.tasks.filter((t) => !build.stepIds.has(t.moduleId ?? t.id)).length : 0

  const copyLink = async () => {
    const url = shareUrl()
    if (!url) return
    try {
      await navigator.clipboard.writeText(url)
      notify('Link kopiert. Wer ihn öffnet, schaut bei diesem Lauf zu und kann eingreifen.', 'success')
    } catch {
      notify(url, 'info')
    }
  }

  const canStart = build.process !== null && engine.status === 'online'
  const begin = () => {
    if (!build.process) return
    void start(apiOrg, {
      contract: CONTRACT,
      label: `${org.name}: live`,
      model: { organization: apiOrg, schemaVersion },
      process: build.process,
      settings: { parts: 1, interarrival: config.interarrival, arrival: config.arrival, replications: 1, seed: config.seed },
      scenarios: [{ id: 'live', label: 'Live' }],
      ...(build.logic ? { logic: build.logic } : {}),
    })
  }

  return (
    <>
      <section className="inspector__section" aria-label="Live-Simulation">
        <div className="live-controls">
          {status === 'running' ? (
            <button type="button" className="btn btn--primary" onClick={pause}>
              <Pause size={15} aria-hidden="true" />
              Pause
            </button>
          ) : status === 'paused' ? (
            <button type="button" className="btn btn--primary" onClick={resume}>
              <Play size={15} aria-hidden="true" />
              Weiter
            </button>
          ) : (
            <button type="button" className="btn btn--primary" onClick={begin} disabled={!canStart || status === 'starting' || status === 'connecting'}>
              <Play size={15} aria-hidden="true" />
              {status === 'connecting' ? 'Verbinde …' : 'Live starten'}
            </button>
          )}
          {state && !joined && (
            <button type="button" className="btn" onClick={begin} title="Neu starten" aria-label="Neu starten">
              <RotateCcw size={14} aria-hidden="true" />
            </button>
          )}
          {state && (
            <button type="button" className="btn" onClick={() => void copyLink()} title="Link zum Zuschauen kopieren" aria-label="Link kopieren">
              <Link2 size={14} aria-hidden="true" />
            </button>
          )}
          {joined && (
            <button type="button" className="btn" onClick={() => void reset()} title="Sitzung verlassen" aria-label="Verlassen">
              <LogOut size={14} aria-hidden="true" />
            </button>
          )}
          <span className="live-clock" aria-live="off">
            {state ? fmtClock(state.now) : '00:00:00'}
          </span>
        </div>
        <div className="segmented live-speed" role="group" aria-label="Geschwindigkeit">
          {SPEEDS.map((s) => (
            <button key={s} type="button" aria-pressed={speed === s} onClick={() => setSpeed(s)}>
              {SPEED_LABEL[s]}
            </button>
          ))}
        </div>
        <label className="check-row" htmlFor="live-animate">
          <input id="live-animate" type="checkbox" checked={animate} onChange={(e) => setAnimate(e.target.checked)} />
          Teile animieren
        </label>
        {state && (state.viewers ?? 0) > 1 && (
          <p className="note live-viewers">
            <Users size={13} aria-hidden="true" /> {state.viewers} schauen zu
          </p>
        )}
        {unknown > 0 && <p className="note">{unknown} Schritte dieser Sitzung fehlen in deinem Modell.</p>}
        {behind && <p className="note">Engine kommt bei dieser Geschwindigkeit nicht hinterher.</p>}
        {error && (
          <div className="callout callout--error" role="alert">
            <span>{error}</span>
            {status === 'error' && (
              <button type="button" className="btn btn--small" onClick={() => void reset()}>
                Zurücksetzen
              </button>
            )}
          </div>
        )}
        {!canStart && !state && <p className="note">{build.process ? 'Dienst nicht verbunden.' : 'Prozesskette unvollständig.'}</p>}
      </section>

      {state && (
        <>
          <section className="inspector__section" aria-label="Kennzahlen live">
            <div className="live-kpis">
              <div>
                <span className="live-kpi__value">{fmtNumber(state.completed, 0)}</span>
                <span className="live-kpi__label">fertig</span>
              </div>
              <div>
                <span className="live-kpi__value">{fmtNumber(state.inSystem, 0)}</span>
                <span className="live-kpi__label">im System{state.entryQueue > 0 ? ` · ${state.entryQueue} vor Start` : ''}</span>
              </div>
              <div>
                <span className="live-kpi__value">{fmtNumber(state.throughputPerHour, 1)}</span>
                <span className="live-kpi__label">Teile/h (letzte h)</span>
              </div>
              <div>
                <span className="live-kpi__value">{state.leadTime === null ? '–' : fmtDuration(state.leadTime)}</span>
                <span className="live-kpi__label">Durchlaufzeit</span>
              </div>
            </div>
            <Trend points={history} value={(p) => p.throughput} label="Durchsatz (Teile/h)" format={(v) => fmtNumber(v, 1)} color="--cat-prozess" />
            <Trend points={history} value={(p) => p.inSystem} label="Teile im System" format={(v) => fmtNumber(v, 0)} color="--cat-lager" />
            {state.rejected > 0 && <p className="note">{state.rejected} Ankünfte abgewiesen (Warteschlange vor dem Start voll).</p>}
            <RecoveryNote />
          </section>

          <section className="inspector__section" aria-label="Stationen live">
            <h3 className="section-title">Stationen</h3>
            <StationTable />
          </section>

          <section className="inspector__section" aria-label="Eingreifen">
            <h3 className="section-title">Eingreifen</h3>
            <Intervention />
            {state.changes.length > 0 && (
              <ol className="live-log">
                {[...state.changes].reverse().map((c, i) => (
                  <li key={`${c.t}-${i}`}>
                    <span className="live-log__t">{fmtClock(c.t)}</span>
                    {describe(c)}
                  </li>
                ))}
              </ol>
            )}
          </section>
        </>
      )}
    </>
  )
}
