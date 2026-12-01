# 26 Fold flexible material and reacquire its corners

Locate the intended layer, moving corner, destination, fold axis and support plane from the current view. Track a second landmark on the moving edge. In plane coordinates, reflect the moving point across the measured crease to initialize a placement target.

```python
import numpy as np

def reflected_corner(point, crease_start, crease_end):
    d = np.subtract(crease_end, crease_start)
    u = d / np.linalg.norm(d)  # use two distinct points on the crease
    foot = crease_start + u * np.dot(np.subtract(point, crease_start), u)
    return 2 * foot - point
```

Lift just enough to see which edge follows. Move the edge across the crease and lower it onto the support. Inspect both corners and the fold line after releasing tension. If multiple layers rise together, set them down and approach an exposed edge. If one corner lands while the other trails, relocate the trailing edge from the new image and adjust it locally. Re-detect landmarks before the next fold.

Load [the surface reader](../perception-localization/03-measure-a-feature.md#track-distinct-surface-patches). In a fixed world frame track three distinct patches in order: the grasped corner, another point on its moving edge, and an exposed point on the layer that should stay down. Bind `before` to the last RGB-D capture, measure the crease on the support, and prepare a small lift and a set-down row with the same grip. Use a lift threshold above depth noise.

```python
# Feedback cell
rest = surface_centres(robot, before, camera, bands)
if rest is None or before.feedback.get("done"):
    if before.images:
        show(before.images[0])
else:
    lift = robot.submit("ee_pose", lift_row, cameras=[camera], depth=True)
    raised = surface_centres(robot, lift, camera, bands)
    if raised is None or lift.feedback.get("done"):
        if lift.status == "completed" and lift.images:
            show(lift.images[0])
    else:
        corner_rise, edge_rise, lower_rise = (raised - rest) @ up
        if lower_rise >= lift_threshold_m:
            unload = robot.submit("ee_pose", set_down_row, cameras=[camera], depth=True)
        elif min(corner_rise, edge_rise) >= lift_threshold_m:
            folded = reflected_corner(rest[0], crease_start, crease_end)
            travel = folded - rest[0]
            distance = np.linalg.norm(travel)
            if distance > in_plane_tolerance_m:
                row = lift_row.copy()
                row[xyz_cols] += travel * min(1, fold_increment_m / distance)
                transfer = robot.submit("ee_pose", row, cameras=[camera], depth=True)
        elif lift.images:
            show(lift.images[0])
```

Here the crease is on the original layer plane. The transfer preserves lift height and the grasp; confirm that the tracked edge follows before continuing the fold.
