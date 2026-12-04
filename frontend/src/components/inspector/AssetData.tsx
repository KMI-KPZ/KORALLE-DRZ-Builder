import { Link2, RefreshCw, Search, Sparkles, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { SeriesPoint, SignalSummary } from '../../assets/assetsClient'
import { IDENTIFIER_PROPERTIES, nodeRefs, useAssetStore } from '../../assets/useAssetStore'
import { getModuleType } from '../../model/catalog'
import type { DataBinding } from '../../model/types'
import { sourcesClient, type LinkSuggestion, type SourceRef } from '../../sources/sourcesClient'
import { useSourceStore } from '../../sources/useSourceStore'
import { graphForSuggestions } from '../../sources/graph'
import type { AppNode } from '../../store/flow'
import { useModelStore } from '../../store/useModelStore'
import { useUiStore } from '../../store/useUiStore'
import { canEditTwin, canPublish, useWorkspaceStore } from '../../workspace/useWorkspaceStore'
import { useDerived } from '../derivedContext'
import { fmtNumber } from '../sim/format'

const SPARK_W = 72
const SPARK_H = 18
const SEARCH_DELAY_MS = 250

const dateTime = (iso: string) => new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })
const num = (v: number | null) => (v === null ? '–' : fmtNumber(v, Math.abs(v) < 10 ? 2 : 1))

/** Daily means as a small line. */
function Sparkline({ points }: { points: SeriesPoint[] }) {
  const values = points.map((p) => p.mean).filter((v): v is number => v !== null)
  if (values.length < 2) return null
  const lo = Math.min(...values)
  const span = Math.max(...values) - lo || 1
  const d = values.map((v, i) => `${i === 0 ? 'M' : 'L'}${((i / (values.length - 1)) * SPARK_W).toFixed(1)},${(SPARK_H - 1 - ((v - lo) / span) * (SPARK_H - 2)).toFixed(1)}`).join(' ')
  return (
    <svg className="asset-spark" width={SPARK_W} height={SPARK_H} viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} aria-hidden="true">
      <path d={d} />
    </svg>
  )
}

interface Ctx {
  orgId: string
  twinId: string
  cacheKey: string
  node: AppNode
  refs: string[]
}

function SignalRow({ ctx, s }: { ctx: Ctx; s: SignalSummary }) {
  const points = useAssetStore((st) => st.series[`${ctx.cacheKey}|${s.signal}`])
  const loadSeries = useAssetStore((st) => st.loadSeries)
  useEffect(() => {
    void loadSeries(ctx.orgId, ctx.twinId, ctx.cacheKey, ctx.node.id, s.signal, ctx.refs)
  }, [ctx, s.signal, loadSeries])
  return (
    <tr>
      <th scope="row" title={`letzter Wert ${dateTime(s.last.time)}`}>
        {s.signal}
      </th>
      <td>{s.last.value !== null ? num(s.last.value) : s.last.text || '–'}</td>
      <td title={`${s.window.count} Werte ab ${dateTime(s.window.from)}`}>{num(s.window.mean)}</td>
      <td>
        {num(s.window.min)} – {num(s.window.max)}
      </td>
      <td>{points && <Sparkline points={points} />}</td>
    </tr>
  )
}

