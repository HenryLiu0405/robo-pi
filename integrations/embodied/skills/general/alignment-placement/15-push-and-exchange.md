# 15 Push in-plane or exchange occupied positions

Measure footprint, heading and goal on the support plane. For translation, approach the exposed face opposite the desired displacement with a line of action near the footprint centre. For rotation, choose an offset contact with the desired moment sign. Use small contact displacements when friction is unknown.

```python
# Tangent-plane coordinates in a right-handed basis.
def moment_sign(contact_minus_centre, push):
    x, y = contact_minus_centre
    return x * push[1] - y * push[0]
```

Remeasure the object centre and heading after the push. If it rotates during intended translation, move the contact line closer to the centre. If it translates during intended rotation, increase the lateral lever arm or change face. For a swap, record both initial sites and choose a third free support; verify occupancy after each transfer before using the vacated site. Keep the original goal sites even if the moved object's appearance changes.

For a translation trial, record the centre and a distinguishable heading mark before a short push. Set `plane_axes` to the two orthonormal rows of the support-plane basis and express `heading_before` and unit `push_direction` in that plane. Use [the bound RGB-D reader](../perception-localization/03-measure-a-feature.md) on the centre and heading mark after the push. Prepare a step along the same line. For an absolute world-frame `ee_pose` row, set `xyz` to its translation indices and `stand_off` to the world offset from the object's centre to a clear waypoint behind the pushing face. Verify that the retreat corridor is clear.

```python
# Feedback cell
push = robot.submit("ee_pose", push_row, cameras=[camera], depth=True)
if push.status == "completed" and not push.feedback.get("done"):
    marks = surface_centres(robot, push, camera, bands)
    if marks is not None:
        centre, marker = marks
        heading = plane_axes @ (marker - centre)
        if np.linalg.norm(heading) <= mark_uncertainty_m:
            marks = None
    if marks is None:
        if push.images:
            show(push.images[0])
    else:
        yaw = np.arctan2(moment_sign(heading_before, heading), heading_before @ heading)
        travel = push_direction @ (plane_axes @ (centre - centre_before))
        if abs(yaw) > allowed_yaw_rad:
            reapproach = np.array(push_row, dtype=float, copy=True)
            reapproach[xyz] = centre + stand_off
            follow = robot.submit("ee_pose", reapproach, cameras=[camera], depth=True)
        elif travel > detectable_travel_m:
            follow = robot.submit("ee_pose", extend_row, cameras=[camera], depth=True)
        elif push.images:
            show(push.images[0])
```

Choose the extension short enough to remain outside the stopping tolerance. When both translation and rotation are below resolution, inspect contact before spending another push.
