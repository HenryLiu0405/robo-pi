"""Attribute robotics tool replies to the Python cell that requested them."""

from collections import deque
from contextlib import contextmanager
from contextvars import ContextVar
from secrets import token_urlsafe
from threading import Lock

from .robot import SKILL_EGO_PROPRIO


CELL_HEADER = "X-Pi-Embodied-Cell"
BIND_HEADER = "X-Pi-Embodied-Bind"
REQUEST_HEADER = "X-Pi-Embodied-Request"
OBSERVATION_HEADER = "X-Pi-Embodied-Observation"
MAX_CELL_RECEIPTS = 64
FEEDBACK_FIELDS = (
    "episode", "control_steps", "control_steps_chunk", "control_steps_watch", "executed_rows", "start_step",
    "plan_end_step", "planned_steps", "late_steps", "resets_left", "done", "stopped", "reason", *SKILL_EGO_PROPRIO,
)

_cell = ContextVar("pi_embodied_python_cell", default=None)


@contextmanager
def cell_scope(token):
    previous = _cell.set(token)
    try:
        yield
    finally:
        _cell.reset(previous)


def cell_token():
    return _cell.get()


class _Cell:
    def __init__(self, cell):
        self.cell = cell
        self.token = token_urlsafe(24)
        self.rows = deque(maxlen=MAX_CELL_RECEIPTS)
        self.tool_counts = {}
        self.omitted = 0
        self.lock = Lock()

    def begin(self, source, operation, request_id):
        row = {"source": source, "operation": operation, "request_id": request_id,
               "observation": None, "status": "in_flight", "feedback": {}}
        with self.lock:
            self.omitted += int(len(self.rows) == MAX_CELL_RECEIPTS)
            self.rows.append(row)
        return row

    def used_tool(self, name, success):
        with self.lock:
            counts = self.tool_counts.setdefault(name, {"calls": 0, "errors": 0})
            counts["calls"] += 1
            counts["errors"] += int(not success)

    def finish(self, row, value):
        receipt = value.get("receipt", value)
        feedback = receipt.get("feedback", {})
        update = {"request_id": receipt.get("request_id") or value.get("request_id") or row["request_id"],
                  "status": receipt.get("status", "unknown"),
                  "observation": value.get("after") or receipt.get("observation"),
                  "feedback": {key: feedback[key] for key in FEEDBACK_FIELDS
                               if key in feedback and type(feedback[key]) in (int, float, bool, str)}}
        if value.get("before"):
            update["before"] = value["before"]
        if receipt.get("effect"):
            update["effect"] = receipt["effect"]
        if operation_id := receipt.get("operation_id"):
            update["operation_id"] = operation_id
        if error := receipt.get("error"):
            update["error"] = str(error)[:320]
        with self.lock:
            row.update(update)


class CellReceipts:
    """Keep each physical request in its original cell even if it completes late."""

    def __init__(self):
        self._active = None
        self._lock = Lock()

    @contextmanager
    def capture(self, cell=None):
        scope = _Cell(cell)
        with self._lock:
            if self._active:
                raise RuntimeError("A Python cell already owns receipt collection")
            self._active = scope
        try:
            yield scope
        finally:
            with self._lock:
                self._active = None

    def find(self, token):
        with self._lock:
            scope = self._active
            return scope if scope is not None and scope.token == token else None

    @staticmethod
    def entries(scope):
        with scope.lock:
            return [dict(row) for row in scope.rows]
