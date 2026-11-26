import { create } from 'zustand'
import type { LiveChangeRecord, LiveState, LiveTaskState } from './contract'
import type { LivePoint } from './useLiveStore'

/**
 * Figures of a live run for people who do not read tables: a registry of tiles that the canvas bar shows.
 * Each tile is a small pure function of the live state, so new ones are one entry here. Which tiles are
 * shown is chosen per browser.
 */

// ── backlog after a disruption ───────────────────────────────────────

export interface LiveRecovery {
  task: string
  label: string
  start: number
  /** End of the downtime; null while it is open-ended. */
  end: number | null
  /** Parts in the system before the disruption (normal operation). */
  reference: number
  /** Parts in the system above normal now. */
  backlog: number
  peak: number
  /** Seconds after the downtime ended until the backlog was gone; null while not caught up. */
  recoveredAfter: number | null
}

const REFERENCE_WINDOW = 3600

function median(values: number[]): number {
  if (values.length === 0) return 0
  const v = [...values].sort((a, b) => a - b)
  const m = Math.floor(v.length / 2)
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2
}

/**
 * Backlog caused by the latest downtime: parts in the system above the level before it. The line counts as
 * caught up once the backlog stays within a tolerance (10 % of the peak, at least two parts).
 */
export function liveRecovery(history: LivePoint[], changes: LiveChangeRecord[], now: number): LiveRecovery | null {
  const down = [...changes].reverse().find((c) => c.kind === 'downtime' && c.task)
  if (!down || !down.task) return null
  const start = down.t
  const resumed = changes.find((c) => c.kind === 'resume' && c.task === down.task && c.t >= start)
  const planned = down.duration ? start + down.duration : null
  const end = resumed && (planned === null || resumed.t < planned) ? resumed.t : planned
  const before = history.filter((p) => p.t < start && p.t >= start - REFERENCE_WINDOW).map((p) => p.inSystem)
  const reference = before.length > 0 ? median(before) : (history.filter((p) => p.t < start).at(-1)?.inSystem ?? 0)
  const after = history.filter((p) => p.t >= start)
  const peak = Math.max(0, ...after.map((p) => p.inSystem - reference))
  const current = after.at(-1)
  const backlog = Math.max(0, (current?.inSystem ?? reference) - reference)
  let recoveredAfter: number | null = null
  if (end !== null && now > end && peak > 0) {
    const tol = Math.max(2, peak * 0.1)
    const tail = after.filter((p) => p.t >= end)
    const lastOver = tail.reduce<number | null>((acc, p, i) => (p.inSystem - reference > tol ? i : acc), null)
    if (tail.length > 0 && tail[tail.length - 1].inSystem - reference <= tol) {
      const at = lastOver === null ? tail[0].t : (tail[lastOver + 1]?.t ?? null)
      if (at !== null) recoveredAfter = Math.max(0, at - end)
    }
  }
  return { task: down.task, label: down.label ?? down.task, start, end, reference, backlog, peak, recoveredAfter }
}

// ── tiles ────────────────────────────────────────────────────────────

export interface LiveKpiContext {
  state: LiveState
  /** Steps that only store parts (shown as buffer fill, not as utilization). */
  bufferIds: Set<string>
  recovery: LiveRecovery | null
  format: {
    number: (v: number, digits?: 0 | 1 | 2) => string
    percent: (v: number) => string
    duration: (s: number) => string
  }
}

export type Tone = 'good' | 'warn' | 'bad'

export interface LiveKpi {
  id: string
  label: string
  hint: string
  value: (c: LiveKpiContext) => string
  sub?: (c: LiveKpiContext) => string | undefined
  tone?: (c: LiveKpiContext) => Tone | undefined
}

const idOf = (t: LiveTaskState) => t.moduleId ?? t.id
const stations = (c: LiveKpiContext) => c.state.tasks.filter((t) => !c.bufferIds.has(idOf(t)))
const buffers = (c: LiveKpiContext) => c.state.tasks.filter((t) => c.bufferIds.has(idOf(t)))

/** Where parts pile up now: the most waiting parts, otherwise the busiest step. */
export function liveBottleneck(c: LiveKpiContext): { task: LiveTaskState; waiting: number } | null {
  const list = stations(c)
  if (list.length === 0) return null
  const waiting = (t: LiveTaskState) => t.queue + t.blocked
  const jam = list.reduce((a, b) => (waiting(b) > waiting(a) ? b : a))
  if (waiting(jam) > 0) return { task: jam, waiting: waiting(jam) }
  return { task: list.reduce((a, b) => (b.utilization > a.utilization ? b : a)), waiting: 0 }
}

