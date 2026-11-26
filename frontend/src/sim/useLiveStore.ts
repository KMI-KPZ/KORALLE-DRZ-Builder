import { create } from 'zustand'
import { SimulationApiError, authHeaders, simulationClient } from './client'
import { openEventStream, type StreamHandle } from './eventStream'
import type { LiveChange, LiveState, SimRequest } from './contract'

/**
 * Live simulation. The engine owns the clock and streams the state (Server-Sent Events) to everyone
 * connected to a session; pause, speed and interventions go to the session, so all viewers see the same
 * run. A session can be shared with a link (`?live=<id>`). The frontend only shows what it receives.
 */

export const SPEEDS = [1, 10, 60, 600, 3600] as const
const MAX_POINTS = 600
const JOIN_PARAM = 'live'
const ORG_PARAM = 'org'

export interface LivePoint {
  t: number
  throughput: number
  inSystem: number
}

type Status = 'idle' | 'starting' | 'connecting' | 'running' | 'paused' | 'error'

/** Movements of one engine tick, with the simulated span they cover and the wall time it will be shown. */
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

export type SimMode = 'batch' | 'live' | 'resilience'

interface LiveStore {
  mode: SimMode
  status: Status
  orgId: string | null
  sessionId: string | null
  speed: number
  state: LiveState | null
  history: LivePoint[]
  error: string | null
  /** The engine could not keep up with the chosen speed in the last tick. */
  behind: boolean
  /** Show parts moving along the material flows. */
  animate: boolean
  /** This browser joined a session someone else started. */
  joined: boolean
  setAnimate: (v: boolean) => void
  setMode: (mode: SimMode) => void
  /** Changes this browser sends once the simulated clock reaches `at` (e.g. a disruption after the line has filled). */
  scheduled: { change: LiveChange; at: number }[]
  schedule: (change: LiveChange, at: number) => void
  start: (orgId: string, request: SimRequest) => Promise<void>
  join: (orgId: string, sessionId: string) => void
  /** (Re)opens the stream of the current session, e.g. after coming back to the view. */
  connect: () => void
  /** Closes the stream; the session keeps running for the others (and pauses itself when nobody watches). */
  disconnect: () => void
  pause: () => void
  resume: () => void
  reset: () => Promise<void>
  setSpeed: (speed: number) => void
  change: (change: LiveChange) => Promise<void>
  shareUrl: () => string | null
}

let source: StreamHandle | null = null
let lastMessage = 0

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
    ? 'Die Live-Sitzung ist abgelaufen oder beendet. Neu starten.'
    : err instanceof Error
      ? err.message
      : String(err)

/** Organization of a shared session, if the link carries it. */
export function orgFromUrl(): string | null {
  try {
    const org = new URLSearchParams(window.location.search).get(ORG_PARAM)
    return org && /^[A-Za-z0-9_.-]{1,80}$/.test(org) ? org : null
  } catch {
    return null
  }
}

/** Session id from the page address, if the page was opened with a share link. */
export function sessionFromUrl(): string | null {
  try {
    const id = new URLSearchParams(window.location.search).get(JOIN_PARAM)
    return id && /^[0-9a-f-]{36}$/.test(id) ? id : null
  } catch {
    return null
  }
}

function setUrl(id: string | null, org?: string | null) {
  try {
    const url = new URL(window.location.href)
    if (id) url.searchParams.set(JOIN_PARAM, id)
    else url.searchParams.delete(JOIN_PARAM)
    if (id && org) url.searchParams.set(ORG_PARAM, org)
    else url.searchParams.delete(ORG_PARAM)
    window.history.replaceState(null, '', url)
  } catch {
    // Address bar not writable (sandboxed preview): sharing still works through the copy button.
  }
}

