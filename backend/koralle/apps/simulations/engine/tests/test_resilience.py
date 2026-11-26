from __future__ import annotations

import unittest

from apps.simulations.engine.contract import parse_process, run
from apps.simulations.engine.errors import ContractError
from apps.simulations.engine.model import Settings
from apps.simulations.engine.resilience import (
    DEFAULT_CONFIG,
    assess,
    parse_config,
    single_points_of_failure,
    structure,
    visits,
)

SETTINGS = Settings(
    parts=100, interarrival=90.0, arrival="fixed", replications=3, seed=1, time_sampling="perPart", max_sim_time=None, event_log=False
)


def chain(times: list[float], caps: list[int] | None = None) -> dict:
    caps = caps or [1] * len(times)
    tasks = [{"id": f"t{i}", "label": f"S{i}", "time": t, "capacity": c} for i, (t, c) in enumerate(zip(times, caps, strict=True))]
    flows = [{"id": f"f{i}", "source": f"t{i}", "target": f"t{i + 1}"} for i in range(len(tasks) - 1)]
    return {"tasks": tasks, "flows": flows}


def request(process: dict, **extra: object) -> dict:
    return {
        "contract": "koralle.sim/v1",
        "process": process,
        "settings": {"parts": 200, "interarrival": 90, "replications": 3, "seed": 1},
        **extra,
    }


class StructureTests(unittest.TestCase):
    def test_serial_line_every_step_is_single_point(self) -> None:
        g = parse_process(chain([60, 80, 70]))
        self.assertEqual(single_points_of_failure(g), {"t0", "t1", "t2"})

    def test_xor_alternative_is_not_single_point(self) -> None:
        g = parse_process(
            {
                "tasks": [
                    {"id": "a", "time": 10, "split": "XOR"},
                    {"id": "b1", "time": 60},
                    {"id": "b2", "time": 60},
                    {"id": "c", "time": 10, "join": "XOR"},
                ],
                "flows": [
                    {"source": "a", "target": "b1", "weight": 50},
                    {"source": "a", "target": "b2", "weight": 50},
                    {"source": "b1", "target": "c"},
                    {"source": "b2", "target": "c"},
                ],
            }
        )
        self.assertEqual(single_points_of_failure(g), {"a", "c"})
        v = visits(g)
        self.assertAlmostEqual(v["b1"], 0.5)
        self.assertAlmostEqual(v["c"], 1.0)

    def test_and_branches_are_single_points(self) -> None:
        g = parse_process(
            {
                "tasks": [{"id": "a", "time": 10}, {"id": "b1", "time": 60}, {"id": "b2", "time": 60}, {"id": "c", "time": 10}],
                "flows": [
                    {"source": "a", "target": "b1"},
                    {"source": "a", "target": "b2"},
                    {"source": "b1", "target": "c"},
                    {"source": "b2", "target": "c"},
                ],
            }
        )
        self.assertEqual(single_points_of_failure(g), {"a", "b1", "b2", "c"})
        self.assertAlmostEqual(visits(g)["c"], 1.0)

    def test_rework_loop_raises_visits(self) -> None:
        g = parse_process(
            {
                "tasks": [{"id": "a", "time": 10, "join": "XOR"}, {"id": "q", "time": 10, "split": "XOR"}, {"id": "z", "time": 10}],
                "flows": [
                    {"source": "a", "target": "q"},
                    {"source": "q", "target": "a", "weight": 20},
                    {"source": "q", "target": "z", "weight": 80},
                ],
                "entry": ["a"],
            }
        )
        self.assertAlmostEqual(visits(g)["a"], 1.25, places=6)

    def test_load_reserve_and_ranking(self) -> None:
        g = parse_process(chain([60, 85, 0, 30], [1, 1, 10, 1]))
        s = structure(g, SETTINGS)
        by = {x["task"]: x for x in s["steps"]}
        self.assertAlmostEqual(by["t1"]["load"], 85 / 90, places=3)
        self.assertTrue(by["t2"]["buffer"])
        self.assertFalse(by["t2"]["singlePoint"])
        self.assertEqual(s["bottleneck"]["task"], "t1")
        self.assertEqual(s["weakPoints"][0]["task"], "t1")
        codes = {r["code"] for r in s["weakPoints"][0]["reasons"]}
        self.assertIn("low_reserve", codes)
        self.assertIn("single_point", codes)

    def test_buffer_bridges_disruption(self) -> None:
        g = parse_process(chain([30, 0, 60], [1, 200, 1]))
        by = {x["task"]: x for x in structure(g, SETTINGS)["steps"]}
        # 200 places before t2 at 40 parts/h: 300 minutes.
        self.assertAlmostEqual(by["t2"]["bridgeMinutes"], 300.0, places=0)
        reasons = {r["code"] for w in structure(g, SETTINGS)["weakPoints"] if w["task"] == "t2" for r in w["reasons"]}
        self.assertNotIn("short_buffer", reasons)
        self.assertNotIn("no_buffer", reasons)