/** Picks an identifier of a source: suggestions by name first, search over everything the source delivered. */
function LinkPicker({ ctx, onDone }: { ctx: Ctx; onDone: () => void }) {
  const sources = useSourceStore((s) => s.sources)
  const { index } = useDerived()
  const nodesById = index.nodesById
  // A connected data module that stands for a source makes it the default.
  const preferred = useMemo(() => {
    const neighbours = [...(index.incoming.get(ctx.node.id) ?? []).map((e) => e.source), ...(index.outgoing.get(ctx.node.id) ?? []).map((e) => e.target)]
    for (const id of neighbours) {
      const b = nodesById.get(id)?.data.bindings?.find((x) => !x.value)
      if (b) return b.source
    }
    return ''
  }, [index, nodesById, ctx.node.id])
  const [source, setSource] = useState(preferred || sources[0]?.id || '')
  const [q, setQ] = useState('')
  // Results remember what they were asked for; a different question shows "loading" until its answer arrives.
  const [foundState, setFound] = useState<{ key: string; list: SourceRef[] } | null>(null)
  const [suggestedState, setSuggested] = useState<{ key: string; list: LinkSuggestion[] } | null>(null)
  const query = q.trim()
  const searchKey = `${source}|${query}`
  const found = query && foundState?.key === searchKey ? foundState.list : []
  const suggested = suggestedState?.key === source ? suggestedState.list : null

  useEffect(() => {
    let live = true
    sourcesClient
      .suggestions(ctx.orgId, { ...graphForSuggestions(), node: ctx.node.id, source: source || undefined })
      .then((r) => live && setSuggested({ key: source, list: r }))
      .catch(() => live && setSuggested({ key: source, list: [] }))
    return () => {
      live = false
    }
  }, [ctx.orgId, ctx.node.id, source])

  useEffect(() => {
    if (!query) return
    let live = true
    const t = setTimeout(() => {
      sourcesClient
        .refs(ctx.orgId, { source: source || undefined, q: query })
        .then((r) => live && setFound({ key: searchKey, list: r.slice(0, 20) }))
        .catch(() => live && setFound({ key: searchKey, list: [] }))
    }, SEARCH_DELAY_MS)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [ctx.orgId, query, source, searchKey])

  const add = (r: SourceRef) => {
    const binding: DataBinding = { source: r.source, scheme: r.scheme, value: r.value, ...(r.label ? { label: r.label } : {}) }
    const current = (ctx.node.data.bindings ?? []).filter((b) => !(b.scheme === r.scheme && b.value === r.value))
    useModelStore.getState().updateNodeData(ctx.node.id, { bindings: [...current, binding] })
    onDone()
  }
  const option = (r: SourceRef, score?: number) => (
    <button key={`${r.source}:${r.scheme}:${r.value}`} type="button" className="list-row" onClick={() => add(r)}>
      <span className="list-row__text">
        <span className="list-row__title">{r.label || r.value}</span>
        <span className="list-row__sub">
          {r.scheme}:{r.value} · {r.count.toLocaleString('de-DE')} Werte
          {!source ? ` · ${r.sourceName}` : ''}
          {score !== undefined ? ` · Treffer ${Math.round(Math.min(1, score) * 100)} %` : ''}
        </span>
      </span>
    </button>
  )

  return (
    <div className="link-picker">
      <div className="link-picker__row">
        <select className="select" value={source} onChange={(e) => setSource(e.target.value)} aria-label="Datenquelle">
          <option value="">Alle Quellen</option>
          {sources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <button type="button" className="btn btn--icon btn--small btn--ghost" aria-label="Abbrechen" onClick={onDone}>
          <X size={14} />
        </button>
      </div>
      <label className="link-picker__search">
        <Search size={13} aria-hidden="true" />
        <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Kennung oder Name suchen" aria-label="Kennung suchen" autoFocus />
      </label>
      {q.trim() ? (
        <div className="list">{found.length === 0 ? <p className="note">Nichts gefunden.</p> : found.map((r) => option(r))}</div>
      ) : suggested === null ? (
        <p className="note">Sucht passende Kennungen …</p>
      ) : suggested.length === 0 ? (
        <p className="note">Kein passender Name gefunden. Oben suchen.</p>
      ) : (
        <>
          <span className="field__label">Vorschläge</span>
          <div className="list">{suggested.map((s) => option(s, s.score))}</div>
        </>
      )}
    </div>
  )
}

/** Which data sources feed the module: identifying properties and links chosen here. */
function DataLinks({ ctx, editable }: { ctx: Ctx; editable: boolean }) {
  const sources = useSourceStore((s) => s.sources)
  const [picking, setPicking] = useState(false)
  const { node } = ctx
  const bindings = node.data.bindings ?? []
  const isDataModule = node.data.typeId === 'daten'
  const sourceName = (id: string) => sources.find((s) => s.id === id)?.name ?? 'Quelle'
  // Identifying properties of the "Daten" group (e.g. the OPC workplace) link the module as well.
  const schema = getModuleType(node.data.typeId).properties.properties
  const fromProps = Object.entries(IDENTIFIER_PROPERTIES).flatMap(([prop, scheme]) => {
    const v = node.data.properties[prop]
    const field = schema[prop]
    if (field?.group !== 'Daten') return []
    return (typeof v === 'string' && v.trim()) || typeof v === 'number' ? [{ scheme, value: String(v).trim(), field: field.title }] : []
  })
  const setBindings = (next: DataBinding[]) => useModelStore.getState().updateNodeData(node.id, { bindings: next })
  const represented = bindings.find((b) => !b.value)

  return (
    <section className="inspector__section">
      <div className="inspector__section-head">
        <h3 className="section-title">Datenquellen</h3>
        {editable && sources.length > 0 && !picking && !isDataModule && (
          <button type="button" className="btn btn--small btn--ghost" onClick={() => setPicking(true)}>
            <Link2 size={13} aria-hidden="true" />
            Verbinden
          </button>
        )}
      </div>
      {isDataModule && (
        <label className="field">
          <span className="field__label">Steht für</span>
          <select
            className="select"
            value={represented?.source ?? ''}
            disabled={!editable}
            onChange={(e) => setBindings([...bindings.filter((b) => b.value), ...(e.target.value ? [{ source: e.target.value, scheme: '', value: '' }] : [])])}
          >
            <option value="">keine Datenquelle</option>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <span className="note">Verbundene Module bekommen Vorschläge aus dieser Quelle.</span>
        </label>
      )}
      {fromProps.length + bindings.filter((b) => b.value).length === 0 && !isDataModule && !picking && (
        <p className="note">{sources.length === 0 ? 'Noch keine Datenquelle angelegt.' : 'Nicht verbunden.'}</p>
      )}
      <div className="list">
        {fromProps.map((p) => (
          <div key={`${p.scheme}:${p.value}`} className="list-row list-row--static">
            <span className="list-row__text">
              <span className="list-row__title">
                {p.scheme}:{p.value}
              </span>
              <span className="list-row__sub">aus Eigenschaft {p.field}</span>
            </span>
          </div>
        ))}
        {bindings
          .filter((b) => b.value)
          .map((b) => (
            <div key={`${b.source}:${b.scheme}:${b.value}`} className="list-row list-row--static">
              <span className="list-row__text">
                <span className="list-row__title">{b.label || `${b.scheme}:${b.value}`}</span>
                <span className="list-row__sub">
                  {sourceName(b.source)} · {b.scheme}:{b.value}
                </span>
              </span>
              {editable && (
                <button type="button" className="btn btn--icon btn--small btn--ghost" aria-label="Verbindung lösen" title="Verbindung lösen" onClick={() => setBindings(bindings.filter((x) => x !== b))}>
                  <X size={13} />
                </button>
              )}
            </div>
          ))}
      </div>
      {picking && <LinkPicker ctx={ctx} onDone={() => setPicking(false)} />}
    </section>
  )
}

/** Data tab of a module: its data sources, the real asset in the DRZ and its measurements. */
export function AssetData({ node }: { node: AppNode }) {
  const org = useWorkspaceStore((s) => s.org)
  const twin = useWorkspaceStore((s) => s.twin)
  const orgId = org?.slug ?? ''
  const manager = canPublish(org)
  const editable = manager && canEditTwin(org, twin)
  const refs = nodeRefs(node)
  const cacheKey = `${twin?.id}|${twin?.revision}|${node.id}|${refs.join(',')}`
  const entry = useAssetStore((s) => s.nodes[cacheKey])
  const loadNode = useAssetStore((s) => s.loadNode)
  const loadSources = useSourceStore((s) => s.load)
  const ctx = useMemo<Ctx>(() => ({ orgId, twinId: twin?.id ?? '', cacheKey, node, refs }), [orgId, twin?.id, cacheKey, node]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (orgId && manager) void loadSources(orgId)
  }, [orgId, manager, loadSources])
  useEffect(() => {
    if (orgId && ctx.twinId) void loadNode(orgId, ctx.twinId, cacheKey, node.id, refs)
  }, [orgId, ctx.twinId, cacheKey]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!twin) return null
  const data = typeof entry === 'object' ? entry : null
  const pending = data ? data.signals.reduce((n, s) => n + s.pending, 0) : 0

  return (
    <>
      {manager && <DataLinks ctx={ctx} editable={editable} />}
      <section className="inspector__section">
        <div className="inspector__section-head">
          <h3 className="section-title">Messdaten</h3>
          <button type="button" className="btn btn--icon btn--small btn--ghost" title="Neu laden" aria-label="Messdaten neu laden" onClick={() => void loadNode(orgId, twin.id, cacheKey, node.id, refs, true)}>
            <RefreshCw size={13} />
          </button>
        </div>
        {entry === undefined || entry === 'loading' ? (
          <p className="note">Lädt …</p>
        ) : entry === 'error' ? (
          <p className="note logic-error">Messdaten nicht erreichbar.</p>
        ) : (
          <>
            <p className="note">
              {entry.asset ? `Anlage im ${entry.drz?.name}` : entry.drz ? `Noch keine Anlage im ${entry.drz.name}` : 'Noch kein DRZ aktiv'}
              {entry.asset?.retired ? ' · nicht mehr im aktiven Modell' : ''}
            </p>
            {entry.signals.length === 0 ? (
              <p className="note">{refs.length === 0 ? 'Noch keine Messdaten. Erst mit einer Datenquelle verbinden.' : 'Für diese Kennungen sind noch keine Daten angekommen.'}</p>
            ) : (
              <table className="sim-table asset-signals">
                <thead>
                  <tr>
                    <th scope="col">Signal</th>
                    <th scope="col">Letzter</th>
                    <th scope="col" title="Mittel der letzten 7 Tage mit Daten">
                      Ø 7 T.
                    </th>
                    <th scope="col">Min – Max</th>
                    <th scope="col">
                      <span className="sr-only">Verlauf</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {entry.signals.map((s) => (
                    <SignalRow key={s.signal} ctx={ctx} s={s} />
                  ))}
                </tbody>
              </table>
            )}
            {pending > 0 && (
              <p className="note">
                Vorschau: Die Werte sind der Anlage noch nicht zugeordnet.{' '}
                {twin.visibility === 'organization' ? 'Das passiert beim Veröffentlichen.' : 'Das passiert, wenn das Modell im DRZ läuft.'}
              </p>
            )}
          </>
        )}
      </section>
      {manager && (
        <section className="inspector__section asset-actions">
          <button type="button" className="btn btn--small btn--ghost" onClick={() => useUiStore.getState().setModal('links')}>
            <Sparkles size={13} aria-hidden="true" />
            Vorschläge für alle Module
          </button>
          <button type="button" className="btn btn--small btn--ghost" onClick={() => useUiStore.getState().setModal('sources')}>
            Datenquellen
          </button>
        </section>
      )}
    </>
  )
}
