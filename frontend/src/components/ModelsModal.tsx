import { Copy, FolderOpen, Pencil, Plus, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useUiStore } from '../store/useUiStore'
import { useWorkspaceStore, type NewModelSource } from '../workspace/useWorkspaceStore'
import { Modal } from './Modals'
import { ShareButton } from './ShareButton'

const time = (iso: string) => new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })

const SOURCES: { id: NewModelSource; label: string }[] = [
  { id: 'empty', label: 'Leer' },
  { id: 'template', label: 'Vorlage Magna Meerane' },
  { id: 'current', label: 'Kopie des geöffneten Modells' },
]

/** Models of the organization: open, create, copy, rename, share, delete. */
export function ModelsModal() {
  const close = useCallback(() => useUiStore.getState().setModal(null), [])
  const ws = useWorkspaceStore()
  const [name, setName] = useState('')
  const [source, setSource] = useState<NewModelSource>('empty')
  const [renaming, setRenaming] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [confirm, setConfirm] = useState<string | null>(null)

  useEffect(() => {
    void useWorkspaceStore.getState().refreshTwins()
  }, [])

  const mine = ws.twins.filter((t) => t.visibility === 'private')
  const shared = ws.twins.filter((t) => t.visibility !== 'private')

  const create = async () => {
    await ws.createTwin(name || (source === 'template' ? 'Magna Meerane' : 'Neues Modell'), source)
    setName('')
    close()
  }

  const row = (t: (typeof ws.twins)[number]) => {
    const current = t.id === ws.twin?.id
    return (
      <li key={t.id} className={`models__item${current ? ' is-current' : ''}`}>
        <div className="models__main">
          {renaming === t.id ? (
            <form
              className="models__rename"
              onSubmit={(e) => {
                e.preventDefault()
                void ws.renameTwin(t.id, draft)
                setRenaming(null)
              }}
            >
              <input className="input" value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus aria-label="Name" />
              <button type="submit" className="btn btn--small btn--primary">
                OK
              </button>
            </form>
          ) : (
            <span className="models__name">
              {t.name}
              {current && <span className="versions__badge">geöffnet</span>}
              {t.draft && <span className="versions__badge">Entwurf</span>}
              {t.active && <span className="versions__badge reg-badge--active">aktiv R{t.active.release}</span>}
            </span>
          )}
          <span className="note">
            {t.owner && !t.mine ? `${t.owner} · ` : ''}
            {t.nodes !== undefined ? `${t.nodes} Module · ` : ''}
            {time(t.updated_at)}
          </span>
        </div>
        <div className="models__actions">
          <ShareButton visibility={t.visibility} canShare={t.canShare} onChange={(v) => void ws.shareTwin(t.id, v)} />
          {!current && (
            <button type="button" className="btn btn--small" onClick={() => void ws.openTwin(t.id).then(close)}>
              <FolderOpen size={13} aria-hidden="true" />
              Öffnen
            </button>
          )}
          <button type="button" className="btn btn--icon btn--small btn--ghost" title="Private Kopie" aria-label={`${t.name} kopieren`} onClick={() => void ws.duplicateTwin(t.id, `${t.name} (Kopie)`).then(close)}>
            <Copy size={13} />
          </button>
          {t.canEdit && (
            <button
              type="button"
              className="btn btn--icon btn--small btn--ghost"
              title="Umbenennen"
              aria-label={`${t.name} umbenennen`}
              onClick={() => {
                setRenaming(t.id)
                setDraft(t.name)
              }}
            >
              <Pencil size={13} />
            </button>
          )}
          {t.canDelete &&
            (confirm === t.id ? (
              <button type="button" className="btn btn--small btn--danger" onClick={() => void ws.deleteTwin(t.id).then(() => setConfirm(null))}>
                Löschen bestätigen
              </button>
            ) : (
              <button type="button" className="btn btn--icon btn--small btn--ghost btn--danger" title="Löschen" aria-label={`${t.name} löschen`} onClick={() => setConfirm(t.id)}>
                <Trash2 size={13} />
              </button>
            ))}
        </div>
      </li>
    )
  }

  return (
    <Modal
      title={`Modelle · ${ws.org?.name ?? ''}`}
      onClose={close}
      footer={
        <button type="button" className="btn" onClick={close}>
          Schließen
        </button>
      }
    >
      <section className="models__section">
        <h3 className="section-title">Geteilt</h3>
        {shared.length === 0 ? <p className="note">Keine geteilten Modelle.</p> : <ul className="models">{shared.map(row)}</ul>}
      </section>
      <section className="models__section">
        <h3 className="section-title">Privat</h3>
        {mine.length === 0 ? <p className="note">Keine privaten Modelle.</p> : <ul className="models">{mine.map(row)}</ul>}
      </section>
      <section className="models__section models__new">
        <h3 className="section-title">Neues Modell</h3>
        <div className="models__form">
          <input className="input" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} aria-label="Name des neuen Modells" />
          <select className="select" value={source} onChange={(e) => setSource(e.target.value as NewModelSource)} aria-label="Inhalt">
            {SOURCES.filter((s) => s.id !== 'current' || ws.twin || ws.sync === 'empty').map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
          <button type="button" className="btn btn--primary" onClick={() => void create()}>
            <Plus size={14} aria-hidden="true" />
            Anlegen
          </button>
        </div>
        <p className="note">Neue Modelle und Kopien sind privat, bis du sie teilst.</p>
      </section>
    </Modal>
  )
}
