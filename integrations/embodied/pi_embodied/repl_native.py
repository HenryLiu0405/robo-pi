"""Bind a shipped EFE Result to the same public response, inside the REPL only."""

from contextvars import ContextVar
from functools import wraps
from importlib import import_module
from importlib.util import find_spec
import os

from .repl_bridge import BIND_HEADER, CELL_HEADER, OBSERVATION_HEADER, REQUEST_HEADER, cell_token


def bind_public_client(tools):
    if find_spec("rcb_client") is None:
        return
    native = import_module("rcb_client")

    if not (hasattr(native, "Result") and callable(getattr(native.Robot, "_post", None))
            and callable(getattr(getattr(native, "requests", None), "post", None))):
        return
    transport = native.requests
    responses = ContextVar("efe_current_response", default=None)
    public = os.environ["SIM_URL"].rstrip("/")

    class Transport:
        def __getattr__(self, name):
            return getattr(transport, name)

        def post(self, url, **kwargs):
            if url == public + "/kinematics" and (token := cell_token()):
                headers = {**kwargs.pop("headers", {}), CELL_HEADER: token, BIND_HEADER: "1"}
                return transport.post(url, headers=headers, **kwargs)
            binding = responses.get()
            if binding is None or url != binding["url"]:
                return transport.post(url, **kwargs)
            headers = {**kwargs.pop("headers", {}), BIND_HEADER: "1"}
            if token := cell_token():
                headers[CELL_HEADER] = token
            response = transport.post(url, headers=headers, **kwargs)
            binding["headers"] = response.headers
            return response

    original_init, original_post = native.Robot.__init__, native.Robot._post
    aliases = {"http://sim:8000", "http://localhost:8000", "http://127.0.0.1:8000",
               os.environ.get("PI_EMBODIED_SIM_ORIGIN", "").rstrip("/"), public}

    @wraps(original_init)
    def initialize(self, base=None, *args, **kwargs):
        original_init(self, public if base is None or base.rstrip("/") in aliases else base, *args, **kwargs)
        if self.base.rstrip("/") in aliases:
            self.base = public

    @wraps(original_post)
    def post(self, path, *args, **kwargs):
        if self.base.rstrip("/") != public:
            return original_post(self, path, *args, **kwargs)
        binding = {"url": self.base + path}
        previous = responses.set(binding)
        try:
            result = original_post(self, path, *args, **kwargs)
            headers = binding.get("headers", {})
            result.request_id = headers.get(REQUEST_HEADER)
            result.observation_id = headers.get(OBSERVATION_HEADER)
            return result
        finally:
            responses.reset(previous)

    def robot_tools(client):
        if client.base.rstrip("/") != public:
            raise ValueError("Use the trial's default Robot() to access tools for its observations")
        return tools

    def receipt(result):
        if "_pi_receipt" not in vars(result):
            result._pi_receipt = tools.tools.receipt(result.request_id)
        return result._pi_receipt

    native.requests = Transport()
    native.Robot.__init__, native.Robot._post = initialize, post
    native.Robot.tools = property(robot_tools)
    native.Result.receipt = property(receipt)
    native.Result.status = property(lambda result: result.receipt["status"])
    native.Result.feedback = property(lambda result: result.receipt["feedback"])
    native.Result.images = property(lambda result: result.receipt.get("images", []))
    native.Result.after_episode = property(lambda result: result.feedback.get("episode"))