class AssessTests(unittest.TestCase):
    def test_score_and_stress_tests(self) -> None:
        r = assess(request(chain([60, 80, 70]), resilience={"stressTests": 2, "replications": 2, "observeHours": 4}))
        self.assertEqual(len(r["stressTests"]), 2)
        self.assertTrue(0 <= r["score"]["value"] <= 100)
        self.assertEqual({c["id"] for c in r["score"]["components"]}, {"redundancy", "buffers", "reserve", "recovery"})
        t = r["stressTests"][0]
        # 2 h down at one part per 90 s: 80 parts behind at the peak.
        self.assertAlmostEqual(t["peakBacklog"]["mean"], 80, delta=2)

    def test_more_capacity_and_buffers_raise_score(self) -> None:
        cfg = {"stressTests": 1, "replications": 2, "observeHours": 4}
        weak = assess(request(chain([60, 85, 70]), resilience=cfg))["score"]["value"]
        strong = assess(request(chain([60, 40, 0, 50], [1, 2, 300, 1]), resilience=cfg))["score"]["value"]
        self.assertGreater(strong, weak)

    def test_weights_are_configurable(self) -> None:
        only_reserve = {"stressTests": 0, "weights": {"redundancy": 0, "buffers": 0, "reserve": 1, "recovery": 0}}
        r = assess(request(chain([45, 45]), resilience=only_reserve))
        self.assertEqual(r["score"]["value"], 100)  # 50 % reserve against a target of 20 %

    def test_explicit_targets(self) -> None:
        r = assess(request(chain([60, 80, 70]), resilience={"targets": ["t2"], "replications": 2, "observeHours": 2}))
        self.assertEqual([t["task"] for t in r["stressTests"]], ["t2"])

    def test_invalid_config(self) -> None:
        with self.assertRaises(ContractError) as ctx:
            parse_config({"weights": {"speed": 3}, "reserveCritical": 0.5, "reserveWarning": 0.1, "targets": ["x"]}, {"t0"})
        paths = {d.path for d in ctx.exception.details}
        self.assertIn("resilience.weights.speed", paths)
        self.assertIn("resilience.reserveCritical", paths)
        self.assertIn("resilience.targets[0]", paths)
        self.assertEqual(parse_config(None), DEFAULT_CONFIG)


class DisruptionInRunTests(unittest.TestCase):
    def test_scenario_with_downtime_reports_backlog(self) -> None:
        r = run(
            request(
                chain([60, 60]),
                scenarios=[
                    {"id": "base", "label": "Basis"},
                    {"id": "d", "label": "Ausfall", "overrides": [{"task": "t1", "downtimes": [{"start": 3600, "duration": 1800}]}]},
                    {"id": "c", "label": "Kapazität", "overrides": [{"task": "t1", "capacity": 2}]},
                ],
            )
        )
        base, down, cap = r["scenarios"]
        self.assertNotIn("disruption", base)
        self.assertNotIn("disruption", cap)
        d = down["disruption"]
        self.assertAlmostEqual(d["peakBacklog"]["mean"], 20, delta=1)
        # 60 parts/h capacity against 40 parts/h arriving: the backlog of 20 closes after about one hour.
        self.assertEqual(d["recoveredShare"], 1.0)
        self.assertAlmostEqual(d["recoveryTime"]["mean"] / 3600, 1.0, delta=0.15)


if __name__ == "__main__":
    unittest.main()
