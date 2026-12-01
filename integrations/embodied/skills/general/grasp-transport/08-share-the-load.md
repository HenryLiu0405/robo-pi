# 08 Carry a long part on two supports

Measure the endpoints, the intended carry orientation, and where each hand can contact the part. Select separated contacts on opposite sides of the expected load centre. Command a common object displacement and derive both wrist goals from their measured rigid offsets. Use one observation time for both offsets.

```python
import numpy as np

def end_height_difference(left, right, up):
    return float(np.dot(left - right, up))  # up is the measured frame's unit vertical
```

On a short trial lift, compare each endpoint's vertical motion and the change in height difference. If only one end rose, lower it to the original support and adjust that grasp or add the missing support. If both rose but slope grows, reduce the opposing hand-height error before carrying. At placement, inspect both load paths after unloading the hands. A centred midpoint can coexist with an unsupported end.

## Check both ends of a short lift

Use two distinct endpoint patches, the measured world up-vector and the [surface patch reader](../perception-localization/03-measure-a-feature.md#track-distinct-surface-patches). Bind `before` to the supported pose's RGB-D receipt. Keep fingers closed through the trial. Prepare native rows for a common lift and carry, and a controlled return to the original support. When both ends lift but the slope grows, change the next row using the public Cartesian height offsets of both hands. Supply their XYZ columns only if both are world-frame metric position targets.

```python
# Feedback cell
start = surface_centres(robot, before, camera, bands, patch_pixels)
if start is None:
    if before.images:
        show(before.images[0])
elif not before.feedback.get("done"):
    lift = robot.submit(action_type, lift_row, cameras=[camera], depth=True)
    if lift.status == "completed" and not lift.feedback.get("done"):
        end = surface_centres(robot, lift, camera, bands, patch_pixels)
        if end is None:
            if lift.images:
                show(lift.images[0])
        else:
            rise = (end - start) @ up
            slope_change = end_height_difference(*end, up) - end_height_difference(*start, up)
            if min(rise) <= min_rise_m:
                row = lower_row
            elif abs(slope_change) > level_tol_m:
                row = np.array(lift_row, dtype=float)
                dz = np.clip(slope_change / 2, -max_trim_m, max_trim_m)
                row[list(left_xyz)] -= dz * up
                row[list(right_xyz)] += dz * up
            else:
                row = carry_row
            robot.submit(action_type, row, cameras=[camera])
```
