import { create } from 'zustand'
import { useAuthStore, type OrgAccess } from '../auth/useAuthStore'
import { createMagnaModel } from '../data/magnaMeerane'
import { SCHEMA_VERSION } from '../model/jsonld'
import type { KoralleModel } from '../model/types'
import { useModelStore } from '../store/useModelStore'
import { TwinApiError, twinClient, type DraftInfo, type TwinDetail, type TwinSummary, type Visibility } from './twinClient'

/**
 * Workspace: the organization the user works in, its models, and the sync of the open model.
 *
 * Signed in against the platform backend, the organization comes from the login and an organization can
 * have several models (plants, lines, variants). New models and copies are private to their creator, so
 * trying things out reaches nobody else; sharing makes a model visible to the organization.
 *
 * Private models are saved automatically. Shared models are edited in a personal draft (also saved
 * automatically, visible only to its author); everybody else keeps seeing the published state until the draft
 * is published as a new version. Every revision is kept and validated by Pydantic.
 * Without backend login the Builder works locally as before.
 */
export type SyncState =
  | 'local' // no backend: browser only
  | 'loading'
  | 'empty' // no model the user can see yet
  | 'saved'
  | 'draft' // own unpublished changes of a shared model, saved
  | 'dirty'
  | 'saving'
  | 'conflict' // someone else saved meanwhile
  | 'invalid' // server rejected the model
  | 'readonly' // may look, not change (shared model without manager role)
  | 'error'

export type NewModelSource = 'empty' | 'template' | 'current'

interface WorkspaceStore {
  org: OrgAccess | null
  /** Models of the organization the user can see (own private ones and shared ones). */
  twins: TwinSummary[]
  twin: TwinSummary | null
  sync: SyncState
  message: string | null
  savedAt: string | null
  savedBy: string | null
  /** Own unpublished changes of the open shared model. */
  draft: DraftInfo | null
  /** Publishing failed because someone published meanwhile. */
  publishConflict: boolean
  /** Organizations to choose from (member ones first). */
  choices: () => OrgAccess[]
  selectOrg: (slug: string) => Promise<void>
  reload: () => Promise<void>
  refreshTwins: () => Promise<void>
  openTwin: (id: string) => Promise<void>
  createTwin: (name: string, source: NewModelSource) => Promise<void>
  duplicateTwin: (id: string, name: string) => Promise<void>
  renameTwin: (id: string, name: string) => Promise<void>
  shareTwin: (id: string, visibility: Visibility) => Promise<void>
  deleteTwin: (id: string) => Promise<void>
  saveNow: (force?: boolean) => Promise<void>
  publish: (note?: string, force?: boolean) => Promise<void>
  discardDraft: () => Promise<void>
  /** Puts an earlier version into the editor and saves it as the newest. */
  restoreVersion: (revision: number) => Promise<void>
}

const SAVE_DELAY_MS = 1500
const RETRY_MS = 10_000
const ORG_KEY = 'koralle.workspace.org'
const TWIN_KEY = (org: string) => `koralle.workspace.twin.${org}`
const ORG_PARAM = 'org'
const MODEL_PARAM = 'model'

let saveTimer: ReturnType<typeof setTimeout> | undefined
/** A save request is on its way; a second one would carry an outdated revision. */
let inFlight = false
/** True while a server model is put into the editor, so that does not count as an edit. */
let applying = false
/** The model as last loaded or saved; layout measurements that change nothing are not edits. */
let lastSaved = ''

const snapshot = () => JSON.stringify(useModelStore.getState().getModel())

/** Starting point for a model without content. */
function emptyModel(org: OrgAccess): KoralleModel {
  return { schemaVersion: SCHEMA_VERSION, organization: { id: org.slug, name: org.name }, nodes: [], edges: [] }
}

/** Whether the open model is saved on edit. Older backends send no flags: then managers may write. */
export function canEditTwin(org: OrgAccess | null, twin: TwinSummary | null): boolean {
  if (!org || !twin) return false
  if (twin.canEdit !== undefined) return twin.canEdit
  return org.role === 'ADMIN' || org.role === 'MANAGER'
}

/** Shared models are edited in drafts (when the backend supports them). */
export const usesDraft = (twin: TwinSummary | null) => twin?.visibility === 'organization' && twin.draft !== undefined

/** Edits are saved: into the draft of a shared model, or directly into an own model. */
const autosaves = (org: OrgAccess | null, twin: TwinSummary | null) => usesDraft(twin) || canEditTwin(org, twin)

export const canPublish = (org: OrgAccess | null) => org?.role === 'ADMIN' || org?.role === 'MANAGER'

function store(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // storage unavailable
  }
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function urlParam(name: string): string | null {
  try {
    return new URLSearchParams(window.location.search).get(name)
  } catch {
    return null
  }
}

