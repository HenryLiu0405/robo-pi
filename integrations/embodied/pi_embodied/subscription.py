"""Host-side OAuth renewal. Only a short-lived grant crosses the Harbor boundary."""

import asyncio
from contextlib import suppress
import json
import os
from pathlib import Path
import shlex
import socket
import subprocess
import time
from uuid import uuid4


def resolve_grant(profile, name):
    """Resolve again after simulator startup, including for every task in a batch."""
    from .gateway import CODEX_LOGIN, LOGIN_ENDPOINTS

    key = profile["key_env"]
    if (not name or key not in LOGIN_ENDPOINTS or profile["url"] != LOGIN_ENDPOINTS[key]
            or profile["auth"] != "bearer" or profile["api"] != "openai-responses" or profile["fallbacks"]):
        raise ValueError("Choose a ChatGPT subscription in Models before launching a task.")
    root = Path(__file__).resolve().parents[3]
    command = ["node", "--import", str(root / "packages/coding-agent/src/experimental/source-resolver.ts"),
               str(root / "integrations/embodied/tui/data/trial-login.ts")]
    request = {"name": name, "model": profile["model"], "key": key}
    try:
        result = subprocess.run(command, input=json.dumps(request), capture_output=True, text=True,
                                cwd=root, timeout=45, check=True)
        grant = json.loads(result.stdout)
        value = grant["access"]
        if key == CODEX_LOGIN:
            value = json.dumps({"access": value, "accountId": grant["accountId"]})
        return value, grant["expires"] / 1000
    except (OSError, subprocess.SubprocessError, TypeError, ValueError, KeyError):
        raise RuntimeError("Unable to authorize this trial. Reconnect ChatGPT in Robo-Pi Models.") from None


# EFE agent containers run Linux. An abstract Unix socket belongs to the gateway process,
# disappears with it, and avoids writing rotated tokens to the trial filesystem.
def renewal_receiver(address):
    receiver = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
    receiver.bind(address)
    receiver.setblocking(False)
    return receiver


def send_renewal():
    with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sender:
        sender.settimeout(5)
        sender.sendto(os.environ["ROBO_PI_ACCESS_TOKEN"].encode(), b"\0" + os.environ["ROBO_PI_RENEWAL"].encode())


async def run_subscription(execute, command, env, profile, name, cutoff):
    """Keep refresh tokens on the host, including when a trial outlasts its initial grant."""
    key = profile["key_env"]
    grant, expires = await asyncio.to_thread(resolve_grant, profile, name)
    env = {**env, key: grant}
    end = time.time() + cutoff
    if expires > end:
        return await execute(command=command, env=env)
    channel = f"robo-pi-{uuid4().hex}"
    env["ROBO_PI_RENEWAL"] = channel
    notify = shlex.join(["python", "-c", "from pi_embodied.subscription import send_renewal; send_renewal()"])
    trial = asyncio.create_task(execute(command=command, env=env))
    try:
        while expires <= end:
            # Pi refreshes when a credential has less than one minute left.
            if (await asyncio.wait({trial}, timeout=max(1, expires - time.time() - 55)))[0]:
                break
            grant, expires = await asyncio.to_thread(resolve_grant, profile, name)
            if trial.done():
                break
            await execute(command=notify, env={"ROBO_PI_ACCESS_TOKEN": grant, "ROBO_PI_RENEWAL": channel})
        return await trial
    finally:
        if not trial.done():
            trial.cancel()
            with suppress(asyncio.CancelledError):
                await trial
