"""Resilience of a process chain: weak points, stress tests and a score from 0 to 100.

Three layers that build on each other and can be used on their own:

    structure(graph, settings, config)   static analysis of the graph, no simulation (milliseconds)
    stress_test(graph, settings, ...)    one disruption against the undisturbed run (common random numbers)
    assess(payload)                      both plus the score; the request is a koralle.sim/v1 request
                                         with an optional "resilience" object (see ResilienceConfig)

Weak points
    single point of failure   no part completes while the step is down (no alternative route; steps on
                              parallel AND branches count too, because the join waits for every branch)
    capacity reserve          load at the current arrival rate: visits × time / (1 − fail chance) / capacity
    decoupling                buffers before and after the step (steps without processing time) and how many
                              minutes of a disruption they bridge

Score components (0…1 each, weighted, weights configurable)
    redundancy   share of steps that are not single points of failure (several slots count half)
    buffers      how far buffers bridge the reference disruption at the single points of failure
    reserve      capacity reserve of the bottleneck relative to the target reserve
    recovery     how fast the line catches up after the stress tests (only when tests ran)

Output curves and recovery figures come from `recovery.output_gap`.
"""

from __future__ import annotations

import math
import time as _time
from collections import deque
from dataclasses import dataclass, field, replace
from typing import Any

from .constants import CONTRACT, MAX_WORK
from .contract import _Collector, engine_info, parse_request, scenario_graph
from .errors import ContractError
from .logic import EMPTY
from .model import Downtime, ProcessGraph, Scenario, Settings
from .recovery import output_gap
from .simulator import ReplicationStats, run_replications

JsonDict = dict[str, Any]

COMPONENTS = ("redundancy", "buffers", "reserve", "recovery")
COMPONENT_LABELS = {
    "redundancy": "Redundanz",
    "buffers": "Puffer",
    "reserve": "Kapazitätsreserve",
    "recovery": "Erholung",
}
SEVERITIES = ("critical", "high", "medium")
MAX_TARGETS = 8
MAX_OBSERVE_HOURS = 72.0
MIN_TEST_REPLICATIONS = 2


@dataclass(frozen=True)
class ResilienceConfig:
    """All knobs of the analysis. Defaults suit a line with a takt of minutes; every value can be sent."""

    disruption_minutes: float = 120.0
    # Start of the disruption in the stress tests, after the line has filled.
    disruption_start_minutes: float = 60.0
    # Observation after the disruption has ended.
    observe_hours: float = 8.0
    stress_tests: int = 3
    replications: int = 5
    # Steps to stress test; empty = the most critical weak points.
    targets: tuple[str, ...] = ()
    reserve_warning: float = 0.15
    reserve_critical: float = 0.05
    target_reserve: float = 0.20
    fail_warning: float = 0.05
    # Recovery within factor × disruption duration still gets points; later recovery gets none.
    recovery_target_factor: float = 3.0
    # Backlog below this share of its peak (at least one part) counts as caught up.
    recovery_tolerance: float = 0.05
    buffer_distance: int = 3
    # Assumed fill level of a buffer after the step (it feeds the next steps during a disruption).
    downstream_fill: float = 0.5
    weights: dict[str, float] = field(
        default_factory=lambda: {"redundancy": 30.0, "buffers": 20.0, "reserve": 20.0, "recovery": 30.0}
    )
    band_good: float = 75.0
    band_medium: float = 50.0
    # Risk points from which a step is listed with this severity.
    severity_critical: float = 0.7
    severity_high: float = 0.45
    severity_medium: float = 0.2

    def to_dict(self) -> JsonDict:
        return {
            "disruptionMinutes": self.disruption_minutes,
            "disruptionStartMinutes": self.disruption_start_minutes,
            "observeHours": self.observe_hours,
            "stressTests": self.stress_tests,
            "replications": self.replications,
            "targets": list(self.targets),
            "reserveWarning": self.reserve_warning,
            "reserveCritical": self.reserve_critical,
            "targetReserve": self.target_reserve,
            "failWarning": self.fail_warning,
            "recoveryTargetFactor": self.recovery_target_factor,
            "recoveryTolerance": self.recovery_tolerance,
            "bufferDistance": self.buffer_distance,
            "downstreamFill": self.downstream_fill,
            "weights": dict(self.weights),
            "bands": {"good": self.band_good, "medium": self.band_medium},
            "severity": {"critical": self.severity_critical, "high": self.severity_high, "medium": self.severity_medium},
        }