/** Keeps the open model in the address, so a link opens the same model (for those who may see it). */
function setModelParam(id: string | null) {
  try {
    const url = new URL(window.location.href)
    if (id) url.searchParams.set(MODEL_PARAM, id)
    else url.searchParams.delete(MODEL_PARAM)
    window.history.replaceState(null, '', url)
  } catch {
    // address bar not writable (embedded preview)
  }
}

function describe(err: unknown): string {
  if (err instanceof TwinApiError) {
    const first = err.details[0]
    return first ? `${err.message} (${first.path}: ${first.message})` : err.message
  }
  return err instanceof Error ? err.message : String(err)
}

function applyModel(model: KoralleModel) {
  applying = true
  try {
    useModelStore.getState().loadModel(model)
  } finally {
    applying = false
  }
  lastSaved = snapshot()
}

const summaryOf = (t: TwinSummary): TwinSummary => {
  const { id, name, revision, nodes, updated_at, updated_by, visibility, owner, mine, canEdit, canShare, canDelete, draft, active } = t
  return { id, name, revision, nodes, updated_at, updated_by, visibility, owner, mine, canEdit, canShare, canDelete, draft, active }
}

export const useWorkspaceStore = create<WorkspaceStore>()((set, get) => {
  const fail = (err: unknown) => {
    set({ sync: err instanceof TwinApiError && err.status === 400 ? 'invalid' : 'error', message: describe(err) })
  }

  /** Puts a loaded model into the editor (the own draft, if there is one) and makes it the open one. */
  const open = async (detail: TwinDetail) => {
    const { org } = get()
    const summary = summaryOf(detail)
    let model = detail.model
    let draft: DraftInfo | null = null
    if (usesDraft(summary) && summary.draft) {
      try {
        const d = await twinClient.getDraft(org!.slug, detail.id)
        model = d.model
        draft = { baseRevision: d.baseRevision, updatedAt: d.updatedAt, outdated: d.outdated, changes: d.changes }
      } catch {
        // draft gone meanwhile: show the published state
      }
    }
    applyModel(model)
    store(TWIN_KEY(org!.slug), detail.id)
    setModelParam(detail.id)
    set({
      twin: summary,
      twins: [summary, ...get().twins.filter((t) => t.id !== detail.id)].sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
      sync: draft ? 'draft' : autosaves(org, summary) ? 'saved' : 'readonly',
      draft,
      publishConflict: false,
      message: null,
      savedAt: draft ? draft.updatedAt : detail.updated_at,
      savedBy: draft ? null : detail.updated_by,
    })
  }

  const patchTwin = (summary: TwinSummary) => {
    const s = summaryOf(summary)
    set({
      twins: get().twins.map((t) => (t.id === s.id ? { ...t, ...s } : t)),
      twin: get().twin?.id === s.id ? { ...get().twin!, ...s } : get().twin,
    })
    const ws = get()
    if (ws.twin?.id === s.id && ws.sync !== 'dirty' && ws.sync !== 'saving' && ws.sync !== 'draft')
      set({ sync: autosaves(ws.org, ws.twin) ? 'saved' : 'readonly' })
  }

  return {
    org: null,
    twins: [],
    twin: null,
    sync: 'local',
    message: null,
    savedAt: null,
    savedBy: null,
    draft: null,
    publishConflict: false,

    choices: () => {
      const orgs = useAuthStore.getState().organizations ?? []
      return [...orgs.filter((o) => o.member !== false), ...orgs.filter((o) => o.member === false)]
    },

    selectOrg: async (slug) => {
      const org = get().choices().find((o) => o.slug === slug)
      if (!org) return
      clearTimeout(saveTimer)
      store(ORG_KEY, slug)
      set({ org, twin: null, twins: [], draft: null, sync: 'loading', message: null })
      await get().reload()
    },

    reload: async () => {
      const { org } = get()
      if (!org) return
      clearTimeout(saveTimer)
      set({ sync: 'loading', message: null })
      try {
        const twins = await twinClient.list(org.slug)
        if (get().org?.slug !== org.slug) return
        set({ twins: twins.map(summaryOf) })
        if (twins.length === 0) {
          // Nothing to open: start empty under this organization, never with another organization's model.
          applyModel(emptyModel(org))
          setModelParam(null)
          set({ twin: null, draft: null, sync: 'empty' })
          return
        }
        // Which model: the link, the last one opened here, a shared one, or the newest.
        const wanted = [urlParam(MODEL_PARAM), get().twin?.id, read(TWIN_KEY(org.slug))]
        const pick =
          wanted.map((id) => twins.find((t) => t.id === id)).find(Boolean) ?? twins.find((t) => t.visibility === 'organization') ?? twins[0]
        const detail = await twinClient.get(org.slug, pick.id)
        if (get().org?.slug !== org.slug) return
        await open(detail)
      } catch (err) {
        set({ sync: 'error', message: describe(err) })
      }
    },

    refreshTwins: async () => {
      const { org } = get()
      if (!org) return
      try {
        const twins = await twinClient.list(org.slug)
        if (get().org?.slug === org.slug) set({ twins: twins.map(summaryOf) })
      } catch {
        // the list stays as it is
      }
    },

    openTwin: async (id) => {
      const { org } = get()
      if (!org) return
      // Save pending edits of the model we leave first.
      if (get().sync === 'dirty') await get().saveNow()
      clearTimeout(saveTimer)
      set({ sync: 'loading', message: null })
      try {
        await open(await twinClient.get(org.slug, id))
      } catch (err) {
        fail(err)
      }
    },

    createTwin: async (name, source) => {
      const { org } = get()
      if (!org) return
      if (get().sync === 'dirty') await get().saveNow()
      clearTimeout(saveTimer)
      set({ sync: 'saving', message: null })
      const content = source === 'current' ? useModelStore.getState().getModel() : source === 'template' ? createMagnaModel() : emptyModel(org)
      // The model belongs to this organization, whatever it was started from.
      const model: KoralleModel = { ...content, organization: { ...content.organization, id: org.slug, name: org.name } }
      try {
        await open(await twinClient.create(org.slug, name.trim() || org.name, model))
      } catch (err) {
        fail(err)
      }
    },

    duplicateTwin: async (id, name) => {
      const { org } = get()
      if (!org) return
      if (get().sync === 'dirty' && get().twin?.id === id) await get().saveNow()
      try {
        await open(await twinClient.duplicate(org.slug, id, name))
        useModelStore.getState().notify('Private Kopie angelegt.', 'success')
      } catch (err) {
        fail(err)
      }
    },

    renameTwin: async (id, name) => {
      const { org } = get()
      if (!org || !name.trim()) return
      try {
        patchTwin(await twinClient.rename(org.slug, id, name.trim()))
      } catch (err) {
        useModelStore.getState().notify(describe(err), 'error')
      }
    },

    shareTwin: async (id, visibility) => {
      const { org } = get()
      if (!org) return
      try {
        patchTwin(await twinClient.share(org.slug, id, visibility))
        useModelStore.getState().notify(visibility === 'organization' ? 'Modell geteilt.' : 'Modell ist jetzt privat.', 'success')
      } catch (err) {
        useModelStore.getState().notify(describe(err), 'error')
      }
    },

    deleteTwin: async (id) => {
      const { org } = get()
      if (!org) return
      try {
        await twinClient.remove(org.slug, id)
        const rest = get().twins.filter((t) => t.id !== id)
        set({ twins: rest })
        if (get().twin?.id === id) {
          store(TWIN_KEY(org.slug), null)
          setModelParam(null)
          set({ twin: null })
          await get().reload()
        }
      } catch (err) {
        useModelStore.getState().notify(describe(err), 'error')
      }
    },

    saveNow: async (force = false) => {
      const { org, twin, sync } = get()
      if (!org || !twin || !autosaves(org, twin) || inFlight) return
      if (sync === 'conflict' && !force) return
      clearTimeout(saveTimer)
      inFlight = true
      set({ sync: 'saving', message: null })
      const model = useModelStore.getState().getModel()
      const sent = JSON.stringify(model)
      if (usesDraft(twin)) {
        // Shared model: the change goes into the own draft, nobody else sees it yet.
        try {
          const draft = await twinClient.saveDraft(org.slug, twin.id, model)
          lastSaved = sent
          const editedMeanwhile = get().sync === 'dirty'
          inFlight = false
          set({ draft, sync: editedMeanwhile ? 'dirty' : 'draft', savedAt: draft.updatedAt, savedBy: null, twin: { ...twin, draft } })
          if (editedMeanwhile) scheduleSave()
        } catch (err) {
          set({ sync: err instanceof TwinApiError && err.status === 400 ? 'invalid' : 'error', message: describe(err) })
          if (!(err instanceof TwinApiError && err.status === 400)) saveTimer = setTimeout(() => void get().saveNow(), RETRY_MS)
        } finally {
          inFlight = false
        }
        return
      }
      try {
        const saved = await twinClient.save(org.slug, twin.id, model, force ? undefined : twin.revision)
        lastSaved = sent
        // An edit made while saving is saved next.
        const editedMeanwhile = get().sync === 'dirty'
        inFlight = false
        const summary = { ...twin, ...summaryOf(saved) }
        set({
          twin: summary,
          twins: get().twins.map((t) => (t.id === summary.id ? summary : t)),
          sync: editedMeanwhile ? 'dirty' : 'saved',
          savedAt: saved.updated_at,
          savedBy: saved.updated_by,
        })
        if (editedMeanwhile) scheduleSave()
      } catch (err) {
        if (err instanceof TwinApiError && err.status === 409) {
          set({ sync: 'conflict', message: 'Jemand anderes hat das Modell inzwischen gespeichert.' })
        } else if (err instanceof TwinApiError && err.status === 400) {
          set({ sync: 'invalid', message: describe(err) })
        } else if (err instanceof TwinApiError && err.status === 403) {
          set({ sync: 'readonly', message: 'Keine Schreibrechte für dieses Modell.' })
        } else {
          set({ sync: 'error', message: describe(err) })
          saveTimer = setTimeout(() => void get().saveNow(), RETRY_MS)
        }
      } finally {
        inFlight = false
      }
    },

    publish: async (note = '', force = false) => {
      const { org, twin } = get()
      if (!org || !twin || !get().draft) return
      if (get().sync === 'dirty') await get().saveNow()
      set({ sync: 'saving', message: null })
      try {
        const published = await twinClient.publish(org.slug, twin.id, { note, force })
        await open(published)
        useModelStore.getState().notify(`Veröffentlicht als Version ${published.revision}.`, 'success')
      } catch (err) {
        if (err instanceof TwinApiError && err.status === 409) {
          set({ sync: 'draft', publishConflict: true, message: err.message })
        } else {
          set({ sync: 'draft', message: describe(err) })
        }
      }
    },

    discardDraft: async () => {
      const { org, twin } = get()
      if (!org || !twin) return
      clearTimeout(saveTimer)
      try {
        await twinClient.discardDraft(org.slug, twin.id)
        await open(await twinClient.get(org.slug, twin.id))
        useModelStore.getState().notify('Entwurf verworfen. Rückgängig mit Strg+Z.', 'success')
      } catch (err) {
        set({ message: describe(err) })
      }
    },

    restoreVersion: async (revision) => {
      const { org, twin } = get()
      if (!org || !twin || !canEditTwin(org, twin)) return
      clearTimeout(saveTimer)
      set({ sync: 'saving', message: null })
      try {
        const restored = await twinClient.restore(org.slug, twin.id, revision, twin.revision)
        await open(restored)
        useModelStore.getState().notify(`Version ${revision} wiederhergestellt (gespeichert als Version ${restored.revision}).`, 'success')
      } catch (err) {
        if (err instanceof TwinApiError && err.status === 409) {
          set({ sync: 'conflict', message: 'Jemand anderes hat das Modell inzwischen gespeichert. Erst neu laden.' })
        } else {
          set({ sync: 'error', message: describe(err) })
        }
        throw err
      }
    },
  }
})

