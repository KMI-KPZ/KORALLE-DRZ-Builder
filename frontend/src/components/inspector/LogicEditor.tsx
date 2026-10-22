import { Plus, Trash2 } from 'lucide-react'
import { useMemo, useRef } from 'react'
import { SIMULATABLE_TYPES } from '../../model/drzCatalog'
import { FUNCTION_NAMES } from '../../model/formula'
import {
  OUTPUT_USES,
  aliasOf,
  availableNames,
  evaluateLogic,
  isValidKey,
  logicOf,
  type LogicOutput,
  type LogicParam,
  type NodeLogic,
  type OutputUse,
} from '../../model/logic'
import type { AppNode } from '../../store/flow'
import { useModelStore } from '../../store/useModelStore'

function nextKey(prefix: string, taken: Set<string>): string {
  let i = 1
  while (taken.has(`${prefix}${i}`)) i++
  return `${prefix}${i}`
}

/** Parameters and formula outputs of a module (`properties.logik`). */
export function LogicEditor({ node }: { node: AppNode }) {
  const update = useModelStore((s) => s.updateNodeData)
  const nodes = useModelStore((s) => s.nodes)
  const edges = useModelStore((s) => s.edges)
  const logic = logicOf(node)
  const simulatable = SIMULATABLE_TYPES.includes(node.data.typeId)
  const lastFormula = useRef<{ index: number; el: HTMLInputElement } | null>(null)

  const evaluation = useMemo(() => evaluateLogic({ nodes, edges }), [nodes, edges])
  const names = useMemo(() => availableNames(node.id, { nodes, edges }), [node.id, nodes, edges])
  const values = evaluation.values.get(node.id) ?? {}
  const keys = [...logic.params.map((p) => p.key), ...logic.outputs.map((o) => o.key)]
  const duplicate = (k: string) => keys.filter((x) => x === k).length > 1

  const save = (next: NodeLogic, coalesce: string) => {
    const properties = { ...node.data.properties }
    if (next.params.length === 0 && next.outputs.length === 0) delete properties.logik
    else properties.logik = next
    update(node.id, { properties }, `logik:${node.id}:${coalesce}`)
  }
  const setParam = (i: number, patch: Partial<LogicParam>) =>
    save({ ...logic, params: logic.params.map((p, j) => (j === i ? { ...p, ...patch } : p)) }, `p${i}:${Object.keys(patch)}`)
  const setOutput = (i: number, patch: Partial<LogicOutput>) =>
    save({ ...logic, outputs: logic.outputs.map((o, j) => (j === i ? { ...o, ...patch } : o)) }, `o${i}:${Object.keys(patch)}`)

  const insert = (name: string) => {
    const target = lastFormula.current
    const i = target?.index ?? logic.outputs.length - 1
    if (i < 0) return
    const current = logic.outputs[i].formula
    const el = target?.el
    const at = el && el.selectionStart !== null ? el.selectionStart : current.length
    const before = current.slice(0, at)
    const glue = before && !/[\s(]$/.test(before) ? ' ' : ''
    const formula = `${before}${glue}${name}${current.slice(at)}`
    setOutput(i, { formula })
    setTimeout(() => {
      if (!el) return
      el.focus()
      const pos = at + glue.length + name.length
      el.setSelectionRange(pos, pos)
    }, 0)
  }

  return (
    <>
      <section className="inspector__section" aria-label="Parameter">
        <div className="inspector__section-head">
          <h3 className="section-title">
            Parameter <span className="count">{logic.params.length}</span>
          </h3>
          <button
            type="button"
            className="btn btn--small"
            onClick={() => save({ ...logic, params: [...logic.params, { key: nextKey('p', new Set(keys)), value: 0 }] }, 'add-p')}
          >
            <Plus size={13} aria-hidden="true" />
            Parameter
          </button>
        </div>
        <div className="logic-list">
          {logic.params.map((p, i) => (
            <div key={i} className="logic-param">
              <input
                className="input input--mono"
                aria-label="Name"
                aria-invalid={!isValidKey(p.key) || duplicate(p.key)}
                value={p.key}
                onChange={(e) => setParam(i, { key: e.target.value.trim() })}
              />
              <input
                className="input"
                type="number"
                aria-label="Wert"
                value={Number.isFinite(p.value) ? p.value : ''}
                onChange={(e) => setParam(i, { value: e.target.value === '' ? 0 : Number(e.target.value) })}
              />
              <input
                className="input"
                aria-label="Einheit"
                placeholder="Einheit"
                value={p.unit ?? ''}
                onChange={(e) => setParam(i, { unit: e.target.value || undefined })}
              />
              <button
                type="button"
                className="btn btn--icon btn--ghost"
                title="Entfernen"
                aria-label="Parameter entfernen"
                onClick={() => save({ ...logic, params: logic.params.filter((_, j) => j !== i) }, `rm-p${i}`)}
              >
                <Trash2 size={13} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      </section>

      <section className="inspector__section" aria-label="Ausgänge">
        <div className="inspector__section-head">
          <h3 className="section-title">
            Ausgänge <span className="count">{logic.outputs.length}</span>
          </h3>
          <button
            type="button"
            className="btn btn--small"
            onClick={() =>
              save({ ...logic, outputs: [...logic.outputs, { key: nextKey('y', new Set(keys)), formula: '' }] }, 'add-o')
            }
          >
            <Plus size={13} aria-hidden="true" />
            Ausgang
          </button>
        </div>
        <div className="logic-list">
          {logic.outputs.map((o, i) => {
            const error = evaluation.errors.get(`${node.id}.${o.key}`)
            const value = values[o.key]
            const use = OUTPUT_USES.find((u) => u.id === o.use)
            const taken = new Set(logic.outputs.filter((_, j) => j !== i).map((x) => x.use))
            return (
              <div key={i} className="logic-output">
                <div className="logic-output__line">
                  <input
                    className="input input--mono logic-output__key"
                    aria-label="Name"
                    aria-invalid={!isValidKey(o.key) || duplicate(o.key)}
                    value={o.key}
                    onChange={(e) => setOutput(i, { key: e.target.value.trim() })}
                  />
                  <span aria-hidden="true">=</span>
                  <input
                    className="input input--mono"
                    aria-label="Formel"
                    placeholder="z. B. ruesten / los + zyklus"
                    aria-invalid={error !== undefined}
                    value={o.formula}
                    spellCheck={false}
                    onFocus={(e) => (lastFormula.current = { index: i, el: e.currentTarget })}
                    onChange={(e) => setOutput(i, { formula: e.target.value })}
                  />
                  <button
                    type="button"
                    className="btn btn--icon btn--ghost"
                    title="Entfernen"
                    aria-label="Ausgang entfernen"
                    onClick={() => save({ ...logic, outputs: logic.outputs.filter((_, j) => j !== i) }, `rm-o${i}`)}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </div>
                <div className="logic-output__line logic-output__meta">
                  {error ? (
                    <span className="logic-error">{error}</span>
                  ) : (
                    <span className="logic-value">
                      = {value !== undefined ? value.toLocaleString('de-DE', { maximumFractionDigits: 4 }) : '–'}
                      {use?.unit && use.unit !== '0–1' ? ` ${use.unit}` : ''}
                    </span>
                  )}
                  {simulatable && (
                    <select
                      className="select select--small"
                      aria-label="Nutzen für"
                      value={o.use ?? ''}
                      onChange={(e) => setOutput(i, { use: (e.target.value || undefined) as OutputUse | undefined })}
                    >
                      <option value="">nur Kennzahl</option>
                      {OUTPUT_USES.map((u) => (
                        <option key={u.id} value={u.id} disabled={taken.has(u.id)}>
                          → {u.label}
                          {u.unit === '0–1' ? ' (0–1)' : ''}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
            )
          })}
        </div>
        {(names.own.length > 0 || names.inputs.length > 0) && logic.outputs.length > 0 && (
          <div className="logic-names" aria-label="Verfügbare Namen">
            {[...names.own, ...names.inputs].map((n) => (
              <button key={n} type="button" className="chip chip--button" onClick={() => insert(n)} title="In Formel einfügen">
                {n}
              </button>
            ))}
          </div>
        )}
        <p className="note logic-help" title={FUNCTION_NAMES.map((f) => `${f}()`).join(' ')}>
          Name in Formeln: <code>{aliasOf(node)}</code> · Werte von Vorgängern: <code>KÜRZEL.name</code>
        </p>
      </section>
    </>
  )
}
