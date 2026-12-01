# 28 Approach a target, bypass an obstruction and realign

Measure the target bearing and visible clearance relative to the current base. Pick a stationary landmark to distinguish travel from image motion caused by turning. Approach along a clear bearing, then remeasure range and side clearance. When the base axes are forward and left, the signed bearing follows from the target coordinates in that frame.

```python
from math import atan2

def bearing(forward, left):
    return atan2(left, forward)
```

If heading changes but distance to the landmark or target does not improve, inspect the near floor or obstacle edge. Choose a reachable lateral waypoint on the clear side, move beyond the obstruction, and reacquire the target from the new base pose. Near the goal, align to the required interaction face and available clearance. A goal disappearing behind the base after a turn calls for recovering the bearing from a known landmark or fresh view.

## Mark route decisions

If `recall_ego` is available, mark a useful view at a junction or when an initial approach is blocked and you need to choose a detour. Use the saved observation ID when you have already moved on. Record only details you observed, including the exit you actually tried.

```python
landmark_query = {
    "reference": doorway_observation_id,
    "label": "cabinet junction from hall",
    "role": "landmark",
    "landmark": {
        "doorway": "wide doorway beside the cabinet",
        "tried_exit": "passage beside the cabinet",
        "obstacle": "stool across that passage",
        "approach_side": "hall side",
    },
}
```

Call `robot.recall_ego(**landmark_query)` in the cell. On returning, [compare related landmark views](../perception-localization/01-search-and-reacquire.md) before choosing a route. Check the approach side before using previous left or right directions. If the tried passage is still blocked, inspect an unchecked exit or approach the target from another side.

## Test a straight approach

With a fixed focal length and heading, a stationary, front-facing landmark grows as the camera approaches. Pick a distinctive solid colour patch on the approach face; measure the minimum reliable width change from two still frames. Use the same camera for both samples. Prepare short native rows for a straight probe, a clear continuation and a lateral detour on a previously checked side. If orientation changes or another patch matches, inspect the current image before choosing the route.

```python
def patch_width(result, camera, band):
    query = robot.fit_geometry(kind="components", observation=result.observation_id, camera=camera,
                               rgb_min=band[0], rgb_max=band[1])
    matches = query["value"].get("components", [])
    if len(matches) == 1:
        left, _, right, _ = matches[0]["bbox"]
        return right - left
```

```python
# Feedback cell
start = robot.observe(cameras=[camera])
if start.status == "completed" and start.observation_id:
    old_width = patch_width(start, camera, landmark_band)
    if old_width is None:
        if start.images:
            show(start.images[0])
    else:
        moved = robot.submit(action_type, probe_row, cameras=[camera])
        if moved.status == "completed" and moved.observation_id and not moved.feedback.get("done"):
            width = patch_width(moved, camera, landmark_band)
            if width is None:
                if moved.images:
                    show(moved.images[0])
            elif width - old_width > width_noise_px:
                robot.submit(action_type, continue_row, cameras=[camera])
            else:
                robot.submit(action_type, detour_row, cameras=[camera])
```
