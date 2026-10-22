import { describe, expect, it } from 'vitest'
import { FormulaError, evaluateFormula, parseFormula } from './formula'
import { aliasOf, evaluateLogic, logicRequest, unknownNames } from './logic'
import type { ModelEdge, ModelNode } from './types'

// Shared with the engine (monorepo layout: frontend/ and backend/ side by side); skipped without the backend.
type SharedCases = { vars: Record<string, number>; ok: [string, number][]; error: string[] }
const shared =
  Object.values(
    import.meta.glob<SharedCases>('../../../backend/koralle/apps/simulations/engine/tests/formula_cases.json', {
      eager: true,
      import: 'default',
    }),
  )[0] ?? null

const run = (text: string, vars: Record<string, number>) =>
  evaluateFormula(parseFormula(text), (n) => {
    if (!(n in vars)) throw new FormulaError(`„${n}“ unbekannt`)
    return vars[n]
  })

describe('formula', () => {
  it('evaluates with precedence and functions', () => {
    expect(run('1 + 2 * 3', {})).toBe(7)
    expect(run('-2 ^ 2', {})).toBe(-4)
    expect(run('if(a > 1, a * 10, 1 / 0)', { a: 2 })).toBe(20)
    expect(() => run('1 / 0', {})).toThrow('Division durch 0')
    expect(() => run('1 +', {})).toThrow(FormulaError)
  })

  it.skipIf(!shared)('passes the cases shared with the engine', () => {
    for (const [text, expected] of shared!.ok) expect(run(text, shared!.vars), text).toBeCloseTo(expected, 9)
    for (const text of shared!.error) expect(() => run(text, shared!.vars), text).toThrow(FormulaError)
  })
})

const node = (id: string, properties: Record<string, unknown>): ModelNode =>
  ({ id, type: 'module', position: { x: 0, y: 0 }, data: { typeId: 'prozess', label: id, properties, groessen: [], drz: [] } }) as unknown as ModelNode
const edge = (source: string, target: string): ModelEdge =>
  ({ id: `${source}-${target}`, source, target, data: { typeId: 'information', criticality: 2 } }) as ModelEdge

describe('node logic', () => {
  const nodes = [
    node('p-lack', {
      kuerzel: 'LACK',
      logik: {
        params: [{ key: 'ruesten', value: 600 }, { key: 'los', value: 50 }],
        outputs: [
          { key: 'zeit', formula: 'ruesten / los + 78', use: 'time' },
          { key: 'ausschuss', formula: 'NANO.quote * 2' },
        ],
      },
    }),
    node('d-nano', { kuerzel: 'NANO', logik: { params: [{ key: 'quote', value: 0.04 }], outputs: [] } }),
    node('x-1', {}),
  ]
  const edges = [edge('d-nano', 'p-lack')]

  it('evaluates outputs over connected predecessors', () => {
    const { values, errors } = evaluateLogic({ nodes, edges })
    expect(errors.size).toBe(0)
    expect(values.get('p-lack')).toEqual({ zeit: 90, ausschuss: 0.08 })
  })

  it('applies parameter changes', () => {
    const { values } = evaluateLogic({ nodes, edges }, new Map([['p-lack.los', 100]]))
    expect(values.get('p-lack')!.zeit).toBe(84)
  })

  it('reports missing inputs and cycles', () => {
    expect(evaluateLogic({ nodes, edges: [] }).errors.get('p-lack.ausschuss')).toContain('NANO')
    const cyc = [node('a', { logik: { params: [], outputs: [{ key: 'x', formula: 'y' }, { key: 'y', formula: 'x' }] } })]
    expect(evaluateLogic({ nodes: cyc, edges: [] }).errors.get('a.x')).toContain('Zirkelbezug')
    expect(unknownNames('ruesten + foo + NANO.quote', 'p-lack', { nodes, edges })).toEqual(['foo'])
  })

  it('builds the request part and aliases', () => {
    expect(aliasOf(nodes[2])).toBe('x_1')
    const req = logicRequest({ nodes, edges })!
    expect(req.nodes.map((n) => n.id)).toEqual(['p-lack', 'd-nano'])
    expect(req.nodes[0]).toMatchObject({ alias: 'LACK', inputs: ['d-nano'], params: { ruesten: 600, los: 50 } })
    expect(logicRequest({ nodes: [nodes[2]], edges })).toBeUndefined()
  })
})
