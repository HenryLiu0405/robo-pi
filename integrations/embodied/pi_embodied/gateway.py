"""Credential-holding Responses and Gemini relay for native Pi requests."""

from dataclasses import dataclass, field
from email.utils import parsedate_to_datetime
from http.client import HTTPException
import json
import math
import os
from threading import Lock
import time
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import uuid4

from .image_budget import limit_images
from .resources import clean, encode, sha
from .servers import Handler
from .subscription import renewal_receiver


MAX_EMPTY_ATTEMPTS = 3
CODEX_LOGIN = "ROBO_PI_LOGIN_CODEX_TOKEN"
LOGIN_ENDPOINTS = {
    "ROBO_PI_LOGIN_OPENAI_TOKEN": "https://api.openai.com/v1",
    CODEX_LOGIN: "https://chatgpt.com/backend-api/codex",
}


def login_parts(credential, codex):
    access, account = credential, None
    if codex:
        try:
            data = json.loads(credential)
            access, account = data["access"], data["accountId"]
        except (ValueError, KeyError, TypeError):
            raise ValueError("Invalid Pi Codex login. Run robo-pi login again.") from None
    for value in ((access, account) if codex else (access,)):
        if not isinstance(value, str) or not value or not value.isascii() or not value.isprintable() or " " in value:
            raise ValueError("Invalid subscription credential. Run robo-pi login again.")
    return access, account


def login_payload(payload, codex, effort):
    """Match the ChatGPT request formats in Pi's openai[-codex]-responses providers."""
    body = {**payload, "store": False, "stream": True}
    for field in ("temperature", "max_output_tokens", "prompt_cache_retention", "prompt_cache_options"):
        body.pop(field, None)
    items = body.get("input")
    if isinstance(items, list):
        items = body["input"] = [item for item in items if item.get("type") != "configuration_update"]
        if effort:
            body["reasoning"] = {**(body.get("reasoning") or {}), "effort": effort}
    if codex:
        if isinstance(items, list) and items and items[0].get("role") in {"system", "developer"}:
            content = items.pop(0)["content"]
            if isinstance(content, list):
                content = "\n".join(part["text"] for part in content)
            body["instructions"] = content
        body.setdefault("instructions", "You are a helpful assistant.")
        body.setdefault("text", {"verbosity": "low"})
        body.setdefault("tool_choice", "auto")
        body.setdefault("parallel_tool_calls", True)
        body.setdefault("include", ["reasoning.encrypted_content"])
        if "tools" in body:
            body["tools"] = [{**tool, "strict": None} if tool.get("strict") is False else tool
                             for tool in body["tools"]]
    return body


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class UpstreamError(RuntimeError):
    def __init__(self, status, detail, *, headers=None, retry=False):
        self.status, self.detail, self.headers, self.retry = status, detail, headers or {}, retry
        super().__init__(detail.get("message", "Upstream model request failed"))


@dataclass
class Route:
    url: str
    credential: str = field(repr=False)
    blocked_until: float = 0
    failures: int = 0


def retry_delay(headers):
    fields = {key.lower(): val for key, val in headers.items()}
    for key in ("retry-after-ms", "x-ms-retry-after-ms", "retry-after"):
        value = fields.get(key)
        if value is None:
            continue
        try:
            seconds = float(value) / (1000 if key.endswith("-ms") else 1)
        except (ValueError, TypeError):
            if key != "retry-after":
                continue
            try:
                seconds = parsedate_to_datetime(value).timestamp() - time.time()
            except (ValueError, TypeError, OverflowError):
                continue
        if math.isfinite(seconds):
            return max(0, seconds)
    return None


def eligible(status, error):
    code = error.get("code")
    if code in {"content_filter", "content_policy_violation", "insufficient_quota", "invalid_encrypted_content"}:
        return False
    return status in {408, 429, 500, 502, 503, 504} or code in {
        "rate_limit_exceeded", "no_capacity", "server_error", "internal_server_error", "overloaded",
        "temporarily_unavailable", "IncompleteResponse", "RESOURCE_EXHAUSTED", "UNAVAILABLE",
    }