export const useLiveStore = create<LiveStore>()((set, get) => {
  const apply = (next: LiveState) => {
    const prev = get().state
    const wall = performance.now()
    const wallMs = lastMessage ? Math.min(500, wall - lastMessage) : 100
    lastMessage = wall
    set({
      state: next,
      history: addPoint(get().history, next),
      behind: next.limited,
      status: next.running === false ? 'paused' : 'running',
      speed: next.speed ?? get().speed,
      error: null,
    })
    const due = get().scheduled.filter((x) => next.now >= x.at)
    if (due.length > 0) {
      set({ scheduled: get().scheduled.filter((x) => next.now < x.at) })
      for (const x of due) void get().change(x.change)
    }
    if (get().animate && prev && next.moves.length > 0 && next.now > prev.now) {
      const batch: MoveBatch = { moves: next.moves, from: prev.now, to: next.now, wallMs }
      for (const fn of moveListeners) fn(batch)
    }
  }

  const close = () => {
    source?.close()
    source = null
  }

  const fail = (err: unknown) => {
    close()
    set({ status: 'error', error: message(err) })
  }

  return {
    mode: sessionFromUrl() ? 'live' : 'resilience',
    status: 'idle',
    orgId: null,
    sessionId: null,
    speed: 60,
    state: null,
    history: [],
    error: null,
    behind: false,
    animate: true,
    joined: false,
    scheduled: [],
    setAnimate: (v) => set({ animate: v }),

    setMode: (mode) => {
      if (mode !== 'live') get().disconnect()
      set({ mode })
    },

    schedule: (change, at) => set({ scheduled: [...get().scheduled, { change, at }] }),

    start: async (orgId, request) => {
      await get().reset()
      set({ status: 'starting', error: null, orgId, joined: false })
      try {
        const state = await simulationClient.live.create(orgId, { ...request, live: { speed: get().speed } })
        set({ sessionId: state.id, state, history: addPoint([], state) })
        setUrl(state.id, orgId)
        get().connect()
      } catch (err) {
        fail(err)
      }
    },

    join: (orgId, sessionId) => {
      if (get().sessionId === sessionId && source) return
      close()
      set({ orgId, sessionId, joined: true, state: null, history: [], status: 'connecting', error: null })
      get().connect()
    },

    connect: () => {
      const { orgId, sessionId } = get()
      if (!orgId || !sessionId || source) return
      if (!get().state) set({ status: 'connecting' })
      lastMessage = 0
      const stream: StreamHandle = openEventStream(simulationClient.live.streamUrl(orgId, sessionId), {
        headers: authHeaders,
        onMessage: (data) => {
          try {
            apply(JSON.parse(data) as LiveState)
          } catch {
            // Ignore a malformed message; the next one carries the full state again.
          }
        },
        onEvent: (event) => {
          if (event !== 'closed') return
          close()
          set({ status: 'error', error: 'Die Live-Sitzung wurde beendet.' })
        },
        onError: async () => {
          // Reconnect as long as the session still exists.
          if (source !== stream) return false
          try {
            await simulationClient.live.get(orgId, sessionId)
            return source === stream
          } catch (err) {
            if (source === stream) fail(err)
            return false
          }
        },
      })
      source = stream
    },

    disconnect: () => close(),

    pause: () => {
      const { orgId, sessionId } = get()
      if (!orgId || !sessionId) return
      set({ status: 'paused' })
      void simulationClient.live.control(orgId, sessionId, { action: 'pause' }).catch(fail)
    },

    resume: () => {
      const { orgId, sessionId } = get()
      if (!orgId || !sessionId) return
      set({ status: 'running' })
      void simulationClient.live.control(orgId, sessionId, { action: 'resume' }).catch(fail)
    },

    reset: async () => {
      const { orgId, sessionId, joined } = get()
      close()
      setUrl(null)
      set({ status: 'idle', sessionId: null, state: null, history: [], error: null, behind: false, joined: false, scheduled: [] })
      // Leaving a joined session does not end it for the others.
      if (orgId && sessionId && !joined) await simulationClient.live.remove(orgId, sessionId)
    },

    setSpeed: (speed) => {
      set({ speed })
      const { orgId, sessionId } = get()
      if (orgId && sessionId) void simulationClient.live.control(orgId, sessionId, { action: 'speed', speed }).catch(fail)
    },

    change: async (change) => {
      const { orgId, sessionId } = get()
      if (!orgId || !sessionId) return
      try {
        await simulationClient.live.change(orgId, sessionId, change)
      } catch (err) {
        if (err instanceof SimulationApiError && err.status === 400) set({ error: err.message })
        else fail(err)
      }
    },

    shareUrl: () => {
      const id = get().sessionId
      if (!id) return null
      const url = new URL(window.location.href)
      url.searchParams.set(JOIN_PARAM, id)
      const org = get().orgId
      if (org) url.searchParams.set(ORG_PARAM, org)
      return url.toString()
    },
  }
})

/** Live state of a step, if a live session is shown. */
export const useLiveTask = (moduleId: string) =>
  useLiveStore((s) => (s.mode === 'live' ? s.state?.tasks.find((t) => (t.moduleId ?? t.id) === moduleId) : undefined))
