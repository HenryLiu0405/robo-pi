# 25 Intercept a target moving through the workspace

Measure the same feature twice in a common frame at known observation times. Estimate the motion component that carries it toward a reachable intercept. Include the observed delay between issuing a move and reaching the intercept. Use the environment clock for both estimates.

```python
import numpy as np

def intercept(p0, t0, p1, t1, arrival):
    if not t0 < t1 <= arrival:
        raise ValueError("expected ordered observation and arrival times")
    velocity = (np.asarray(p1) - p0) / (t1 - t0)
    return p1 + velocity * (arrival - t1)
```

Move to the approach side while the target is still visible. Recheck the predicted crossing before closing or releasing. A consistent miss along the motion direction suggests an arrival-time error. A lateral miss calls for checking the frame or approach. If the target turns, disappears, or the base moves, reacquire it before extending the prediction.

Load [the surface reader](../perception-localization/03-measure-a-feature.md#track-distinct-surface-patches) for one distinctive target patch. Keep the previous bound capture `before` and the simulator's declared control frequency. Use a reachable open-gripper approach row, its world-metre translation columns, the measured capture offset from patch to wrist, and the measured time for a short closing command. Choose the capture radius from the open grasp width, allowing for measurement error.

```python
# Feedback cell
p0 = surface_centres(robot, before, camera, [target_band])
if p0 is None or before.feedback.get("done"):
    if before.images:
        show(before.images[0])
else:
    near = robot.submit("ee_pose", approach_row, cameras=[camera], depth=True)
    p1 = surface_centres(robot, near, camera, [target_band, wrist_band])
    tick0, tick1 = before.feedback.get("control_steps"), near.feedback.get("control_steps")
    if (p1 is None or tick0 is None or tick1 is None or tick1 <= tick0
            or before.after_episode != near.after_episode or near.feedback.get("done")):
        if near.status == "completed" and near.images:
            show(near.images[0])
    else:
        t0, t1 = tick0 / control_hz, tick1 / control_hz
        crossing = intercept(p0[0], t0, p1[0], t1, t1 + closing_time_s) + capture_offset
        measured_wrist = p1[1] + marker_to_wrist
        miss = crossing - measured_wrist
        if np.linalg.norm(miss) <= capture_radius_m:
            row = close_row.copy()
            row[xyz_cols] = measured_wrist
            close = robot.submit("ee_pose", row, cameras=[camera], depth=True)
        elif np.linalg.norm(miss) <= tracking_reach_m:
            row = approach_row.copy()
            row[xyz_cols] = crossing
            track = robot.submit("ee_pose", row, cameras=[camera], depth=True)
        else:
            show(near.images[0])
```

Identify `wrist_band` separately from the target and calibrate `marker_to_wrist` in the common frame for this fixed approach orientation. The capture test uses the observed wrist position even if the approach stopped short.