DEFAULT_CONFIG = ResilienceConfig()


def parse_config(raw: Any, task_ids: set[str] | None = None) -> ResilienceConfig:
    """Reads the "resilience" object of a request; missing values keep their defaults."""
    if raw is None:
        return DEFAULT_CONFIG
    c = _Collector()
    p = "resilience"
    if not isinstance(raw, dict):
        raise ContractError("Ungültige Resilienz-Einstellungen", [])
    d = DEFAULT_CONFIG

    def num(key: str, default: float, lo: float, hi: float) -> float:
        v = c.number(raw, key, p, default=default, minimum=lo, maximum=hi)
        return default if v is None else v

    def sub(key: str) -> dict[str, Any]:
        v = raw.get(key)
        if v is None:
            return {}
        if not isinstance(v, dict):
            c.add(f"{p}.{key}", "muss ein Objekt sein")
            return {}
        return v

    weights = dict(d.weights)
    for k, v in sub("weights").items():
        if k not in COMPONENTS:
            c.add(f"{p}.weights.{k}", f"unbekannt (erlaubt: {', '.join(COMPONENTS)})")
        elif isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v < 0 or v > 1000:
            c.add(f"{p}.weights.{k}", "muss eine Zahl zwischen 0 und 1000 sein")
        else:
            weights[k] = float(v)
    if sum(weights.values()) <= 0:
        c.add(f"{p}.weights", "mindestens ein Gewicht muss größer als 0 sein")

    def subnum(obj: dict[str, Any], key: str, path: str, default: float, lo: float, hi: float) -> float:
        v = c.number(obj, key, path, default=default, minimum=lo, maximum=hi)
        return default if v is None else v

    bands = sub("bands")
    severity = sub("severity")
    targets_raw = raw.get("targets", [])
    targets: list[str] = []
    if not isinstance(targets_raw, list) or not all(isinstance(t, str) for t in targets_raw):
        c.add(f"{p}.targets", "muss eine Liste von Schritt-IDs sein")
    else:
        for i, t in enumerate(targets_raw[:MAX_TARGETS]):
            if task_ids is not None and t not in task_ids:
                c.add(f"{p}.targets[{i}]", f"unbekannter Schritt {t}")
            elif t not in targets:
                targets.append(t)

    cfg = ResilienceConfig(
        disruption_minutes=num("disruptionMinutes", d.disruption_minutes, 1, 7 * 24 * 60),
        disruption_start_minutes=num("disruptionStartMinutes", d.disruption_start_minutes, 0, 7 * 24 * 60),
        observe_hours=num("observeHours", d.observe_hours, 0.5, MAX_OBSERVE_HOURS),
        stress_tests=int(num("stressTests", d.stress_tests, 0, MAX_TARGETS)),
        replications=int(num("replications", d.replications, 1, 50)),
        targets=tuple(targets),
        reserve_warning=num("reserveWarning", d.reserve_warning, 0, 1),
        reserve_critical=num("reserveCritical", d.reserve_critical, 0, 1),
        target_reserve=num("targetReserve", d.target_reserve, 0.01, 1),
        fail_warning=num("failWarning", d.fail_warning, 0, 1),
        recovery_target_factor=num("recoveryTargetFactor", d.recovery_target_factor, 0.1, 100),
        recovery_tolerance=num("recoveryTolerance", d.recovery_tolerance, 0, 0.5),
        buffer_distance=int(num("bufferDistance", d.buffer_distance, 1, 20)),
        downstream_fill=num("downstreamFill", d.downstream_fill, 0, 1),
        weights=weights,
        band_good=subnum(bands, "good", f"{p}.bands", d.band_good, 0, 100),
        band_medium=subnum(bands, "medium", f"{p}.bands", d.band_medium, 0, 100),
        severity_critical=subnum(severity, "critical", f"{p}.severity", d.severity_critical, 0, 1),
        severity_high=subnum(severity, "high", f"{p}.severity", d.severity_high, 0, 1),
        severity_medium=subnum(severity, "medium", f"{p}.severity", d.severity_medium, 0, 1),
    )
    if cfg.reserve_critical > cfg.reserve_warning:
        c.add(f"{p}.reserveCritical", "muss ≤ reserveWarning sein")
    if cfg.band_medium > cfg.band_good:
        c.add(f"{p}.bands.medium", "muss ≤ bands.good sein")
    if not cfg.severity_medium <= cfg.severity_high <= cfg.severity_critical:
        c.add(f"{p}.severity", "es muss gelten: medium ≤ high ≤ critical")
    if c.errors:
        raise ContractError("Ungültige Resilienz-Einstellungen", c.errors)
    return cfg