export const LIVE_KPIS: LiveKpi[] = [
  {
    id: 'throughput',
    label: 'Durchsatz',
    hint: 'fertige Teile in der letzten simulierten Stunde',
    value: (c) => `${c.format.number(c.state.throughputPerHour, 1)} /h`,
    sub: (c) => `${c.format.number(c.state.completed, 0)} fertig`,
  },
  {
    id: 'leadTime',
    label: 'Durchlaufzeit',
    hint: 'Mittel der letzten fertigen Teile',
    value: (c) => (c.state.leadTime === null ? '–' : c.format.duration(c.state.leadTime)),
  },
  {
    id: 'inSystem',
    label: 'Im System',
    hint: 'angekommen, aber noch nicht fertig',
    value: (c) => c.format.number(c.state.inSystem, 0),
    sub: (c) => (c.state.entryQueue > 0 ? `${c.state.entryQueue} vor dem Start` : undefined),
  },
  {
    id: 'utilization',
    label: 'Auslastung Ø',
    hint: 'mittlere Auslastung der Stationen seit Start',
    value: (c) => {
      const list = stations(c)
      return list.length ? c.format.percent(list.reduce((a, t) => a + t.utilization, 0) / list.length) : '–'
    },
    sub: (c) => {
      const list = stations(c)
      if (!list.length) return undefined
      const top = list.reduce((a, b) => (b.utilization > a.utilization ? b : a))
      return `max. ${top.label} ${c.format.percent(top.utilization)}`
    },
  },
  {
    id: 'bottleneck',
    label: 'Engpass',
    hint: 'Station mit den meisten wartenden Teilen, sonst die am stärksten ausgelastete',
    value: (c) => liveBottleneck(c)?.task.label ?? '–',
    sub: (c) => {
      const b = liveBottleneck(c)
      if (!b) return undefined
      return b.waiting > 0 ? `${b.waiting} Teile warten` : `Auslastung ${c.format.percent(b.task.utilization)}`
    },
    tone: (c) => ((liveBottleneck(c)?.waiting ?? 0) >= 5 ? 'warn' : undefined),
  },
  {
    id: 'buffers',
    label: 'Puffer',
    hint: 'belegte Plätze in allen Puffern und Lagern der Kette',
    value: (c) => {
      const list = buffers(c)
      const cap = list.reduce((a, t) => a + t.capacity, 0)
      return cap > 0 ? c.format.percent(list.reduce((a, t) => a + t.occupied, 0) / cap) : '–'
    },
    sub: (c) => {
      const list = buffers(c)
      const cap = list.reduce((a, t) => a + t.capacity, 0)
      return cap > 0 ? `${list.reduce((a, t) => a + t.occupied, 0)} von ${cap} Plätzen` : 'keine Puffer in der Kette'
    },
    tone: (c) => {
      const list = buffers(c)
      const cap = list.reduce((a, t) => a + t.capacity, 0)
      const fill = cap > 0 ? list.reduce((a, t) => a + t.occupied, 0) / cap : 0
      return fill >= 0.95 ? 'bad' : fill >= 0.8 ? 'warn' : undefined
    },
  },
  {
    id: 'backlog',
    label: 'Rückstand',
    hint: 'Teile mehr im System als vor dem letzten Stillstand, und wann er abgebaut ist',
    value: (c) => (c.recovery ? `${c.format.number(c.recovery.backlog, 0)} Teile` : '–'),
    sub: (c) => {
      const r = c.recovery
      if (!r) return 'kein Stillstand'
      if (r.recoveredAfter !== null) return `abgebaut nach ${c.format.duration(r.recoveredAfter)}`
      if (r.end === null || c.state.now < r.end) return `Stillstand ${r.label} · max. ${c.format.number(r.peak, 0)}`
      return `wird abgebaut · max. ${c.format.number(r.peak, 0)}`
    },
    tone: (c) => {
      const r = c.recovery
      if (!r) return undefined
      if (r.recoveredAfter !== null) return 'good'
      return r.backlog > 0 ? 'bad' : undefined
    },
  },
  {
    id: 'completed',
    label: 'Fertig',
    hint: 'fertige Teile seit Start',
    value: (c) => c.format.number(c.state.completed, 0),
  },
]

export const DEFAULT_LIVE_KPIS = ['throughput', 'leadTime', 'inSystem', 'bottleneck', 'buffers', 'backlog']
const KEY = 'koralle.live.kpis.v1'

function read(): string[] {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? 'null') as unknown
    if (Array.isArray(raw)) return raw.filter((id) => LIVE_KPIS.some((k) => k.id === id))
  } catch {
    // fall through to the defaults
  }
  return DEFAULT_LIVE_KPIS
}

export const useLiveKpiStore = create<{ selected: string[]; toggle: (id: string) => void }>()((set, get) => ({
  selected: read(),
  toggle: (id) => {
    const cur = get().selected
    // Keep the registry order, so tiles do not jump around.
    const selected = LIVE_KPIS.map((k) => k.id).filter((k) => (k === id ? !cur.includes(id) : cur.includes(k)))
    set({ selected })
    try {
      globalThis.localStorage?.setItem(KEY, JSON.stringify(selected))
    } catch {
      // stays for this session
    }
  },
}))
