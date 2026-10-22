import { create } from 'zustand'
import { SimulationApiError, simulationClient } from './client'
import type { LiveChange, LiveState, SimRequest } from './contract'

/**
 * Live simulation: the engine keeps one session per run; this store owns the clock.
 * Every tick asks the engine to advance to `simulated time + wall time × speed`.
 * The frontend only shows the state it gets back.
 */

export const SPEEDS = [1, 10, 60, 600, 3600] as const
const TICK_MS = 250
const MAX_POINTS = 600

export interface LivePoint {
  t: number
  throughput: number
  inSystem: number
}

type Status = 'idle' | 'starting' | 'running' | 'paused' | 'error'

/** Movements of one advance step, with the simulated span they cover and the wall time it will be shown. */
export interface MoveBatch {
  moves: { t: number; flow: string }[]
  from: number
  to: number
  wallMs: number
}
type MoveListener = (batch: MoveBatch) => void
const moveListeners = new Set<MoveListener>()
/** The token animation subscribes here, outside React state, so moving dots do not re-render the app. */
export function onMoves(fn: MoveListener): () => void {
  moveListeners.add(fn)
  return () => moveListeners.delete(fn)
}

interface LiveStore {
  mode: 'batch' | 'live'
  status: Status
  orgId: string | null
  sessionId: string | null
  speed: number
  state: LiveState | null
  history: LivePoint[]
  error: string | null
  /** The engine could not keep up with the chosen speed in the last step. */
  behind: boolean
  /** Show parts moving along the material flows. */
  animate: boolean
  setAnimate: (v: boolean) => void
  setMode: (mode: 'batch' | 'live') => void
  start: (orgId: string, request: SimRequest) => Promise<void>
  pause: () => void
  resume: () => void
  reset: () => Promise<void>
  setSpeed: (speed: number) => void
  change: (change: LiveChange) => Promise<void>
}

let timer: ReturnType<typeof setInterval> | null = null
let inFlight = false
let lastWall = 0
let clock = 0

function addPoint(history: LivePoint[], s: LiveState): LivePoint[] {
  const point = { t: s.now, throughput: s.throughputPerHour, inSystem: s.inSystem }
  const last = history[history.length - 1]
  if (last && point.t <= last.t) return history
  const next = [...history, point]
  // Thin out old points so long runs stay light: keep every second one of the older half.
  return next.length > MAX_POINTS ? [...next.slice(0, MAX_POINTS / 2).filter((_, i) => i % 2 === 0), ...next.slice(MAX_POINTS / 2)] : next
}

const message = (err: unknown) =>
  err instanceof SimulationApiError && err.status === 404
    ? 'Die Live-Sitzung ist abgelaufen. Neu starten.'
    : err instanceof Error
      ? err.message
      : String(err)

export const useLiveStore = create<LiveStore>()((set, get) => {
  const stopTimer = () => {
    if (timer) clearInterval(timer)
    timer = null
  }

  const tick = async () => {
    const { status, orgId, sessionId, speed, state } = get()
    if (status !== 'running' || !orgId || !sessionId || !state || inFlight) return
    const wall = performance.now()
    const dt = Math.min(2, (wall - lastWall) / 1000)
    lastWall = wall
    clock = Math.max(clock, state.now) + dt * speed
    inFlight = true
    try {
      const next = await simulationClient.live.advance(orgId, sessionId, clock)
      if (get().sessionId !== sessionId) return
      if (next.limited) clock = next.now
      const from = state.now
      set({ state: next, history: addPoint(get().history, next), behind: next.limited })
      if (get().animate && next.moves.length > 0) {
        const batch: MoveBatch = { moves: next.moves, from, to: next.now, wallMs: TICK_MS }
        for (const fn of moveListeners) fn(batch)
      }
    } catch (err) {
      stopTimer()
      set({ status: 'error', error: message(err) })
    } finally {
      inFlight = false
    }
  }

  const startTimer = () => {
    stopTimer()
    lastWall = performance.now()
    timer = setInterval(() => void tick(), TICK_MS)
  }

  return {
    mode: 'batch',
    status: 'idle',
    orgId: null,
    sessionId: null,
    speed: 60,
    state: null,
    history: [],
    error: null,
    behind: false,
    animate: true,
    setAnimate: (v) => set({ animate: v }),

    setMode: (mode) => {
      if (mode === 'batch' && get().status === 'running') get().pause()
      set({ mode })
    },

    start: async (orgId, request) => {
      await get().reset()
      set({ status: 'starting', error: null, orgId })
      try {
        const state = await simulationClient.live.create(orgId, request)
        clock = 0
        set({ status: 'running', sessionId: state.id, state, history: addPoint([], state) })
        startTimer()
      } catch (err) {
        set({ status: 'error', error: message(err) })
      }
    },

    pause: () => {
      stopTimer()
      if (get().status === 'running') set({ status: 'paused' })
    },

    resume: () => {
      if (get().status !== 'paused') return
      set({ status: 'running' })
      startTimer()
    },

    reset: async () => {
      stopTimer()
      const { orgId, sessionId } = get()
      set({ status: 'idle', sessionId: null, state: null, history: [], error: null, behind: false })
      clock = 0
      if (orgId && sessionId) await simulationClient.live.remove(orgId, sessionId)
    },

    setSpeed: (speed) => set({ speed }),

    change: async (change) => {
      const { orgId, sessionId } = get()
      if (!orgId || !sessionId) return
      try {
        const state = await simulationClient.live.change(orgId, sessionId, change)
        set({ state, error: null })
      } catch (err) {
        if (err instanceof SimulationApiError && err.status === 400) set({ error: err.message })
        else {
          stopTimer()
          set({ status: 'error', error: message(err) })
        }
      }
    },
  }
})

/** Live state of a step, if a live session is shown. */
export const useLiveTask = (moduleId: string) =>
  useLiveStore((s) => (s.mode === 'live' ? s.state?.tasks.find((t) => (t.moduleId ?? t.id) === moduleId) : undefined))
