"""Small expression language for node logic. Parsed into a tree and evaluated without `eval`.

Grammar (same as the frontend, `src/model/formula.ts`)::

    expr    := sum (("<" | "<=" | ">" | ">=" | "==" | "!=") sum)?
    sum     := product (("+" | "-") product)*
    product := unary (("*" | "/" | "%") unary)*
    unary   := "-" unary | power
    power   := atom ("^" unary)?
    atom    := number | name | name "." name | func "(" expr ("," expr)* ")" | "(" expr ")"

Comparisons give 1 or 0. Functions: see FUNCTIONS. `if(c, a, b)` only evaluates the branch it takes.
"""

from __future__ import annotations

import math
import re
from collections.abc import Callable
from typing import Union

MAX_FORMULA_LENGTH = 500
MAX_DEPTH = 60


class FormulaError(ValueError):
    """Syntax or evaluation error. Messages are German because they are shown in the UI."""


Node = Union[
    tuple[str, float],  # ("num", value)
    tuple[str, str],  # ("ref", name)
    tuple,  # ("neg", x) | ("bin", op, a, b) | ("call", name, args)
]

_TOKEN = re.compile(
    r"\s*(?:"
    r"(?P<num>(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)"
    r"|(?P<name>[^\W\d]\w*(?:\.[^\W\d]\w*)?)"
    r"|(?P<op><=|>=|==|!=|[-+*/%^(),<>])"
    r")"
)


def _tokens(text: str) -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []
    pos = 0
    text = text.rstrip()
    while pos < len(text):
        m = _TOKEN.match(text, pos)
        if not m or m.end() == pos:
            raise FormulaError(f"Unerwartetes Zeichen „{text[pos:].strip()[:1]}“")
        kind = m.lastgroup or ""
        out.append((kind, m.group(kind)))
        pos = m.end()
    return out


def _check_args(name: str, n: int) -> None:
    lo, hi = FUNCTION_ARITY[name]
    if n < lo or (hi is not None and n > hi):
        expected = str(lo) if lo == hi else f"{lo}–{hi}" if hi is not None else f"mindestens {lo}"
        raise FormulaError(f"{name}() erwartet {expected} Argumente")


def _finite(x: float) -> float:
    if not math.isfinite(x):
        raise FormulaError("Ergebnis ist nicht endlich")
    return x


def _sqrt(x: float) -> float:
    if x < 0:
        raise FormulaError("Wurzel aus negativer Zahl")
    return math.sqrt(x)


def _log(fn: Callable[[float], float]) -> Callable[[float], float]:
    def inner(x: float) -> float:
        if x <= 0:
            raise FormulaError("Logarithmus nur für Werte > 0")
        return fn(x)

    return inner


def _round(x: float, digits: float = 0) -> float:
    # Half away from zero, like most spreadsheets (and the frontend); Python's round() rounds half to even.
    f = 10 ** int(digits)
    return math.copysign(math.floor(abs(x) * f + 0.5), x) / f


def _clamp(x: float, lo: float, hi: float) -> float:
    return min(max(x, lo), hi)


def _pow(a: float, b: float) -> float:
    try:
        r = math.pow(a, b)
    except (OverflowError, ValueError):
        raise FormulaError("Potenz nicht definiert") from None
    return r


FUNCTIONS: dict[str, Callable[..., float]] = {
    "min": min,
    "max": max,
    "abs": abs,
    "round": _round,
    "floor": math.floor,
    "ceil": math.ceil,
    "sqrt": _sqrt,
    "exp": math.exp,
    "ln": _log(math.log),
    "log10": _log(math.log10),
    "pow": _pow,
    "clamp": _clamp,
}
FUNCTION_ARITY: dict[str, tuple[int, int | None]] = {
    "min": (1, None),
    "max": (1, None),
    "abs": (1, 1),
    "round": (1, 2),
    "floor": (1, 1),
    "ceil": (1, 1),
    "sqrt": (1, 1),
    "exp": (1, 1),
    "ln": (1, 1),
    "log10": (1, 1),
    "pow": (2, 2),
    "clamp": (3, 3),
    "if": (3, 3),
}


