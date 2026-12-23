"""Harbor 0.23 installed agent that launches the prepared native Pi trial."""

from functools import partial
import json
from pathlib import Path
import shlex
import time

from harbor.agents.installed.base import BaseInstalledAgent

from .gateway import LOGIN_ENDPOINTS
from .snapshot import BASELINE, TRIAL_KINDS
from .subscription import run_subscription


class PiEmbodiedAgent(BaseInstalledAgent):
    def __init__(self, *args, profile, task, mode, cutoff_seconds, source_sha256, manifest, sam3_url=None,
                 transparent_egress=False, **kwargs):
        super().__init__(*args, **kwargs)
        self.profile, self.task, self.mode = profile, task, mode
        self.cutoff_seconds, self.source_sha256, self.manifest = cutoff_seconds, source_sha256, manifest
        self.sam3_url, self.transparent_egress = sam3_url, transparent_egress
        self.trial_kind = manifest.get("trial_kind", "evaluation")
        if self.trial_kind not in TRIAL_KINDS:
            raise ValueError("Expected a regression or evaluation trial")

    @staticmethod
    def name():
        return "pi-embodied"

    def proxy_environment(self):
        if not self.transparent_egress:
            return {}
        return {key: "" for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy")}

    async def install(self, environment):
        expected = shlex.quote(self.source_sha256)
        await self.exec_as_root(environment, command=(
            "set -eu\n"
            f'test "$(cat /opt/pi/source.sha256)" = {expected}\n'
            "test -f /opt/tools/rcb_client.py\n"
            "test -d /opt/pi/node_modules\n"
            "node --version\n"
            "python -c 'import rcb_client, pi_embodied'\n"
        ))
        if self.sam3_url:
            await self.exec_as_agent(
                environment,
                command=shlex.join(["python", "-m", "pi_embodied", "check-sam3", self.sam3_url]),
                env=self.proxy_environment(),
            )

    async def run(self, instruction, environment, context):
        output = Path(self.environment_logs_dir) / "pi-embodied"
        settings = {
            "profile": self.profile, "task": self.task, "mode": self.mode, "cutoff_seconds": self.cutoff_seconds,
            "started_at": time.time(), "instruction": instruction, "workspace": "/app/output", "output": str(output),
            "tools_directory": "/opt/tools", "sam3_url": self.sam3_url, "trial": self.logs_dir.parent.name,
            "manifest": self.manifest, "trial_kind": self.trial_kind,
        }
        if self.trial_kind == "regression":
            settings["snapshot"] = {"manifest": str(BASELINE), "sha256": self.manifest["snapshot"]["sha256"]}
        remote = "/tmp/pi-embodied-trial.json"
        await self._upload_config_text(environment, content=json.dumps(settings), remote_path=remote,
                                       filename="pi-embodied-trial.json")
        env = self.proxy_environment()
        if self.trial_kind == "evaluation":
            for route in [self.profile, *self.profile["fallbacks"]]:
                key = route["key_env"]
                value = self._get_env(key)
                if value:
                    env[key] = value
            if self.profile["key_env"] not in env:
                raise ValueError(f"Missing provider credential {self.profile['key_env']}")
        command = shlex.join(["python", "-m", "pi_embodied", "run", "--source", "/opt/pi", "--settings", remote])
        if self.trial_kind == "evaluation" and self.profile["key_env"] in LOGIN_ENDPOINTS:
            name = env.pop(self.profile["key_env"])
            await run_subscription(partial(self.exec_as_agent, environment), command, env, self.profile, name,
                                   self.cutoff_seconds)
        else:
            await self.exec_as_agent(environment, command=command, env=env)

    def populate_context_post_run(self, context):
        if self.trial_kind == "regression":
            context.metadata = {"classification": "controller_regression", "trial_kind": self.trial_kind,
                                "snapshot": self.manifest["snapshot"]}
            return
        source = self.logs_dir / "pi-embodied" / "model-requests.jsonl"
        if not source.is_file():
            return
        attempts = [json.loads(row) for row in source.read_text().splitlines()]
        usage = [row["usage"] for row in attempts if row.get("usage")]
        google = self.profile["api"] == "google-generative-ai"
        if usage and len(usage) == len(attempts):
            context.n_input_tokens = sum(row.get("promptTokenCount" if google else "input_tokens", 0) for row in usage)
            context.n_output_tokens = sum(
                row.get("candidatesTokenCount", 0) + row.get("thoughtsTokenCount", 0) if google
                else row.get("output_tokens", 0) for row in usage
            )
            context.n_cache_tokens = sum(
                row.get("cachedContentTokenCount", 0) if google
                else (row.get("input_tokens_details") or {}).get("cached_tokens", 0) for row in usage
            )
        context.metadata = {"model_requests": len(attempts), "requests_with_usage": len(usage),
                            "classification": "custom_harness", "trial_kind": self.trial_kind}
