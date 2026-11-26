import { Printer } from 'lucide-react'
import { useCallback, useState, type PointerEvent } from 'react'
import type { ScenarioResult, Stat } from '../../sim/contract'
import { activeRun, useSimStore } from '../../sim/useSimStore'
import { useUiStore } from '../../store/useUiStore'
import { useViewPrefs } from '../../store/useViewPrefs'
import { Modal } from '../Modals'
import { fmtClock, fmtDuration, fmtNumber, fmtTime } from './format'
import { KPI_ROWS, delta, perPart, type KpiRow } from './kpi'

/** Categorical series colours (fixed order, same as the module categories). */
const SERIES = ['--cat-prozess', '--cat-lager', '--cat-ressource', '--cat-drz', '--cat-daten', '--cat-it', '--cat-team', '--cat-extern']

interface Row {
  id: string
  label: string
  hint: string
  better: 'higher' | 'lower'
  value: (s: ScenarioResult) => number | null
  format: (v: number) => string
}

const fromKpi = (r: KpiRow): Row => ({
  id: r.key,
  label: r.label,
  hint: r.hint,
  better: r.better,
  value: (s) => (r.perPart ? perPart(s, r.key) : s.kpis[r.key]).mean,
  format: r.format,
})

/** Rows about the consequences of a downtime (only scenarios with a downtime have them). */
const DISRUPTION_ROWS: Row[] = [
  { id: 'peak', label: 'Rückstand max.', hint: 'höchstens so viele Teile hinter der Basis', better: 'lower', value: (s) => s.disruption?.peakBacklog.mean ?? null, format: (v) => `${fmtNumber(v, 0)} Teile` },
  { id: 'end', label: 'fehlen am Ende', hint: 'Teile, die bei der letzten Ankunft noch fehlen', better: 'lower', value: (s) => s.disruption?.backlogAtEnd.mean ?? null, format: (v) => `${fmtNumber(v, 0)} Teile` },
  {
    id: 'recovery',
    label: 'aufgeholt nach',
    hint: 'Zeit nach dem Stillstand, bis der Rückstand weg ist',
    better: 'lower',
    value: (s) => (s.disruption?.recoveryTime && s.disruption.recoveredShare >= 0.5 ? s.disruption.recoveryTime.mean : null),
    format: fmtDuration,
  },
]

function deltaText(row: Row, ref: number | null, v: number | null) {
  if (ref === null || v === null) return null
  const asStat = (x: number): Stat => ({ mean: x, std: 0, min: x, max: x, p05: x, p95: x })
  return delta({ key: 'completed', label: row.label, hint: '', better: row.better, format: row.format }, asStat(ref), asStat(v))
}

