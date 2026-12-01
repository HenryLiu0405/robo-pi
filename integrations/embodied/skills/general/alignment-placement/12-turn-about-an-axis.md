# 12 Rotate without losing the thread or key

Identify the axis and rotation sense from the public task/interface and visible geometry. Check seating before turning. Use an object landmark to measure rotation about the axis and another reading for axial motion. A wrist roll around an offset axis can pry the part out.

Apply a turning segment within the hand's remaining rotation. Compare the object's landmark angle before and after. For a thread, check for axial advance consistent with the turn. If wrist angle changes but the object does not rotate, unload torque and change contact on the flats. If the part tilts or backs out, withdraw enough to reseat squarely. At a wrist limit, maintain support, release/re-index the grasp and continue from the **measured** angle. Count accumulated part rotation, excluding wrist repositioning.

Use successive object directions projected into the common plane normal to the axis. Choose an observable segment short enough to distinguish the sign and number of turns.

```python
import numpy as np

def signed_turn(before, after, axis_unit):
    return np.arctan2(np.dot(axis_unit, np.cross(before, after)), np.dot(before, after))
```

Use a short turn about a fixed, measured axis. In one pre-turn observation, record the directions from its centre to a part mark and a wrist mark, projected into the plane normal to `axis_unit`. Choose distinct patches for those same two marks in the [surface-centre reader](../perception-localization/03-measure-a-feature.md). The first row requests a positive turn. Prepare a further increment of `next_increment_rad` within the wrist range and an unload/re-index row for the supported workpiece. Keep the desired rotation still outstanding before the probe as `remaining_before_rad`.

```python
# Feedback cell
turn = robot.submit("ee_pose", turn_row, cameras=[camera], depth=True)
if turn.status == "completed" and not turn.feedback.get("done"):
    marks = surface_centres(robot, turn, camera, bands)
    if marks is not None:
        radii = marks - axis_centre
        planar = radii - np.outer(radii @ axis_unit, axis_unit)
        if np.min(np.linalg.norm(planar, axis=1)) <= mark_uncertainty_m:
            marks = None
    if marks is None:
        if turn.images:
            show(turn.images[0])
    else:
        part_angle = signed_turn(part_before, planar[0], axis_unit)
        wrist_angle = signed_turn(wrist_before, planar[1], axis_unit)
        if part_angle > detectable_turn_rad:
            if remaining_before_rad - part_angle >= next_increment_rad:
                follow = robot.submit("ee_pose", next_turn_row, cameras=[camera], depth=True)
        elif wrist_angle > detectable_turn_rad:
            follow = robot.submit("ee_pose", unload_row, cameras=[camera], depth=True)
        elif turn.images:
            show(turn.images[0])
```

Use this angular check for an engaged key or already seated part. For a thread, also establish axial advance before committing a longer turn.
