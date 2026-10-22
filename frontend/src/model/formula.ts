/**
 * Expression language for node logic. Same grammar and functions as the engine
 * (backend/koralle/apps/simulations/engine/formula.py); both run the shared cases in
 * engine/tests/formula_cases.json. The engine result is authoritative, this one is for
 * the live preview in the inspector.
 *
 *   expr    := sum (("<" | "<=" | ">" | ">=" | "==" | "!=") sum)?
 *   sum     := product (("+" | "-") product)*
 *   product := unary (("*" | "/" | "%") unary)*
 *   unary   := "-" unary | power
 *   power   := atom ("^" unary)?
 *   atom    := number | name | name "." name | func "(" expr ("," expr)* ")" | "(" expr ")"
 */

export class FormulaError extends Error {}

export type FormulaNode =
  | { k: 'num'; v: number }
  | { k: 'ref'; name: string }
  | { k: 'neg'; x: FormulaNode }
  | { k: 'bin'; op: string; a: FormulaNode; b: FormulaNode }
  | { k: 'call'; name: string; args: FormulaNode[] }

export const MAX_FORMULA_LENGTH = 500
const MAX_DEPTH = 60

const ARITY: Record<string, [number, number | null]> = {
  min: [1, null],
  max: [1, null],
  abs: [1, 1],
  round: [1, 2],
  floor: [1, 1],
  ceil: [1, 1],
  sqrt: [1, 1],
  exp: [1, 1],
  ln: [1, 1],
  log10: [1, 1],
  pow: [2, 2],
  clamp: [3, 3],
  if: [3, 3],
}
export const FUNCTION_NAMES = Object.keys(ARITY)

const finite = (x: number) => {
  if (!Number.isFinite(x)) throw new FormulaError('Ergebnis ist nicht endlich')
  return x
}
const log = (fn: (x: number) => number) => (x: number) => {
  if (x <= 0) throw new FormulaError('Logarithmus nur für Werte > 0')
  return fn(x)
}
const pow = (a: number, b: number) => {
  const r = Math.pow(a, b)
  if (Number.isNaN(r)) throw new FormulaError('Potenz nicht definiert')
  return r
}

const FUNCTIONS: Record<string, (...xs: number[]) => number> = {
  min: (...xs) => Math.min(...xs),
  max: (...xs) => Math.max(...xs),
  abs: Math.abs,
  // Half away from zero, like the engine.
  round: (x, digits = 0) => {
    const f = 10 ** Math.trunc(digits)
    return (Math.sign(x) * Math.floor(Math.abs(x) * f + 0.5)) / f
  },
  floor: Math.floor,
  ceil: Math.ceil,
  sqrt: (x) => {
    if (x < 0) throw new FormulaError('Wurzel aus negativer Zahl')
    return Math.sqrt(x)
  },
  exp: Math.exp,
  ln: log(Math.log),
  log10: log(Math.log10),
  pow,
  clamp: (x, lo, hi) => Math.min(Math.max(x, lo), hi),
}

const TOKEN = /\s*(?:(?<num>(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)|(?<name>[\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}_][\p{L}\p{N}_]*)?)|(?<op><=|>=|==|!=|[-+*/%^(),<>]))/uy

type Token = { kind: 'num' | 'name' | 'op'; value: string }

function tokens(text: string): Token[] {
  const out: Token[] = []
  const src = text.trimEnd()
  let pos = 0
  while (pos < src.length) {
    TOKEN.lastIndex = pos
    const m = TOKEN.exec(src)
    if (!m || TOKEN.lastIndex === pos) throw new FormulaError(`Unerwartetes Zeichen „${src.slice(pos).trim().charAt(0)}“`)
    const g = m.groups!
    const kind = g.num !== undefined ? 'num' : g.name !== undefined ? 'name' : 'op'
    out.push({ kind, value: (g.num ?? g.name ?? g.op)! })
    pos = TOKEN.lastIndex
  }
  return out
}

class Parser {
  private i = 0
  private depth = 0
  private readonly t: Token[]
  constructor(t: Token[]) {
    this.t = t
  }

