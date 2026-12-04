import { Archive, ArchiveRestore, GitCompareArrows, History, PackageCheck, Power, RotateCcw } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { registryClient, type Activation, type Comparison, type Release, type ReleaseKind } from '../../registry/registryClient'
import { useRegistryStore, type ActivationParts } from '../../registry/useRegistryStore'
import { canPublish, useWorkspaceStore } from '../../workspace/useWorkspaceStore'
import { useUiStore } from '../../store/useUiStore'
import { summarizeChanges, summarizeConfigChanges } from '../../workspace/versionSummary'

const time = (iso: string) => new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })

const changeLines = (kind: ReleaseKind, changes: Comparison['changes'] | undefined) =>
  !changes ? [] : kind === 'model' ? summarizeChanges(changes) : summarizeConfigChanges(changes)

/** "Werk Meerane R3" plus the source (model version or study). */
function ReleaseLabel({ r }: { r: Release }) {
  return (
    <span className="reg-label">
      <strong>
        {r.seriesName} R{r.number}
      </strong>
      {r.name && <span> · {r.name}</span>}
      {r.kind === 'model' ? (
        <span className="note"> · Version {r.twinRevision}</span>
      ) : r.kind === 'scenarios' && r.summary.study && r.summary.study !== r.name ? (
        <span className="note"> · {r.summary.study}</span>
      ) : null}
    </span>
  )
}

/** The parts an activation keeps when one of them changes. */
const partsOf = (a: Activation | null | undefined): ActivationParts | null =>
  a ? { modelRelease: a.modelRelease.id, scenarioRelease: a.scenarioRelease?.id ?? null, profileRelease: a.profileRelease?.id ?? null } : null

/** Whether released scenarios fit a model release (same model, all stations there). */
function useCompatibility(orgId: string, scenarios: string, model: string) {
  const [state, setState] = useState<{ key: string; issues: string[] } | null>(null)
  const key = `${scenarios}:${model}`
  useEffect(() => {
    if (!scenarios || !model) return
    let live = true
    registryClient
      .compatibility(orgId, scenarios, model)
      .then((r) => live && setState({ key, issues: r.issues }))
      .catch(() => live && setState({ key, issues: [] }))
    return () => {
      live = false
    }
  }, [orgId, scenarios, model, key])
  if (!scenarios || !model) return { checking: false, issues: [] as string[] }
  return state?.key === key ? { checking: false, issues: state.issues } : { checking: true, issues: [] as string[] }
}

