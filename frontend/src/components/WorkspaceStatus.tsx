import { AlertTriangle, Check, CloudOff, Copy, Eye, FolderOpen, History, Loader2, Lock, PencilLine, PackageCheck, RefreshCw, Save, Upload, Users } from 'lucide-react'
import { summarizeChanges } from '../workspace/versionSummary'
import { useEffect, useRef, useState } from 'react'
import { useUiStore } from '../store/useUiStore'
import { canEditTwin, canPublish, usesDraft, useWorkspaceStore, type SyncState } from '../workspace/useWorkspaceStore'
import { useRegistryStore } from '../registry/useRegistryStore'
import { useModelStore } from '../store/useModelStore'

const LABEL: Record<SyncState, string> = {
  local: 'Lokal',
  loading: 'Lädt …',
  empty: 'Kein Modell',
  saved: 'Gespeichert',
  draft: 'Entwurf',
  dirty: 'Ungespeichert',
  saving: 'Speichert …',
  conflict: 'Konflikt',
  invalid: 'Ungültig',
  readonly: 'Nur lesen',
  error: 'Fehler',
}

function StatusIcon({ sync }: { sync: SyncState }) {
  const size = 14
  if (sync === 'saved') return <Check size={size} aria-hidden="true" />
  if (sync === 'draft') return <PencilLine size={size} aria-hidden="true" />
  if (sync === 'saving' || sync === 'loading') return <Loader2 size={size} className="spin" aria-hidden="true" />
  if (sync === 'readonly') return <Eye size={size} aria-hidden="true" />
  if (sync === 'conflict' || sync === 'invalid') return <AlertTriangle size={size} aria-hidden="true" />
  if (sync === 'error') return <CloudOff size={size} aria-hidden="true" />
  return <Save size={size} aria-hidden="true" />
}

const time = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''

