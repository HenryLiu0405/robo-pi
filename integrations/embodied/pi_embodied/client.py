"""Call the Pi Embodied tool service from a trial's Python scripts."""

import json
import os
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from .repl_bridge import CELL_HEADER, cell_token
from .resources import clean, encode


class RobotTools:
    """Share the trial's observations, resources and action receipts with Pi."""

    def __init__(self, *, timeout=None):
        address = os.environ.get("PI_EMBODIED_TOOLS_URL")
        token = os.environ.get("PI_EMBODIED_TOOLS_TOKEN")
        if not address or not token:
            raise ValueError("Run RobotTools inside a Pi Embodied trial")
        self._address = address.rstrip("/")
        self._headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
        self._timeout = timeout

    def list(self):
        """Return the current tool declarations from the running trial."""
        return self._request("tools")

    def receipt(self, request_id):
        """Load the saved receipt for a bound native response without contacting the simulator."""
        if not isinstance(request_id, str) or len(request_id) != 32 or not request_id.isalnum():
            raise ValueError("Use the request_id of a native Result from this trial")
        return self._request("receipts/" + request_id)

    def call(self, name, arguments=None, *, call_id=None):
        """Return the service reply with value, images and isError preserved.

        A stable call_id lets the service return an existing action receipt.
        Transport errors propagate to the caller without an automatic retry.
        """
        return self._request("tool", {"name": name, "arguments": {} if arguments is None else arguments,
                                      "id": call_id})

    def run_episode(self, script, *, params=None, inputs=(), compare_to=None, comparison_evidence=False):
        """Run a recorded controller on the native client and optionally compare to a previous run.json."""
        arguments = {"script": str(script), "params": str(params) if params is not None else None}
        if inputs:
            arguments["inputs"] = [str(path) for path in inputs]
        if compare_to is not None:
            arguments["compare_to"] = str(compare_to)
            if comparison_evidence:
                arguments["comparison_evidence"] = True
        return self._request("controller/run_episode", arguments)

    def record_measurements(self, run_id, measurements, *, compare_to=None, comparison_evidence=False):
        """Attach image-backed measurements to an active or completed controller run."""
        entries = [{**entry, "image": entry["image"] if isinstance(entry["image"], dict) else str(entry["image"])}
                   for entry in measurements]
        arguments = {"run_id": run_id, "measurements": entries}
        if compare_to is not None:
            arguments["compare_to"] = str(compare_to)
            if comparison_evidence:
                arguments["comparison_evidence"] = True
        return self._request("controller/record_measurements", arguments)

    def compare_runs(self, run_id, *, compare_to, comparison_evidence=False):
        """Compare the latest recorded measurements without stepping or resetting the environment."""
        arguments = {"run_id": str(run_id), "compare_to": str(compare_to)}
        if comparison_evidence:
            arguments["comparison_evidence"] = True
        return self._request("controller/compare_runs", arguments)

    def _request(self, path, value=None):
        headers = self._headers
        if token := cell_token():
            headers = {**headers, CELL_HEADER: token}
        request = Request(f"{self._address}/{path}", data=None if value is None else encode(clean(value)),
                          headers=headers)
        try:
            with urlopen(request, timeout=self._timeout) as reply:
                return json.load(reply)
        except HTTPError as error:
            if error.code == 428:
                with error:
                    raise ValueError(json.load(error)["error"]) from error
            raise
