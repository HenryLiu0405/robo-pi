# 35 Correct the orientation of a held object from vision

Identify two distinguishable object directions, a visible asymmetric face, or a calibrated pose sufficient to distinguish the desired orientation. Express the goal and measured object orientation in the same frame. Apply only symmetries allowed by the goal. If a single visible face leaves rotation ambiguous, obtain another view before choosing the correction axis.

```python
def world_correction(R_world_goal, R_world_object):
    # Both rotation matrices carry object-local axes into the common world frame.
    return R_world_goal @ R_world_object.T
```

When a stereo pair is available, use [two-view measurement](../perception-localization/03-measure-a-feature.md#measure-with-two-rgb-views) to reconstruct several distinguishable landmarks, such as three noncollinear corners that define two object directions. Apply a small, reachable wrist turn about the grasp and remeasure the same object features and the wrist pose.

Compare the new angular error and the object's orientation and landmark positions relative to the wrist. Use a public measured wrist pose or visible wrist landmarks from the same observation in a common frame. If the wrist turned and the object shifted or rotated relative to it beyond measurement uncertainty, adjust the grasp or regrasp from support before turning again. If the grasp held, use the new error to choose the next increment. With an occluded object, bring a visible face into view while maintaining the grasp.

For recorded runs, use `robot.record_measurements(run_id, measurements)` in the cell to attach each angular error to its saved `image`. Record the same `object`, `metric`, `unit`, `stage`, and measurement `source` for both runs. Use `None` for the `value` if the pose could not be measured. Call `robot.compare_runs(run_id, compare_to=previous_run_id)` to compare the measurements.

## Check whether the object followed the wrist

Use [executed samples and unique patches](31-adjust-the-step.md#read-an-executed-segment) with [marker_points](32-clear-and-land.md#check-the-crossing-sample). Choose three non-collinear, distinguishable features fixed on the object, ordered as origin, local x and a point toward local y. Calibrate the goal rotation, wrist axis and marker noise in the same frame. For this small single-axis twist, keep the upper arm and wrist centre fixed. Use a public **measured** wrist joint with known sign and alignment to the positive world axis. Prepare native rows for the probe, positive/negative wrist increments, and tightening the grasp with the load supported.

```python
import numpy as np
from scipy.spatial.transform import Rotation

def object_axes(points, resolution_m):
    x, y = points[1] - points[0], points[2] - points[0]
    if np.linalg.norm(x) <= resolution_m:
        return None
    x = x / np.linalg.norm(x)
    y = y - x * (x @ y)
    if np.linalg.norm(y) <= resolution_m:
        return None
    y /= np.linalg.norm(y)
    return np.column_stack([x, y, np.cross(x, y)])
```

```python
# Feedback cell
def correct_twist():
    with_depth = len(cameras) == 1
    def measure(result):
        points = marker_points(result, cameras, object_bands, frame)
        orientation = object_axes(points, marker_noise_m) if points is not None else None
        body = robot.read_proprioception(observation=result.observation_id)["value"]
        wrist = body.get("joints", {}).get(wrist_joint, {}).get("position_rad")
        return orientation, wrist

    before = robot.observe(cameras=cameras, depth=with_depth)
    if not before.observation_id or before.feedback.get("done"):
        return
    old_R, old_q = measure(before)
    if old_R is None or old_q is None:
        if before.images:
            show(before.images[0])
        return
    ticket = robot.submit("joint_position", twist_probe, cameras=cameras, depth=with_depth)
    now = executed_sample(ticket, cameras, depth=with_depth)
    if now is None:
        return
    new_R, new_q = measure(now)
    if new_R is None or new_q is None:
        if now.images:
            show(now.images[0])
        return
    wrist_turn = wrist_sign * (new_q - old_q)
    observed = Rotation.from_matrix(new_R @ old_R.T)
    expected = Rotation.from_rotvec(wrist_turn * wrist_axis)
    slip = (expected.inv() * observed).magnitude()
    error = Rotation.from_matrix(world_correction(goal_R, new_R)).as_rotvec()
    if abs(wrist_turn) > angle_noise_rad and slip > slip_tolerance_rad:
        if load_supported:
            robot.submit("joint_position", secure_grasp_row, cameras=cameras, depth=with_depth)
        elif now.images:
            show(now.images[0])
    elif abs(error @ wrist_axis) > angle_noise_rad and slip <= slip_tolerance_rad:
        row = positive_twist if error @ wrist_axis > 0 else negative_twist
        robot.submit("joint_position", row, cameras=cameras, depth=with_depth)

correct_twist()
```

If the remaining rotation is off-axis, use a different supported approach. A regrasp or another turn needs its own measured outcome before continuing.