/** Organization and save state of the model (only when signed in to the platform backend). */
export function WorkspaceStatus() {
  const ws = useWorkspaceStore()
  const setModal = useUiStore((s) => s.setModal)
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const [releasing, setReleasing] = useState(false)
  const [releaseName, setReleaseName] = useState('')
  const [releaseNote, setReleaseNote] = useState('')
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [open])

  // Conflicts and rejected saves need attention: open the details by themselves.
  useEffect(
    () =>
      useWorkspaceStore.subscribe((state, prev) => {
        if (state.sync !== prev.sync && (state.sync === 'conflict' || state.sync === 'invalid')) setOpen(true)
        if (state.publishConflict && !prev.publishConflict) setOpen(true)
      }),
    [],
  )

  if (ws.sync === 'local' || !ws.org) return null
  const choices = ws.choices()
  const twin = ws.twin
  const editable = canEditTwin(ws.org, twin)
  const shared = twin?.visibility === 'organization'
  const tone = ws.sync === 'conflict' || ws.sync === 'invalid' || ws.sync === 'error' ? ' ws-status--alert' : ''
  const openModal = (m: 'models' | 'versions') => {
    setOpen(false)
    setModal(m)
  }

  return (
    <div className="popover-anchor" ref={ref}>
      <button
        type="button"
        className={`btn ws-status${tone}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        title={`${twin?.name ?? 'Kein Modell'} · ${shared ? 'geteilt' : 'privat'} · ${LABEL[ws.sync]}`}
      >
        <StatusIcon sync={ws.sync} />
        <span className="btn__text ws-status__org">{twin?.name ?? 'Kein Modell'}</span>
        {twin && (shared ? <Users size={13} aria-label="geteilt" /> : <Lock size={13} aria-label="privat" />)}
        <span className="btn__text ws-status__state">{ws.sync === 'saved' && shared ? 'Veröffentlicht' : LABEL[ws.sync]}</span>
        {twin?.active && (
          <span className="ws-status__active" title={`Im ${twin.active.drz} aktiv: R${twin.active.release}`}>
            aktiv
          </span>
        )}
      </button>
      {open && (
        <div className="popover workspace-pop" role="dialog" aria-label="Modell und Organisation">
          {choices.length > 1 ? (
            <label className="workspace-pop__org">
              <span>Organisation</span>
              <select value={ws.org.slug} onChange={(e) => void ws.selectOrg(e.target.value)}>
                {choices.map((o) => (
                  <option key={o.slug} value={o.slug}>
                    {o.name}
                    {o.member === false ? ' (Admin)' : ''}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <h3>{ws.org.name}</h3>
          )}

          {twin ? (
            <p className="workspace-pop__meta">
              <strong>{twin.name}</strong> · {shared ? 'geteilt' : 'privat'} · Version {twin.revision}
              {ws.savedAt && (
                <>
                  <br />
                  zuletzt {time(ws.savedAt)}
                  {ws.savedBy ? ` von ${ws.savedBy}` : ''}
                </>
              )}
            </p>
          ) : ws.sync === 'empty' ? (
            <p className="workspace-pop__meta">Noch kein Modell.</p>
          ) : null}

          {twin?.active && (
            <p className="workspace-pop__meta">
              Im {twin.active.drz} aktiv: R{twin.active.release} (Version {twin.active.revision})
              {twin.active.revision !== null && twin.active.revision < twin.revision ? ' · veröffentlichter Stand ist neuer' : ''}
            </p>
          )}
          {ws.sync === 'readonly' && <p className="workspace-pop__meta">Nur lesen. Änderungen als private Kopie speichern.</p>}
          {twin && ws.draft && (
            <div className="workspace-pop__draft">
              <strong>Entwurf, nicht veröffentlicht</strong>
              <ul className="versions__changes">
                {summarizeChanges(ws.draft.changes).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              {ws.draft.outdated && <p className="workspace-pop__msg">Inzwischen wurde Version {twin.revision} veröffentlicht.</p>}
              {editable ? (
                <>
                  <input className="input" placeholder="Notiz zur Version (optional)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Notiz zur Version" />
                  <div className="workspace-pop__actions">
                    {ws.publishConflict ? (
                      <button type="button" className="btn btn--small btn--primary" onClick={() => void ws.publish(note, true).then(() => setNote(''))}>
                        Trotzdem veröffentlichen
                      </button>
                    ) : (
                      <button type="button" className="btn btn--small btn--primary" onClick={() => void ws.publish(note).then(() => setNote(''))}>
                        <Upload size={14} aria-hidden="true" />
                        Veröffentlichen
                      </button>
                    )}
                    <button type="button" className="btn btn--small" onClick={() => void ws.discardDraft()}>
                      Verwerfen
                    </button>
                  </div>
                </>
              ) : (
                <div className="workspace-pop__actions">
                  <span className="note">Veröffentlichen dürfen Manager.</span>
                  <button type="button" className="btn btn--small" onClick={() => void ws.createTwin(`${twin.name} (Entwurf)`, 'current')}>
                    <Copy size={14} aria-hidden="true" />
                    Als privates Modell
                  </button>
                  <button type="button" className="btn btn--small" onClick={() => void ws.discardDraft()}>
                    Verwerfen
                  </button>
                </div>
              )}
            </div>
          )}
          {ws.message && <p className="workspace-pop__msg">{ws.message}</p>}

          {twin && releasing && (
            <form
              className="workspace-pop__draft"
              onSubmit={(e) => {
                e.preventDefault()
                void useRegistryStore
                  .getState()
                  .releaseModel(ws.org!.slug, twin.id, { name: releaseName, note: releaseNote })
                  .then((r) => {
                    if (!r) return
                    setReleasing(false)
                    setReleaseName('')
                    setReleaseNote('')
                    void ws.refreshTwins()
                  })
              }}
            >
              <strong>Version {twin.revision} freigeben</strong>
              <input className="input" placeholder="Name (optional), z. B. Ist-Stand" value={releaseName} onChange={(e) => setReleaseName(e.target.value)} aria-label="Name des Releases" />
              <input className="input" placeholder="Notiz (optional)" value={releaseNote} onChange={(e) => setReleaseNote(e.target.value)} aria-label="Notiz zum Release" />
              <div className="workspace-pop__actions">
                <button type="submit" className="btn btn--small btn--primary">
                  Freigeben
                </button>
                <button type="button" className="btn btn--small" onClick={() => setReleasing(false)}>
                  Abbrechen
                </button>
                <button
                  type="button"
                  className="btn btn--small btn--ghost"
                  onClick={() => {
                    setOpen(false)
                    useModelStore.getState().setView('registry')
                  }}
                >
                  Registry
                </button>
              </div>
            </form>
          )}

          <div className="workspace-pop__actions">
            <button type="button" className="btn btn--small btn--primary" onClick={() => openModal('models')}>
              <FolderOpen size={14} aria-hidden="true" />
              Modelle
            </button>
            {ws.sync === 'readonly' && twin && (
              <button type="button" className="btn btn--small" onClick={() => void ws.createTwin(`${twin.name} (Kopie)`, 'current')}>
                <Copy size={14} aria-hidden="true" />
                Private Kopie
              </button>
            )}
            {twin && shared && canPublish(ws.org) && !ws.draft && ws.sync === 'saved' && !releasing && (
              <button type="button" className="btn btn--small" onClick={() => setReleasing(true)} title={`Version ${twin.revision} als Release in die Registry`}>
                <PackageCheck size={14} aria-hidden="true" />
                Freigeben
              </button>
            )}
            {twin?.canShare && (
              <button type="button" className="btn btn--small" onClick={() => void ws.shareTwin(twin.id, shared ? 'private' : 'organization')}>
                {shared ? <Lock size={14} aria-hidden="true" /> : <Users size={14} aria-hidden="true" />}
                {shared ? 'Privat machen' : 'Teilen'}
              </button>
            )}
            {ws.sync === 'conflict' && (
              <>
                <button type="button" className="btn btn--small" onClick={() => void ws.reload()}>
                  Stand vom Server laden
                </button>
                <button type="button" className="btn btn--small btn--primary" onClick={() => void ws.saveNow(true)}>
                  Meinen Stand speichern
                </button>
              </>
            )}
            {(ws.sync === 'dirty' || ws.sync === 'error') && (editable || usesDraft(twin)) && (
              <button type="button" className="btn btn--small" onClick={() => void ws.saveNow()}>
                <Save size={14} aria-hidden="true" />
                Jetzt speichern
              </button>
            )}
            {twin && (
              <button type="button" className="btn btn--small" onClick={() => openModal('versions')}>
                <History size={14} aria-hidden="true" />
                Versionen
              </button>
            )}
            {ws.sync !== 'conflict' && ws.sync !== 'empty' && (
              <button type="button" className="btn btn--small" onClick={() => void ws.reload()} title="Gespeicherten Stand neu laden">
                <RefreshCw size={14} aria-hidden="true" />
                Neu laden
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