def events(reply, google, deadline):
    if "text/event-stream" not in reply.headers.get("Content-Type", ""):
        data = json.loads(reply.read())
        if google or "type" in data:
            yield data
        else:
            state = data.get("status")
            yield {"type": f"response.{state if state in {'failed', 'incomplete'} else 'completed'}", "response": data}
        return
    lines = []
    for line in reply:
        deadline.remaining()
        line = line.decode().rstrip("\r\n")
        if line.startswith("data:"):
            lines.append(line[5:].lstrip())
        elif not line and lines:
            text = "\n".join(lines)
            lines.clear()
            if text != "[DONE]":
                yield json.loads(text)
    if lines and "\n".join(lines) != "[DONE]":
        yield json.loads("\n".join(lines))


def responses_errors(stream):
    """Some Responses deployments send the actual error after an empty failure."""
    prior = None
    for event in stream:
        if prior is not None:
            if event.get("type") == "error":
                prior["response"]["error"] = event.get("error") or {
                    key: event[key] for key in ("code", "message", "param") if key in event
                }
                yield prior
                prior = None
                continue
            yield prior
            prior = None
        if event.get("type") == "response.failed" and isinstance(event.get("response"), dict) and not (
            event["response"].get("error") or event["response"].get("incomplete_details")
        ):
            prior = event
        else:
            yield event
    if prior is not None:
        yield prior


