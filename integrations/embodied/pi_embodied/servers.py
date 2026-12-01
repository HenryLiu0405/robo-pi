"""Trial-local servers for the tool extension and the public EFE client."""

from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hmac
import json
from threading import Thread
from urllib.parse import urlsplit
from uuid import uuid4

from .repl_bridge import BIND_HEADER, CELL_HEADER, OBSERVATION_HEADER, REQUEST_HEADER
from .repl_methods import MethodRequired
from .resources import encode
from .wire import JSON


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    disable_nagle_algorithm = True

    def log_message(self, *_):
        pass

    def authorized(self, token, *, google=False):
        bearer = self.headers.get("Authorization", "")
        api_key = self.headers.get("x-goog-api-key", "")
        return compare(bearer, f"Bearer {token}") or (google and compare(api_key, token))

    def body(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length < 0 or self.headers.get("Transfer-Encoding"):
            raise ValueError("Expected a length-delimited request")
        return self.rfile.read(length)

    def reply(self, status, body, content_type=JSON, *, headers=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def json(self, status, value):
        self.reply(status, encode(value))


def compare(given, expected):
    return hmac.compare_digest(given.encode(), expected.encode())


@contextmanager
def listen(handler):
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    worker = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
    worker.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}/"
    finally:
        server.shutdown()
        server.server_close()
        worker.join()


def tools_handler(tools, token, controller=None, *, receipts=None):
    robot = tools.robot
    bound_receipts = {}

    class ToolsHandler(Handler):
        def do_GET(self):
            self.dispatch("GET")

        def do_POST(self):
            self.dispatch("POST")

        def dispatch(self, method):
            try:
                path = urlsplit(self.path).path
                if path.startswith("/public/"):
                    return self.public(method, path[len("/public"):])
                if not self.authorized(token):
                    return self.json(401, {"error": "Trial token required"})
                if method == "GET" and path == "/tools":
                    return self.json(200, tools.definitions())
                if method == "GET" and path.startswith("/receipts/"):
                    receipt = bound_receipts.get(path.removeprefix("/receipts/"))
                    return self.json(200, receipt) if receipt else self.json(404, {"error": "Unknown request ID"})
                if method == "POST" and path == "/tool":
                    return self.tool(json.loads(self.body()))
                if controller and method == "POST" and path.startswith("/controller/"):
                    arguments = json.loads(self.body())
                    return self.json(200, controller.command(path.removeprefix("/controller/"), arguments))
                return self.json(404, {"error": "Unknown trial operation"})
            except (BrokenPipeError, ConnectionResetError):
                pass  # Pi or a client stopped waiting. Robot dispatch and its receipt are independent.
            except MethodRequired as error:
                self.json(428, {"error": str(error)})
            except (ValueError, TypeError, KeyError, OSError) as error:
                self.json(400, {"error": str(error)})

        def tool(self, call):
            if not isinstance(call, dict) or not isinstance(call.get("name"), str):
                raise ValueError("Expected a named tool call")
            ident = call.get("id")
            if ident is not None and not isinstance(ident, str):
                raise ValueError("Tool call ID must be a string")
            name, arguments = call["name"], call.get("arguments", {})
            scope = receipts.find(self.headers.get(CELL_HEADER)) if receipts is not None else None
            result = tools.call(name, arguments, ident, scope=scope)
            if name == "robot_spec" and not result["isError"]:
                result = {**result, "tools": tools.definitions()}
            self.json(200, result)

        def public(self, method, path):
            # The shipped EFE client consumes the same status, JSON and RCB1 bytes.
            owner = None
            if path.startswith("/controller/"):
                owner, _, path = path.removeprefix("/controller/").partition("/")
                path = "/" + path
                if owner != robot.controller:
                    return self.json(409, {"error": "This controller no longer owns movement"})
            body = self.body() if method == "POST" else None
            binding = receipts is not None and owner is None and self.headers.get(BIND_HEADER) == "1"
            ident = uuid4().hex if binding else None
            scope = receipts.find(self.headers.get(CELL_HEADER)) if binding else None
            row = scope.begin("public_client", path, ident) if scope and path in {"/observe", "/submit", "/reset", "/finish"} else None
            reply, receipt = robot.exchange(method, path, body, self.headers.get("Content-Type", JSON),
                                            ident=ident, controller=owner)
            if scope is not None and path == "/kinematics" and method == "POST":
                op = json.loads(body).get("op")
                if op in ("ik", "fk"):
                    name = "rcb_client.Robot." + op
                    scope.used_tool(name, reply.status < 400)
                    robot.resources.append(robot.resources.directory / "tool-calls.jsonl", {
                        "tool": name, "call_id": ident, "cell": scope.cell, "source": "efe",
                        "version": robot.spec["protocol"], "is_error": reply.status >= 400,
                    })
            headers = {}
            if binding and receipt:
                bound_receipts[ident] = receipt
                headers[REQUEST_HEADER] = ident
                if receipt.get("observation"):
                    headers[OBSERVATION_HEADER] = receipt["observation"]
                if row is not None:
                    scope.finish(row, receipt)
            self.reply(reply.status, reply.body, reply.content_type, headers=headers)

    return ToolsHandler
