import { FormulaError, evaluateFormula, formulaNames, parseFormula, type FormulaNode } from './formula'

/** Structural types, so that both the model and the React Flow nodes fit. */
export interface LogicNodeLike {
  id: string
  data: { properties: Record<string, unknown> }
}
export interface LogicEdgeLike {
  source: string
  target: string
  data?: { bidirectional?: boolean }
}
interface LogicModel {
  nodes: LogicNodeLike[]
  edges: LogicEdgeLike[]
}

/**
 * Node logic: own parameters and outputs (formulas) per module, stored in
 * `properties.logik`. A formula reads the module's own names and `ALIAS.key` of a
 * connected predecessor (any dependency type). Outputs with `use` set the processing
 * time, capacity or fail chance of the simulated step. The engine evaluates the same
 * logic per scenario; this module gives the preview and builds the request part.
 */

export type OutputUse = 'time' | 'capacity' | 'failChance'

export const OUTPUT_USES: { id: OutputUse; label: string; unit: string }[] = [
  { id: 'time', label: 'Bearbeitungszeit', unit: 's' },
  { id: 'capacity', label: 'Kapazität', unit: '' },
  { id: 'failChance', label: 'Ausfallrate', unit: '0–1' },
]

export interface LogicParam {
  key: string
  value: number
  unit?: string
}

export interface LogicOutput {
  key: string
  formula: string
  use?: OutputUse
}

export interface NodeLogic {
  params: LogicParam[]
  outputs: LogicOutput[]
}

const KEY = /^[\p{L}_][\p{L}\p{N}_]*$/u
export const isValidKey = (k: string) => KEY.test(k)

export function logicOf(node: Pick<LogicNodeLike, 'data'>): NodeLogic {
  const raw = node.data.properties.logik as Partial<NodeLogic> | undefined
  return {
    params: Array.isArray(raw?.params)
      ? raw.params.filter((p): p is LogicParam => typeof p?.key === 'string' && typeof p.value === 'number')
      : [],
    outputs: Array.isArray(raw?.outputs)
      ? raw.outputs.filter((o): o is LogicOutput => typeof o?.key === 'string' && typeof o.formula === 'string')
      : [],
  }
}

export const hasLogic = (node: Pick<LogicNodeLike, 'data'>) => {
  const l = logicOf(node)
  return l.params.length > 0 || l.outputs.length > 0
}

/** Name of a module in formulas: its Kürzel, or its id with other characters replaced by _. */
export function aliasOf(node: LogicNodeLike): string {
  const k = node.data.properties.kuerzel
  if (typeof k === 'string' && isValidKey(k.trim())) return k.trim()
  const fromId = node.id.replace(/[^\p{L}\p{N}_]/gu, '_')
  return /^\p{N}/u.test(fromId) ? `_${fromId}` : fromId
}

/** Modules whose values a module may read: predecessors over any dependency. */
export function inputsOf(nodeId: string, edges: LogicEdgeLike[]): string[] {
  const out: string[] = []
  for (const e of edges) {
    if (e.target === nodeId && e.source !== nodeId) out.push(e.source)
    else if (e.data?.bidirectional && e.source === nodeId && e.target !== nodeId) out.push(e.target)
  }
  return [...new Set(out)]
}

export interface LogicEvaluation {
  /** Output values per node id. */
  values: Map<string, Record<string, number>>
  /** Error per `nodeId.key`. */
  errors: Map<string, string>
}