class Relay:
    def __init__(self, profile, deadline, directory, *, environ=None, methods=None):
        env = os.environ if environ is None else environ
        endpoint = LOGIN_ENDPOINTS.get(profile["key_env"])
        self.subscription = endpoint is not None
        self.codex = profile["key_env"] == CODEX_LOGIN
        if self.subscription and (profile["url"] != endpoint or profile["api"] != "openai-responses"
                                  or profile["auth"] != "bearer" or profile["fallbacks"]):
            raise ValueError("A subscription must use its original OpenAI endpoint without fallbacks")
        if any(item["key_env"] in LOGIN_ENDPOINTS for item in profile["fallbacks"]):
            raise ValueError("Cannot use a subscription as a fallback credential")
        primary = env.get(profile["key_env"])
        if not primary:
            raise ValueError(f"Missing model credential {profile['key_env']}")
        channel = env.get("ROBO_PI_RENEWAL") if self.subscription else None
        self.renewals = renewal_receiver(b"\0" + channel.encode()) if channel else None
        self.routes = [Route(profile["url"], primary)]
        self.routes.extend(Route(item["url"], env[item["key_env"]])
                           for item in profile["fallbacks"] if env.get(item["key_env"]))
        self.profile, self.deadline = profile, deadline
        self.methods = methods
        self.google = profile["api"] == "google-generative-ai"
        self.prefix = "/google" if self.google else "/v1"
        self.path = ("/models/" + quote(profile["model"], safe="-._") + ":streamGenerateContent?alt=sse"
                     if self.google else "/responses")
        self.log = directory / "model-requests.jsonl"
        self.lock = Lock()
        self.preferred = self.routes[0]
        self.origins = {}
        self.incompatible = {}

    def write_log(self, record):
        with self.lock, self.log.open("ab") as output:
            output.write(encode(clean(record)) + b"\n")

    def note_reasoning(self, item, route):
        encrypted = item.get("encrypted_content") if item.get("type") == "reasoning" else None
        if encrypted:
            with self.lock:
                self.origins[sha(encrypted.encode())] = route.url

    def route_history(self, payload, route):
        if self.google or not isinstance(payload.get("input"), list):
            return payload, 0
        input_items, removed = [], 0
        with self.lock:
            for item in payload["input"]:
                encrypted = item.get("encrypted_content") if item.get("type") == "reasoning" else None
                if encrypted:
                    key = sha(encrypted.encode())
                    if self.origins.get(key, route.url) != route.url or key in self.incompatible.get(route.url, set()):
                        removed += 1
                        summary = " ".join(part["text"] for part in item.get("summary", []) if part.get("text"))
                        if summary:
                            input_items.append({"role": "assistant", "content": [{"type": "output_text", "text": summary}]})
                        continue
                input_items.append(item)
        return {**payload, "input": input_items}, removed

    def reject_reasoning(self, payload, route):
        keys = {sha(item["encrypted_content"].encode()) for item in payload.get("input", [])
                if item.get("type") == "reasoning" and item.get("encrypted_content")}
        with self.lock:
            self.incompatible.setdefault(route.url, set()).update(keys)
        return bool(keys)

    def ordered_route(self):
        with self.lock:
            now = time.monotonic()
            return min(self.routes, key=lambda route: (max(0, route.blocked_until - now), route != self.preferred))

    def wait_route(self, route, handler):
        while (delay := route.blocked_until - time.monotonic()) > 0:
            if delay >= self.deadline.remaining():
                raise TimeoutError("Model cooldown exceeds the trial deadline")
            handler.heartbeat()
            time.sleep(min(delay, 10))

    def open_request(self, route, payload):
        headers = {"Content-Type": "application/json", "Accept": "text/event-stream"}
        auth = self.profile["auth"]
        name = {"azure": "api-key", "bearer": "Authorization", "google": "x-goog-api-key"}[auth]
        if self.renewals is not None:
            with self.lock:
                while True:
                    try:
                        route.credential = self.renewals.recv(65536).decode()
                    except BlockingIOError:
                        break
        credential = route.credential
        if self.subscription:
            credential, account = login_parts(credential, self.codex)
            if self.codex:
                headers.update({"chatgpt-account-id": account, "originator": "pi", "OpenAI-Beta": "responses=experimental"})
                session = payload.get("prompt_cache_key")
                if isinstance(session, str) and session.isascii() and session.isprintable():
                    headers.update({"session-id": session, "x-client-request-id": session})
        headers[name] = f"Bearer {credential}" if auth == "bearer" else credential
        request = Request(route.url + self.path, data=encode(payload), method="POST", headers=headers)
        return build_opener(NoRedirect()).open(request, timeout=self.deadline.remaining(self.profile["request_timeout_seconds"]))

    def event_failure(self, event):
        response = event.get("response") or {}
        error = event.get("error") or response.get("error")
        if not error and event.get("type") in {"response.failed", "error"}:
            error = {key: event[key] for key in ("code", "message", "param") if key in event}
            error.setdefault("message", "Upstream reported an empty failed response")
        if not error and (detail := response.get("incomplete_details")):
            if detail.get("reason") == "content_filter":
                error = {"code": "content_filter", "message": "Upstream content filter"}
        if not isinstance(error, dict):
            return None
        status = error.get("code", 502)
        return UpstreamError(status if type(status) is int and 400 <= status < 600 else 502, error,
                             retry=eligible(status, error))

    def attempt(self, handler, route, payload, record):
        leading = []
        sent_content = False
        usage, terminal, failure = None, None, None
        try:
            with self.open_request(route, payload) as reply:
                record["upstream_status"] = reply.status
                if self.methods is not None and (matched := self.methods.confirm(payload)):
                    record["methods_delivered"] = matched
                stream = events(reply, self.google, self.deadline)
                if not self.google:
                    stream = responses_errors(stream)
                for event in stream:
                    if self.codex and event.get("type") == "response.done":
                        event["type"] = "response.completed"
                    if self.subscription and (event.get("error") or (event.get("response") or {}).get("error")
                                              or event.get("type") in {"error", "response.failed"}):
                        event = json.loads(self.redact(encode(event).decode(), route))
                    response = event.get("response") or {}
                    usage = (event.get("usageMetadata") if self.google else response.get("usage")) or usage
                    current = self.event_failure(event)
                    if current is not None:
                        failure = current
                        failure.headers = reply.headers
                        if failure.retry and not sent_content and not response.get("output"):
                            raise failure
                    if not self.google:
                        event_type = event.get("type")
                        if event_type in {"response.created", "response.queued", "response.in_progress"} and not sent_content:
                            leading.append(event)
                            continue
                        if event_type == "response.output_item.done":
                            self.note_reasoning(event.get("item") or {}, route)
                        for item in response.get("output", []):
                            self.note_reasoning(item, route)
                        if event_type in {"response.completed", "response.incomplete", "response.failed", "error"}:
                            terminal = event_type
                        has_content = not terminal or bool(response.get("output"))
                        blocked = False
                    else:
                        candidate = (event.get("candidates") or [{}])[0]
                        finish = candidate.get("finishReason")
                        blocked = bool((event.get("promptFeedback") or {}).get("blockReason"))
                        blocked = blocked or (finish is not None and finish not in {"STOP", "MAX_TOKENS"})
                        terminal = finish or ("error" if current is not None else "blocked" if blocked else terminal)
                        has_content = bool((candidate.get("content") or {}).get("parts"))
                        if not sent_content and not terminal and not has_content:
                            leading.append(event)
                            continue
                    if terminal and failure is None and not sent_content and not has_content and not blocked:
                        raise UpstreamError(502, {"code": "EmptyResponse", "message": "Provider returned no model content"},
                                            headers=reply.headers, retry=True)
                    for prefix in leading:
                        handler.frame(prefix)
                    leading.clear()
                    handler.frame(event)
                    sent_content |= has_content
                    if terminal and (not self.google or failure is not None):
                        break
                if terminal is None:
                    raise UpstreamError(502, {"code": "IncompleteResponse",
                                              "message": "Upstream stream ended before a terminal response event"},
                                        retry=not sent_content)
        except HTTPError as error:
            raw = self.redact(error.read().decode(errors="replace"), route)
            try:
                detail = json.loads(raw).get("error")
            except (ValueError, AttributeError):
                detail = None
            if not isinstance(detail, dict):
                detail = {"message": f"Upstream returned HTTP {error.code}"}
            record["upstream_status"] = error.code
            raise UpstreamError(error.code, detail, headers=error.headers, retry=eligible(error.code, detail)) from error
        except (TimeoutError, URLError, HTTPException, ValueError) as error:
            message = f"Upstream transport ended: {type(error).__name__}"
            raise UpstreamError(502, {"code": "transport_error", "message": message}, retry=not sent_content) from error
        finally:
            record.update(usage=usage, terminal=terminal, sent_content=sent_content)
        if failure is not None:
            record["error"] = failure.detail
        return failure is None

    def redact(self, text, route):
        text = text.replace(route.credential, "[redacted]")
        if self.codex:
            for value in login_parts(route.credential, True):
                text = text.replace(value, "[redacted]")
        return text

    def handle(self, handler, payload):
        if not self.google and payload.get("model") != self.profile["model"]:
            return handler.json(400, {"error": {"message": "Model differs from the configured deployment"}})
        payload, before, after = limit_images(payload, self.profile["api"], self.profile["max_images"])
        if self.google:
            generation = payload.setdefault("generationConfig", {})
            generation.pop("temperature", None)
            generation["maxOutputTokens"] = min(generation.get("maxOutputTokens") or self.profile["max_output_tokens"],
                                                self.profile["max_output_tokens"])
            effort = generation.get("thinkingConfig", {}).get("thinkingLevel")
        else:
            payload.pop("temperature", None)
            payload["max_output_tokens"] = min(payload.get("max_output_tokens") or self.profile["max_output_tokens"],
                                               self.profile["max_output_tokens"])
            effort = (payload.get("reasoning") or {}).get("effort")
            for item in payload.get("input", []):
                if isinstance(item, dict) and item.get("type") == "configuration_update":
                    effort = (item.get("reasoning") or {}).get("effort", effort)
            if self.subscription:
                payload = login_payload(payload, self.codex, effort)
        exchange = uuid4().hex
        attempt, repaired = 0, False
        empty_attempts = 0
        while True:
            route = self.ordered_route()
            self.wait_route(route, handler)
            outgoing, removed = self.route_history(payload, route)
            attempt += 1
            started = time.monotonic()
            record = {"exchange": exchange, "attempt": attempt, "model": self.profile["model"],
                      "host": urlsplit(route.url).hostname, "api": self.profile["api"], "effort": effort,
                      "images_before": before, "images_sent": after, "opaque_reasoning_removed": removed,
                      "usage": None, "request_sha256": sha(encode(outgoing))}
            try:
                success = self.attempt(handler, route, outgoing, record)
                if success:
                    with self.lock:
                        self.preferred = route
                        route.failures = 0
                        route.blocked_until = 0
                return
            except UpstreamError as error:
                record["error"] = error.detail
                if error.detail.get("code") == "invalid_encrypted_content" and not repaired and not self.google:
                    repaired = self.reject_reasoning(outgoing, route)
                    if repaired:
                        continue
                if not error.retry:
                    return handler.failure(error)
                status = record.get("upstream_status")
                empty = not record["sent_content"] and (
                    status == 200 or error.detail.get("code") in {"EmptyResponse", "IncompleteResponse", "transport_error"}
                )
                empty_attempts = empty_attempts + 1 if empty else 0
                if empty:
                    record["consecutive_empty_attempts"] = empty_attempts
                if empty_attempts >= MAX_EMPTY_ATTEMPTS:
                    exhausted = UpstreamError(422, {
                        "code": "empty_response_limit",
                        "message": f"Provider returned no model content on {empty_attempts} consecutive attempts",
                    })
                    record["request_failure"] = exhausted.detail
                    return handler.failure(exhausted)
                with self.lock:
                    route.failures += 1
                    delay = retry_delay(error.headers)
                    if delay is None:
                        base = 60 if error.status == 429 or error.detail.get("code") == "no_capacity" else 2
                        delay = min(300, base * 2 ** min(route.failures - 1, 8))
                    route.blocked_until = time.monotonic() + delay
                handler.heartbeat()
            except (BrokenPipeError, ConnectionResetError):
                record["delivery"] = "disconnected"
                return
            finally:
                self.write_log({**record, "elapsed_seconds": time.monotonic() - started})

    def handler(self, token):
        relay = self

        class Gateway(Handler):
            streaming = False

            def do_POST(self):
                self.streaming = False
                if not self.authorized(token, google=relay.google):
                    self.close_connection = True
                    return self.json(401, {"error": {"message": "Trial model token required"}})
                if self.path != relay.prefix + relay.path:
                    self.close_connection = True
                    return self.json(404, {"error": {"message": "Unknown model operation"}})
                try:
                    payload = json.loads(self.body())
                    if not isinstance(payload, dict):
                        raise ValueError("Model request must be an object")
                    relay.handle(self, payload)
                except (BrokenPipeError, ConnectionResetError):
                    return
                except (ValueError, KeyError, TypeError) as error:
                    self.failure(UpstreamError(400, {"message": str(error)}))
                except TimeoutError as error:
                    self.failure(UpstreamError(408, {"code": "episode_closed", "message": str(error)}))

            def open_stream(self):
                if not self.streaming:
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.send_header("Connection", "close")
                    self.end_headers()
                    self.streaming = self.close_connection = True

            def frame(self, value):
                self.open_stream()
                self.wfile.write(b"data: " + encode(clean(value)) + b"\n\n")
                self.wfile.flush()

            def heartbeat(self):
                self.open_stream()
                self.wfile.write(b": waiting for provider\n\n")
                self.wfile.flush()

            def failure(self, error):
                value = {"error": error.detail}
                if not self.streaming:
                    return self.json(error.status, value)
                if not relay.google:
                    value.update(type="error", code=error.detail.get("code"), message=str(error), param=None)
                elif error.detail.get("code") == "empty_response_limit":
                    # The native Google client reads finishReason on an open stream.
                    value["candidates"] = [{"finishReason": "OTHER", "finishMessage": str(error)}]
                self.frame(value)

        return Gateway
