import type { ResilienceCheck } from '../sim/contract'
import type { ChangeGroup, VersionChanges } from './twinClient'

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const names = (g: ChangeGroup) => (g.names.length > 0 ? ` (${g.names.join(', ')}${g.count > g.names.length ? ', …' : ''})` : '')

/** Short German description of what changed in a version. */
export function summarizeChanges(c: VersionChanges): string[] {
  if (c.created) {
    const n = typeof c.nodes === 'number' ? c.nodes : 0
    const e = typeof c.edges === 'number' ? c.edges : 0
    return [`Erstellt mit ${plural(n, 'Baustein', 'Bausteinen')} und ${plural(e, 'Verbindung', 'Verbindungen')}`]
  }
  const out: string[] = []
  const nodes = typeof c.nodes === 'object' ? c.nodes : {}
  const edges = typeof c.edges === 'object' ? c.edges : {}
  if (nodes.added) out.push(`+ ${plural(nodes.added.count, 'Baustein', 'Bausteine')}${names(nodes.added)}`)
  if (nodes.removed) out.push(`− ${plural(nodes.removed.count, 'Baustein', 'Bausteine')}${names(nodes.removed)}`)
  if (nodes.changed) out.push(`${plural(nodes.changed.count, 'Baustein', 'Bausteine')} geändert${names(nodes.changed)}`)
  if (nodes.moved) out.push(`${plural(nodes.moved.count, 'Baustein', 'Bausteine')} verschoben`)
  if (edges.added) out.push(`+ ${plural(edges.added.count, 'Verbindung', 'Verbindungen')}`)
  if (edges.removed) out.push(`− ${plural(edges.removed.count, 'Verbindung', 'Verbindungen')}`)
  if (edges.changed) out.push(`${plural(edges.changed.count, 'Verbindung', 'Verbindungen')} geändert`)
  return out.length > 0 ? out : ['Keine inhaltliche Änderung']
}

/** "26.11. 19:20–19:29" or "26.11. 19:29" for a version's time span. */
export function versionTime(startedAt: string, savedAt: string): string {
  const end = new Date(savedAt)
  const start = new Date(startedAt)
  const day = end.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })
  const hm = (d: Date) => d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })
  const sameMinute = Math.abs(end.getTime() - start.getTime()) < 60_000
  const sameDay = start.toDateString() === end.toDateString()
  return sameMinute || !sameDay ? `${day} ${hm(end)}` : `${day} ${hm(start)}–${hm(end)}`
}

/**
 * Newest resilience check per version. A version covers the revisions after the previous version up to its own
 * (saves of one session are merged), so a check belongs to the first version at or above its revision.
 */
export function scoresByVersion(versions: { revision: number }[], checks: ResilienceCheck[]): Map<number, ResilienceCheck> {
  const sorted = [...versions].sort((a, b) => a.revision - b.revision)
  const out = new Map<number, ResilienceCheck>()
  for (const c of [...checks].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (c.twinRevision === null) continue
    const v = sorted.find((x) => x.revision >= c.twinRevision!)
    if (v) out.set(v.revision, c)
  }
  return out
}

interface ConfigChangeSet {
  created?: boolean
  scenarios?: number | Partial<Record<'added' | 'removed' | 'changed', ChangeGroup>>
  settings?: ChangeGroup
  resilience?: ChangeGroup
}

const SETTING_LABELS: Record<string, string> = {
  parts: 'Teile',
  interarrival: 'Takt',
  arrival: 'Ankünfte',
  replications: 'Wiederholungen',
  seed: 'Startwert',
  startId: 'Start',
  endId: 'Ende',
  useAssumptions: 'Schätzwerte',
  assumptions: 'Schätzwerte',
}

/** Short German description of what changed between two simulation configurations. */
export function summarizeConfigChanges(c: ConfigChangeSet): string[] {
  if (c.created) return [typeof c.scenarios === 'number' ? `Erstellt mit ${plural(c.scenarios, 'Szenario', 'Szenarien')}` : 'Erstellt']
  const out: string[] = []
  const sc = typeof c.scenarios === 'object' ? c.scenarios : {}
  if (sc.added) out.push(`+ ${plural(sc.added.count, 'Szenario', 'Szenarien')}${names(sc.added)}`)
  if (sc.removed) out.push(`− ${plural(sc.removed.count, 'Szenario', 'Szenarien')}${names(sc.removed)}`)
  if (sc.changed) out.push(`${plural(sc.changed.count, 'Szenario', 'Szenarien')} geändert${names(sc.changed)}`)
  if (c.settings) out.push(`Einstellungen: ${[...new Set(c.settings.names.map((n) => SETTING_LABELS[n] ?? n))].join(', ')}`)
  if (c.resilience) out.push(`Resilienz: ${c.resilience.count === 1 && c.resilience.names[0] === 'targets' ? 'Zielstationen' : plural(c.resilience.count, 'Einstellung', 'Einstellungen')} geändert`)
  return out.length > 0 ? out : ['Keine inhaltliche Änderung']
}
