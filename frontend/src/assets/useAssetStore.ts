import { create } from 'zustand'
import { assetsClient, type Asset, type SeriesPoint, type SignalSummary } from './assetsClient'

/**
 * Assets of the open model (matched by node id in the DRZ that runs it) and their measurements,
 * loaded on demand when a module is inspected.
 */
interface AssetState {
  twinId: string | null
  drz: { id: string; name: string } | null
  assets: Record<string, Asset>
  loaded: boolean
  signals: Record<string, SignalSummary[] | 'loading' | 'error'>
  series: Record<string, SeriesPoint[]>
  load: (orgId: string, twinId: string) => Promise<void>
  loadSignals: (orgId: string, assetId: string, force?: boolean) => Promise<void>
  loadSeries: (orgId: string, assetId: string, signal: string) => Promise<void>
  addIdentifier: (orgId: string, asset: Asset, scheme: string, value: string) => Promise<string | null>
  removeIdentifier: (orgId: string, asset: Asset, scheme: string, value: string) => Promise<string | null>
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

export const useAssetStore = create<AssetState>()((set, get) => {
  const replace = (asset: Asset) => set({ assets: { ...get().assets, [asset.key]: asset } })
  return {
    twinId: null,
    drz: null,
    assets: {},
    loaded: false,
    signals: {},
    series: {},

    load: async (orgId, twinId) => {
      if (get().twinId !== twinId) set({ twinId, drz: null, assets: {}, loaded: false, signals: {}, series: {} })
      try {
        const r = await assetsClient.forTwin(orgId, twinId)
        if (get().twinId === twinId) set({ drz: r.drz, assets: r.assets, loaded: true })
      } catch {
        if (get().twinId === twinId) set({ loaded: true })
      }
    },

    loadSignals: async (orgId, assetId, force = false) => {
      if (!force && get().signals[assetId] !== undefined) return
      set({ signals: { ...get().signals, [assetId]: 'loading' } })
      try {
        const s = await assetsClient.signals(orgId, assetId)
        set({ signals: { ...get().signals, [assetId]: s } })
      } catch {
        set({ signals: { ...get().signals, [assetId]: 'error' } })
      }
    },

    loadSeries: async (orgId, assetId, signal) => {
      const key = `${assetId}:${signal}`
      if (get().series[key]) return
      try {
        const points = await assetsClient.series(orgId, assetId, signal)
        set({ series: { ...get().series, [key]: points } })
      } catch {
        set({ series: { ...get().series, [key]: [] } })
      }
    },

    addIdentifier: async (orgId, asset, scheme, value) => {
      try {
        replace(await assetsClient.addIdentifier(orgId, asset.id, scheme, value))
        return null
      } catch (err) {
        return message(err)
      }
    },

    removeIdentifier: async (orgId, asset, scheme, value) => {
      try {
        replace(await assetsClient.removeIdentifier(orgId, asset.id, scheme, value))
        return null
      } catch (err) {
        return message(err)
      }
    },
  }
})
