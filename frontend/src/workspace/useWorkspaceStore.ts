import { create } from 'zustand'
import { useAuthStore, type OrgAccess } from '../auth/useAuthStore'
import { SCHEMA_VERSION } from '../model/jsonld'
import type { KoralleModel } from '../model/types'
import { useModelStore } from '../store/useModelStore'
import { TwinApiError, twinClient, type TwinSummary } from './twinClient'

/**
 * Workspace: which organization the user works in and the sync of the model with the backend.
 *
 * Signed in against the platform backend, the organization comes from the login (not from the
 * model file) and the model is the organization's twin: loaded at start, saved automatically
 * (validated by Pydantic on the server, every revision kept). Without backend login the Builder
 * works locally as before.
 */
export type SyncState =
  | 'local' // no backend: browser only
  | 'loading'
  | 'empty' // organization has no saved model yet
  | 'saved'
  | 'dirty'
  | 'saving'
  | 'conflict' // someone else saved meanwhile
  | 'invalid' // server rejected the model
  | 'readonly' // employee: may look, not save
  | 'error'

interface WorkspaceStore {
  org: OrgAccess | null
  twin: Pick<TwinSummary, 'id' | 'name' | 'revision'> | null
  sync: SyncState
  message: string | null
  savedAt: string | null
  savedBy: string | null
  /** Organizations to choose from (member ones first). */
  choices: () => OrgAccess[]
  selectOrg: (slug: string) => Promise<void>
  reload: () => Promise<void>
  saveNow: (force?: boolean) => Promise<void>
  createFromCurrent: () => Promise<void>
  /** Puts an earlier version into the editor and saves it as the newest. */
  restoreVersion: (revision: number) => Promise<void>
}

const SAVE_DELAY_MS = 1500
const RETRY_MS = 10_000
const ORG_KEY = 'koralle.workspace.org'
const ORG_PARAM = 'org'

let saveTimer: ReturnType<typeof setTimeout> | undefined
/** A save request is on its way; a second one would carry an outdated revision. */
let inFlight = false
/** True while a server model is put into the editor, so that does not count as an edit. */
let applying = false
/** The model as last loaded or saved; layout measurements that change nothing are not edits. */
let lastSaved = ''

const snapshot = () => JSON.stringify(useModelStore.getState().getModel())

/** Starting point for an organization without a saved model. */
function emptyModel(org: OrgAccess): KoralleModel {
  return { schemaVersion: SCHEMA_VERSION, organization: { id: org.slug, name: org.name }, nodes: [], edges: [] }
}

const canWrite = (org: OrgAccess | null) => org?.role === 'ADMIN' || org?.role === 'MANAGER'

function rememberOrg(slug: string) {
  try {
    localStorage.setItem(ORG_KEY, slug)
  } catch {
    // storage unavailable
  }
}

function preferredOrg(): string | null {
  try {
    return new URLSearchParams(window.location.search).get(ORG_PARAM) ?? localStorage.getItem(ORG_KEY)
  } catch {
    return null
  }
}

function describe(err: unknown): string {
  if (err instanceof TwinApiError) {
    const first = err.details[0]
    return first ? `${err.message} (${first.path}: ${first.message})` : err.message
  }
  return err instanceof Error ? err.message : String(err)
}

function applyModel(detail: { model: Parameters<ReturnType<typeof useModelStore.getState>['loadModel']>[0] }) {
  applying = true
  try {
    useModelStore.getState().loadModel(detail.model)
  } finally {
    applying = false
  }
  lastSaved = snapshot()
}