# ── structure ────────────────────────────────────────────────────────


def is_buffer(graph: ProcessGraph, task_id: str) -> bool:
    """A step without processing time only stores parts (warehouse, buffer section)."""
    return graph.tasks[task_id].time <= 0


def _links(graph: ProcessGraph) -> tuple[dict[str, list[tuple[str, float]]], dict[str, list[str]]]:
    succ: dict[str, list[tuple[str, float]]] = {t: [] for t in graph.tasks}
    pred: dict[str, list[str]] = {t: [] for t in graph.tasks}
    for f in graph.flows:
        succ[f.source].append((f.target, 1.0 if f.weight is None else f.weight))
        pred[f.target].append(f.source)
    return succ, pred


def visits(graph: ProcessGraph) -> dict[str, float]:
    """Expected visits of a part per step (routing shares, AND branches, rework loops).

    Fixed point of v(t) = entry(t) + Σ (XOR join) or max (AND join) of v(p) × route(p → t).
    """
    succ, pred = _links(graph)
    route: dict[tuple[str, str], float] = {}
    for s, outs in succ.items():
        task = graph.tasks[s]
        total = sum(w for _, w in outs)
        for tgt, w in outs:
            if task.split == "AND" or len(outs) == 1:
                share = 1.0
            else:
                share = w / total if total > 0 else 1.0 / len(outs)
            route[(s, tgt)] = route.get((s, tgt), 0.0) + share
    entries = list(dict.fromkeys(graph.entry))
    entry_share = 1.0 if graph.entry_split == "AND" else 1.0 / max(1, len(entries))
    v = {t: 0.0 for t in graph.tasks}
    for _ in range(1000):
        change = 0.0
        for t, task in graph.tasks.items():
            parts = [v[p] * route[(p, t)] for p in dict.fromkeys(pred[t])]
            inflow = (sum(parts) if task.join == "XOR" else max(parts)) if parts else 0.0
            new = min(1e3, (entry_share if t in entries else 0.0) + inflow)
            change = max(change, abs(new - v[t]))
            v[t] = new
        if change < 1e-9:
            break
    return v


def _feasible(graph: ProcessGraph, succ: dict[str, list[tuple[str, float]]], removed: str | None) -> bool:
    """Can a part still be completed when `removed` is down for good?

    A token finishes at a step if the step works and: it is an end step without successors, or (AND split)
    every successor finishes, or (XOR split) at least one does. Least fixed point, so loops do not help.
    """
    exits = set(graph.exit)
    ok = {t: False for t in graph.tasks}
    for _ in range(len(graph.tasks) + 1):
        changed = False
        for t, task in graph.tasks.items():
            if ok[t] or t == removed:
                continue
            outs = [s for s, _ in succ[t]]
            if not outs:
                val = t in exits
            elif t in exits:
                val = True
            elif task.split == "AND":
                val = all(ok[s] for s in outs)
            else:
                val = any(ok[s] for s in outs)
            if val:
                ok[t] = True
                changed = True
        if not changed:
            break
    entries = list(dict.fromkeys(graph.entry))
    if not entries:
        return False
    return all(ok[e] for e in entries) if graph.entry_split == "AND" else any(ok[e] for e in entries)


def single_points_of_failure(graph: ProcessGraph) -> set[str]:
    succ, _ = _links(graph)
    if not _feasible(graph, succ, None):
        return set()  # the chain cannot complete parts at all; the structure warnings say why
    return {t for t in graph.tasks if not _feasible(graph, succ, t)}


def _nearby_buffers(graph: ProcessGraph, start: str, nxt: dict[str, list[str]], depth: int) -> list[str]:
    """Buffers within `depth` steps in one direction; the search stops at a buffer."""
    found: list[str] = []
    seen = {start}
    queue: deque[tuple[str, int]] = deque([(start, 0)])
    while queue:
        n, d = queue.popleft()
        if d >= depth:
            continue
        for m in nxt[n]:
            if m in seen:
                continue
            seen.add(m)
            if is_buffer(graph, m):
                found.append(m)
            else:
                queue.append((m, d + 1))
    return found


