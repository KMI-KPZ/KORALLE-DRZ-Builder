"""Live sessions: stepwise clock, interventions at the current time."""

from __future__ import annotations

import unittest

from apps.simulations.engine import ContractError, run
from apps.simulations.engine.live import LiveSession

from .helpers import chain, kpi, request


def state_of(s: LiveSession, task_id: str) -> dict:
    return next(t for t in s.snapshot()["tasks"] if t["id"] == task_id)


class LiveTest(unittest.TestCase):
    def test_matches_a_batch_run_without_interventions(self):
        req = request(chain(10, 20), parts=1000, interarrival=30, maxSimTime=3600)
        batch = kpi(run(req), "completed")
        s = LiveSession.from_request(req)
        s.advance(3600)
        self.assertEqual(s.snapshot()["completed"], batch)
        self.assertAlmostEqual(state_of(s, "t1")["utilization"], 2 / 3, delta=0.02)

    def test_downtime_pauses_and_resume_ends_it(self):
        s = LiveSession.from_request(request(chain(10, 20), interarrival=30))
        s.advance(100)
        before = state_of(s, "t1")["processed"]
        s.apply({"kind": "downtime", "task": "t1", "duration": 300})
        self.assertTrue(state_of(s, "t1")["down"])
        s.advance(399)
        self.assertEqual(state_of(s, "t1")["processed"], before)
        self.assertGreater(state_of(s, "t0")["blocked"] + s.snapshot()["entryQueue"], 0)
        s.apply({"kind": "resume", "task": "t1"})
        self.assertFalse(state_of(s, "t1")["down"])
        s.advance(460)
        self.assertGreater(state_of(s, "t1")["processed"], before)

    def test_open_downtime_until_resumed(self):
        s = LiveSession.from_request(request(chain(10), interarrival=20))
        s.advance(50)
        s.apply({"kind": "downtime", "task": "t0"})
        self.assertIsNone(state_of(s, "t0")["downUntil"])
        s.advance(5000)
        self.assertTrue(state_of(s, "t0")["down"])
        done = s.snapshot()["completed"]
        s.apply({"kind": "resume", "task": "t0"})
        s.advance(5100)
        self.assertGreater(s.snapshot()["completed"], done)

    def test_capacity_and_arrival_rate(self):
        s = LiveSession.from_request(request(chain(60), interarrival=20))
        s.advance(1800)
        queue = s.snapshot()["entryQueue"]
        self.assertGreater(queue, 50)
        s.apply({"kind": "capacity", "task": "t0", "value": 6})
        s.apply({"kind": "interarrival", "value": 30})
        s.advance(5400)
        self.assertLess(s.snapshot()["entryQueue"], queue)
        self.assertEqual([c["kind"] for c in s.snapshot()["changes"]], ["capacity", "interarrival"])

    def test_reports_moves_of_the_last_step(self):
        s = LiveSession.from_request(request(chain(10, 20), interarrival=30))
        s.advance(100)
        moves = s.snapshot()["moves"]
        self.assertTrue(moves)
        self.assertTrue(all(m["flow"] == "f0" and 0 < m["t"] <= 100 for m in moves))
        s.advance(100)
        self.assertEqual(s.snapshot()["moves"], [])

    def test_invalid_changes(self):
        s = LiveSession.from_request(request(chain(10)))
        for change in ({"kind": "boom"}, {"kind": "capacity", "task": "nope", "value": 2}, {"kind": "time", "task": "t0", "value": -1}):
            with self.subTest(change=change):
                with self.assertRaises(ContractError):
                    s.apply(change)

    def test_step_limit(self):
        s = LiveSession.from_request(request(chain(1, capacity=100), interarrival=0.01))
        s.advance(1e9)
        self.assertTrue(s.snapshot()["limited"])


class ServerClockTest(unittest.TestCase):
    def test_tick_follows_wall_time_and_speed(self):
        import time

        s = LiveSession.from_request(request(chain(10, 20), interarrival=30))
        s.control({"action": "resume", "speed": 1000})
        time.sleep(0.2)
        self.assertTrue(s.tick())
        self.assertGreater(s.now, 100)
        s.control({"action": "pause"})
        t = s.now
        time.sleep(0.05)
        self.assertFalse(s.tick())
        self.assertEqual(s.now, t)
        with self.assertRaises(ContractError):
            s.control({"action": "speed", "speed": 0})

    def test_viewers_get_states(self):
        s = LiveSession.from_request(request(chain(10)))
        q1, q2 = s.subscribe(), s.subscribe()
        s.advance(60)
        s.publish()
        import json

        state = json.loads(q1.get_nowait())
        self.assertEqual(state["viewers"], 2)
        self.assertEqual(json.loads(q2.get_nowait())["now"], 60)
        s.unsubscribe(q1)
        s.close()
        self.assertIsNone(q2.get_nowait())
