# 14 Orient a part to fit a slot or container

Measure the mouth or rim, the inner axis, occupied volume, and the payload cross-section including fingers. For nesting, identify which rim should seat on which support. Try possible orientations at the mouth before committing to depth. Where a container sits below a lip or cover, keep space for releasing and withdrawing the hand.

Move through the narrowest cross-section along the free axis. Monitor changes in object pose and clearance on opposing sides. Early contact on one side calls for backing out and correcting yaw or lateral offset. Symmetric contact at the expected seating depth may be the intended support; unload slightly and check. If an earlier item obstructs the path, move it to a verified free part of the container or select another order. Maintain object and destination IDs across the rearrangement.

For a rectangular part, evaluate the [projected-width example](../grasp-transport/09-carry-through-clearance.md) across each constrained axis at the mouth. A smaller cross-section can still fail deeper in an occupied container.

At the mouth, track the left wall, left payload edge, right payload edge and right wall in that order. Use [the RGB-D patch reader](../perception-localization/03-measure-a-feature.md), with known corrections for patch centres inset from the physical edges included in the required margins. Express the across-gap unit vector `across` from left to right in world coordinates. Select a short move into a previously inspected free section and a withdrawal along the verified entry path. Keep the grip throughout.

```python
# Feedback cell
entry = robot.submit("ee_pose", entry_row, cameras=[camera], depth=True)
if entry.status == "completed" and not entry.feedback.get("done"):
    marks = surface_centres(robot, entry, camera, bands)
    if marks is None:
        if entry.images:
            show(entry.images[0])
    else:
        wall_l, part_l, part_r, wall_r = marks
        left_gap = (part_l - wall_l) @ across
        right_gap = (wall_r - part_r) @ across
        room = left_gap > left_margin_m and right_gap > right_margin_m
        next_row = deeper_row if room else back_out_row
        follow = robot.submit("ee_pose", next_row, cameras=[camera], depth=True)
```

Include finger overhang and measurement uncertainty in each margin. A failed side clearance calls for re-centring or changing the orientation after backing out.
