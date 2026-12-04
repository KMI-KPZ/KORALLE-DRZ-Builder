import { create } from 'zustand'
import type { AppNode } from '../store/flow'
import { assetsClient, type NodeData, type SeriesPoint } from './assetsClient'

/** Builder property -> identifier scheme (same as IDENTIFIER_PROPERTIES in the backend). */
export const IDENTIFIER_PROPERTIES: Record<string, string> = { opcArbeitsplatz: 'opc', lnr: 'lnr', kuerzel: 'code' }

/** Identifiers of a module as data sources name it: links and identifying properties ("opc:M-AM-60"). */
export function nodeRefs(node: AppNode): string[] {
  const out = new Set<string>()
  for (const [prop, scheme] of Object.entries(IDENTIFIER_PROPERTIES)) {
    const v = node.data.properties[prop]
    if ((typeof v === 'string' && v.trim()) || typeof v === 'number') out.add(`${scheme}:${String(v).trim()}`)
  }
  for (const b of node.data.bindings ?? []) if (b.scheme && b.value) out.add(`${b.scheme}:${b.value}`)
  return [...out].sort()
}

type Entry = NodeData | 'loading' | 'error'

/**
 * Measurements per module, cached by model revision, module and identifiers, so linking a source shows
 * its data at once and publishing refreshes it.
 */
interface AssetState {
  nodes: Record<string, Entry>
  series: Record<string, SeriesPoint[]>
  loadNode: (orgId: string, twinId: string, key: string, node: string, refs: string[], force?: boolean) => Promise<void>
  loadSeries: (orgId: string, twinId: string, key: string, node: string, signal: string, refs: string[]) => Promise<void>
}

export const useAssetStore = create<AssetState>()((set, get) => ({
  nodes: {},
  series: {},

  loadNode: async (orgId, twinId, key, node, refs, force = false) => {
    if (!force && get().nodes[key] !== undefined) return
    set({ nodes: { ...get().nodes, [key]: 'loading' } })
    try {
      const data = await assetsClient.nodeData(orgId, twinId, node, refs)
      set({ nodes: { ...get().nodes, [key]: data } })
    } catch {
      set({ nodes: { ...get().nodes, [key]: 'error' } })
    }
  },

  loadSeries: async (orgId, twinId, key, node, signal, refs) => {
    const k = `${key}|${signal}`
    if (get().series[k]) return
    set({ series: { ...get().series, [k]: [] } })
    try {
      const points = await assetsClient.nodeSeries(orgId, twinId, node, signal, refs)
      set({ series: { ...get().series, [k]: points } })
    } catch {
      // the sparkline stays empty
    }
  },
}))
