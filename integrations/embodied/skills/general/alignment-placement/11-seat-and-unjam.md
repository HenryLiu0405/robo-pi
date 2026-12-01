# 11 Engage an opening and recover from a jam

Measure the entrance, insertion axis, lateral clearance and the solid geometry around the opening. Put the functional point on the approach side. Align the axes, correct the perpendicular offset, then make an axial motion you can observe. For a handle going onto a peg, the useful event is the tip crossing the handle plane while inside the aperture.

```python
import numpy as np

def alignment_error(tip, centre, axis):
    axis = np.asarray(axis) / np.linalg.norm(axis)
    delta = np.asarray(tip) - centre
    axial = float(delta @ axis)
    return axial, delta - axial * axis
```

Compare signed depth and transverse error with the measured aperture at successive observations. Before crossing, a blocked motion with lateral error calls for withdrawing to clearance and realigning. After visible crossing, body contact with a backing plate calls for relieving that contact while preserving engagement. When the object is supported, unload and check that it stays engaged before withdrawing the hand. If crossing is ambiguous from one view, inspect the side of the feature rather than pushing farther.

For a straight insertion, identify **tip and two opposite solid rim landmarks** suitable for the [surface-centre reader](../perception-localization/03-measure-a-feature.md). Their midpoint locates the opening in this example. Bind the world-frame absolute `ee_pose` translation indices as `xyz`, and use a unit `into` vector pointing into the entrance. Measure the fixed-orientation `tip_to_tcp` offset on the held part. Set usable `clearance_m` after subtracting tip radius and measurement uncertainty. The input rows preserve grasp and orientation. `withdraw_row` retraces the current approach to clearance.

```python
# Feedback cell
probe = robot.submit("ee_pose", probe_row, cameras=[camera], depth=True)
if probe.status == "completed" and not probe.feedback.get("done"):
    points = surface_centres(robot, probe, camera, bands)
    if points is None:
        side = robot.observe(cameras=[side_camera], depth=True)
        if side.images:
            show(side.images[0])
    else:
        tip, rim_a, rim_b = points
        depth_m, lateral = alignment_error(tip, (rim_a + rim_b) / 2, into)
        if np.linalg.norm(lateral) > clearance_m and depth_m >= 0:
            # The tip may already be engaged. Resolve which side of the rim is bearing load.
            side = robot.observe(cameras=[side_camera], depth=True)
            if side.images:
                show(side.images[0])
        elif np.linalg.norm(lateral) > clearance_m:
            # Correct the sideways error only after withdrawing from the rim.
            follow = robot.submit("ee_pose", withdraw_row, cameras=[camera], depth=True)
        elif depth_m < seating_depth_m:
            advance = np.array(probe_row, dtype=float, copy=True)
            advance[xyz] = tip + tip_to_tcp + min(axial_step_m, seating_depth_m - depth_m) * into
            follow = robot.submit("ee_pose", advance, cameras=[camera], depth=True)
```

At the intended depth, leave the hand in place for the support check. Apply this example to the approach or shallow engagement where an axial retreat is clear.
