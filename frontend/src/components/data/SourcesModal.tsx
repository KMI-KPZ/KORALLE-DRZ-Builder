import { Copy, KeyRound, Plus, Trash2, Upload } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { sourcesClient, type DataSource, type IngestReport } from '../../sources/sourcesClient'
import { useSourceStore } from '../../sources/useSourceStore'
import { useUiStore } from '../../store/useUiStore'
import { useWorkspaceStore } from '../../workspace/useWorkspaceStore'
import { Modal } from '../Modals'

const dateTime = (iso: string) => new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })
const n = (v: number | undefined) => (v ?? 0).toLocaleString('de-DE')

function ReportLine({ r }: { r: Partial<IngestReport> }) {
  if (!r.read) return <span className="note">Noch nichts importiert.</span>
  return (
    <span className="note">
      {n(r.written)} Werte für {n(r.assets)} Anlagen
      {r.unmatchedTotal ? ` · beim Import ${n(r.unmatchedTotal)} ohne Anlage` : ''}
      {r.from && r.to ? ` · ${dateTime(r.from)} – ${dateTime(r.to)}` : ''}
    </span>
  )
}

/** Mapping of a source as JSON (admins); the backend checks it and names the problems. */
function MappingEditor({ orgId, source }: { orgId: string; source: DataSource }) {
  const [text, setText] = useState(() => JSON.stringify(source.config, null, 2))
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    let config: DataSource['config']
    try {
      config = JSON.parse(text) as DataSource['config']
    } catch {
      setError('Kein gültiges JSON.')
      return
    }
    setError(await useSourceStore.getState().update(orgId, source.id, { config }))
  }
  return (
    <div className="sources__mapping">
      <textarea className="input sources__json" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} aria-label="Konfiguration" />
      <div className="sources__actions">
        <button type="button" className="btn btn--small" onClick={() => void save()}>
          Speichern
        </button>
        {error && <span className="note logic-error">{error}</span>}
      </div>
    </div>
  )
}

function SourceItem({ orgId, source, admin }: { orgId: string; source: DataSource; admin: boolean }) {
  const { upload, remove, meta } = useSourceStore()
  const file = useRef<HTMLInputElement>(null)
  const [report, setReport] = useState<IngestReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [token, setToken] = useState<{ token: string; url: string; header: string } | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [editing, setEditing] = useState(false)
  const kind = meta?.connectors.find((c) => c.kind === source.kind)
  const pushes = kind?.mode === 'push'

  const run = async (dryRun: boolean) => {
    const f = file.current?.files?.[0]
    if (!f) return
    setBusy(true)
    setReport(await upload(orgId, source.id, f, dryRun))
    setBusy(false)
  }

  return (
    <li className="sources__item">
      <div className="sources__main">
        <strong>{source.name}</strong>
        <span className="note"> · {kind?.label ?? source.kind}</span>
        <div>
          <ReportLine r={source.last_report} />
        </div>
      </div>
      {admin && (
        <div className="sources__actions">
          {!pushes && (
            <>
              <input ref={file} type="file" accept=".csv,.zip,.json,.jsonl,.ndjson" className="sources__file" aria-label={`Datei für ${source.name}`} />
              <button type="button" className="btn btn--small" disabled={busy} onClick={() => void run(true)} title="Zeigt, was importiert würde">
                Probelauf
              </button>
              <button type="button" className="btn btn--small btn--primary" disabled={busy} onClick={() => void run(false)}>
                <Upload size={13} aria-hidden="true" />
                {busy ? 'Importiert …' : 'Importieren'}
              </button>
            </>
          )}
          {pushes && (
            <button type="button" className="btn btn--small" onClick={() => void sourcesClient.token(orgId, source.id).then(setToken)}>
              <KeyRound size={13} aria-hidden="true" />
              {source.hasToken ? 'Neuer Zugang' : 'Zugang erzeugen'}
            </button>
          )}
          <button type="button" className="btn btn--small btn--ghost" onClick={() => setEditing(!editing)} aria-expanded={editing}>
            Konfiguration
          </button>
          {confirm ? (
            <button type="button" className="btn btn--small btn--danger" onClick={() => void remove(orgId, source.id)}>
              Löschen bestätigen
            </button>
          ) : (
            <button type="button" className="btn btn--icon btn--small btn--ghost btn--danger" aria-label={`${source.name} löschen`} title="Löschen" onClick={() => setConfirm(true)}>
              <Trash2 size={13} />
            </button>
          )}
        </div>
      )}
      {token && (
        <div className="sources__token">
          <span className="note">Nur jetzt sichtbar. Systeme senden Datensätze per POST an:</span>
          <code>{`${window.location.origin}${token.url}`}</code>
          <code>
            {token.header}: {token.token}
          </code>
          <button type="button" className="btn btn--small btn--ghost" onClick={() => void navigator.clipboard?.writeText(token.token)}>
            <Copy size={13} aria-hidden="true" />
            Token kopieren
          </button>
        </div>
      )}
      {report && (
        <div className="sources__report">
          <ReportLine r={report} />
          {report.unmatched.length > 0 && (
            <span className="note">
              Ohne Anlage: {report.unmatched.slice(0, 8).map((u) => u.ref).join(', ')}
              {report.unmatched.length > 8 ? ' …' : ''}
            </span>
          )}
          {Object.keys(report.skipped).length > 0 && (
            <span className="note">
              Übersprungen: {Object.entries(report.skipped)
                .map(([k, v]) => `${k} ${n(v)}`)
                .join(', ')}
            </span>
          )}
          {report.preview && report.preview.length > 0 && <span className="note">Probelauf: nichts gespeichert.</span>}
        </div>
      )}
      {editing && <MappingEditor orgId={orgId} source={source} />}
    </li>
  )
}

