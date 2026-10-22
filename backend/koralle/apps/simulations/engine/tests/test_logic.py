import unittest

from apps.simulations.engine import ContractError, run
from apps.simulations.engine.contract import parse_request


def request(logic, scenarios=None, tasks=None):
    return {
        "contract": "koralle.sim/v1",
        "process": {
            "tasks": tasks
            or [{"id": "a", "time": 10}, {"id": "b", "time": 10}],
            "flows": [{"source": "a", "target": "b"}],
        },
        "settings": {"parts": 20, "interarrival": 100, "replications": 1, "seed": 1},
        "scenarios": scenarios or [{"id": "base", "label": "Basis"}],
        "logic": logic,
    }


LOGIC = {
    "nodes": [
        {
            "id": "a",
            "alias": "A",
            "inputs": ["sensor"],
            "params": {"ruesten": 600, "los": 50, "zyklus": 18},
            "outputs": [
                {"key": "zeit", "formula": "ruesten / los + zyklus", "use": "time"},
                {"key": "ausfall", "formula": "S.quote * 2", "use": "failChance"},
                {"key": "kpi", "formula": "zeit * 2"},
            ],
        },
        {"id": "sensor", "alias": "S", "params": {"quote": 0.05}},
    ]
}


class LogicTest(unittest.TestCase):
    def test_outputs_set_task_values_and_are_reported(self):
        result = run(request(LOGIC))
        base = result["scenarios"][0]
        self.assertEqual(base["logic"]["a"], {"zeit": 30, "ausfall": 0.1, "kpi": 60})
        self.assertGreater(base["kpis"]["failures"]["mean"], 0)

    def test_scenario_changes_a_parameter(self):
        scenarios = [
            {"id": "base", "label": "Basis"},
            {"id": "s", "label": "Größeres Los", "params": [{"node": "a", "key": "los", "value": 300}]},
        ]
        result = run(request(LOGIC, scenarios))
        self.assertEqual(result["scenarios"][1]["logic"]["a"]["zeit"], 20)

    def test_explicit_override_wins_over_formula(self):
        scenarios = [{"id": "s", "label": "S", "overrides": [{"task": "a", "time": 5}]}]
        req = parse_request(request(LOGIC, scenarios))
        from apps.simulations.engine.contract import scenario_graph

        graph, values = scenario_graph(req.graph, req.logic, req.scenarios[0])
        self.assertEqual(graph.tasks["a"].time, 5)
        self.assertEqual(values["a"]["zeit"], 30)

    def test_errors(self):
        cases = {
            "unknown name": {"nodes": [{"id": "a", "outputs": [{"key": "y", "formula": "x + 1"}]}]},
            "not an input": {
                "nodes": [
                    {"id": "a", "outputs": [{"key": "y", "formula": "S.quote"}]},
                    {"id": "sensor", "alias": "S", "params": {"quote": 1}},
                ]
            },
            "syntax": {"nodes": [{"id": "a", "outputs": [{"key": "y", "formula": "1 +"}]}]},
            "cycle": {
                "nodes": [
                    {
                        "id": "a",
                        "outputs": [{"key": "x", "formula": "y + 1"}, {"key": "y", "formula": "x * 2"}],
                    }
                ]
            },
            "range": {"nodes": [{"id": "a", "outputs": [{"key": "y", "formula": "2", "use": "failChance"}]}]},
            "division": {"nodes": [{"id": "a", "params": {"n": 0}, "outputs": [{"key": "y", "formula": "1 / n"}]}]},
            "double use": {
                "nodes": [
                    {
                        "id": "a",
                        "outputs": [
                            {"key": "x", "formula": "1", "use": "time"},
                            {"key": "y", "formula": "2", "use": "time"},
                        ],
                    }
                ]
            },
        }
        for name, logic in cases.items():
            with self.subTest(name):
                with self.assertRaises(ContractError):
                    parse_request(request(logic))

    def test_unknown_scenario_parameter(self):
        scenarios = [{"id": "s", "label": "S", "params": [{"node": "a", "key": "nope", "value": 1}]}]
        with self.assertRaises(ContractError):
            parse_request(request(LOGIC, scenarios))

    def test_without_logic_result_is_unchanged(self):
        req = request(None)
        del req["logic"]
        self.assertNotIn("logic", run(req)["scenarios"][0])
