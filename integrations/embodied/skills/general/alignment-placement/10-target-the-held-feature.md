# 10 Aim the feature on a held object

After a verified grasp, measure the wrist pose and the feature on the payload in the same frame. Locate the destination feature, its approach axis and any required orientation. A wrist aimed directly at the destination leaves the grasp offset uncompensated. Use the measured grasp transform to infer the wrist pose that places the working feature on target.

```python
import numpy as np

def wrist_goal(world_from_wrist, world_from_feature, world_from_goal):
    wrist_from_feature = np.linalg.solve(world_from_wrist, world_from_feature)
    return world_from_goal @ np.linalg.inv(wrist_from_feature)
```

The matrices use column vectors and describe rigid poses. If only a point is observable, keep a feasible orientation and subtract the rotated wrist-to-point offset from the goal position. Move to a clear approach waypoint first. Check the **feature** against the target in a fresh image. If the wrist reached its pose but the feature missed, remeasure the grasp offset. If both missed in the same direction, check tracking and frames.

For a translation with fixed orientation, use [the saved-frame surface-centre reader](../perception-localization/03-measure-a-feature.md). In an absolute world-frame `ee_pose` layout, bind `xyz` to the three translation columns (a list of indices). Prepare `probe_row` at the clear waypoint with the intended orientation and grip. Set `bands` from previously identified patches on the **wrist, payload feature, and target**, in that order. Calibrate the fixed-orientation world offset `mark_to_tcp` from the wrist mark to the commanded TCP. Use a tolerance above measurement noise and cap the correction to the verified clear distance, both in metres.

```python
# Feedback cell
probe = robot.submit("ee_pose", probe_row, cameras=[camera], depth=True)
if probe.status == "completed" and not probe.feedback.get("done"):
    points = surface_centres(robot, probe, camera, bands)
    if points is None:
        if probe.images:
            show(probe.images[0])
    else:
        wrist, feature, target = points
        miss = target - feature
        distance = np.linalg.norm(miss)
        if distance > tolerance_m:
            corrected = np.array(probe_row, dtype=float, copy=True)
            corrected[xyz] = wrist + mark_to_tcp + miss * min(1, max_correction_m / distance)
            move = robot.submit("ee_pose", corrected, cameras=[camera], depth=True)
```

When the feature is already inside tolerance, this cell sends no correction. For an unresolved patch it leaves the view for Pi to inspect before choosing the next move.
