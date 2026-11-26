import { useSharingAvailable } from '../../sim/sharing'
import { useSimStore } from '../../sim/useSimStore'
import { useApiOrgId } from '../../workspace/useWorkspaceStore'

const time = (iso: string) => new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

/** Saved runs of the open model (own and shared), to open again. */
export function RunHistory() {
  const orgId = useApiOrgId()
  const available = useSharingAvailable()
  const history = useSimStore((s) => s.history)
  const active = useSimStore((s) => s.activeRunId)
  const openRun = useSimStore((s) => s.openRun)
  if (!available || history.length === 0) return null
  return (
    <section className="inspector__section" aria-labelledby="sim-history-title">
      <label className="field">
        <span className="field__label" id="sim-history-title">
          Gespeicherte Läufe
        </span>
        <select className="select" value={history.some((h) => h.id === active) ? (active ?? '') : ''} onChange={(e) => e.target.value && void openRun(orgId, e.target.value)}>
          <option value="">{history.length} Läufe</option>
          {history.map((h) => (
            <option key={h.id} value={h.id}>
              {time(h.createdAt)} · {h.scenarios.length} Varianten
              {h.twin && h.twinRevision == null ? ' · Entwurf' : h.twinRevision ? ` · V${h.twinRevision}` : ''}
              {h.visibility === 'organization' ? ' · geteilt' : ''}
              {!h.mine && h.createdBy ? ` · ${h.createdBy}` : ''}
            </option>
          ))}
        </select>
      </label>
    </section>
  )
}
