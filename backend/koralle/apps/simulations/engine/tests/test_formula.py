import json
import unittest
from pathlib import Path

from apps.simulations.engine.formula import FormulaError, evaluate, names, parse

CASES = json.loads((Path(__file__).parent / "formula_cases.json").read_text(encoding="utf-8"))


def run(text: str) -> float:
    def lookup(name: str) -> float:
        if name not in CASES["vars"]:
            raise FormulaError(f"„{name}“ unbekannt")
        return CASES["vars"][name]

    return evaluate(parse(text), lookup)


class FormulaTest(unittest.TestCase):
    def test_shared_ok_cases(self):
        for text, expected in CASES["ok"]:
            with self.subTest(text=text):
                self.assertAlmostEqual(run(text), expected, places=9)

    def test_shared_error_cases(self):
        for text in CASES["error"]:
            with self.subTest(text=text):
                with self.assertRaises(FormulaError):
                    run(text)

    def test_names(self):
        self.assertEqual(names(parse("a + max(b, NANO.fehlerquote) * 2")), {"a", "b", "NANO.fehlerquote"})

    def test_limits(self):
        with self.assertRaises(FormulaError):
            parse("1+" * 300 + "1")
        with self.assertRaises(FormulaError):
            parse("(" * 70 + "1" + ")" * 70)
