import { PackageCheck, Save, Trash2 } from 'lucide-react'
import { useRegistryStore } from '../../registry/useRegistryStore'
import { canPublish, useWorkspaceStore } from '../../workspace/useWorkspaceStore'
import { useState } from 'react'
import { currentConfig, fingerprint, useStudyStore } from '../../sim/useStudyStore'
import { useResilienceStore } from '../../sim/useResilienceStore'
import { useSimStore } from '../../sim/useSimStore'
import { useSharingAvailable } from '../../sim/sharing'
import { useApiOrgId } from '../../workspace/useWorkspaceStore'
import { ShareButton } from '../ShareButton'

/** Load and save the scenarios and settings as a study; share it with the organization. */
export function StudyBar() {
  const orgId = useApiOrgId()
  const available = useSharingAvailable()
  const { studies, currentId, savedFingerprint, busy, error } = useStudyStore()
  const { open, saveAs, save, share, remove, detach } = useStudyStore.getState()
  // Re-render on changes of the configuration, to show unsaved changes.
  useSimStore((s) => s.config)
  useResilienceStore((s) => s.config)
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const [confirm, setConfirm] = useState(false)
  const manager = useWorkspaceStore((s) => canPublish(s.org))
  const twinShared = useWorkspaceStore((s) => s.twin?.visibility === 'organization')
  if (!available) return null

  const current = studies.find((s) => s.id === currentId)
  const changed = current !== undefined && savedFingerprint !== fingerprint(currentConfig())

  const submit = async () => {
    await saveAs(orgId, name)
    setNaming(false)
    setName('')
  }

  return (
    <div className="study-bar">
      <div className="study-bar__row">
        <select
          className="select"
          aria-label="Studie"
          value={currentId ?? ''}
          onChange={(e) => (e.target.value ? void open(orgId, e.target.value) : detach())}
          disabled={busy}
        >
          <option value="">Nicht gespeichert</option>
          {studies.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
              {s.visibility === 'organization' ? ' · geteilt' : ''}
              {!s.mine && s.owner ? ` · ${s.owner}` : ''}
            </option>
          ))}
        </select>
        {current?.canEdit && (
          <button type="button" className="btn btn--small" disabled={busy || !changed} onClick={() => void save(orgId)} title={changed ? 'Änderungen speichern' : 'Keine Änderungen'}>
            <Save size={13} aria-hidden="true" />
            Speichern
          </button>
        )}
        <button type="button" className="btn btn--small" disabled={busy} onClick={() => setNaming(!naming)}>
          {current ? 'Speichern unter' : 'Als Studie speichern'}
        </button>
        {current && (
          <ShareButton visibility={current.visibility ?? 'private'} canShare={current.canShare} onChange={(v) => void share(orgId, current.id, v)} compact />
        )}
        {current && manager && twinShared && !changed && (
          <button
            type="button"
            className="btn btn--icon btn--small btn--ghost"
            title="Als Konfiguration freigeben (Registry)"
            aria-label="Als Konfiguration freigeben"
            onClick={() => void useRegistryStore.getState().releaseConfig(orgId, current.id)}
          >
            <PackageCheck size={13} />
          </button>
        )}
        {current?.canDelete &&
          (confirm ? (
            <button
              type="button"
              className="btn btn--small btn--danger"
              onClick={() => {
                void remove(orgId, current.id)
                setConfirm(false)
              }}
            >
              Löschen
            </button>
          ) : (
            <button type="button" className="btn btn--icon btn--small btn--ghost btn--danger" title="Studie löschen" aria-label="Studie löschen" onClick={() => setConfirm(true)}>
              <Trash2 size={13} />
            </button>
          ))}
      </div>
      {naming && (
        <form
          className="study-bar__row"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <input className="input" placeholder="Name der Studie" value={name} onChange={(e) => setName(e.target.value)} autoFocus aria-label="Name der Studie" />
          <button type="submit" className="btn btn--small btn--primary" disabled={!name.trim() || busy}>
            Speichern
          </button>
        </form>
      )}
      {changed && <span className="note">Ungespeicherte Änderungen</span>}
      {error && <span className="note logic-error">{error}</span>}
    </div>
  )
}