def _pct(v: float) -> str:
    return f"{round(v * 100)} %"


def _minutes(v: float) -> str:
    if v >= 120:
        return f"{v / 60:.1f} h".replace(".", ",")
    return f"{round(v)} min"


def structure(graph: ProcessGraph, settings: Settings, cfg: ResilienceConfig = DEFAULT_CONFIG) -> JsonDict:
    """Static weak-point analysis. Returns per-step metrics, the weak points and the structural bottleneck."""
    succ, pred = _links(graph)
    succ_ids = {t: [s for s, _ in outs] for t, outs in succ.items()}
    v = visits(graph)
    spof = single_points_of_failure(graph)
    rate = 1.0 / settings.interarrival  # parts per second

    steps: list[JsonDict] = []
    for tid, task in graph.tasks.items():
        buffer = is_buffer(graph, tid)
        work = task.time / (1.0 - task.fail_chance) if task.fail_chance < 1 else math.inf
        load = (rate * v[tid] * work / max(1, task.capacity)) if not buffer else 0.0
        before = _nearby_buffers(graph, tid, pred, cfg.buffer_distance)
        after = _nearby_buffers(graph, tid, succ_ids, cfg.buffer_distance)
        arrivals_per_min = rate * max(v[tid], 1e-9) * 60.0
        cap_before = sum(graph.tasks[b].capacity for b in before)
        cap_after = sum(graph.tasks[b].capacity for b in after)
        bridge = (cap_before + cap_after * cfg.downstream_fill) / arrivals_per_min
        steps.append(
            {
                "task": tid,
                "moduleId": task.module_id,
                "label": task.label,
                "buffer": buffer,
                "capacity": task.capacity,
                "visits": round(v[tid], 4),
                "load": round(load, 4),
                "reserve": round(1.0 - load, 4),
                "singlePoint": tid in spof and not buffer,
                "buffersBefore": before,
                "buffersAfter": after,
                "bridgeMinutes": round(bridge, 1),
                "failChance": task.fail_chance,
            }
        )

    work_steps = [s for s in steps if not s["buffer"] and s["visits"] > 0]
    bottleneck = max(work_steps, key=lambda s: s["load"], default=None)

    weak: list[JsonDict] = []
    for s in steps:
        if s["buffer"]:
            continue
        risk = 0.0
        reasons: list[JsonDict] = []
        if s["singlePoint"]:
            risk += 0.45
            reasons.append({"code": "single_point", "text": "Keine Ausweichroute: fällt der Schritt aus, steht die Linie."})
            if s["capacity"] <= 1:
                risk += 0.1
                reasons.append({"code": "single_slot", "text": "Nur ein Platz."})
            bridge = s["bridgeMinutes"]
            if bridge <= 0:
                risk += 0.2
                reasons.append({"code": "no_buffer", "text": "Kein Puffer davor oder danach."})
            elif bridge < cfg.disruption_minutes:
                risk += 0.2 * (1 - bridge / cfg.disruption_minutes)
                reasons.append(
                    {
                        "code": "short_buffer",
                        "text": f"Puffer überbrücken etwa {_minutes(bridge)} von {_minutes(cfg.disruption_minutes)} Ausfall.",
                    }
                )
        load = s["load"]
        if load > 1 + 1e-6:
            risk += 0.5
            reasons.append({"code": "overloaded", "text": f"Überlastet: braucht {_pct(load)} der Kapazität beim aktuellen Takt."})
        elif s["reserve"] < cfg.reserve_critical:
            risk += 0.4
            text = "Keine Kapazitätsreserve" if s["reserve"] < 0.005 else f"Kapazitätsreserve nur {_pct(s['reserve'])}"
            reasons.append({"code": "low_reserve", "text": f"{text} (Auslastung {_pct(load)})."})
        elif s["reserve"] < cfg.reserve_warning:
            risk += 0.25
            reasons.append({"code": "low_reserve", "text": f"Kapazitätsreserve {_pct(s['reserve'])} (Auslastung {_pct(load)})."})
        if s["failChance"] >= cfg.fail_warning:
            risk += min(0.2, s["failChance"] * 2)
            reasons.append({"code": "rework", "text": f"Nacharbeit {_pct(s['failChance'])}."})
        if bottleneck is not None and s["task"] == bottleneck["task"] and load > 0:
            reasons.append({"code": "bottleneck", "text": "Engpass der Linie (höchste Auslastung)."})
        risk = min(1.0, risk)
        severity = (
            "critical"
            if risk >= cfg.severity_critical
            else "high"
            if risk >= cfg.severity_high
            else "medium"
            if risk >= cfg.severity_medium
            else None
        )
        if severity is None:
            continue
        weak.append(
            {
                "task": s["task"],
                "moduleId": s["moduleId"],
                "label": s["label"],
                "severity": severity,
                "risk": round(risk, 3),
                "reasons": reasons,
            }
        )
    weak.sort(key=lambda w: (-w["risk"], w["label"]))
    for i, w in enumerate(weak, start=1):
        w["rank"] = i

    return {
        "steps": steps,
        "weakPoints": weak,
        "bottleneck": None
        if bottleneck is None
        else {"task": bottleneck["task"], "moduleId": bottleneck["moduleId"], "label": bottleneck["label"], "load": bottleneck["load"]},
        "singlePoints": sorted(spof),
    }


