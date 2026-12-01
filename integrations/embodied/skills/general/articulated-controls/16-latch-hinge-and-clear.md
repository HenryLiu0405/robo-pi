# 16 Unlatch and follow a hinge

Identify the moving leaf, frame, hinge side and handle or latch in the same observation. Determine whether the latch needs a turn, depression or slide before the leaf moves. If possible, test the latch at a clear handle pose and look for the seam opening. Plan the door's sweep with enough space for the body and hand.

Pull or push tangentially around the hinge. In a plane normal to the hinge, a local tangent is the cross product of the hinge-axis unit vector and the handle's radial offset. Reverse its sign if that tangent closes the door. Recompute from the handle's actual position after each segment. A moving handle on a stationary leaf suggests the latch or grip needs attention. A moving leaf with rising resistance near an obstruction calls for changing body placement. Before passing through, check actual clearance and whether the leaf swings back.

For a small displacement from the current radius, expressed in the measured hinge frame:

```python
import numpy as np

def hinge_displacement(axis_unit, hinge_to_handle, signed_angle_rad):
    return np.cross(axis_unit, hinge_to_handle) * signed_angle_rad
```

Try a short latch-and-open motion, stopping well before the sweep limit. Use [the surface-centre reader](../perception-localization/03-measure-a-feature.md) on the leaf edge, adjacent fixed edge and handle. Record those three world points before moving. `opening_normal` points away from the closed frame. Use an absolute world-frame `ee_pose` row with the held grip, its `xyz` translation indices, a verified world offset `handle_to_tcp` for the contact, and a small signed angle that opens the leaf.

```python
# Feedback cell
pull = robot.submit("ee_pose", probe_row, cameras=[camera], depth=True)
if pull.status == "completed" and not pull.feedback.get("done"):
    points = surface_centres(robot, pull, camera, bands)
    if points is None:
        if pull.images:
            show(pull.images[0])
    else:
        leaf, frame, handle = points
        opening = ((leaf - frame) - (leaf_before - frame_before)) @ opening_normal
        handle_motion = (handle - frame) - (handle_before - frame_before)
        if opening > seam_noise_m:
            tangent_row = np.array(probe_row, dtype=float, copy=True)
            tangent = hinge_displacement(hinge_axis, handle - hinge_centre, angle_step_rad)
            tangent_row[xyz] = handle + handle_to_tcp + tangent
            follow = robot.submit("ee_pose", tangent_row, cameras=[camera], depth=True)
        elif abs(opening) <= seam_noise_m and np.linalg.norm(handle_motion) > handle_noise_m:
            follow = robot.submit("ee_pose", unload_latch_row, cameras=[camera], depth=True)
        elif pull.images:
            show(pull.images[0])
```

The handle-only branch takes tension off the leaf so the latch can be seated and tried again. A stable seam and an apparently stationary handle require a closer look at the contact.