/** Data sources of the organization: admins add and fill them, managers see what arrives. */
export function SourcesModal() {
  const close = useCallback(() => useUiStore.getState().setModal(null), [])
  const org = useWorkspaceStore((s) => s.org)
  const orgId = org?.slug ?? ''
  const admin = org?.role === 'ADMIN'
  const { sources, meta, loading, error, load, create } = useSourceStore()
  const [name, setName] = useState('')
  const [preset, setPreset] = useState('')

  useEffect(() => {
    if (orgId) void load(orgId, true)
  }, [orgId, load])

  return (
    <Modal
      title={`Datenquellen · ${org?.name ?? ''}`}
      onClose={close}
      wide
      footer={
        <button type="button" className="btn" onClick={close}>
          Schließen
        </button>
      }
    >
      {error && <p className="note logic-error">{error}</p>}
      {loading && sources.length === 0 ? (
        <p className="note">Lädt …</p>
      ) : sources.length === 0 ? (
        <p className="note">Noch keine Datenquelle.{admin ? '' : ' Anlegen können Admins der Organisation.'}</p>
      ) : (
        <ul className="sources">
          {sources.map((s) => (
            <SourceItem key={s.id} orgId={orgId} source={s} admin={admin} />
          ))}
        </ul>
      )}
      {admin && meta && (
        <section className="models__section models__new">
          <h3 className="section-title">Neue Datenquelle</h3>
          <form
            className="models__form"
            onSubmit={(e) => {
              e.preventDefault()
              void create(orgId, name.trim(), preset).then((s) => s && setName(''))
            }}
          >
            <input className="input" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} aria-label="Name der Datenquelle" />
            <select className="select" value={preset} onChange={(e) => setPreset(e.target.value)} aria-label="Vorlage">
              <option value="" disabled>
                Vorlage wählen
              </option>
              {meta.presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
            <button type="submit" className="btn btn--primary" disabled={!name.trim() || !preset}>
              <Plus size={14} aria-hidden="true" />
              Anlegen
            </button>
          </form>
          <p className="note">Die Vorlage legt fest, wie Zeit, Anlage und Signale gelesen werden. Unter „Konfiguration“ lässt sie sich für eigene Formate anpassen.</p>
        </section>
      )}
    </Modal>
  )
}
