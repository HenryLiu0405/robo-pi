"""Frozen deployment settings and a native Pi provider configuration."""

from pathlib import Path
import json
import math
import os
from urllib.parse import urlsplit

from .resources import encode


def address(value):
    uri = urlsplit(value)
    local = uri.hostname in {"localhost", "127.0.0.1", "::1"}
    if (
        not uri.hostname or uri.username or uri.password or uri.query or uri.fragment
        or not (uri.scheme == "https" or uri.scheme == "http" and local)
    ):
        raise ValueError("Model endpoints must be HTTPS or local HTTP, without inline credentials or query strings")
    return value.rstrip("/")


def route_address(route, *, optional=False):
    if ("url" in route) == ("url_env" in route):
        raise ValueError("Set exactly one of url or url_env for a model route")
    if "url" in route:
        return address(route["url"])
    name = route["url_env"]
    if not isinstance(name, str) or not name.isidentifier():
        raise ValueError("url_env must name an environment variable")
    value = os.environ.get(name)
    if value:
        return address(value)
    if optional:
        return None
    raise ValueError(f"Set {name} to your deployment base URL before preparing a trial")


def load_profile(path: Path, name):
    profiles = json.loads(path.read_bytes())
    if name not in profiles:
        raise ValueError(f"Unknown profile {name!r}. Available: {', '.join(profiles)}")
    data = profiles[name]
    fields = {"model", "api", "auth", "url", "url_env", "key_env", "context_window", "max_output_tokens", "max_images",
              "max_input_tokens", "fallbacks", "request_timeout_seconds", "thinking"}
    if not isinstance(data, dict) or set(data) - fields:
        raise ValueError("Use the profile fields and environment variable names for credentials")
    api = data.get("api")
    if api == "openai-responses" and data.get("auth") in {"azure", "bearer"}:
        effort = "low", "medium", "high", "xhigh"
    elif api == "google-generative-ai" and data.get("auth") == "google":
        effort = "low", "medium", "high"
        if data.get("fallbacks"):
            raise ValueError("Fallback deployments are configured for Responses profiles")
    else:
        raise ValueError("Choose a Responses or native Google API with matching authentication")
    if not isinstance(data.get("model"), str) or not data["model"].strip():
        raise ValueError("Set the deployed model ID")
    profile = {**data, "url": route_address(data), "request_timeout_seconds": data.get("request_timeout_seconds", 600),
               "thinking": data.get("thinking", "medium"), "effort": {level: level for level in effort}}
    profile.pop("url_env", None)
    if profile["thinking"] not in effort:
        raise ValueError("Choose a thinking level supported by this profile")
    for field in ("context_window", "max_output_tokens", "max_images"):
        if type(profile.get(field)) is not int or profile[field] <= 0:
            raise ValueError(f"{field} must be a positive integer")
    profile.setdefault("max_input_tokens", profile["context_window"] - profile["max_output_tokens"])
    if (type(profile["max_input_tokens"]) is not int or profile["max_input_tokens"] <= 0
            or profile["max_input_tokens"] + profile["max_output_tokens"] > profile["context_window"]):
        raise ValueError("Input and output token limits must fit the context window")
    timeout = profile["request_timeout_seconds"]
    if type(timeout) not in (int, float) or not math.isfinite(timeout) or timeout <= 0:
        raise ValueError("Model request timeout must be positive and finite")
    profile["fallbacks"] = []
    for route in data.get("fallbacks", []):
        if not isinstance(route, dict) or set(route) not in ({"url", "key_env"}, {"url_env", "key_env"}):
            raise ValueError("Fallbacks need a URL and credential environment variable")
        url = route_address(route, optional=True)
        if url is not None:
            profile["fallbacks"].append({"url": url, "key_env": route["key_env"]})
    for route in [profile, *data.get("fallbacks", [])]:
        if not isinstance(route.get("key_env"), str) or not route["key_env"].isidentifier():
            raise ValueError("Credential must be the name of an environment variable")
    return profile


def configure_pi(profile, agent_dir, url, token):
    agent_dir.mkdir(parents=True)
    google = profile["api"] == "google-generative-ai"
    model = {
        "id": profile["model"], "input": ["text", "image"], "reasoning": True,
        "contextWindow": min(profile["context_window"], profile["max_input_tokens"] + profile["max_output_tokens"]),
        "maxTokens": profile["max_output_tokens"],
        "thinkingLevelMap": {**dict.fromkeys(("off", "minimal", "low", "medium", "high", "xhigh", "max")),
                             **profile["effort"]},
        "inputLimits": {"images": {"maxPerRequest": profile["max_images"]}},
    }
    if not google and profile["auth"] == "azure":
        model["compat"] = {"supportsMidConvoEffort": True, "supportsExplicitPromptCacheMode": True}
    (agent_dir / "models.json").write_bytes(encode({"providers": {"embodied": {
        "api": profile["api"], "baseUrl": url.rstrip("/") + ("/google" if google else "/v1"),
        "apiKey": token, "models": [model],
    }}}))
    (agent_dir / "settings.json").write_bytes(encode({
        "transport": "sse", "httpIdleTimeoutMs": round(profile["request_timeout_seconds"] * 1000),
        "retry": {"provider": {"maxRetries": 0}},
    }))