/** Evaluates all outputs of the model, optionally with changed parameters (`nodeId.key` → value). */
export function evaluateLogic(
  model: LogicModel,
  changes: Map<string, number> = new Map(),
): LogicEvaluation {
  const nodes = model.nodes.filter(hasLogic)
  const byId = new Map(nodes.map((n) => [n.id, { node: n, logic: logicOf(n) }]))
  const trees = new Map<string, FormulaNode | FormulaError>()
  const values = new Map<string, Record<string, number>>()
  const errors = new Map<string, string>()
  const done = new Map<string, number>()
  const active: string[] = []

  const aliases = new Map<string, Map<string, string>>()
  for (const { node } of byId.values()) {
    const m = new Map<string, string>()
    for (const id of inputsOf(node.id, model.edges)) {
      const src = byId.get(id)
      if (src) m.set(aliasOf(src.node), id)
    }
    aliases.set(node.id, m)
  }

  const valueOf = (nodeId: string, key: string): number => {
    const entry = byId.get(nodeId)!
    const item = `${nodeId}.${key}`
    const changed = changes.get(item)
    if (changed !== undefined && entry.logic.params.some((p) => p.key === key)) return changed
    const param = entry.logic.params.find((p) => p.key === key)
    if (param) return param.value
    const output = entry.logic.outputs.find((o) => o.key === key)
    if (!output) throw new FormulaError(`„${key}“ ist kein Parameter oder Ausgang`)
    if (done.has(item)) return done.get(item)!
    const alias = aliasOf(entry.node)
    if (active.includes(item)) {
      const cycle = [...active.slice(active.indexOf(item)), item].map((x) => {
        const [n, k] = [x.slice(0, x.lastIndexOf('.')), x.slice(x.lastIndexOf('.') + 1)]
        return `${aliasOf(byId.get(n)!.node)}.${k}`
      })
      throw new FormulaError(`Zirkelbezug: ${cycle.join(' → ')}`)
    }
    let tree = trees.get(item)
    if (!tree) {
      try {
        tree = parseFormula(output.formula)
      } catch (err) {
        tree = err instanceof FormulaError ? err : new FormulaError(String(err))
      }
      trees.set(item, tree)
    }
    if (tree instanceof FormulaError) throw new FormulaError(`„${alias}.${key}“: ${tree.message}`)
    active.push(item)
    try {
      const v = evaluateFormula(tree, (name) => {
        const dot = name.indexOf('.')
        if (dot < 0) return valueOf(nodeId, name)
        const src = aliases.get(nodeId)!.get(name.slice(0, dot))
        if (!src) throw new FormulaError(`„${name.slice(0, dot)}“ ist kein verbundener Vorgänger`)
        return valueOf(src, name.slice(dot + 1))
      })
      done.set(item, v)
      return v
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      throw new FormulaError(msg.startsWith('„') || msg.startsWith('Zirkelbezug') ? msg : `„${alias}.${key}“: ${msg}`)
    } finally {
      active.pop()
    }
  }

  for (const { node, logic } of byId.values()) {
    const out: Record<string, number> = {}
    for (const o of logic.outputs) {
      try {
        out[o.key] = valueOf(node.id, o.key)
      } catch (err) {
        errors.set(`${node.id}.${o.key}`, err instanceof Error ? err.message : String(err))
        active.length = 0
      }
    }
    values.set(node.id, out)
  }
  return { values, errors }
}

/** Names a formula of this module can use, for hints in the editor. */
export function availableNames(nodeId: string, model: LogicModel): { own: string[]; inputs: string[] } {
  const byId = new Map(model.nodes.map((n) => [n.id, n]))
  const self = byId.get(nodeId)
  const own = self ? [...logicOf(self).params.map((p) => p.key), ...logicOf(self).outputs.map((o) => o.key)] : []
  const inputs: string[] = []
  for (const id of inputsOf(nodeId, model.edges)) {
    const n = byId.get(id)
    if (!n || !hasLogic(n)) continue
    const l = logicOf(n)
    const alias = aliasOf(n)
    for (const k of [...l.params.map((p) => p.key), ...l.outputs.map((o) => o.key)]) inputs.push(`${alias}.${k}`)
  }
  return { own, inputs }
}

/** Unknown names in a formula (syntax errors are reported by the evaluation). */
export function unknownNames(formula: string, nodeId: string, model: LogicModel): string[] {
  let tree: FormulaNode
  try {
    tree = parseFormula(formula)
  } catch {
    return []
  }
  const { own, inputs } = availableNames(nodeId, model)
  const known = new Set([...own, ...inputs])
  return [...formulaNames(tree)].filter((n) => !known.has(n))
}

export interface LogicRequestNode {
  id: string
  alias: string
  inputs: string[]
  params: Record<string, number>
  outputs: LogicOutput[]
}

/** The `logic` part of a simulation request: every module with logic. */
export function logicRequest(model: LogicModel): { nodes: LogicRequestNode[] } | undefined {
  const nodes = model.nodes.filter(hasLogic)
  if (nodes.length === 0) return undefined
  const withLogic = new Set(nodes.map((n) => n.id))
  return {
    nodes: nodes.map((n) => {
      const l = logicOf(n)
      return {
        id: n.id,
        alias: aliasOf(n),
        inputs: inputsOf(n.id, model.edges).filter((id) => withLogic.has(id)),
        params: Object.fromEntries(l.params.map((p) => [p.key, p.value])),
        outputs: l.outputs.map((o) => ({ key: o.key, formula: o.formula, ...(o.use ? { use: o.use } : {}) })),
      }
    }),
  }
}
