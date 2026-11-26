import { useModelStore } from '../../store/useModelStore'
import { useWorkspaceStore } from '../../workspace/useWorkspaceStore'

export const RUN_PARAM = 'run'

/** Link that opens this run (for everyone who may see it: the owner, or the organization once shared). */
export async function copyRunLink(orgId: string, runId: string, shared: boolean) {
  const url = new URL(window.location.href)
  url.searchParams.set(RUN_PARAM, runId)
  url.searchParams.set('org', orgId)
  const twin = useWorkspaceStore.getState().twin?.id
  if (twin) url.searchParams.set('model', twin)
  url.searchParams.delete('live')
  const notify = useModelStore.getState().notify
  try {
    await navigator.clipboard.writeText(url.toString())
    notify(shared ? 'Link kopiert.' : 'Link kopiert. Der Lauf ist privat, andere sehen ihn erst nach dem Teilen.', 'success')
  } catch {
    notify(url.toString(), 'info')
  }
}

export function runFromUrl(): string | null {
  try {
    const id = new URLSearchParams(window.location.search).get(RUN_PARAM)
    return id && /^[0-9a-f-]{36}$/.test(id) ? id : null
  } catch {
    return null
  }
}