class _Parser:
    def __init__(self, tokens: list[tuple[str, str]]) -> None:
        self.t = tokens
        self.i = 0
        self.depth = 0

    def peek(self) -> tuple[str, str] | None:
        return self.t[self.i] if self.i < len(self.t) else None

    def take(self, value: str | None = None) -> tuple[str, str]:
        tok = self.peek()
        if tok is None:
            raise FormulaError("Formel endet unerwartet")
        if value is not None and tok[1] != value:
            raise FormulaError(f"„{value}“ erwartet statt „{tok[1]}“")
        self.i += 1
        return tok

    def at(self, *values: str) -> bool:
        tok = self.peek()
        return tok is not None and tok[0] == "op" and tok[1] in values

    def expr(self) -> Node:
        self.depth += 1
        if self.depth > MAX_DEPTH:
            raise FormulaError("Formel ist zu tief verschachtelt")
        left = self.sum()
        if self.at("<", "<=", ">", ">=", "==", "!="):
            op = self.take()[1]
            left = ("bin", op, left, self.sum())
        self.depth -= 1
        return left

    def sum(self) -> Node:
        left = self.product()
        while self.at("+", "-"):
            op = self.take()[1]
            left = ("bin", op, left, self.product())
        return left

    def product(self) -> Node:
        left = self.unary()
        while self.at("*", "/", "%"):
            op = self.take()[1]
            left = ("bin", op, left, self.unary())
        return left

    def unary(self) -> Node:
        if self.at("-"):
            self.take()
            return ("neg", self.unary())
        if self.at("+"):
            self.take()
            return self.unary()
        return self.power()

    def power(self) -> Node:
        base = self.atom()
        if self.at("^"):
            self.take()
            return ("bin", "^", base, self.unary())
        return base

    def atom(self) -> Node:
        tok = self.peek()
        if tok is None:
            raise FormulaError("Formel endet unerwartet")
        kind, value = tok
        if kind == "num":
            self.take()
            return ("num", float(value))
        if kind == "name":
            self.take()
            if self.at("("):
                if value not in FUNCTION_ARITY:
                    raise FormulaError(f"Unbekannte Funktion „{value}“")
                self.take("(")
                args = [self.expr()]
                while self.at(","):
                    self.take()
                    args.append(self.expr())
                self.take(")")
                _check_args(value, len(args))
                return ("call", value, tuple(args))
            return ("ref", value)
        if value == "(":
            self.take()
            inner = self.expr()
            self.take(")")
            return inner
        raise FormulaError(f"Unerwartet: „{value}“")


def parse(text: str) -> Node:
    if not isinstance(text, str) or not text.strip():
        raise FormulaError("Formel ist leer")
    if len(text) > MAX_FORMULA_LENGTH:
        raise FormulaError(f"Formel ist länger als {MAX_FORMULA_LENGTH} Zeichen")
    p = _Parser(_tokens(text))
    tree = p.expr()
    if p.peek() is not None:
        raise FormulaError(f"Unerwartet: „{p.peek()[1]}“")  # type: ignore[index]
    return tree


def names(tree: Node) -> set[str]:
    """All names (parameters, outputs, `alias.key`) a formula reads."""
    kind = tree[0]
    if kind == "ref":
        return {tree[1]}  # type: ignore[arg-type]
    if kind == "neg":
        return names(tree[1])  # type: ignore[arg-type]
    if kind == "bin":
        return names(tree[2]) | names(tree[3])
    if kind == "call":
        out: set[str] = set()
        for a in tree[2]:
            out |= names(a)
        return out
    return set()


def evaluate(tree: Node, lookup: Callable[[str], float]) -> float:
    kind = tree[0]
    if kind == "num":
        return tree[1]  # type: ignore[return-value]
    if kind == "ref":
        return lookup(tree[1])  # type: ignore[arg-type]
    if kind == "neg":
        return -evaluate(tree[1], lookup)  # type: ignore[arg-type]
    if kind == "bin":
        op = tree[1]
        a = evaluate(tree[2], lookup)
        b = evaluate(tree[3], lookup)
        if op == "+":
            return _finite(a + b)
        if op == "-":
            return _finite(a - b)
        if op == "*":
            return _finite(a * b)
        if op in ("/", "%"):
            if b == 0:
                raise FormulaError("Division durch 0")
            return _finite(a / b if op == "/" else math.fmod(a, b))
        if op == "^":
            return _finite(_pow(a, b))
        return float(
            {"<": a < b, "<=": a <= b, ">": a > b, ">=": a >= b, "==": a == b, "!=": a != b}[op]  # type: ignore[index]
        )
    if kind == "call":
        name, args = tree[1], tree[2]
        if name == "if":
            return evaluate(args[1] if evaluate(args[0], lookup) != 0 else args[2], lookup)
        values = [evaluate(a, lookup) for a in args]
        try:
            return _finite(float(FUNCTIONS[name](*values)))  # type: ignore[index]
        except (OverflowError, ValueError) as err:
            if isinstance(err, FormulaError):
                raise
            raise FormulaError(f"{name}() nicht definiert für diese Werte") from None
    raise FormulaError("Ungültiger Ausdruck")
