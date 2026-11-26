import { create } from 'zustand'
import { useModelStore } from '../store/useModelStore'
import { useWorkspaceStore } from '../workspace/useWorkspaceStore'
import { registryClient, type Activation, type Drz, type Release } from './registryClient'

export interface ActivationParts {
  modelRelease: string
  scenarioRelease: string | null
  profileRelease: string | null
}

/** Releases of the organization and its DRZ with the current and past activations. */
interface RegistryState {
  orgId: string | null
  releases: Release[]
  drz: Drz[]
  drzId: string | null
  history: Activation[]
  loading: boolean
  error: string | null
  load: (orgId: string) => Promise<void>
  /** Loads once per organization (for views that only need the list, such as the profiles in the study bar). */
  ensure: (orgId: string) => void
  selectDrz: (id: string) => Promise<void>
  releaseModel: (orgId: string, twinId: string, opts?: { revision?: number; name?: string; note?: string }) => Promise<Release | null>
  /** Releases the parts of a study: its scenarios (for the model) and/or its evaluation rules (as a profile). */
  releaseStudy: (orgId: string, studyId: string, opts: { scenarios: boolean; profile: string | null; note?: string }) => Promise<boolean>
  activate: (orgId: string, parts: ActivationParts, note?: string) => Promise<boolean>
  rollback: (orgId: string, activationId: string) => Promise<void>
  archive: (orgId: string, id: string, archived: boolean) => Promise<void>
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))
const notify = (text: string, tone: 'success' | 'error' = 'success') => useModelStore.getState().notify(text, tone)

/** The open model's mark "aktiv im DRZ" comes with the twin; reload it after a change. */
const refreshTwin = () => void useWorkspaceStore.getState().refreshTwins()

export const useRegistryStore = create<RegistryState>()((set, get) => {
  const loadHistory = async (orgId: string, drzId: string) => {
    try {
      set({ history: await registryClient.history(orgId, drzId) })
    } catch {
      set({ history: [] })
    }
  }

  return {
    orgId: null,
    releases: [],
    drz: [],
    drzId: null,
    history: [],
    loading: false,
    error: null,

    load: async (orgId) => {
      set({ loading: true, error: null, ...(get().orgId !== orgId ? { orgId, releases: [], drz: [], drzId: null, history: [] } : {}) })
      try {
        const [releases, drz] = await Promise.all([registryClient.releases(orgId), registryClient.drz(orgId)])
        const drzId = drz.find((d) => d.id === get().drzId)?.id ?? drz[0]?.id ?? null
        set({ releases, drz, drzId, loading: false })
        if (drzId) await loadHistory(orgId, drzId)
      } catch (err) {
        set({ loading: false, error: message(err) })
      }
    },

    ensure: (orgId) => {
      if (get().orgId !== orgId && !get().loading) void get().load(orgId)
    },

    selectDrz: async (id) => {
      set({ drzId: id })
      if (get().orgId) await loadHistory(get().orgId!, id)
    },

    releaseModel: async (orgId, twinId, opts) => {
      try {
        const r = await registryClient.releaseModel(orgId, twinId, opts)
        set({ releases: [r, ...get().releases] })
        notify(`Release R${r.number} erstellt.`)
        return r
      } catch (err) {
        notify(message(err), 'error')
        return null
      }
    },

    releaseStudy: async (orgId, studyId, opts) => {
      const done: string[] = []
      try {
        if (opts.scenarios) {
          const r = await registryClient.releaseScenarios(orgId, studyId, { note: opts.note })
          done.push(r.unchanged ? `Szenarien unverändert (R${r.number})` : `Szenarien R${r.number}`)
          if (!r.unchanged) set({ releases: [r, ...get().releases] })
        }
        if (opts.profile !== null) {
          const r = await registryClient.releaseProfile(orgId, studyId, { profile: opts.profile, note: opts.note })
          done.push(r.unchanged ? `${r.seriesName} unverändert (R${r.number})` : `${r.seriesName} R${r.number}`)
          if (!r.unchanged) set({ releases: [r, ...get().releases] })
        }
        notify(`Freigegeben: ${done.join(', ')}.`)
        return true
      } catch (err) {
        notify(done.length > 0 ? `${done.join(', ')} freigegeben; ${message(err)}` : message(err), 'error')
        return false
      }
    },

    activate: async (orgId, parts, note) => {
      const drzId = get().drzId
      if (!drzId) return false
      try {
        await registryClient.activate(orgId, drzId, { ...parts, note })
        await get().load(orgId)
        refreshTwin()
        notify('Aktiviert.')
        return true
      } catch (err) {
        notify(message(err), 'error')
        return false
      }
    },

    rollback: async (orgId, activationId) => {
      const drzId = get().drzId
      if (!drzId) return
      try {
        await registryClient.rollback(orgId, drzId, activationId)
        await get().load(orgId)
        refreshTwin()
        notify('Früherer Stand wieder aktiv.')
      } catch (err) {
        notify(message(err), 'error')
      }
    },

    archive: async (orgId, id, archived) => {
      try {
        const r = await registryClient.archive(orgId, id, archived)
        set({ releases: get().releases.map((x) => (x.id === id ? r : x)) })
      } catch (err) {
        notify(message(err), 'error')
      }
    },
  }
})
