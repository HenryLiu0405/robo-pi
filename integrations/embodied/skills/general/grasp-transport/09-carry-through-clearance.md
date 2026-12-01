# 09 Move the payload through a narrow passage

Measure the payload's long axis, its offset from the wrist or base, and the passage's narrowest opening. Check the sweep of the outer payload corner during a turn. A path that clears the robot centre can still strike a jamb with a held object. Turn in the open space, align the shorter cross-section with the gap, then translate through while holding orientation.

For a rectangular payload, estimate projected width from its measured in-plane axes and the passage normal. Include the lateral envelope of the gripping hand. Compare the prediction with the image at entry. If the outer end approaches a wall, retreat along the known clear segment and change orientation there. If the object moves relative to the hand while the wall stays clear, re-establish the grasp before recomputing clearance.

For a rectangular footprint, use unit payload axes and the across-gap unit vector in a common frame.

```python
def across_gap(axis_long, axis_short, length, width, across):
    return length * abs(axis_long @ across) + width * abs(axis_short @ across)
```

## Check the loaded envelope at the entrance

Take a short approach stopping outside the narrow opening. Track its two end patches with the [surface patch reader](../perception-localization/03-measure-a-feature.md#track-distinct-surface-patches). Use the fixed gap's measured centre, width and across-gap unit vector in world metres, plus the measured vertical. The example assumes a level rectangular payload, end patches symmetric about its centre and a known hand overhang on either side. Supply a short advance row and a row retracing the last clear segment without changing grip or heading.

```python
# Feedback cell
entry = robot.submit(action_type, approach_row, cameras=[camera], depth=True)
if entry.status == "completed" and not entry.feedback.get("done"):
    ends = surface_centres(robot, entry, camera, bands, patch_pixels)
    if ends is None:
        if entry.images:
            show(entry.images[0])
    else:
        axis = ends[1] - ends[0]
        horizontal = axis - up * (axis @ up)
        if np.linalg.norm(horizontal) > min_axis_m and abs(axis @ up) <= level_tol_m:
            long_axis = horizontal / np.linalg.norm(horizontal)
            short_axis = np.cross(up, long_axis)
            envelope = across_gap(long_axis, short_axis, length_m, width_m, across)
            offset = abs((ends.mean(axis=0) - gap_centre) @ across)
            clearance = (gap_width_m - envelope) / 2 - offset - hand_overhang_m
            row = advance_row if clearance >= reserve_m else retreat_row
            robot.submit(action_type, row, cameras=[camera])
        elif entry.images:
            show(entry.images[0])
```