# ── stress tests ─────────────────────────────────────────────────────


def _with_downtime(graph: ProcessGraph, task_id: str, start: float, duration: float) -> ProcessGraph:
    tasks = dict(graph.tasks)
    t = tasks[task_id]
    tasks[task_id] = replace(t, downtimes=tuple(sorted((*t.downtimes, Downtime(start, duration)), key=lambda d: d.start)))
    return replace(graph, tasks=tasks)


def _work(graph: ProcessGraph, parts: int, reps: int) -> float:
    per_part = sum(1.0 / (1.0 - t.fail_chance) for t in graph.tasks.values() if t.fail_chance < 1) or 1.0
    return per_part * parts * reps


def stress_settings(settings: Settings, cfg: ResilienceConfig, replications: int) -> tuple[Settings, float, float, float]:
    start = cfg.disruption_start_minutes * 60.0
    end = start + cfg.disruption_minutes * 60.0
    horizon = end + cfg.observe_hours * 3600.0
    parts = int(math.ceil(horizon / settings.interarrival)) + 1
    s = replace(settings, parts=parts, replications=replications, max_sim_time=horizon, event_log=False)
    return s, start, end, horizon


def stress_test(
    graph: ProcessGraph,
    settings: Settings,
    task_id: str,
    cfg: ResilienceConfig,
    base_reps: list[ReplicationStats] | None = None,
) -> tuple[JsonDict, list[ReplicationStats]]:
    """Disruption of one step against the undisturbed run. Returns the figures and the base replications."""
    s, start, end, horizon = stress_settings(settings, cfg, settings.replications)
    if base_reps is None:
        base_reps = run_replications(graph, s)
    reps = run_replications(_with_downtime(graph, task_id, start, end - start), s)
    gap = output_gap(base_reps, reps, start, end, horizon, cfg.recovery_tolerance)
    rate = 3600.0 / settings.interarrival
    expected = (end - start) / settings.interarrival  # arrivals during the disruption
    task = graph.tasks[task_id]
    return (
        {
            "task": task_id,
            "moduleId": task.module_id,
            "label": task.label,
            "disruptionMinutes": cfg.disruption_minutes,
            "arrivalsDuringDisruption": round(expected, 1),
            "arrivalRatePerHour": round(rate, 3),
            **gap,
        },
        base_reps,
    )


# ── score ────────────────────────────────────────────────────────────


