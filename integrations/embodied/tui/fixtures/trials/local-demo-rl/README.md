Real recording from `python -m pi_embodied local`: one Python cell that calls the example `demo_rl` Tool on the
bundled recorded observation. No simulator, model or credential was involved, so there is no session, receipt or
verifier score.

Regenerate from the repository root:

```sh
python -m pi_embodied local --tool integrations/embodied/examples/policies \
  --observation integrations/embodied/examples/observation.json --output /tmp/local-demo-rl \
  --code 'import json
from pathlib import Path
print(robot.brief())
obs = json.loads(Path("observation.json").read_text())
proposal = robot.call("demo_rl", {"position": obs["position"], "goal": obs["goal"]})
print(proposal["value"])'
```

Then drop the staged `tools/` copy and make the `path` in `resources/resources.jsonl` relative
(`resources/<sha256>.json`).
