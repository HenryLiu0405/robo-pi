# 04 Update a target after motion

Record a point with its measurement time and frame. If the base moved and the target stayed on the same support, express that world point in the new base frame using measured poses. If the target moved with the gripper, update it from the hand-to-object transform. A wrist camera moving independently also needs its pose at capture time.

```python
import numpy as np

def in_current_base(p_old, world_from_old, world_from_now):
    world_point = world_from_old @ np.r_[p_old, 1.0]
    return np.linalg.solve(world_from_now, world_point)[:3]
```

Here the matrices map base coordinates to the same world frame. Reproject one visible landmark or compare the new relative bearing with the current image. A scene-wide shift suggests a frame or odometry error. A local discrepancy at the object suggests slip or independent motion. Reacquire only the affected relationship. Without a published transform, use a fresh view in the new frame to compute the approach.

## Steer from the base pose that was actually reached

For a planar base, select the public `[x, y, yaw]` fields in metres and radians in the observed world frame. The body convention below is +x forward and +y left. Save the stationary target's `p_old` and `world_from_old` when it was measured. Prepare short native turn rows in each direction and an advance row for the visible clear segment. Use this update only while the fixed target and the localization reference remain valid.

```python
# Feedback cell
moved = robot.submit(action_type, base_probe_row, cameras=[camera])
if moved.status == "completed" and not moved.feedback.get("done"):
    state = robot.read_proprioception(observation=moved.observation_id)["value"]
    measured = dict(zip(state.get("layout", []), state.get("values", [])))
    base_pose = np.asarray([measured.get(k, np.nan) for k in base_fields], dtype=float)
    if np.isfinite(base_pose).all():
        x, y, yaw = base_pose
        c, s = np.cos(yaw), np.sin(yaw)
        world_from_now = np.array([[c, -s, 0, x], [s, c, 0, y], [0, 0, 1, 0], [0, 0, 0, 1]])
        relative = in_current_base(p_old, world_from_old, world_from_now)
        distance = np.linalg.norm(relative[:2])
        if distance > stand_off_m:
            angle = np.arctan2(relative[1], relative[0])
            row = advance_row if abs(angle) <= yaw_deadband else (left_row if angle > 0 else right_row)
            robot.submit(action_type, row, cameras=[camera])
    elif moved.images:
        show(moved.images[0])
```