function scheduleSave() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => void useWorkspaceStore.getState().saveNow(), SAVE_DELAY_MS)
}

/** Organization for API calls: the workspace's when signed in to the backend, else the model's. */
export function apiOrgId(): string {
  return useWorkspaceStore.getState().org?.slug ?? useModelStore.getState().organization.id
}

export function useApiOrgId(): string {
  const ws = useWorkspaceStore((s) => s.org?.slug)
  const model = useModelStore((s) => s.organization.id)
  return ws ?? model
}

// Choose the organization once the backend told us which ones the user may open.
useAuthStore.subscribe((state, prev) => {
  if (state.organizations === prev.organizations) return
  const ws = useWorkspaceStore.getState()
  if (!state.organizations) {
    clearTimeout(saveTimer)
    useWorkspaceStore.setState({ org: null, twin: null, twins: [], draft: null, sync: 'local', message: null })
    return
  }
  const choices = ws.choices()
  if (choices.length === 0) return
  const wanted = urlParam(ORG_PARAM) ?? read(ORG_KEY)
  const pick = choices.find((o) => o.slug === wanted) ?? choices[0]
  void ws.selectOrg(pick.slug)
})

// Edits are saved shortly after they happen.
useModelStore.subscribe((state, prev) => {
  if (applying) return
  if (state.nodes === prev.nodes && state.edges === prev.edges && state.organization === prev.organization) return
  const ws = useWorkspaceStore.getState()
  if (!ws.twin || !autosaves(ws.org, ws.twin)) return
  if (ws.sync === 'conflict' || ws.sync === 'loading') return
  if (snapshot() === lastSaved) {
    if (ws.sync === 'dirty') useWorkspaceStore.setState({ sync: ws.draft ? 'draft' : 'saved' }) // edited back to the saved state
    return
  }
  useWorkspaceStore.setState({ sync: 'dirty' })
  scheduleSave()
})
