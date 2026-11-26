import { ViewportPortal, useStoreApi } from '@xyflow/react'
import { useEffect, useRef } from 'react'
import { onMoves } from '../sim/useLiveStore'
import { useModelStore } from '../store/useModelStore'

/** Wall time a part needs to travel along a flow, independent of the speed (only the start is in sim time). */
const TRAVEL_MS = 650
/** Upper bound of dots at the same time; more would only be noise. */
const MAX_DOTS = 60
/** Dots started per engine step; at high speed only a sample of the movements is shown. */
const MAX_PER_BATCH = 24
/** Minimum wall time between two dots on the same flow. */
const FLOW_GAP_MS = 350
/** How far inside the node border a dot starts and ends (px). */
const INSET = 22
const SVG_NS = 'http://www.w3.org/2000/svg'

interface Dot {
  from: { x: number; y: number }
  to: { x: number; y: number }
  start: number
  el: SVGCircleElement
}

const ease = (p: number) => (p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2)

/**
 * Parts moving along the material flows during a live simulation, in the spirit of a BPMN token
 * simulation. A dot travels from the step it leaves to the next one, starting and ending just inside the
 * node borders (flows between neighbouring steps are often too short to see a dot on them); the engine reports which flow a
 * part took and when. Drawn imperatively so that the animation does not re-render React.
 */
export function TokenLayer() {
  const group = useRef<SVGGElement>(null)
  const store = useStoreApi()

  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const dots: Dot[] = []
    const lastOnFlow = new Map<string, number>()
    let frame = 0

    const step = () => {
      const now = performance.now()
      for (let i = dots.length - 1; i >= 0; i--) {
        const d = dots[i]
        const p = (now - d.start) / TRAVEL_MS
        if (p < 0) {
          d.el.style.opacity = '0'
          continue
        }
        if (p >= 1) {
          d.el.remove()
          dots.splice(i, 1)
          continue
        }
        const e = ease(p)
        d.el.setAttribute('cx', String(d.from.x + (d.to.x - d.from.x) * e))
        d.el.setAttribute('cy', String(d.from.y + (d.to.y - d.from.y) * e))
        // Fade in and out at the ends, so dots do not pop.
        d.el.style.opacity = String(Math.min(1, p * 6, (1 - p) * 6))
      }
      frame = dots.length > 0 ? requestAnimationFrame(step) : 0
    }

    const off = onMoves(({ moves, from, to, wallMs }) => {
      const g = group.current
      if (!g) return
      const base = performance.now()
      const span = Math.max(1e-9, to - from)
      const { nodeLookup } = store.getState()
      const edges = new Map(useModelStore.getState().edges.map((e) => [e.id, e]))
      const box = (id: string) => {
        const n = nodeLookup.get(id)
        if (!n || n.hidden) return null
        const { x, y } = n.internals.positionAbsolute
        const w = n.measured.width ?? 0
        const h = n.measured.height ?? 0
        return { cx: x + w / 2, cy: y + h / 2, hw: w / 2, hh: h / 2 }
      }
      // Start and end a little inside the node border: visible even between close neighbours,
      // without crossing the node's text.
      const ends = (sourceId: string, targetId: string) => {
        const a = box(sourceId)
        const b = box(targetId)
        if (!a || !b) return null
        const dx = b.cx - a.cx
        const dy = b.cy - a.cy
        const len = Math.hypot(dx, dy) || 1
        const at = (n: typeof a, sign: number) => {
          const t = Math.min(n.hw / Math.abs(dx || 1e-9), n.hh / Math.abs(dy || 1e-9))
          return { x: n.cx + sign * (dx * t - (dx / len) * INSET), y: n.cy + sign * (dy * t - (dy / len) * INSET) }
        }
        return { from: at(a, 1), to: at(b, -1) }
      }
      // At high speed a flow carries many parts; at most one dot per flow every FLOW_GAP_MS keeps it readable.
      const seen = new Set<string>()
      const shown = moves
        .filter((m) => {
          if (seen.has(m.flow) || base - (lastOnFlow.get(m.flow) ?? -Infinity) < FLOW_GAP_MS) return false
          seen.add(m.flow)
          lastOnFlow.set(m.flow, base)
          return true
        })
        .slice(0, MAX_PER_BATCH)
      for (const m of shown) {
        if (dots.length >= MAX_DOTS) break
        const edge = edges.get(m.flow)
        const path = edge && ends(edge.source, edge.target)
        if (!path) continue // step hidden (condensed or collapsed group)
        const el = document.createElementNS(SVG_NS, 'circle')
        el.setAttribute('r', '6')
        el.setAttribute('class', 'token-dot')
        el.style.opacity = '0'
        g.appendChild(el)
        dots.push({ from: path.from, to: path.to, start: base + ((m.t - from) / span) * wallMs, el })
      }
      if (!frame && dots.length > 0) frame = requestAnimationFrame(step)
    })

    return () => {
      off()
      cancelAnimationFrame(frame)
      for (const d of dots) d.el.remove()
    }
  }, [store])

  return (
    <ViewportPortal>
      <svg className="token-layer" aria-hidden="true">
        <g ref={group} />
      </svg>
    </ViewportPortal>
  )
}
