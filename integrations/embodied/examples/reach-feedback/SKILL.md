---
name: reach-feedback
description: Use when an arm has a public target point and accepts normalized Cartesian delta commands.
---

Read the observation's target and named TCP readings. Use the declared action layout and scale. On a MetaWorld+ reach task, one policy call proposes a normalized delta. Submit it through the trial and inspect the measured receipt before selecting the next control.

```python
from rcb_client import Robot
r = Robot()
obs = r.get_obs(cameras=[], video="none")
p = obs.meta["proprio"]
state = dict(zip(p["layout"], p["now"]))
proposal = robot.call("demo_rl", {"position": [state["tcp_" + axis] for axis in "xyz"],
                                  "goal": obs.meta["task"]["target_pos"]})
if proposal["isError"]:
    raise ValueError(proposal["value"])
action = proposal["value"]
receipt = robot.submit(action["action_type"], action["actions"], cameras=[], proposal_id=proposal["call_id"])
print(receipt.status, receipt.request_id, receipt.feedback.get("control_steps"))
```

On a robot that declares IK for absolute poses, inspect `robot.help("solve_ik")` and call `robot.solve_ik(targets=targets)` with measured targets in the declared frame. Check the returned residual before choosing a joint row.
