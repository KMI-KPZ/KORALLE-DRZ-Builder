import { useState, type PointerEvent } from 'react'
import { fmtClock, fmtNumber } from './format'

/**
 * Backlog against the undisturbed run over simulated time, with the disruption shaded.
 * One series, so no legend; the readout follows the pointer.
 */
export function BacklogChart({ curve, start, end, label = 'Rückstand (Teile)' }: { curve: [number, number][]; start: number; end: number; label?: string }) {
  const [hover, setHover] = useState<number | null>(null)
  const W = 300
  const H = 64
  if (curve.length < 2) return null
  const t0 = curve[0][0]
  const t1 = curve[curve.length - 1][0]
  const span = Math.max(1, t1 - t0)
  const max = Math.max(1, ...curve.map((p) => p[1]))
  const x = (t: number) => ((t - t0) / span) * W
  const y = (v: number) => H - 4 - (Math.max(0, v) / max) * (H - 12)
  const line = curve.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join('')
  const area = `${line}L${W},${H - 4}L0,${H - 4}Z`
  const shown = hover !== null ? curve[hover] : curve.reduce((a, b) => (b[1] > a[1] ? b : a))
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    const t = t0 + ((e.clientX - box.left) / box.width) * span
    let best = 0
    for (let i = 1; i < curve.length; i++) if (Math.abs(curve[i][0] - t) < Math.abs(curve[best][0] - t)) best = i
    setHover(best)
  }
  return (
    <figure className="live-trend backlog-chart">
      <figcaption>
        <span>{label}</span>
        <span className="live-trend__value">
          {fmtNumber(shown[1], 0)}
          <span className="note"> · {hover !== null ? fmtClock(shown[0]) : 'max.'}</span>
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${label} über die Simulationszeit`} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        <rect x={x(Math.max(t0, start))} width={Math.max(1, x(Math.min(t1, end)) - x(Math.max(t0, start)))} y="0" height={H - 4} className="backlog-chart__down" />
        <path d={area} className="backlog-chart__area" />
        <path d={line} fill="none" stroke="var(--status-serious)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        <line x1="0" x2={W} y1={H - 4} y2={H - 4} className="live-trend__axis" />
        {hover !== null && (
          <>
            <line x1={x(shown[0])} x2={x(shown[0])} y1="0" y2={H} className="live-trend__cursor" vectorEffect="non-scaling-stroke" />
            <circle cx={x(shown[0])} cy={y(shown[1])} r="3.5" fill="var(--status-serious)" stroke="var(--surface)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          </>
        )}
      </svg>
      <div className="backlog-chart__legend note">
        <span className="backlog-chart__swatch" aria-hidden="true" /> Stillstand {fmtClock(start)}–{fmtClock(end)}
      </div>
    </figure>
  )
}
