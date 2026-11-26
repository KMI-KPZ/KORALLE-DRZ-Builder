import { create } from 'zustand'
import { simulationClient } from './client'
import type { ResilienceConfig, Study } from './contract'
import { DEFAULT_RESILIENCE, useResilienceStore } from './useResilienceStore'
import { DEFAULT_CONFIG, useSimStore, type SimConfig } from './useSimStore'

/**
 * Studies: saved scenarios and settings of a model. Working on scenarios stays in this browser until it is
 * saved as a study; a study starts private and can be shared with the organization.
 */

interface StudyState {
  twinId: string | null
  studies: Study[]
  /** Study the current scenarios came from (null = not saved). */
  currentId: string | null
  /** Configuration as last loaded or saved, to tell unsaved changes. */
  savedFingerprint: string | null
  busy: boolean
  error: string | null
  load: (orgId: string, twinId: string) => Promise<void>
  open: (orgId: string, id: string) => Promise<void>
  saveAs: (orgId: string, name: string) => Promise<void>
  save: (orgId: string) => Promise<void>
  share: (orgId: string, id: string, visibility: 'private' | 'organization') => Promise<void>
  remove: (orgId: string, id: string) => Promise<void>
  /** Leaves the study; the scenarios stay as they are. */
  detach: () => void
}

/** What a study stores. */
export function currentConfig(): { simulation: SimConfig; resilience: ResilienceConfig } {
  return { simulation: useSimStore.getState().config, resilience: useResilienceStore.getState().config }
}

export const fingerprint = (c: ReturnType<typeof currentConfig>) => JSON.stringify(c)

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

export const useStudyStore = create<StudyState>()((set, get) => ({
  twinId: null,
  studies: [],
  currentId: null,
  savedFingerprint: null,
  busy: false,
  error: null,

  load: async (orgId, twinId) => {
    if (get().twinId !== twinId) set({ twinId, studies: [], currentId: null, savedFingerprint: null, error: null })
    try {
      const studies = await simulationClient.studies.list(orgId, twinId)
      if (get().twinId === twinId) set({ studies })
    } catch {
      // the list stays empty (dev server, offline)
    }
  },

  open: async (orgId, id) => {
    set({ busy: true, error: null })
    try {
      const study = await simulationClient.studies.get(orgId, id)
      const sim = (study.config?.simulation ?? {}) as Partial<SimConfig>
      const res = (study.config?.resilience ?? {}) as Partial<ResilienceConfig>
      useSimStore.getState().replaceConfig({ ...DEFAULT_CONFIG, ...sim })
      useResilienceStore.getState().setConfig({ ...DEFAULT_RESILIENCE, ...res })
      set({ currentId: id, savedFingerprint: fingerprint(currentConfig()), busy: false, studies: get().studies.map((s) => (s.id === id ? { ...s, ...study } : s)) })
    } catch (err) {
      set({ busy: false, error: message(err) })
    }
  },

  saveAs: async (orgId, name) => {
    const twin = get().twinId
    if (!twin || !name.trim()) return
    set({ busy: true, error: null })
    try {
      const config = currentConfig()
      const study = await simulationClient.studies.create(orgId, { twin, name: name.trim(), config })
      set({ studies: [study, ...get().studies], currentId: study.id, savedFingerprint: fingerprint(config), busy: false })
    } catch (err) {
      set({ busy: false, error: message(err) })
    }
  },

  save: async (orgId) => {
    const id = get().currentId
    if (!id) return
    set({ busy: true, error: null })
    try {
      const config = currentConfig()
      const study = await simulationClient.studies.update(orgId, id, { config })
      set({ studies: get().studies.map((s) => (s.id === id ? { ...s, ...study } : s)), savedFingerprint: fingerprint(config), busy: false })
    } catch (err) {
      set({ busy: false, error: message(err) })
    }
  },

  share: async (orgId, id, visibility) => {
    try {
      const study = await simulationClient.studies.share(orgId, id, visibility)
      set({ studies: get().studies.map((s) => (s.id === id ? { ...s, ...study } : s)), error: null })
    } catch (err) {
      set({ error: message(err) })
    }
  },

  remove: async (orgId, id) => {
    try {
      await simulationClient.studies.remove(orgId, id)
      set({ studies: get().studies.filter((s) => s.id !== id), ...(get().currentId === id ? { currentId: null, savedFingerprint: null } : {}) })
    } catch (err) {
      set({ error: message(err) })
    }
  },

  detach: () => set({ currentId: null, savedFingerprint: null }),
}))
