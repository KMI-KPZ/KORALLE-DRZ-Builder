import { useCallback, useEffect, useState } from 'react'
import { sourcesClient, type LinkSuggestion } from '../../sources/sourcesClient'
import { useSourceStore } from '../../sources/useSourceStore'
import { useModelStore } from '../../store/useModelStore'
import { useUiStore } from '../../store/useUiStore'
import { canEditTwin, useWorkspaceStore } from '../../workspace/useWorkspaceStore'
import { graphForSuggestions } from '../../sources/graph'
import { Modal } from '../Modals'

const pct = (score: number) => `${Math.round(Math.min(1, score) * 100)} %`

/** All modules not linked yet with the identifier that fits best; taken over in one step. */
export function LinksModal() {
  const close = useCallback(() => useUiStore.getState().setModal(null), [])
  const org = useWorkspaceStore((s) => s.org)
  const twin = useWorkspaceStore((s) => s.twin)
  const orgId = org?.slug ?? ''
  const editable = canEditTwin(org, twin)
  const { sources, load } = useSourceStore()
  const [source, setSource] = useState('')
  const [result, setResult] = useState<{ key: string; rows: LinkSuggestion[] } | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const rows = result?.key === source ? result.rows : null

  useEffect(() => {
    if (orgId) void load(orgId)
  }, [orgId, load])
  useEffect(() => {
    if (!orgId) return
    let live = true
    sourcesClient
      .suggestions(orgId, { ...graphForSuggestions(), source: source || undefined })
      .then((r) => {
        if (!live) return
        setResult({ key: source, rows: r })
        setPicked(new Set(r.map((x) => x.node)))
      })
      .catch((err) => live && setError(err instanceof Error ? err.message : String(err)))
    return () => {
      live = false
    }
  }, [orgId, source])

  const apply = () => {
    const nodes = new Map(useModelStore.getState().nodes.map((n) => [n.id, n]))
    const patches: Record<string, { bindings: NonNullable<ReturnType<typeof nodes.get>>['data']['bindings'] }> = {}
    for (const r of rows ?? []) {
      const n = nodes.get(r.node)
      if (!n || !picked.has(r.node)) continue
      patches[r.node] = { bindings: [...(n.data.bindings ?? []), { source: r.source, scheme: r.scheme, value: r.value, ...(r.label ? { label: r.label } : {}) }] }
    }
    useModelStore.getState().updateNodesData(patches)
    useModelStore.getState().notify(`${Object.keys(patches).length} Module verbunden.`)
    close()
  }

  const toggle = (node: string) => {
    const next = new Set(picked)
    if (next.has(node)) next.delete(node)
    else next.add(node)
    setPicked(next)
  }

  return (
    <Modal
      title="Datenquellen verbinden"
      onClose={close}
      wide
      footer={
        <>
          {!editable && <span className="note">Das Modell ist nur lesbar.</span>}
          <button type="button" className="btn" onClick={close}>
            Abbrechen
          </button>
          <button type="button" className="btn btn--primary" disabled={!editable || picked.size === 0} onClick={apply}>
            {picked.size} übernehmen
          </button>
        </>
      }
    >
      <div className="links__head">
        <p className="note">Vorschläge nach Name und Kennung für alle Module ohne Datenquelle. Übernommene Verbindungen gelten im DRZ, sobald das Modell veröffentlicht ist.</p>
        <select className="select" value={source} onChange={(e) => setSource(e.target.value)} aria-label="Datenquelle">
          <option value="">Alle Quellen</option>
          {sources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </div>
      {error ? (
        <p className="note logic-error">{error}</p>
      ) : rows === null ? (
        <p className="note">Sucht Zuordnungen …</p>
      ) : rows.length === 0 ? (
        <p className="note">Keine Vorschläge. Entweder sind alle Module verbunden oder die Quellen liefern keine passenden Namen.</p>
      ) : (
        <table className="sim-table links__table">
          <thead>
            <tr>
              <th scope="col">
                <input
                  type="checkbox"
                  aria-label="Alle"
                  checked={picked.size === rows.length}
                  onChange={(e) => setPicked(e.target.checked ? new Set(rows.map((r) => r.node)) : new Set())}
                />
              </th>
              <th scope="col">Modul</th>
              <th scope="col">In der Quelle</th>
              <th scope="col">Treffer</th>
              <th scope="col">Werte</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.node} className={picked.has(r.node) ? undefined : 'is-off'}>
                <td>
                  <input type="checkbox" checked={picked.has(r.node)} onChange={() => toggle(r.node)} aria-label={`${r.nodeLabel} verbinden`} />
                </td>
                <th scope="row">{r.nodeLabel}</th>
                <td>
                  {r.label || r.value}
                  <span className="note">
                    {' '}
                    · {r.scheme}:{r.value}
                    {source ? '' : ` · ${r.sourceName}`}
                  </span>
                </td>
                <td>{pct(r.score)}</td>
                <td>{r.count.toLocaleString('de-DE')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  )
}
