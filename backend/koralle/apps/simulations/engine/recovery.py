"""Output curves: how far a disturbed run falls behind an undisturbed one and when it catches up.

Both runs must use the same seeds (common random numbers), so the difference comes from the disruption.
"""

from __future__ import annotations

from bisect import bisect_right
from typing import Any

from .model import Scenario, Settings
from .simulator import ReplicationStats
from .stats import summary

JsonDict = dict[str, Any]

GRID_POINTS = 600  # resolution of the output curves
DEFAULT_TOLERANCE = 0.05


def _count(times: list[float], t: float) -> int:
    return bisect_right(times, t)


def output_gap(
    base: list[ReplicationStats],
    other: list[ReplicationStats],
    start: float,
    end: float,
    horizon: float,
    tolerance: float = DEFAULT_TOLERANCE,
) -> JsonDict:
    """Backlog of `other` against `base` (same seeds) over time.

    peakBacklog   most parts behind the undisturbed run
    backlogAtEnd  parts still missing at `horizon` (end of arrivals or observation)
    recoveryTime  seconds after the disruption ended until the backlog stayed within the tolerance
                  (replications that did not catch up are left out; see recoveredShare)
    curve         mean backlog on a coarse grid, for a chart
    """
    horizon = max(horizon, end)
    step = max(1.0, (horizon - start) / GRID_POINTS) if horizon > start else 1.0
    grid = [start + i * step for i in range(int((horizon - start) / step) + 1)] if horizon > start else [start]
    peaks: list[float] = []
    ends: list[float] = []
    recoveries: list[float] = []
    curve = [0.0] * len(grid)
    pairs = list(zip(base, other, strict=False))
    for b, o in pairs:
        bt, ot = b.completions, o.completions
        gaps = [_count(bt, t) - _count(ot, t) for t in grid]
        for i, g in enumerate(gaps):
            curve[i] += g / max(1, len(pairs))
        peak = max(gaps, default=0)
        tol = max(1.0, tolerance * peak)
        peaks.append(peak)
        ends.append(gaps[-1] if gaps else 0)
        if gaps and gaps[-1] <= tol:
            last_over = max((grid[i] for i, g in enumerate(gaps) if g > tol), default=None)
            recoveries.append(0.0 if last_over is None else max(0.0, last_over + step - end))
    sample = max(1, len(grid) // 120)
    return {
        "start": round(start, 3),
        "end": round(end, 3),
        "horizon": round(horizon, 3),
        "peakBacklog": summary(peaks),
        "backlogAtEnd": summary(ends),
        "recoveryTime": summary(recoveries) if recoveries else None,
        "recoveredShare": round(len(recoveries) / len(pairs), 4) if pairs else 0.0,
        "curve": [[round(grid[i], 1), round(curve[i], 2)] for i in range(0, len(grid), sample)],
    }


def arrival_end(settings: Settings) -> float:
    """Time of the last arrival; afterwards the undisturbed run runs dry and every backlog closes by itself."""
    return max(0.0, (settings.parts - 1) * settings.interarrival)


def disruption_window(scenario: Scenario) -> tuple[float, float] | None:
    """First start and last end of the downtimes a scenario adds, or None."""
    spans = [(d.start, d.end) for o in scenario.overrides for d in o.downtimes]
    if not spans:
        return None
    return min(s for s, _ in spans), max(e for _, e in spans)
