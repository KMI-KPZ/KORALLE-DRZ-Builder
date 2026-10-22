"""Live simulation: one replication that runs step by step while a client watches and intervenes.

The client owns the clock. It asks the session to advance to a simulation time (wall time × speed) and
receives the current state; interventions apply at the session's current time. That keeps the engine free
of timers and works over plain HTTP polling now and a WebSocket (Django Channels) later.

    session = LiveSession.from_request(request_json)      # same process / settings / logic as a run
    session.advance(600)                                   # simulate up to t = 600 s
    session.apply({"kind": "downtime", "task": "p-lack", "duration": 900})
    session.snapshot()

Parts arrive without end (`settings.parts` is ignored). A finite request part of the batch contract keeps
working: `settings.interarrival`, `arrival`, `seed`, `timeSampling`, task downtimes and node logic.
"""

from __future__ import annotations

import heapq
import math
import random
import threading
import time
import uuid
from collections import Counter, deque
from typing import Any

from .constants import END_ID, MAX_CAPACITY, MAX_TIME, START_ID
from .contract import _Collector, parse_process, parse_settings
from .errors import ContractError, FieldError
from .formula import FormulaError
from .logic import apply_logic, evaluate_logic, parse_logic
from .model import Downtime, ProcessGraph, Settings
from .simulator import _ARRIVE, _BLOCKED, _DOWN_END, _FINISH, Replication, _Part, _Token

MAX_STEP_EVENTS = 400_000  # events per advance call
MAX_STEP_SPAN = 7 * 24 * 3600.0  # simulated seconds per advance call
MAX_SIM_TIME = 365 * 24 * 3600.0
MAX_ENTRY_QUEUE = 5_000  # parts waiting before the first step; further arrivals are turned away
OPEN_END = 1e12  # downtime without planned end
RECENT_WINDOW = 3600.0
MAX_STEP_MOVES = 300  # part movements reported per advance call (for the token animation)
CHANGE_KINDS = ("downtime", "resume", "capacity", "time", "failChance", "interarrival")