/** The releases the DRZ runs now (its bill of materials), how far the model moved on since, and changing it. */
function ActiveCard({ manager, orgId }: { manager: boolean; orgId: string }) {
  const { drz, drzId, releases, activate, releaseModel } = useRegistryStore()
  const current = drz.find((d) => d.id === drzId)
  const a = current?.current
  const [editing, setEditing] = useState(false)
  const [model, setModel] = useState<string>('')
  const [scenarios, setScenarios] = useState<string>('')
  const [profile, setProfile] = useState<string>('')
  const [note, setNote] = useState('')
  const released = releases.filter((r) => r.status === 'released')
  const models = released.filter((r) => r.kind === 'model')
  const chosenModel = models.find((r) => r.id === model)
  const scenarioOptions = released.filter((r) => r.kind === 'scenarios' && r.series === chosenModel?.series)
  const profiles = released.filter((r) => r.kind === 'profile')
  const fit = useCompatibility(orgId, scenarios, model)

  const startEdit = () => {
    setModel(a?.modelRelease.id ?? models[0]?.id ?? '')
    setScenarios(a?.scenarioRelease?.id ?? '')
    setProfile(a?.profileRelease?.id ?? '')
    setNote('')
    setEditing(true)
  }

  if (!current) return null
  return (
    <section className="reg-card">
      <header className="reg-card__head">
        <h2>{current.name}</h2>
        {manager && !editing && models.length > 0 && (
          <button type="button" className="btn btn--small" onClick={startEdit}>
            <Power size={13} aria-hidden="true" />
            Aktivierung ändern
          </button>
        )}
      </header>
      {a ? (
        <dl className="reg-bom">
          <div>
            <dt>Modell</dt>
            <dd>
              <ReleaseLabel r={a.modelRelease} />
            </dd>
          </div>
          <div>
            <dt>Szenarien</dt>
            <dd>{a.scenarioRelease ? <ReleaseLabel r={a.scenarioRelease} /> : <span className="note">keine</span>}</dd>
          </div>
          <div>
            <dt>Bewertung</dt>
            <dd>{a.profileRelease ? <ReleaseLabel r={a.profileRelease} /> : <span className="note">Standardwerte</span>}</dd>
          </div>
          <div>
            <dt>Engine</dt>
            <dd>{a.engineVersion || '–'}</dd>
          </div>
          <div>
            <dt>Aktiviert</dt>
            <dd>
              {time(a.activatedAt)}
              {a.activatedBy ? ` · ${a.activatedBy}` : ''}
              {a.note ? ` · ${a.note}` : ''}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="note">Noch nichts aktiviert{models.length === 0 ? '. Erst ein Modell freigeben.' : '.'}</p>
      )}
      {current.modelState?.behind && (
        <div className="reg-behind">
          <div className="reg-behind__head">
            <strong>Veröffentlichter Stand ist neuer (Version {current.modelState.twinRevision})</strong>
            {manager && a?.modelRelease.twin && !releases.some((r) => r.kind === 'model' && r.twin === a.modelRelease.twin && r.twinRevision === current.modelState!.twinRevision) && (
              <button type="button" className="btn btn--small" onClick={() => void releaseModel(orgId, a.modelRelease.twin!)}>
                <PackageCheck size={13} aria-hidden="true" />
                Version {current.modelState.twinRevision} freigeben
              </button>
            )}
          </div>
          <ul className="versions__changes">
            {summarizeChanges(current.modelState.changes).map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </div>
      )}
      {editing && (
        <form
          className="reg-activate"
          onSubmit={(e) => {
            e.preventDefault()
            void activate(orgId, { modelRelease: model, scenarioRelease: scenarios || null, profileRelease: profile || null }, note).then((ok) => ok && setEditing(false))
          }}
        >
          <label className="field">
            <span className="field__label">Modell</span>
            <select
              className="select"
              value={model}
              onChange={(e) => {
                const next = models.find((r) => r.id === e.target.value)
                setModel(e.target.value)
                // Scenarios stay when they belong to the same model (the check below tells whether they fit).
                if (next?.series !== chosenModel?.series) setScenarios('')
              }}
            >
              {models.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.seriesName} R{r.number}
                  {r.name ? ` · ${r.name}` : ''} (Version {r.twinRevision})
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field__label">Szenarien</span>
            <select className="select" value={scenarios} onChange={(e) => setScenarios(e.target.value)}>
              <option value="">keine</option>
              {scenarioOptions.map((r) => (
                <option key={r.id} value={r.id}>
                  R{r.number} · {r.name || r.summary.study}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field__label">Bewertung</span>
            <select className="select" value={profile} onChange={(e) => setProfile(e.target.value)}>
              <option value="">Standardwerte</option>
              {profiles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.seriesName} R{r.number}
                </option>
              ))}
            </select>
          </label>
          <label className="field reg-activate__note">
            <span className="field__label">Notiz</span>
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="optional" />
          </label>
          {fit.issues.length > 0 && (
            <ul className="reg-activate__issues logic-error">
              {fit.issues.map((i) => (
                <li key={i}>{i}</li>
              ))}
            </ul>
          )}
          <div className="reg-activate__actions">
            <button type="submit" className="btn btn--primary" disabled={!model || fit.checking || fit.issues.length > 0}>
              Aktivieren
            </button>
            <button type="button" className="btn" onClick={() => setEditing(false)}>
              Abbrechen
            </button>
          </div>
        </form>
      )}
    </section>
  )
}

function HistoryList({ manager, orgId }: { manager: boolean; orgId: string }) {
  const { history, rollback } = useRegistryStore()
  const [confirm, setConfirm] = useState<string | null>(null)
  if (history.length === 0) return null
  return (
    <section className="reg-section">
      <h3 className="section-title">
        <History size={13} aria-hidden="true" /> Verlauf
      </h3>
      <ol className="reg-history">
        {history.map((h, i) => (
          <li key={h.id} className={i === 0 ? 'is-current' : undefined}>
            <span className="reg-history__seq">#{h.seq}</span>
            <span className="reg-history__main">
              {h.modelRelease.seriesName} R{h.modelRelease.number}
              {h.scenarioRelease ? ` · Szenarien R${h.scenarioRelease.number}` : ''}
              {h.profileRelease ? ` · ${h.profileRelease.seriesName} R${h.profileRelease.number}` : ''}
              {h.note ? <span className="note"> · {h.note}</span> : null}
            </span>
            <span className="note">
              {time(h.activatedAt)}
              {h.activatedBy ? ` · ${h.activatedBy}` : ''}
            </span>
            {i === 0 ? (
              <span className="versions__badge">aktiv</span>
            ) : (
              manager &&
              (confirm === h.id ? (
                <button type="button" className="btn btn--small btn--primary" onClick={() => void rollback(orgId, h.id).then(() => setConfirm(null))}>
                  Bestätigen
                </button>
              ) : (
                <button type="button" className="btn btn--small" onClick={() => setConfirm(h.id)}>
                  <RotateCcw size={12} aria-hidden="true" />
                  Zurück auf diesen Stand
                </button>
              ))
            )}
          </li>
        ))}
      </ol>
    </section>
  )
}

/** Release list of one kind, grouped by model, with compare, activate and archive. */
function ReleaseList({ kind, manager, orgId }: { kind: ReleaseKind; manager: boolean; orgId: string }) {
  const { releases, drz, drzId, activate, archive } = useRegistryStore()
  const [showArchived, setShowArchived] = useState(false)
  const [cmp, setCmp] = useState<{ id: string; against: string; result: Comparison | null; error?: string } | null>(null)
  const current = drz.find((d) => d.id === drzId)?.current
  const list = releases.filter((r) => r.kind === kind && (showArchived || r.status === 'released'))
  const series = useMemo(() => {
    const m = new Map<string, Release[]>()
    for (const r of list) m.set(r.series, [...(m.get(r.series) ?? []), r])
    return [...m.entries()]
  }, [list])
  const archived = releases.some((r) => r.kind === kind && r.status === 'archived')

  const runCompare = async (id: string, against: string) => {
    setCmp({ id, against, result: null })
    try {
      const result = await registryClient.compare(orgId, id, against === 'current' ? undefined : against)
      setCmp({ id, against, result })
    } catch (err) {
      setCmp({ id, against, result: null, error: err instanceof Error ? err.message : String(err) })
    }
  }

  // Activating one part keeps the others; scenarios stay with a model release of the same model.
  const activateRelease = (r: Release) => {
    const now = partsOf(current)
    if (kind === 'model') {
      const keep = current?.scenarioRelease && current.scenarioRelease.series === r.series ? current.scenarioRelease.id : null
      void activate(orgId, { modelRelease: r.id, scenarioRelease: keep, profileRelease: now?.profileRelease ?? null })
    } else if (now) void activate(orgId, { ...now, ...(kind === 'scenarios' ? { scenarioRelease: r.id } : { profileRelease: r.id }) })
  }

  return (
    <section className="reg-section">
      <div className="reg-section__head">
        <span />
        {archived && (
          <label className="check-row">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
            Archivierte zeigen
          </label>
        )}
      </div>
      {series.length === 0 && (
        <p className="note">{kind === 'model' ? 'Noch keine Releases. Freigeben im Modell-Menü oben rechts.' : 'Noch keine Releases. Freigeben an einer gespeicherten Studie in Simulation › Szenarien.'}</p>
      )}
      {series.map(([key, items]) => (
        <div key={key} className="reg-series">
          <h4>{items[0].seriesName}</h4>
          <ul className="reg-releases">
            {items.map((r) => {
              const others = items.filter((x) => x.id !== r.id)
              const fits = kind === 'model' || (!!current && (kind === 'profile' || current.modelRelease.series === r.series))
              return (
                <li key={r.id} className={`reg-release${r.active ? ' is-active' : ''}${r.status === 'archived' ? ' is-archived' : ''}`}>
                  <div className="reg-release__main">
                    <div className="reg-release__title">
                      <strong>R{r.number}</strong>
                      {r.name && <span>{r.name}</span>}
                      <span className="note">
                        {kind === 'model'
                          ? `Version ${r.twinRevision} · ${r.summary.nodes ?? 0} Bausteine`
                          : kind === 'scenarios'
                            ? `${r.summary.study ?? ''} · ${r.summary.scenarios ?? 0} Szenarien`
                            : r.summary.study
                              ? `aus ${r.summary.study}`
                              : ''}
                      </span>
                      {r.active && <span className="versions__badge reg-badge--active">aktiv</span>}
                      {r.status === 'archived' && <span className="versions__badge">archiviert</span>}
                    </div>
                    <span className="note">
                      {time(r.createdAt)}
                      {r.createdBy ? ` · ${r.createdBy}` : ''}
                      {r.note ? ` · ${r.note}` : ''}
                    </span>
                    <ul className="versions__changes">
                      {changeLines(kind, r.summary.changes).map((l) => (
                        <li key={l}>{l}</li>
                      ))}
                    </ul>
                    {cmp?.id === r.id && (
                      <div className="reg-compare">
                        {cmp.error ? (
                          <span className="logic-error">{cmp.error}</span>
                        ) : cmp.result ? (
                          <>
                          <span className="note">
                            R{r.number} → {cmp.against === 'current' ? (kind === 'model' ? `aktueller Stand (Version ${cmp.result.to.twinRevision})` : 'aktuelle Studie') : `R${others.find((x) => x.id === cmp.against)?.number ?? ''}`}
                          </span>
                          <ul className="versions__changes">
                            {changeLines(kind, cmp.result.changes).map((l) => (
                              <li key={l}>{l}</li>
                            ))}
                          </ul>
                          </>
                        ) : (
                          <span className="note">Vergleiche …</span>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="reg-release__actions">
                    <label className="reg-compare__pick">
                      <GitCompareArrows size={13} aria-hidden="true" />
                      <select className="select" aria-label={`R${r.number} vergleichen mit`} value={cmp?.id === r.id ? cmp.against : ''} onChange={(e) => e.target.value && void runCompare(r.id, e.target.value)}>
                        <option value="">Vergleichen …</option>
                        <option value="current">{kind === 'model' ? 'aktueller Stand' : 'aktuelle Studie'}</option>
                        {others.map((x) => (
                          <option key={x.id} value={x.id}>
                            R{x.number}
                          </option>
                        ))}
                      </select>
                    </label>
                    {manager && !r.active && r.status === 'released' && fits && (
                      <button type="button" className="btn btn--small" onClick={() => activateRelease(r)}>
                        <Power size={12} aria-hidden="true" />
                        Aktivieren
                      </button>
                    )}
                    {manager && !r.active && (
                      <button
                        type="button"
                        className="btn btn--icon btn--small btn--ghost"
                        title={r.status === 'archived' ? 'Wiederherstellen' : 'Archivieren'}
                        aria-label={r.status === 'archived' ? 'Wiederherstellen' : 'Archivieren'}
                        onClick={() => void archive(orgId, r.id, r.status !== 'archived')}
                      >
                        {r.status === 'archived' ? <ArchiveRestore size={13} /> : <Archive size={13} />}
                      </button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      ))}
    </section>
  )
}

const TABS: { kind: ReleaseKind; label: string }[] = [
  { kind: 'model', label: 'Modelle' },
  { kind: 'scenarios', label: 'Szenarien' },
  { kind: 'profile', label: 'Bewertungsprofile' },
]

/** Registry: which releases the DRZ runs, its history, and all releases of models, scenarios and profiles. */
export function RegistryView() {
  const org = useWorkspaceStore((s) => s.org)
  const { drz, drzId, loading, error, load, selectDrz } = useRegistryStore()
  const [tab, setTab] = useState<ReleaseKind>('model')
  const manager = canPublish(org)
  const orgId = org?.slug ?? ''

  useEffect(() => {
    if (orgId) void load(orgId)
  }, [orgId, load])

  if (!org) {
    return (
      <div className="registry-view">
        <p className="note">Die Registry gibt es nur mit Anmeldung an der Plattform.</p>
      </div>
    )
  }

  return (
    <div className="registry-view">
      <div className="registry-view__inner">
        <div className="registry-view__intro">
          <h2>Registry</h2>
          {drz.length > 1 && (
            <select className="select" value={drzId ?? ''} onChange={(e) => void selectDrz(e.target.value)} aria-label="DRZ">
              {drz.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          )}
          {manager && (
            <button type="button" className="btn btn--small registry-view__sources" onClick={() => useUiStore.getState().setModal('sources')}>
              Datenquellen
            </button>
          )}
          {loading && <span className="note">Lädt …</span>}
          {error && <span className="logic-error">{error}</span>}
        </div>
        <ActiveCard manager={manager} orgId={orgId} />
        <HistoryList manager={manager} orgId={orgId} />
        <div className="segmented reg-tabs" role="tablist" aria-label="Art">
          {TABS.map((t) => (
            <button key={t.kind} type="button" role="tab" aria-selected={tab === t.kind} onClick={() => setTab(t.kind)}>
              {t.label}
            </button>
          ))}
        </div>
        <ReleaseList key={tab} kind={tab} manager={manager} orgId={orgId} />
      </div>
    </div>
  )
}
