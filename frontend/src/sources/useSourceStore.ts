import { create } from 'zustand'
import { useModelStore } from '../store/useModelStore'
import { sourcesClient, type DataSource, type IngestReport, type SourceMeta } from './sourcesClient'

/** Data sources of the organization (managers read them, admins change them). */
interface SourceState {
  orgId: string | null
  sources: DataSource[]
  meta: SourceMeta | null
  loading: boolean
  error: string | null
  load: (orgId: string, force?: boolean) => Promise<void>
  create: (orgId: string, name: string, preset: string) => Promise<DataSource | null>
  update: (orgId: string, id: string, patch: Partial<Pick<DataSource, 'name' | 'config' | 'drz' | 'enabled'>>) => Promise<string | null>
  remove: (orgId: string, id: string) => Promise<void>
  upload: (orgId: string, id: string, file: File, dryRun: boolean) => Promise<IngestReport | null>
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))
const notify = (text: string, tone: 'success' | 'error' = 'success') => useModelStore.getState().notify(text, tone)

export const useSourceStore = create<SourceState>()((set, get) => ({
  orgId: null,
  sources: [],
  meta: null,
  loading: false,
  error: null,

  load: async (orgId, force = false) => {
    if (!force && get().orgId === orgId && (get().loading || get().meta)) return
    set({ orgId, loading: true, error: null, ...(get().orgId !== orgId ? { sources: [], meta: null } : {}) })
    try {
      const [sources, meta] = await Promise.all([sourcesClient.list(orgId), sourcesClient.meta(orgId)])
      set({ sources, meta, loading: false })
    } catch (err) {
      set({ loading: false, error: message(err) })
    }
  },

  create: async (orgId, name, preset) => {
    try {
      const s = await sourcesClient.create(orgId, { name, preset })
      set({ sources: [...get().sources, s] })
      return s
    } catch (err) {
      notify(message(err), 'error')
      return null
    }
  },

  update: async (orgId, id, patch) => {
    try {
      const s = await sourcesClient.update(orgId, id, patch)
      set({ sources: get().sources.map((x) => (x.id === id ? s : x)) })
      return null
    } catch (err) {
      return message(err)
    }
  },

  remove: async (orgId, id) => {
    try {
      await sourcesClient.remove(orgId, id)
      set({ sources: get().sources.filter((x) => x.id !== id) })
    } catch (err) {
      notify(message(err), 'error')
    }
  },

  upload: async (orgId, id, file, dryRun) => {
    try {
      const report = await (dryRun ? sourcesClient.test(orgId, id, file) : sourcesClient.upload(orgId, id, file))
      if (!dryRun) void get().load(orgId, true)
      return report
    } catch (err) {
      notify(message(err), 'error')
      return null
    }
  },
}))
