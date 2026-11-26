"""Live simulation: one replication that runs step by step while people watch and intervene.

The session owns the clock: a ticker thread advances every running session by wall time × speed and pushes
the new state to everyone subscribed (Server-Sent Events in the dev server, a WebSocket with Django Channels
later). Interventions and pause / speed apply to the session, so everyone watching sees the same run.
`advance()` stays available to drive a session by hand (tests, scripts).

    session = LiveSession.from_request(request_json)      # same process / settings / logic as a run
    session.control({"action": "resume", "speed": 60})    # one simulated minute per second
    session.apply({"kind": "downtime", "task": "p-lack", "duration": 900})
    queue = session.subscribe()                            # JSON states, one per tick

Parts arrive without end (`settings.parts` is ignored). A finite request part of the batch contract keeps
working: `settings.interarrival`, `arrival`, `seed`, `timeSampling`, task downtimes and node logic.
"""

from __future__ import annotations

import heapq
import json
import math
import queue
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
TICK_SECONDS = 0.1  # server clock resolution; one state message per tick and running session
MAX_SPEED = 36_000.0  # 10 simulated hours per second
NO_VIEWER_PAUSE = 30.0  # a running session without viewers pauses after this many seconds
QUEUE_SIZE = 50  # messages buffered per viewer; a slow viewer loses old states, never new ones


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
        # Server clock: simulated time = sim_anchor + (wall time − wall_anchor) × speed while running.
        self.running = False
        self.speed = 60.0
        self.sim_anchor = 0.0
        self.wall_anchor = time.monotonic()
        self.subscribers: set[queue.Queue[str | None]] = set()
        self.alone_since: float | None = time.monotonic()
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
        if len(self.stats.completions) > 20_000:  # a live run has no end; the output curve is not needed here
            del self.stats.completions[:10_000]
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

    # ── server clock ─────────────────────────────────────────────────

    def _anchor(self) -> None:
        self.sim_anchor = self.now
        self.wall_anchor = time.monotonic()

    def control(self, command: Any) -> None:
        """{"action": "pause" | "resume" | "speed", "speed": n}. Raises ContractError for invalid input."""
        self.touched = time.monotonic()
        action = command.get("action") if isinstance(command, dict) else None
        if action not in ("pause", "resume", "speed"):
            raise ContractError("Ungültiger Befehl", [FieldError("action", "erlaubt: pause, resume, speed")])
        speed = command.get("speed")
        if speed is not None:
            if isinstance(speed, bool) or not isinstance(speed, (int, float)) or not 0.1 <= speed <= MAX_SPEED:
                raise ContractError("Ungültiger Befehl", [FieldError("speed", f"Zahl zwischen 0,1 und {MAX_SPEED:g}")])
        self._anchor()
        if speed is not None:
            self.speed = float(speed)
        if action == "pause":
            self.running = False
        elif action == "resume":
            self.running = True
            self.alone_since = None if self.subscribers else time.monotonic()

    def tick(self) -> bool:
        """Advances a running session to the current wall time. Returns True if the state changed."""
        if not self.running:
            return False
        target = self.sim_anchor + (time.monotonic() - self.wall_anchor) * self.speed
        self.advance(target)
        if self.limited:
            # The engine cannot keep up: continue from here instead of running behind for ever.
            self._anchor()
        return True

    # ── viewers ──────────────────────────────────────────────────────

    def subscribe(self) -> queue.Queue[str | None]:
        q: queue.Queue[str | None] = queue.Queue(maxsize=QUEUE_SIZE)
        self.subscribers.add(q)
        self.alone_since = None
        return q

    def unsubscribe(self, q: queue.Queue[str | None]) -> None:
        self.subscribers.discard(q)
        if not self.subscribers:
            self.alone_since = time.monotonic()

    def publish(self, *, moves: bool = True) -> None:
        """Sends the current state to every viewer. Without `moves`, so a state after a command does not
        repeat the movements of the last tick."""
        message = json.dumps(self.snapshot(moves=moves), ensure_ascii=False)
        for q in list(self.subscribers):
            _offer(q, message)

    def close(self) -> None:
        """Ends every viewer's stream."""
        for q in list(self.subscribers):
            _offer(q, None)
        self.subscribers.clear()

    # ── state ────────────────────────────────────────────────────────

    def snapshot(self, *, moves: bool = True) -> dict[str, Any]:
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
            "moves": self.moves if moves else [],
            "movesTotal": self.moves_total if moves else 0,
            "running": self.running,
            "speed": self.speed,
            "viewers": len(self.subscribers),
        }


def _offer(q: queue.Queue[str | None], message: str | None) -> None:
    try:
        q.put_nowait(message)
    except queue.Full:
        try:
            q.get_nowait()
        except queue.Empty:
            pass
        try:
            q.put_nowait(message)
        except queue.Full:
            pass


# ── sessions (in memory, for the dev server; Django keeps them in a worker) ──

MAX_SESSIONS = 20
IDLE_SECONDS = 15 * 60
_sessions: dict[str, LiveSession] = {}
_lock = threading.Lock()


def _expire() -> None:
    limit = time.monotonic() - IDLE_SECONDS
    for sid in [s for s, v in _sessions.items() if v.touched < limit and not v.subscribers]:
        _sessions.pop(sid).close()


_ticker: threading.Thread | None = None


def _tick_all() -> None:
    while True:
        started = time.monotonic()
        with _lock:
            sessions = list(_sessions.values())
        for s in sessions:
            with s.lock:
                if s.subscribers:
                    s.touched = started
                elif s.running and s.alone_since is not None and started - s.alone_since > NO_VIEWER_PAUSE:
                    # Nobody is watching: stop instead of simulating for nothing.
                    s.control({"action": "pause"})
                if s.tick():
                    s.publish()
        time.sleep(max(0.0, TICK_SECONDS - (time.monotonic() - started)))


def _ensure_ticker() -> None:
    global _ticker
    with _lock:
        if _ticker is None or not _ticker.is_alive():
            _ticker = threading.Thread(target=_tick_all, name="koralle-live-ticker", daemon=True)
            _ticker.start()


def create_session(payload: Any, organization: str) -> LiveSession:
    session = LiveSession.from_request(payload, organization)
    live = payload.get("live") if isinstance(payload, dict) else None
    if isinstance(live, dict):
        session.control({"action": "resume" if live.get("running", True) else "pause", "speed": live.get("speed", 60)})
    with _lock:
        _expire()
        if len(_sessions) >= MAX_SESSIONS:
            oldest = min(_sessions.values(), key=lambda s: s.touched)
            _sessions.pop(oldest.id).close()
        _sessions[session.id] = session
    _ensure_ticker()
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
    with s.lock:
        s.close()
    return True
