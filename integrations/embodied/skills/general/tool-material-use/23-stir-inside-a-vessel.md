# 23 Stir within the vessel boundary

Measure the vessel opening, utensil reach, and the offset to its submerged working end. Pick a depth that engages the contents with clearance from the bottom. Use a path centred on the actual opening in its local plane. Limit the radius by the inner rim, working-end width and measured alignment uncertainty.

```python
import numpy as np

def stir_point(centre, u, v, radius, angle):
    return centre + radius * (np.cos(angle) * u + np.sin(angle) * v)
```

Here `u` and `v` are perpendicular unit vectors in the stirring plane. Observe contents moving relative to the vessel after an arc. If only the handle circles above the contents, increase immersion. If the vessel shifts or the shaft contacts the rim, reduce radius, correct centring or support the vessel. On exit, lift the utensil clear before carrying it sideways.

With a fixed utensil orientation, identify opposite rim patches and an above-liquid shaft patch in [the calibrated view](../perception-localization/03-measure-a-feature.md#track-distinct-surface-patches). Calibrate `shaft_to_tip` and `wrist_to_tip` in world metres at that orientation. Set a safe working depth from the measured bottom clearance, a radial margin including utensil width, and a short next arc angle. The liquid can hide the working end; this estimate assumes the grip has held.

```python
# Feedback cell
arc = robot.submit("ee_pose", arc_row, cameras=[camera], depth=True)
points = surface_centres(robot, arc, camera, bands)
if points is None or arc.feedback.get("done"):
    if arc.status == "completed" and arc.images:
        show(arc.images[0])
else:
    rim_a, rim_b, shaft = points
    centre = (rim_a + rim_b) / 2
    tip = shaft + shaft_to_tip
    safe_radius = np.linalg.norm(rim_b - rim_a) / 2 - radial_margin_m
    depth = (centre - tip) @ up
    offset = tip - centre + depth * up
    if safe_radius <= 0:
        show(arc.images[0])
    else:
        if np.linalg.norm(offset) > safe_radius:
            goal = centre + offset * safe_radius / np.linalg.norm(offset) - depth * up
        elif depth < working_depth_m - depth_tolerance_m:
            goal = tip - min(lower_increment_m, working_depth_m - depth) * up
        else:
            goal = stir_point(centre, plane_u, plane_v, min(radius_m, safe_radius), next_angle) - working_depth_m * up
        row = arc_row.copy()
        row[xyz_cols] = goal - wrist_to_tip
        next_arc = robot.submit("ee_pose", row, cameras=[camera], depth=True)
```
