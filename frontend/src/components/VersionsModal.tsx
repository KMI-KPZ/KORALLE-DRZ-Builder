import { History, RotateCcw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useUiStore } from '../store/useUiStore'
import { twinClient, type TwinVersion } from '../workspace/twinClient'
import { canEditTwin, useWorkspaceStore } from '../workspace/useWorkspaceStore'
import { scoresByVersion, summarizeChanges, versionTime } from '../workspace/versionSummary'
import { simulationClient } from '../sim/client'
import { registryClient, type Release } from '../registry/registryClient'
import type { ResilienceCheck } from '../sim/contract'
import { BAND_COLOR } from '../sim/useResilienceStore'
import { Modal } from './Modals'

/** Saved versions of the organization's model: who changed what, and restore. */
export function VersionsModal() {
  const setModal = useUiStore((s) => s.setModal)
  const close = useCallback(() => setModal(null), [setModal])
  const org = useWorkspaceStore((s) => s.org)
  const twin = useWorkspaceStore((s) => s.twin)
  const sync = useWorkspaceStore((s) => s.sync)
  const restoreVersion = useWorkspaceStore((s) => s.restoreVersion)
  const [versions, setVersions] = useState<TwinVersion[] | null>(null)
  const [checks, setChecks] = useState<ResilienceCheck[]>([])
  const [releases, setReleases] = useState<Release[]>([])
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const canWrite = canEditTwin(org, twin)
  const current = twin?.revision

  useEffect(() => {
    if (!org || !twin) return
    let cancelled = false
    twinClient
      .versions(org.slug, twin.id)
      .then((v) => !cancelled && setVersions(v))
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : String(err)))
    simulationClient.resilience
      .history(org.slug, twin.id)
      .then((c) => !cancelled && setChecks(c))
      .catch(() => undefined) // scores are optional
    registryClient
      .releases(org.slug, { kind: 'model', twin: twin.id })
      .then((r) => !cancelled && setReleases(r))
      .catch(() => undefined) // registry is optional
    return () => {
      cancelled = true
    }
    // Reload after a restore (the twin revision changes).
  }, [org, twin, current])

  const restore = async (revision: number) => {
    setBusy(true)
    try {
      await restoreVersion(revision)
      close()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
      setConfirm(null)
    }
  }

  const scores = scoresByVersion(versions ?? [], checks)

  return (
    <Modal
      title={twin ? `Versionen · ${twin.name}` : 'Versionen'}
      onClose={close}
      footer={
        <button type="button" className="btn" onClick={close}>
          Schließen
        </button>
      }
    >
      <p>Wiederherstellen legt eine neue Version an. Nichts geht verloren.</p>
      {error && <p className="versions__error">{error}</p>}
      {!versions && !error && <p>Versionen werden geladen …</p>}
      {versions && (
        <ol className="versions">
          {versions.map((v, i) => {
            const isCurrent = v.revision === current
            const score = scores.get(v.revision)
            const older = versions.slice(i + 1).map((x) => scores.get(x.revision)).find(Boolean)
            return (
              <li key={v.revision} className={`versions__item${isCurrent ? ' versions__item--current' : ''}`}>
                <div className="versions__head">
                  <History size={14} aria-hidden="true" />
                  <strong>Version {v.revision}</strong>
                  {isCurrent && <span className="versions__badge">aktuell</span>}
                  {releases
                    .filter((r) => r.twinRevision === v.revision)
                    .map((r) => (
                      <span key={r.id} className={`versions__badge${r.active ? ' reg-badge--active' : ''}`} title={r.name || undefined}>
                        R{r.number}
                        {r.active ? ' aktiv' : ''}
                      </span>
                    ))}
                  {score && (
                    <span className="versions__score" title={`Resilienz ${score.score}/100${older ? `, davor ${older.score}` : ''}`}>
                      <span className="dot" style={{ ['--c' as string]: `var(${BAND_COLOR[score.band]})` }} />
                      Resilienz {score.score}
                      {older && older.score !== score.score && (
                        <span className={`sim-delta sim-delta--${score.score > older.score ? 'good' : 'bad'}`}>
                          {score.score > older.score ? '+' : '−'}
                          {Math.abs(score.score - older.score)}
                        </span>
                      )}
                    </span>
                  )}
                  <span className="versions__meta">
                    {versionTime(v.started_at, v.saved_at)}
                    {v.saved_by ? ` · ${v.saved_by}` : ''}
                  </span>
                </div>
                {v.note && <div className="versions__note">{v.note}</div>}
                <ul className="versions__changes">
                  {summarizeChanges(v.changes).map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
                {canWrite && !isCurrent && (
                  <div className="versions__actions">
                    {confirm === v.revision ? (
                      <>
                        <span className="versions__ask">
                          Diesen Stand wiederherstellen?
                          {sync === 'dirty' ? ' Ungespeicherte Änderungen gehen verloren.' : ''}
                        </span>
                        <button type="button" className="btn btn--small btn--primary" disabled={busy} onClick={() => void restore(v.revision)}>
                          Wiederherstellen
                        </button>
                        <button type="button" className="btn btn--small" disabled={busy} onClick={() => setConfirm(null)}>
                          Abbrechen
                        </button>
                      </>
                    ) : (
                      <button type="button" className="btn btn--small" onClick={() => setConfirm(v.revision)}>
                        <RotateCcw size={13} aria-hidden="true" />
                        Wiederherstellen
                      </button>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ol>
      )}
    </Modal>
  )
}
