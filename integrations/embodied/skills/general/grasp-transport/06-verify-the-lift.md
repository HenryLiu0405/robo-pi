# 06 Distinguish an empty grasp from slip

Keep comparable measurements before and after a short lift. Track the gripper and at least one landmark on the payload in a common frame. For a long board track both ends. Choose a lift large enough to see above measurement noise and small enough that an unheld end can be put back on its support.

```python
import numpy as np

def follow_residuals(points_before, points_after, hand_displacement):
    # Short translation with the hand orientation held constant.
    return np.linalg.norm((points_after - points_before) - hand_displacement, axis=1)
```

If the hand rose and the payload stayed, open near support and change the grasp point or approach direction. If the body initially followed and the hand-to-object offset then drifted, re-seat the load and improve the contact pair. If one end follows while the other stays down, lower and adjust the load distribution before transporting. Separate an occluded landmark from a stationary one by changing the view. Gripper closure alone cannot distinguish these cases.

## Compare the hand and payload on the same two captures

Bind `before` to the pre-lift RGB-D receipt. Choose reported TCP XYZ fields in the same metric world frame as the [surface patch reader](../perception-localization/03-measure-a-feature.md#track-distinct-surface-patches), and supply bands on the payload. Keep the wrist orientation fixed. Prepare a small lift, a short carry and a controlled return to support in public native units. With less hand travel than measurement noise, inspect before sending more motion.

```python
def tcp_at(receipt, fields):
    state = robot.read_proprioception(observation=receipt.observation_id)["value"]
    measured = dict(zip(state.get("layout", []), state.get("values", [])))
    xyz = np.asarray([measured.get(name, np.nan) for name in fields], dtype=float)
    return xyz if np.isfinite(xyz).all() else None
```

```python
# Feedback cell
old = surface_centres(robot, before, camera, bands, patch_pixels)
hand0 = tcp_at(before, tcp_fields) if before.observation_id else None
if old is None or hand0 is None:
    if before.images:
        show(before.images[0])
elif not before.feedback.get("done"):
    lift = robot.submit(action_type, lift_row, cameras=[camera], depth=True)
    if lift.status == "completed" and not lift.feedback.get("done"):
        new = surface_centres(robot, lift, camera, bands, patch_pixels)
        hand1 = tcp_at(lift, tcp_fields)
        if new is None or hand1 is None or (hand1 - hand0) @ up <= min_rise_m:
            if lift.images:
                show(lift.images[0])
        else:
            errors = follow_residuals(old, new, hand1 - hand0)
            row = carry_row if np.max(errors) <= slip_limit_m else lower_row
            robot.submit(action_type, row, cameras=[camera])
```
