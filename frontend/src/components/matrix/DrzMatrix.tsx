import { Check, ChevronDown, ChevronRight, Plus, Search, TriangleAlert } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { findModuleType } from '../../model/catalog'
import { findDrzKind } from '../../model/drzCatalog'
import type { AppNode } from '../../store/flow'
import { useModelStore } from '../../store/useModelStore'
import { useDerived } from '../derivedContext'
import { TypeIcon } from '../Icon'

type Filter = 'all' | 'assigned' | 'gaps'
const FILTERS: { id: Filter; label: string; title: string }[] = [
  { id: 'all', label: 'Alle', title: 'Alle Module' },
  { id: 'assigned', label: 'Zugeordnet', title: 'Nur Module mit DRZ-Zuordnung' },
  { id: 'gaps', label: 'Lücken', title: 'Nur Module, bei denen Eingaben fehlen' },
]

/** Assignment matrix: organisation modules × DRZ modules with readiness per cell. */
export function DrzMatrix() {
  const nodes = useModelStore((s) => s.nodes)
  const toggle = useModelStore((s) => s.toggleDrz)
  const focusNode = useModelStore((s) => s.focusNode)
  const { readiness } = useDerived()
  // Groups without any assignment start collapsed (e.g. 47 workplaces of a line).
  const [toggled, setToggled] = useState<Record<string, boolean>>({})
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')

  const { columns, groups: allGroups } = useMemo(() => {
    const byId = new Map(nodes.map((n) => [n.id, n]))
    const columns = nodes
      .filter((n) => n.data.typeId === 'drz')
      .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
    const topGroup = (n: AppNode): AppNode | undefined => {
      let cur = n.parentId ? byId.get(n.parentId) : undefined
      let last: AppNode | undefined
      while (cur) {
        last = cur
        cur = cur.parentId ? byId.get(cur.parentId) : undefined
      }
      return last
    }
    const rows = nodes.filter((n) => findModuleType(n.data.typeId)?.drzAssignable)
    const map = new Map<string, { key: string; label: string; rows: AppNode[]; order: number }>()
    for (const r of rows) {
      const g = topGroup(r)
      const key = g?.id ?? '__none__'
      if (!map.has(key))
        map.set(key, {
          key,
          label: g?.data.label ?? 'Ohne Halle / Ebene',
          rows: [],
          order: g ? g.position.y * 10000 + g.position.x : Infinity,
        })
      map.get(key)!.rows.push(r)
    }
    const groups = [...map.values()].sort((a, b) => a.order - b.order)
    for (const g of groups) g.rows.sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
    return { columns, groups }
  }, [nodes])

  // Filter rows: search text, only assigned, or only assigned with missing inputs.
  const q = query.trim().toLowerCase()
  const hasGap = (row: AppNode) =>
    row.data.drz.some((id) => {
      const r = readiness.get(`${row.id}|${id}`)
      return !(r?.applicable && r.missing.length === 0)
    })
  const keep = (row: AppNode) =>
    (!q || row.data.label.toLowerCase().includes(q)) &&
    (filter === 'all' || (filter === 'assigned' ? row.data.drz.length > 0 : hasGap(row)))
  const groups = allGroups.map((g) => ({ ...g, rows: g.rows.filter(keep) })).filter((g) => g.rows.length > 0)
  const shown = groups.reduce((n, g) => n + g.rows.length, 0)
  const filtering = filter !== 'all' || q !== ''

  const columnStats = columns.map((c) => {
    let total = 0
    let ready = 0
    for (const n of nodes) {
      if (!n.data.drz.includes(c.id)) continue
      total++
      const r = readiness.get(`${n.id}|${c.id}`)
      if (r?.applicable && r.missing.length === 0) ready++
    }
    return { total, ready }
  })

  return (
    <div className="matrix-view">
      <div className="matrix-view__inner">
        <div className="matrix-view__intro">
          <div className="matrix-tools">
            <h2>DRZ-Matrix</h2>
            <label className="matrix-search">
              <Search size={13} aria-hidden="true" />
              <input className="input" type="search" placeholder="Modul suchen" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Modul suchen" />
            </label>
            <div className="segmented" role="group" aria-label="Zeilen">
              {FILTERS.map((f) => (
                <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)} title={f.title}>
                  {f.label}
                </button>
              ))}
            </div>
            {filtering && <span className="note">{shown} Module</span>}
          </div>
          <div className="matrix-legend" aria-label="Legende">
            <span>
              <span className="cell-mark cell-mark--ready" style={{ width: 20, height: 20 }}>
                <Check size={13} />
              </span>
              bereit
            </span>
            <span>
              <span className="cell-mark cell-mark--missing" style={{ width: 20, height: 20 }}>
                <TriangleAlert size={12} />
              </span>
              Eingaben fehlen
            </span>
            <span>
              <span className="matrix-legend__na" />
              passt nicht
            </span>
          </div>
        </div>

        {groups.length === 0 && <p className="note">Keine Module für diesen Filter.</p>}
        <div className="matrix-scroll">
          <table className="matrix">
            <thead>
              <tr>
                <th scope="col">Modul</th>
                {columns.map((c) => {
                  const kind = findDrzKind(c.data.properties.drzKind)
                  return (
                    <th key={c.id} scope="col" title={kind?.description}>
                      {c.data.label}
                      <span className="matrix__col-sub">{kind?.reference ?? ''}</span>
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => {
                const open = filtering || (toggled[g.key] ?? g.rows.some((r) => r.data.drz.length > 0))
                return (
                <GroupRows
                  key={g.key}
                  label={g.label}
                  rows={g.rows}
                  colSpan={columns.length + 1}
                  onFocus={focusNode}
                  open={open}
                  onToggle={() => setToggled({ ...toggled, [g.key]: !open })}
                >
                  {(row) =>
                    columns.map((c) => {
                      const kind = findDrzKind(c.data.properties.drzKind)
                      const applicable = kind ? kind.appliesTo.includes(row.data.typeId) : false
                      const on = row.data.drz.includes(c.id)
                      const r = readiness.get(`${row.id}|${c.id}`)
                      const ready = on && r?.applicable && r.missing.length === 0
                      const label = `${row.data.label} × ${c.data.label}`
                      let title = applicable ? 'Klicken zum Zuordnen' : 'Passt nicht zu diesem Modultyp'
                      if (on) title = ready ? 'Bereit. Klicken zum Entfernen' : `Fehlt: ${r?.missing.join(', ') || 'passt nicht zum Modultyp'}. Klicken zum Entfernen`
                      return (
                        <td key={c.id}>
                          <button
                            type="button"
                            className="matrix__cell"
                            disabled={!applicable && !on}
                            aria-pressed={on}
                            aria-label={`${label}: ${title}`}
                            title={title}
                            onClick={() => toggle(row.id, c.id)}
                          >
                            {on ? (
                              ready ? (
                                <span className="cell-mark cell-mark--ready">
                                  <Check size={15} strokeWidth={2.6} />
                                </span>
                              ) : (
                                <span className="cell-mark cell-mark--missing">
                                  <TriangleAlert size={14} />
                                </span>
                              )
                            ) : applicable ? (
                              <span className="cell-mark cell-mark--empty">
                                <Plus size={13} />
                              </span>
                            ) : null}
                          </button>
                        </td>
                      )
                    })
                  }
                </GroupRows>
                )
              })}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Bereit</th>
                {columnStats.map((s, i) => (
                  <td key={columns[i].id}>
                    {s.ready}/{s.total}
                  </td>
                ))}
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </div>
  )

}

function GroupRows({
  label,
  rows,
  colSpan,
  onFocus,
  open,
  onToggle,
  children,
}: {
  label: string
  rows: AppNode[]
  onFocus: (id: string) => void
  colSpan: number
  open: boolean
  onToggle: () => void
  children: (row: AppNode) => ReactNode
}) {
  return (
    <>
      <tr className="matrix__group-row">
        <th colSpan={colSpan} scope="colgroup">
          <button type="button" className="matrix__group-toggle" aria-expanded={open} onClick={onToggle}>
            {open ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
            {label}
            <span className="matrix__group-count">{rows.length}</span>
          </button>
        </th>
      </tr>
      {open && rows.map((row) => (
        <tr key={row.id}>
          <th scope="row">
            <button type="button" className="matrix__row-head" onClick={() => onFocus(row.id)}>
              <TypeIcon typeId={row.data.typeId} size="small" />
              <span>{row.data.label}</span>
            </button>
          </th>
          {children(row)}
        </tr>
      ))}
    </>
  )
}
