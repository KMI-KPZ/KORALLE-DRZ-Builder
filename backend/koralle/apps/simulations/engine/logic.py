"""Node logic: parameters and outputs (formulas) per model node.

Request part (optional)::

    "logic": {"nodes": [
      {"id": "p-lack", "alias": "LACK", "inputs": ["d-nano"],
       "params": {"ruesten": 600, "los": 50, "zyklus": 78},
       "outputs": [{"key": "zeit", "formula": "ruesten / los + zyklus", "use": "time"},
                   {"key": "ausschuss", "formula": "NANO.fehlerquote * 0.5"}]},
      {"id": "d-nano", "alias": "NANO", "params": {"fehlerquote": 0.04}}
    ]}

A formula reads the node's own parameters and outputs by name, and parameters or outputs of a node listed in
`inputs` as `ALIAS.key`. An output with `use` sets the time (s), capacity or fail chance (0–0.99) of the
task with the same id. Scenarios can change parameters: `"params": [{"node": "d-nano", "key": "fehlerquote",
"value": 0.1}]`. Values are evaluated once per scenario, before the scenario's task overrides.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, replace
from typing import Any

from .constants import MAX_CAPACITY, MAX_TIME
from .errors import FieldError
from .formula import FormulaError, Node, evaluate, names, parse
from .model import ProcessGraph

MAX_LOGIC_NODES = 2_000
MAX_KEYS_PER_NODE = 50
OUTPUT_USES = ("time", "capacity", "failChance")
_KEY = re.compile(r"^[^\W\d]\w*$")
_USE_LABEL = {"time": "Bearbeitungszeit", "capacity": "Kapazität", "failChance": "Ausfallrate"}


@dataclass(frozen=True)
class LogicOutput:
    key: str
    formula: str
    tree: Node
    use: str | None = None


@dataclass(frozen=True)
class LogicNode:
    id: str
    alias: str
    params: dict[str, float]
    outputs: tuple[LogicOutput, ...]
    inputs: tuple[str, ...]


@dataclass(frozen=True)
class Logic:
    nodes: dict[str, LogicNode]

    def __bool__(self) -> bool:
        return bool(self.nodes)


EMPTY = Logic({})


def parse_logic(raw: Any, errors: list[FieldError]) -> Logic:
    """Validates the `logic` part; problems are appended to `errors`."""
    if raw is None:
        return EMPTY
    path = "logic"
    if not isinstance(raw, dict) or not isinstance(raw.get("nodes"), list):
        errors.append(FieldError(path, "muss ein Objekt mit einer Liste „nodes“ sein"))
        return EMPTY
    raw_nodes = raw["nodes"]
    if len(raw_nodes) > MAX_LOGIC_NODES:
        errors.append(FieldError(f"{path}.nodes", f"höchstens {MAX_LOGIC_NODES} Knoten"))
        return EMPTY
    nodes: dict[str, LogicNode] = {}
    for i, n in enumerate(raw_nodes):
        p = f"{path}.nodes[{i}]"
        if not isinstance(n, dict) or not isinstance(n.get("id"), str) or not n["id"]:
            errors.append(FieldError(p, "braucht eine Id"))
            continue
        nid = n["id"]
        if nid in nodes:
            errors.append(FieldError(f"{p}.id", f"„{nid}“ ist doppelt"))
            continue
        alias = n.get("alias", nid)
        if not isinstance(alias, str) or not _KEY.match(alias):
            errors.append(FieldError(f"{p}.alias", "muss ein Name aus Buchstaben, Ziffern und _ sein"))
            alias = nid
        params: dict[str, float] = {}
        raw_params = n.get("params", {})
        if not isinstance(raw_params, dict):
            errors.append(FieldError(f"{p}.params", "muss ein Objekt sein"))
            raw_params = {}
        for k, v in raw_params.items():
            if not _KEY.match(k):
                errors.append(FieldError(f"{p}.params.{k}", "ungültiger Name"))
            elif isinstance(v, bool) or not isinstance(v, (int, float)) or v != v or abs(v) == float("inf"):
                errors.append(FieldError(f"{p}.params.{k}", "muss eine Zahl sein"))
            else:
                params[k] = float(v)
        outputs: list[LogicOutput] = []
        raw_outputs = n.get("outputs", [])
        if not isinstance(raw_outputs, list):
            errors.append(FieldError(f"{p}.outputs", "muss eine Liste sein"))
            raw_outputs = []
        keys = set(params)
        uses: set[str] = set()
        for j, o in enumerate(raw_outputs):
            op = f"{p}.outputs[{j}]"
            if not isinstance(o, dict):
                errors.append(FieldError(op, "muss ein Objekt sein"))
                continue
            key = o.get("key")
            if not isinstance(key, str) or not _KEY.match(key):
                errors.append(FieldError(f"{op}.key", "ungültiger Name"))
                continue
            if key in keys:
                errors.append(FieldError(f"{op}.key", f"„{key}“ ist doppelt"))
                continue
            keys.add(key)
            use = o.get("use")
            if use is not None and use not in OUTPUT_USES:
                errors.append(FieldError(f"{op}.use", f"erlaubt: {', '.join(OUTPUT_USES)}"))
                use = None
            if use is not None and use in uses:
                errors.append(FieldError(f"{op}.use", f"{_USE_LABEL[use]} ist schon belegt"))
                use = None
            if use:
                uses.add(use)
            try:
                tree = parse(o.get("formula", ""))
            except FormulaError as err:
                errors.append(FieldError(f"{op}.formula", str(err)))
                continue
            outputs.append(LogicOutput(key, o["formula"], tree, use))
        if len(keys) > MAX_KEYS_PER_NODE:
            errors.append(FieldError(p, f"höchstens {MAX_KEYS_PER_NODE} Parameter und Ausgänge"))
        raw_inputs = n.get("inputs", [])
        if not isinstance(raw_inputs, list) or not all(isinstance(x, str) for x in raw_inputs):
            errors.append(FieldError(f"{p}.inputs", "muss eine Liste von Ids sein"))
            raw_inputs = []
        nodes[nid] = LogicNode(nid, alias, params, tuple(outputs), tuple(dict.fromkeys(raw_inputs)))

    # References: own keys, or ALIAS.key of an input node.
    for i, n in enumerate(nodes.values()):
        known_inputs = [nodes[x] for x in n.inputs if x in nodes]
        aliases = {x.alias: x for x in known_inputs}
        if len(aliases) < len(known_inputs):
            errors.append(FieldError(f"logic.nodes[{i}].inputs", "zwei Eingänge haben denselben Namen"))
        own = set(n.params) | {o.key for o in n.outputs}
        for j, o in enumerate(n.outputs):
            for name in sorted(names(o.tree)):
                msg = _check_ref(name, own, aliases)
                if msg:
                    errors.append(FieldError(f"logic.nodes[{i}].outputs[{j}].formula", msg))
    return Logic(nodes)


def _check_ref(name: str, own: set[str], aliases: dict[str, LogicNode]) -> str | None:
    if "." not in name:
        return None if name in own else f"„{name}“ ist kein Parameter oder Ausgang dieses Knotens"
    alias, key = name.split(".", 1)
    src = aliases.get(alias)
    if src is None:
        return f"„{alias}“ ist kein Eingang (nur verbundene Vorgänger)"
    if key not in src.params and key not in {o.key for o in src.outputs}:
        return f"„{alias}“ hat keinen Wert „{key}“"
    return None


def parse_param_changes(raw: Any, logic: Logic, path: str, errors: list[FieldError]) -> tuple[tuple[str, str, float], ...]:
    """Scenario part `params: [{node, key, value}]`."""
    if raw is None:
        return ()
    if not isinstance(raw, list):
        errors.append(FieldError(path, "muss eine Liste sein"))
        return ()
    out = []
    for i, ch in enumerate(raw):
        p = f"{path}[{i}]"
        if not isinstance(ch, dict):
            errors.append(FieldError(p, "muss ein Objekt sein"))
            continue
        node, key, value = ch.get("node"), ch.get("key"), ch.get("value")
        if node not in logic.nodes:
            errors.append(FieldError(f"{p}.node", f"unbekannter Knoten „{node}“"))
        elif key not in logic.nodes[node].params:
            errors.append(FieldError(f"{p}.key", f"„{key}“ ist kein Parameter von „{node}“"))
        elif isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
            errors.append(FieldError(f"{p}.value", "muss eine Zahl sein"))
        else:
            out.append((node, key, float(value)))
    return tuple(out)


def evaluate_logic(logic: Logic, changes: tuple[tuple[str, str, float], ...] = ()) -> dict[str, dict[str, float]]:
    """Values of all outputs, per node. Raises FormulaError with the node and output in the message."""
    params = {nid: dict(n.params) for nid, n in logic.nodes.items()}
    for nid, key, value in changes:
        params[nid][key] = value
    outputs = {nid: {o.key: o for o in n.outputs} for nid, n in logic.nodes.items()}
    values: dict[tuple[str, str], float] = {}
    active: list[tuple[str, str]] = []

    def value_of(nid: str, key: str) -> float:
        if key in params[nid]:
            return params[nid][key]
        item = (nid, key)
        if item in values:
            return values[item]
        if item in active:
            cycle = active[active.index(item) :] + [item]
            raise FormulaError("Zirkelbezug: " + " → ".join(f"{logic.nodes[n].alias}.{k}" for n, k in cycle))
        active.append(item)
        node = logic.nodes[nid]
        aliases = {logic.nodes[x].alias: x for x in node.inputs if x in logic.nodes}

        def lookup(name: str) -> float:
            if "." in name:
                alias, k = name.split(".", 1)
                return value_of(aliases[alias], k)
            return value_of(nid, name)

        try:
            result = evaluate(outputs[nid][key].tree, lookup)
        except FormulaError as err:
            if str(err).startswith(("Zirkelbezug", "„")):
                raise
            raise FormulaError(f"„{node.alias}.{key}“: {err}") from None
        active.pop()
        values[item] = result
        return result

    out: dict[str, dict[str, float]] = {}
    for nid, n in logic.nodes.items():
        if n.outputs:
            out[nid] = {o.key: value_of(nid, o.key) for o in n.outputs}
    return out


def apply_logic(graph: ProcessGraph, logic: Logic, values: dict[str, dict[str, float]]) -> ProcessGraph:
    """Sets time, capacity and fail chance from outputs with `use`. Raises FormulaError for values out of range."""
    if not logic:
        return graph
    tasks = dict(graph.tasks)
    for tid, task in graph.tasks.items():
        node = logic.nodes.get(tid) or (logic.nodes.get(task.module_id) if task.module_id else None)
        if node is None:
            continue
        changes: dict[str, Any] = {}
        for o in node.outputs:
            if not o.use:
                continue
            v = values[node.id][o.key]
            label = f"„{node.alias}.{o.key}“ ({_USE_LABEL[o.use]})"
            if o.use == "time":
                if not 0 <= v <= MAX_TIME:
                    raise FormulaError(f"{label} = {v:g}, erlaubt sind 0 bis {MAX_TIME:g} s")
                changes["time"] = v
            elif o.use == "capacity":
                cap = int(v + 0.5)
                if not 1 <= cap <= MAX_CAPACITY:
                    raise FormulaError(f"{label} = {v:g}, erlaubt sind 1 bis {MAX_CAPACITY}")
                changes["capacity"] = cap
            else:
                if not 0 <= v <= 0.99:
                    raise FormulaError(f"{label} = {v:g}, erlaubt sind 0 bis 0,99")
                changes["fail_chance"] = v
        if changes:
            tasks[tid] = replace(task, **changes)
    return replace(graph, tasks=tasks)
