import { describe, expect, it } from 'vitest'
import { scoresByVersion } from '../workspace/versionSummary'
import type { LiveChangeRecord, LiveState, LiveTaskState, ResilienceCheck } from './contract'
import { LIVE_KPIS, liveBottleneck, liveRecovery, type LiveKpiContext } from './liveKpis'
import type { LivePoint } from './useLiveStore'

const points = (pairs: [number, number][]): LivePoint[] => pairs.map(([t, inSystem]) => ({ t, inSystem, throughput: 40 }))

describe('liveRecovery', () => {
  const down: LiveChangeRecord = { kind: 'downtime', task: 'p1', label: 'Lack', duration: 1800, t: 3600 }

  it('is null without a downtime', () => {
    expect(liveRecovery(points([[0, 5]]), [], 0)).toBeNull()
  })

  it('measures the backlog against the level before the downtime', () => {
    const h = points([
      [3000, 5],
      [3300, 5],
      [3900, 12],
      [5400, 25],
    ])
    const r = liveRecovery(h, [down], 5400)!
    expect(r.reference).toBe(5)
    expect(r.backlog).toBe(20)
    expect(r.peak).toBe(20)
    expect(r.end).toBe(5400)
    expect(r.recoveredAfter).toBeNull()
  })

  it('reports when the line has caught up', () => {
    const h = points([
      [3300, 5],
      [5400, 25],
      [6000, 18],
      [7200, 9],
      [7800, 6],
      [8400, 5],
    ])
    const r = liveRecovery(h, [down], 8400)!
    // Tolerance: max(2, 10 % of 20) = 2 parts above normal; first point within it after 9 at 7200 is 7800.
    expect(r.recoveredAfter).toBe(7800 - 5400)
  })

  it('takes an earlier resume as the end', () => {
    const resume: LiveChangeRecord = { kind: 'resume', task: 'p1', t: 4000 }
    const r = liveRecovery(points([[3300, 5]]), [down, resume], 4100)!
    expect(r.end).toBe(4000)
  })
})

const task = (id: string, patch: Partial<LiveTaskState>): LiveTaskState => ({
  id,
  moduleId: id,
  label: id.toUpperCase(),
  capacity: 1,
  occupied: 0,
  working: 0,
  blocked: 0,
  queue: 0,
  down: false,
  downUntil: null,
  time: 60,
  failChance: 0,
  processed: 0,
  failures: 0,
  utilization: 0.5,
  ...patch,
})

function ctx(tasks: LiveTaskState[], buffers: string[] = []): LiveKpiContext {
  const state = { tasks, changes: [], now: 0, inSystem: 0, entryQueue: 0, throughputPerHour: 0, leadTime: null, completed: 0 } as unknown as LiveState
  return { state, bufferIds: new Set(buffers), recovery: null, format: { number: String, percent: (v) => `${Math.round(v * 100)} %`, duration: String } }
}

describe('live tiles', () => {
  it('names the step where parts pile up, otherwise the busiest one', () => {
    expect(liveBottleneck(ctx([task('a', { queue: 1 }), task('b', { queue: 4, blocked: 2 })]))?.task.id).toBe('b')
    expect(liveBottleneck(ctx([task('a', { utilization: 0.9 }), task('b', { utilization: 0.6 })]))?.task.id).toBe('a')
    expect(liveBottleneck(ctx([task('buf', { queue: 9 }), task('a', {})], ['buf']))?.task.id).toBe('a')
  })

  it('fills buffers over all buffer places', () => {
    const tile = LIVE_KPIS.find((k) => k.id === 'buffers')!
    const c = ctx([task('b1', { capacity: 10, occupied: 9 }), task('b2', { capacity: 10, occupied: 10 }), task('a', {})], ['b1', 'b2'])
    expect(tile.value(c)).toBe('95 %')
    expect(tile.tone?.(c)).toBe('bad')
  })
})

describe('scoresByVersion', () => {
  const check = (rev: number | null, score: number, createdAt: string): ResilienceCheck => ({
    id: `${rev}-${score}`,
    organization: 'o',
    twin: 't',
    twinRevision: rev,
    score,
    band: 'medium',
    createdAt,
    createdBy: null,
  })

  it('assigns checks to the version that contains their revision, newest wins', () => {
    const versions = [{ revision: 9 }, { revision: 5 }, { revision: 2 }]
    const m = scoresByVersion(versions, [check(4, 50, '2026-01-01T10:00'), check(5, 54, '2026-01-01T11:00'), check(8, 71, '2026-01-02T09:00'), check(null, 10, '2026-01-03')])
    expect(m.get(5)?.score).toBe(54)
    expect(m.get(9)?.score).toBe(71)
    expect(m.has(2)).toBe(false)
  })
})