def _component_scores(struct: JsonDict, tests: list[JsonDict], cfg: ResilienceConfig) -> list[JsonDict]:
    work = [s for s in struct["steps"] if not s["buffer"] and s["visits"] > 0]
    out: list[JsonDict] = []

    if work:
        parts = [(0.5 if s["capacity"] > 1 else 0.0) if s["singlePoint"] else 1.0 for s in work]
        n_spof = sum(1 for s in work if s["singlePoint"])
        out.append(
            {
                "id": "redundancy",
                "value": sum(parts) / len(parts),
                "detail": f"{n_spof} von {len(work)} Schritten ohne Ausweichroute",
            }
        )
        spof = [s for s in work if s["singlePoint"]]
        if spof:
            cover = [min(1.0, s["bridgeMinutes"] / cfg.disruption_minutes) for s in spof]
            bridged = sum(1 for c in cover if c >= 1)
            out.append(
                {
                    "id": "buffers",
                    "value": sum(cover) / len(cover),
                    "detail": f"{bridged} von {len(spof)} kritischen Schritten durch Puffer für {_minutes(cfg.disruption_minutes)} abgesichert",
                }
            )
        else:
            out.append({"id": "buffers", "value": 1.0, "detail": "Kein Schritt ohne Ausweichroute"})
        b = struct["bottleneck"]
        reserve = 1.0 - (b["load"] if b else 0.0)
        out.append(
            {
                "id": "reserve",
                "value": max(0.0, min(1.0, reserve / cfg.target_reserve)),
                "detail": (f"Engpass {b['label']}: Reserve {_pct(max(-9.99, reserve))} (Ziel {_pct(cfg.target_reserve)})" if b else ""),
            }
        )
    if tests:
        limit = cfg.recovery_target_factor * cfg.disruption_minutes * 60.0
        vals = []
        for t in tests:
            rec = t["recoveryTime"]
            share = t["recoveredShare"]
            mean = rec["mean"] if rec else None
            vals.append(share * (1.0 - min(1.0, mean / limit)) if mean is not None else 0.0)
        caught = sum(1 for t in tests if t["recoveredShare"] >= 0.5)
        out.append(
            {
                "id": "recovery",
                "value": sum(vals) / len(vals),
                "detail": f"{caught} von {len(tests)} Ausfalltests innerhalb der Beobachtung aufgeholt",
            }
        )
    for c in out:
        c["label"] = COMPONENT_LABELS[c["id"]]
        c["weight"] = cfg.weights.get(c["id"], 0.0)
        c["value"] = round(max(0.0, min(1.0, c["value"])) * 100, 1)
    return out


def score(struct: JsonDict, tests: list[JsonDict], cfg: ResilienceConfig = DEFAULT_CONFIG) -> JsonDict:
    components = _component_scores(struct, tests, cfg)
    weight = sum(c["weight"] for c in components)
    value = sum(c["value"] * c["weight"] for c in components) / weight if weight > 0 else 0.0
    band = "good" if value >= cfg.band_good else "medium" if value >= cfg.band_medium else "poor"
    return {"value": round(value), "band": band, "components": components}


# ── request ──────────────────────────────────────────────────────────


def assess(payload: Any) -> JsonDict:
    """Resilience check for a koralle.sim/v1 request with an optional "resilience" configuration."""
    started = _time.perf_counter()
    request = parse_request(payload)
    graph, _ = scenario_graph(request.graph, request.logic or EMPTY, Scenario("base", "Basis"))
    cfg = parse_config(payload.get("resilience") if isinstance(payload, dict) else None, set(graph.tasks))
    struct = structure(graph, request.settings, cfg)
    notes: list[str] = []

    targets = list(cfg.targets)
    if not targets and cfg.stress_tests > 0:
        targets = [w["task"] for w in struct["weakPoints"]][: cfg.stress_tests]
        if not targets and struct["bottleneck"]:
            targets = [struct["bottleneck"]["task"]]

    tests: list[JsonDict] = []
    if targets:
        # Fit the tests into the work budget: fewer replications first, then fewer tests.
        reps = cfg.replications
        s, *_ = stress_settings(request.settings, cfg, reps)
        while reps > MIN_TEST_REPLICATIONS and _work(graph, s.parts, reps) * (len(targets) + 1) > MAX_WORK:
            reps -= 1
        while len(targets) > 1 and _work(graph, s.parts, reps) * (len(targets) + 1) > MAX_WORK:
            targets.pop()
        if _work(graph, s.parts, reps) * (len(targets) + 1) > MAX_WORK:
            notes.append("Ausfalltests übersprungen: Beobachtungszeit oder Takt ergeben zu viele Teile.")
            targets = []
        elif reps < cfg.replications:
            notes.append(f"Ausfalltests mit {reps} statt {cfg.replications} Wiederholungen (Rechenbudget).")
        settings = replace(request.settings, replications=reps)
        base_reps: list[ReplicationStats] | None = None
        for t in targets:
            result, base_reps = stress_test(graph, settings, t, cfg, base_reps)
            tests.append(result)

    return {
        "contract": CONTRACT,
        "engine": engine_info(),
        "label": request.label,
        "model": request.model_ref,
        "config": cfg.to_dict(),
        "score": score(struct, tests, cfg),
        "weakPoints": struct["weakPoints"],
        "steps": struct["steps"],
        "bottleneck": struct["bottleneck"],
        "stressTests": tests,
        "notes": notes,
        "durationMs": round((_time.perf_counter() - started) * 1000, 1),
    }