  peek(): Token | undefined {
    return this.t[this.i]
  }
  take(value?: string): Token {
    const tok = this.peek()
    if (!tok) throw new FormulaError('Formel endet unerwartet')
    if (value !== undefined && tok.value !== value) throw new FormulaError(`„${value}“ erwartet statt „${tok.value}“`)
    this.i++
    return tok
  }
  at(...values: string[]): boolean {
    const tok = this.peek()
    return tok !== undefined && tok.kind === 'op' && values.includes(tok.value)
  }
  expr(): FormulaNode {
    if (++this.depth > MAX_DEPTH) throw new FormulaError('Formel ist zu tief verschachtelt')
    let left = this.sum()
    if (this.at('<', '<=', '>', '>=', '==', '!=')) left = { k: 'bin', op: this.take().value, a: left, b: this.sum() }
    this.depth--
    return left
  }
  sum(): FormulaNode {
    let left = this.product()
    while (this.at('+', '-')) left = { k: 'bin', op: this.take().value, a: left, b: this.product() }
    return left
  }
  product(): FormulaNode {
    let left = this.unary()
    while (this.at('*', '/', '%')) left = { k: 'bin', op: this.take().value, a: left, b: this.unary() }
    return left
  }
  unary(): FormulaNode {
    if (this.at('-')) {
      this.take()
      return { k: 'neg', x: this.unary() }
    }
    if (this.at('+')) {
      this.take()
      return this.unary()
    }
    return this.power()
  }
  power(): FormulaNode {
    const base = this.atom()
    if (this.at('^')) {
      this.take()
      return { k: 'bin', op: '^', a: base, b: this.unary() }
    }
    return base
  }
  atom(): FormulaNode {
    const tok = this.peek()
    if (!tok) throw new FormulaError('Formel endet unerwartet')
    if (tok.kind === 'num') {
      this.take()
      return { k: 'num', v: Number(tok.value) }
    }
    if (tok.kind === 'name') {
      this.take()
      if (this.at('(')) {
        const arity = ARITY[tok.value]
        if (!arity) throw new FormulaError(`Unbekannte Funktion „${tok.value}“`)
        this.take('(')
        const args = [this.expr()]
        while (this.at(',')) {
          this.take()
          args.push(this.expr())
        }
        this.take(')')
        const [lo, hi] = arity
        if (args.length < lo || (hi !== null && args.length > hi)) {
          const expected = lo === hi ? `${lo}` : hi !== null ? `${lo}–${hi}` : `mindestens ${lo}`
          throw new FormulaError(`${tok.value}() erwartet ${expected} Argumente`)
        }
        return { k: 'call', name: tok.value, args }
      }
      return { k: 'ref', name: tok.value }
    }
    if (tok.value === '(') {
      this.take()
      const inner = this.expr()
      this.take(')')
      return inner
    }
    throw new FormulaError(`Unerwartet: „${tok.value}“`)
  }
}

export function parseFormula(text: string): FormulaNode {
  if (typeof text !== 'string' || !text.trim()) throw new FormulaError('Formel ist leer')
  if (text.length > MAX_FORMULA_LENGTH) throw new FormulaError(`Formel ist länger als ${MAX_FORMULA_LENGTH} Zeichen`)
  const p = new Parser(tokens(text))
  const tree = p.expr()
  const rest = p.peek()
  if (rest) throw new FormulaError(`Unerwartet: „${rest.value}“`)
  return tree
}

/** All names a formula reads (parameters, outputs, `alias.key`). */
export function formulaNames(tree: FormulaNode, out = new Set<string>()): Set<string> {
  switch (tree.k) {
    case 'ref':
      out.add(tree.name)
      break
    case 'neg':
      formulaNames(tree.x, out)
      break
    case 'bin':
      formulaNames(tree.a, out)
      formulaNames(tree.b, out)
      break
    case 'call':
      for (const a of tree.args) formulaNames(a, out)
      break
  }
  return out
}

export function evaluateFormula(tree: FormulaNode, lookup: (name: string) => number): number {
  switch (tree.k) {
    case 'num':
      return tree.v
    case 'ref':
      return lookup(tree.name)
    case 'neg':
      return -evaluateFormula(tree.x, lookup)
    case 'bin': {
      const a = evaluateFormula(tree.a, lookup)
      const b = evaluateFormula(tree.b, lookup)
      switch (tree.op) {
        case '+':
          return finite(a + b)
        case '-':
          return finite(a - b)
        case '*':
          return finite(a * b)
        case '/':
        case '%':
          if (b === 0) throw new FormulaError('Division durch 0')
          return finite(tree.op === '/' ? a / b : a % b)
        case '^':
          return finite(pow(a, b))
        case '<':
          return Number(a < b)
        case '<=':
          return Number(a <= b)
        case '>':
          return Number(a > b)
        case '>=':
          return Number(a >= b)
        case '==':
          return Number(a === b)
        default:
          return Number(a !== b)
      }
    }
    case 'call': {
      if (tree.name === 'if') {
        return evaluateFormula(evaluateFormula(tree.args[0], lookup) !== 0 ? tree.args[1] : tree.args[2], lookup)
      }
      return finite(FUNCTIONS[tree.name](...tree.args.map((a) => evaluateFormula(a, lookup))))
    }
  }
}