class LiveSession(Replication):
    def __init__(self, graph: ProcessGraph, settings: Settings, organization: str = "") -> None:
        super().__init__(graph, settings, random.Random(settings.seed), log=False, max_events=2**62)
        self.id = str(uuid.uuid4())
        self.organization = organization
        self.graph = graph
        self.interarrival = settings.interarrival
        self.arrival = settings.arrival
        self.next_part = 0
        self.arrived = 0
        self.rejected = 0
        self.lost = 0
        self.entry_queue = 0
        self.recent: deque[float] = deque(maxlen=50_000)  # completion times
        self.recent_lead: deque[float] = deque(maxlen=200)
        self.changes: list[dict[str, Any]] = []
        self.limited = False
        self.moves: list[dict[str, Any]] = []
        self.moves_total = 0
        self.lock = threading.Lock()
        self.touched = time.monotonic()
        for n in self.nodes.values():
            for d in n.downtimes:
                self._push(d.end, _DOWN_END, n.id)
        self._push(0.0, _ARRIVE, None)

    @classmethod
    def from_request(cls, payload: Any, organization: str = "") -> LiveSession:
        c = _Collector()
        if not isinstance(payload, dict):
            raise ContractError("Die Anfrage muss ein JSON-Objekt sein")
        graph = parse_process(payload.get("process"), c)
        settings = parse_settings(payload.get("settings"), c)
        logic = parse_logic(payload.get("logic"), c.errors)
        if c.errors:
            raise ContractError("Ungültige Anfrage", c.errors)
        if logic:
            try:
                graph = apply_logic(graph, logic, evaluate_logic(logic))
            except FormulaError as err:
                raise ContractError("Formel kann nicht berechnet werden", [FieldError("logic", str(err))]) from None
        return cls(graph, settings, organization)

    # ── bookkeeping hooks ────────────────────────────────────────────

    def _block(self, tok: _Token) -> None:
        if tok.node == START_ID:
            self.entry_queue += 1
        super()._block(tok)

    def _leave(self, tok: _Token) -> None:
        if tok.node == START_ID and tok.state == _BLOCKED:
            self.entry_queue -= 1
        super()._leave(tok)

    def _maybe_complete(self, part: _Part) -> None:
        was = part.completed_at
        super()._maybe_complete(part)
        if was is None and part.completed_at is not None:
            if part.stuck:
                self.lost += 1
            else:
                self.recent.append(self.now)
                self.recent_lead.append(self.now - part.arrival)

    def _enter(self, part: _Part, target: str, flow: str) -> None:
        # Movements between two steps of the chain, for the animation (not entry or exit).
        if target != END_ID and not flow.startswith(START_ID):
            self.moves_total += 1
            if len(self.moves) < MAX_STEP_MOVES:
                self.moves.append({"t": round(self.now, 3), "flow": flow})
        super()._enter(part, target, flow)

    def _arrive(self) -> None:
        if self.entry_queue >= MAX_ENTRY_QUEUE:
            self.rejected += 1
        else:
            part = _Part(self.next_part, self.now)
            self.next_part += 1
            self.arrived += 1
            self._on_arrive(part)
        dt = self.interarrival if self.arrival == "fixed" else self.rng.expovariate(1.0 / self.interarrival)
        self._push(self.now + max(dt, 1e-6), _ARRIVE, None)

    # ── clock ────────────────────────────────────────────────────────

    def advance(self, until: float) -> None:
        """Processes all events up to `until` (simulated seconds)."""
        self.touched = time.monotonic()
        if not math.isfinite(until):
            return
        until = min(until, self.now + MAX_STEP_SPAN, MAX_SIM_TIME)
        self.limited = False
        self.moves = []
        self.moves_total = 0
        count = 0
        st = self.stats
        while self.heap and self.heap[0][0] <= until:
            if count >= MAX_STEP_EVENTS:
                # Too much work for one step (very high speed): stop where we are, the client catches up.
                self.limited = True
                until = self.now
                break
            when, _, kind, payload = self.heap[0]
            if kind == _FINISH and payload.due != when:  # type: ignore[union-attr]
                self._pop()
                continue
            self._pop()
            self.now = when
            count += 1
            st.events += 1
            if kind == _ARRIVE:
                self.last_activity = when
                self._arrive()
            elif kind == _FINISH:
                self.last_activity = when
                self._on_finish(payload)  # type: ignore[arg-type]
            else:
                self._release(payload)  # type: ignore[arg-type]
        self.now = max(self.now, until)
        # Keep memory bounded: only recent values are shown live.
        del st.lead_times[:-1000]
        del st.entry_waits[:-1000]

    def _pop(self) -> None:
        heapq.heappop(self.heap)

    # ── interventions ────────────────────────────────────────────────

    def _reschedule(self, node_id: str) -> None:
        node = self.nodes[node_id]
        for tok in list(node.serving):
            due = max(self.now, node.finish_time(tok.started, tok.work))
            if due != tok.due:
                tok.due = due
                self._push(due, _FINISH, tok)

    def _prune_downtimes(self, node_id: str, extra: tuple[Downtime, ...] = ()) -> tuple[Downtime, ...]:
        node = self.nodes[node_id]
        # Keep past downtimes as long as a part in service started before they ended (its finish time uses them).
        cutoff = min([tok.started for tok in node.serving] + [self.now])
        return tuple(sorted([d for d in node.downtimes if d.end > cutoff] + list(extra), key=lambda d: d.start))

    def apply(self, change: Any) -> dict[str, Any]:
        """Applies an intervention at the current time. Raises ContractError for invalid input."""
        self.touched = time.monotonic()
        if not isinstance(change, dict) or change.get("kind") not in CHANGE_KINDS:
            raise ContractError("Ungültige Änderung", [FieldError("kind", f"erlaubt: {', '.join(CHANGE_KINDS)}")])
        kind = change["kind"]
        value = change.get("value")
        record: dict[str, Any] = {"t": round(self.now, 3), "kind": kind}

        def number(v: Any, lo: float, hi: float, name: str = "value") -> float:
            if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or not lo <= v <= hi:
                raise ContractError("Ungültige Änderung", [FieldError(name, f"Zahl zwischen {lo:g} und {hi:g}")])
            return float(v)

        if kind == "interarrival":
            self.interarrival = number(value, 0.001, MAX_TIME)
            record["value"] = self.interarrival
            self.changes.append(record)
            return record

        task = change.get("task")
        if task not in self.graph.tasks:
            raise ContractError("Ungültige Änderung", [FieldError("task", f"unbekannter Prozessschritt „{task}“")])
        node = self.nodes[task]
        record["task"] = task
        record["label"] = self.graph.tasks[task].label
        if kind == "downtime":
            duration = change.get("duration")
            dur = OPEN_END if duration is None else number(duration, 1, MAX_TIME, "duration")
            node.downtimes = self._prune_downtimes(task, (Downtime(self.now, dur),))
            self._push(self.now + dur, _DOWN_END, task)
            self._reschedule(task)
            record["duration"] = None if duration is None else dur
        elif kind == "resume":
            node.downtimes = tuple(
                Downtime(d.start, max(0.0, self.now - d.start)) if d.start <= self.now < d.end else d
                for d in self._prune_downtimes(task)
            )
            self._reschedule(task)
            self._release(task)
        elif kind == "capacity":
            old = node.capacity
            node.capacity = float(int(number(value, 1, MAX_CAPACITY)))
            record["value"] = int(node.capacity)
            if node.capacity > old:
                self._release(task)
        elif kind == "time":
            node.time = number(value, 0, MAX_TIME)
            if node.fixed_time is not None:
                node.fixed_time = node.time
            record["value"] = node.time
        else:
            node.fail_chance = number(value, 0, 0.99)
            record["value"] = node.fail_chance
        self.changes.append(record)
        return record

    # ── state ────────────────────────────────────────────────────────

    def snapshot(self) -> dict[str, Any]:
        now = self.now
        st = self.stats
        flows: Counter[str] = Counter()
        tasks = []
        for tid, task in self.graph.tasks.items():
            n = self.nodes[tid]
            for tok in n.blocked:
                for fid, _ in tok.full:
                    flows[fid] += 1
            queue = sum(1 for tok in self.waiting.get(tid, ()) if tok.state == _BLOCKED)
            active = next((d for d in n.downtimes if d.start <= now < d.end), None)
            tasks.append(
                {
                    "id": tid,
                    "moduleId": task.module_id,
                    "label": task.label,
                    "capacity": int(n.capacity),
                    "occupied": n.occupied,
                    "working": len(n.serving),
                    "blocked": len(n.blocked),
                    "queue": queue,
                    "down": active is not None,
                    "downUntil": None if active is None or active.end >= OPEN_END / 2 else round(active.end, 3),
                    "time": n.time,
                    "failChance": n.fail_chance,
                    "processed": st.processed[tid],
                    "failures": st.failures[tid],
                    "utilization": st.busy[tid] / (n.capacity * now) if now > 0 else 0.0,
                }
            )
        window = min(RECENT_WINDOW, now)
        done_recent = sum(1 for t in reversed(self.recent) if t > now - window) if window > 0 else 0
        lead = list(self.recent_lead)[-50:]
        return {
            "id": self.id,
            "now": round(now, 3),
            "arrived": self.arrived,
            "completed": st.completed,
            "inSystem": self.arrived - st.completed - self.lost,
            "entryQueue": self.entry_queue,
            "rejected": self.rejected,
            "lost": self.lost,
            "interarrival": self.interarrival,
            "throughputPerHour": done_recent / window * 3600 if window > 0 else 0.0,
            "leadTime": sum(lead) / len(lead) if lead else None,
            "events": st.events,
            "limited": self.limited,
            "tasks": tasks,
            "flows": [{"id": fid, "blocked": k} for fid, k in flows.items() if not fid.endswith(END_ID)],
            "changes": self.changes[-50:],
            # Movements since the previous advance (sampled when there are many).
            "moves": self.moves,
            "movesTotal": self.moves_total,
        }


# ── sessions (in memory, for the dev server; Django keeps them in a worker) ──

MAX_SESSIONS = 20
IDLE_SECONDS = 15 * 60
_sessions: dict[str, LiveSession] = {}
_lock = threading.Lock()


def _expire() -> None:
    limit = time.monotonic() - IDLE_SECONDS
    for sid in [s for s, v in _sessions.items() if v.touched < limit]:
        del _sessions[sid]


def create_session(payload: Any, organization: str) -> LiveSession:
    session = LiveSession.from_request(payload, organization)
    with _lock:
        _expire()
        if len(_sessions) >= MAX_SESSIONS:
            oldest = min(_sessions.values(), key=lambda s: s.touched)
            del _sessions[oldest.id]
        _sessions[session.id] = session
    return session


def get_session(session_id: str, organization: str) -> LiveSession | None:
    with _lock:
        _expire()
        s = _sessions.get(session_id)
    return s if s is not None and s.organization == organization else None


def delete_session(session_id: str, organization: str) -> bool:
    with _lock:
        s = _sessions.get(session_id)
        if s is None or s.organization != organization:
            return False
        del _sessions[session_id]
        return True
