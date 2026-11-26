import { useWorkspaceStore } from '../workspace/useWorkspaceStore'
import { useSimStore } from './useSimStore'

/** Whether the backend keeps runs and studies per user (Django; not the engine dev server). */
export function useSharingAvailable(): boolean {
  const engine = useSimStore((s) => s.engine)
  const twin = useWorkspaceStore((s) => s.twin)
  return twin !== null && engine.status === 'online' && engine.info.features.sharing === true
}