export const useWorkspaceStore = create<WorkspaceStore>()((set, get) => ({
  org: null,
  twin: null,
  sync: 'local',
  message: null,
  savedAt: null,
  savedBy: null,

  choices: () => {
    const orgs = useAuthStore.getState().organizations ?? []
    return [...orgs.filter((o) => o.member !== false), ...orgs.filter((o) => o.member === false)]
  },

  selectOrg: async (slug) => {
    const org = get().choices().find((o) => o.slug === slug)
    if (!org) return
    clearTimeout(saveTimer)
    rememberOrg(slug)
    set({ org, twin: null, sync: 'loading', message: null })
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
      if (twins.length === 0) {
        // No model yet: start empty under this organization, never with another organization's model.
        applyModel({ model: emptyModel(org) })
        set({ twin: null, sync: 'empty' })
        return
      }
      const detail = await twinClient.get(org.slug, twins[0].id)
      if (get().org?.slug !== org.slug) return
      applyModel(detail)
      set({
        twin: { id: detail.id, name: detail.name, revision: detail.revision },
        sync: canWrite(org) ? 'saved' : 'readonly',
        savedAt: detail.updated_at,
        savedBy: detail.updated_by,
      })
    } catch (err) {
      set({ sync: 'error', message: describe(err) })
    }
  },

  saveNow: async (force = false) => {
    const { org, twin, sync } = get()
    if (!org || !twin || !canWrite(org) || inFlight) return
    if (sync === 'conflict' && !force) return
    clearTimeout(saveTimer)
    inFlight = true
    set({ sync: 'saving', message: null })
    const model = useModelStore.getState().getModel()
    const sent = JSON.stringify(model)
    try {
      const saved = await twinClient.save(org.slug, twin.id, model, force ? undefined : twin.revision)
      lastSaved = sent
      // An edit made while saving is saved next.
      const editedMeanwhile = get().sync === 'dirty'
      inFlight = false
      set({
        twin: { ...twin, revision: saved.revision },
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
        set({ sync: 'readonly', message: 'Keine Schreibrechte in dieser Organisation.' })
      } else {
        set({ sync: 'error', message: describe(err) })
        saveTimer = setTimeout(() => void get().saveNow(), RETRY_MS)
      }
    } finally {
      inFlight = false
    }
  },

  createFromCurrent: async () => {
    const { org } = get()
    if (!org || !canWrite(org)) return
    set({ sync: 'saving', message: null })
    // The model belongs to this organization, whatever it was started from.
    const current = useModelStore.getState().getModel()
    const model: KoralleModel = { ...current, organization: { ...current.organization, id: org.slug, name: org.name } }
    applyModel({ model })
    try {
      const created = await twinClient.create(org.slug, org.name, model)
      lastSaved = JSON.stringify(model)
      set({
        twin: { id: created.id, name: created.name, revision: created.revision },
        sync: 'saved',
        savedAt: created.updated_at,
        savedBy: created.updated_by,
      })
    } catch (err) {
      set({ sync: err instanceof TwinApiError && err.status === 400 ? 'invalid' : 'error', message: describe(err) })
    }
  },

  restoreVersion: async (revision) => {
    const { org, twin } = get()
    if (!org || !twin || !canWrite(org)) return
    clearTimeout(saveTimer)
    set({ sync: 'saving', message: null })
    try {
      const restored = await twinClient.restore(org.slug, twin.id, revision, twin.revision)
      applyModel(restored)
      set({
        twin: { ...twin, revision: restored.revision },
        sync: 'saved',
        savedAt: restored.updated_at,
        savedBy: restored.updated_by,
      })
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
}))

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
    useWorkspaceStore.setState({ org: null, twin: null, sync: 'local', message: null })
    return
  }
  const choices = ws.choices()
  if (choices.length === 0) return
  const wanted = preferredOrg()
  const pick = choices.find((o) => o.slug === wanted) ?? choices[0]
  void ws.selectOrg(pick.slug)
})

// Edits are saved shortly after they happen.
useModelStore.subscribe((state, prev) => {
  if (applying) return
  if (state.nodes === prev.nodes && state.edges === prev.edges && state.organization === prev.organization) return
  const ws = useWorkspaceStore.getState()
  if (!ws.twin || !canWrite(ws.org)) return
  if (ws.sync === 'conflict' || ws.sync === 'loading') return
  if (snapshot() === lastSaved) {
    if (ws.sync === 'dirty') useWorkspaceStore.setState({ sync: 'saved' }) // edited back to the saved state
    return
  }
  useWorkspaceStore.setState({ sync: 'dirty' })
  scheduleSave()
})