/** Backlog of every scenario with a downtime over time, one line each. */
function BacklogCompare({ scenarios }: { scenarios: { s: ScenarioResult; color: string }[] }) {
  const [hover, setHover] = useState<number | null>(null)
  const series = scenarios.filter((x) => x.s.disruption && x.s.disruption.curve.length > 1)
  if (series.length === 0) return null
  const W = 640
  const H = 160
  const t0 = Math.min(...series.map((x) => x.s.disruption!.curve[0][0]))
  const t1 = Math.max(...series.map((x) => x.s.disruption!.curve.at(-1)![0]))
  const max = Math.max(1, ...series.flatMap((x) => x.s.disruption!.curve.map((p) => p[1])))
  const X = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W
  const Y = (v: number) => H - 6 - (Math.max(0, v) / max) * (H - 16)
  const at = (curve: [number, number][], t: number) => curve.reduce((a, b) => (Math.abs(b[0] - t) < Math.abs(a[0] - t) ? b : a))
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    setHover(t0 + ((e.clientX - box.left) / box.width) * (t1 - t0))
  }
  return (
    <figure className="compare-chart">
      <figcaption>
        <span>Rückstand gegenüber Basis (Teile)</span>
        <span className="compare-chart__legend">
          {series.map(({ s, color }) => (
            <span key={s.id} className="legend__item">
              <span className="compare-chart__swatch" style={{ background: `var(${color})` }} />
              {s.label}
              {hover !== null && <strong> {fmtNumber(at(s.disruption!.curve, hover)[1], 0)}</strong>}
            </span>
          ))}
          {hover !== null && <span className="note">{fmtClock(hover)}</span>}
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Rückstand der Szenarien über die Zeit" onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        <line x1="0" x2={W} y1={H - 6} y2={H - 6} className="live-trend__axis" />
        {series.map(({ s, color }) => (
          <path
            key={s.id}
            d={s.disruption!.curve.map((p, i) => `${i === 0 ? 'M' : 'L'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('')}
            fill="none"
            stroke={`var(${color})`}
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
          />
        ))}
        {hover !== null && <line x1={X(hover)} x2={X(hover)} y1="0" y2={H} className="live-trend__cursor" vectorEffect="non-scaling-stroke" />}
      </svg>
    </figure>
  )
}

/** All scenarios of a run side by side, against a reference of choice. */
export function CompareView() {
  const close = useCallback(() => useUiStore.getState().setModal(null), [])
  const entry = useSimStore((s) => activeRun(s))
  const runs = useSimStore((s) => s.runs)
  const setActiveRun = useSimStore((s) => s.setActiveRun)
  const expert = useViewPrefs((s) => s.expert)
  const [refId, setRefId] = useState<string | null>(null)
  const [all, setAll] = useState(expert)
  const scenarios = entry?.run.result?.scenarios ?? []
  const ref = scenarios.find((s) => s.id === refId) ?? scenarios[0]
  const hasDisruption = scenarios.some((s) => s.disruption)
  const rows: Row[] = [...KPI_ROWS.filter((r) => all || r.simple).map(fromKpi), ...(hasDisruption ? DISRUPTION_ROWS : [])]
  const colored = scenarios.map((s, i) => ({ s, color: SERIES[i % SERIES.length] }))

  // Best value per row (ties: none), shown in bold.
  const best = new Map<string, string>()
  for (const r of rows) {
    const vals = scenarios.map((s) => ({ id: s.id, v: r.value(s) })).filter((x): x is { id: string; v: number } => x.v !== null)
    if (vals.length < 2) continue
    const top = vals.reduce((a, b) => ((r.better === 'higher' ? b.v > a.v : b.v < a.v) ? b : a))
    if (vals.filter((x) => Math.abs(x.v - top.v) < 1e-9).length === 1) best.set(r.id, top.id)
  }

  return (
    <Modal
      wide
      title="Vergleich"
      onClose={close}
      footer={
        <>
          <button type="button" className="btn" onClick={() => window.print()}>
            <Printer size={14} aria-hidden="true" />
            Drucken / PDF
          </button>
          <button type="button" className="btn btn--primary" onClick={close}>
            Schließen
          </button>
        </>
      }
    >
      {!entry || scenarios.length === 0 ? (
        <p>Noch kein Ergebnis. Erst simulieren.</p>
      ) : (
        <div className="compare">
          <div className="compare__bar">
            {runs.length > 1 && (
              <label className="field">
                <span className="field__label">Lauf</span>
                <select className="select" value={entry.run.id} onChange={(e) => setActiveRun(e.target.value)}>
                  {runs.map((r) => (
                    <option key={r.run.id} value={r.run.id}>
                      {fmtTime(r.run.finishedAt)} · {r.run.result?.scenarios.length ?? 0} Varianten
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="field">
              <span className="field__label">Bezug</span>
              <select className="select" value={ref?.id} onChange={(e) => setRefId(e.target.value)}>
                {scenarios.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="check-row">
              <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
              alle Kennzahlen
            </label>
          </div>

          <div className="compare__cards">
            {colored.map(({ s, color }) => {
              const isRef = s.id === ref?.id
              return (
                <article key={s.id} className={`compare-card${isRef ? ' is-ref' : ''}`} style={{ ['--series' as string]: `var(${color})` }}>
                  <header>
                    <span className="compare-card__swatch" aria-hidden="true" />
                    <h3 title={s.label}>{s.label}</h3>
                    {isRef && <span className="versions__badge">Bezug</span>}
                  </header>
                  <dl>
                    {rows.map((r) => {
                      const v = r.value(s)
                      const d = isRef ? null : deltaText(r, ref ? r.value(ref) : null, v)
                      return (
                        <div key={r.id} title={r.hint} className={best.get(r.id) === s.id ? 'is-best' : undefined}>
                          <dt>{r.label}</dt>
                          <dd>
                            <span>{v === null ? (r.id === 'recovery' && s.disruption ? 'nicht aufgeholt' : '–') : r.format(v)}</span>
                            {d && <span className={`sim-delta sim-delta--${d.tone}`}>{d.text}</span>}
                          </dd>
                        </div>
                      )
                    })}
                  </dl>
                </article>
              )
            })}
          </div>
          <BacklogCompare scenarios={colored} />
          <p className="note">Fett: bester Wert. Alle Varianten mit gleichen Zufallszahlen.</p>
        </div>
      )}
    </Modal>
  )
}
