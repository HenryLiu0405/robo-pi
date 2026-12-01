# 17 Move a drawer or rack along its rail

Localize the moving front and an adjacent fixed frame edge. Estimate the translation direction from rails, cabinet depth or two observed front positions. Stand outside the swept volume while maintaining reach at the far position. Grasp the moving handle or rack crossbar and begin along that axis.

Measure displacement relative to the fixed frame after a short pull/push. If the hand moved but the front stayed, adjust contact; if the front skewed, centre the pull and remove sideways force. A rack blocked by a partially open door needs that obstruction cleared first. At full opening or closing, check the gap or stop position after unloading so handle travel alone does not count as drawer travel.

With captured points expressed in the same oriented frame, subtract camera or cabinet translation using the adjacent fixed edge.

```python
def rail_travel(front_before, frame_before, front_after, frame_after, rail_unit):
    return ((front_after - frame_after) - (front_before - frame_before)) @ rail_unit
```

Track a front patch, fixed frame patch, and wrist patch in this order with [the bound RGB-D reader](../perception-localization/03-measure-a-feature.md). From the pre-pull observation, keep their positions, the fixed-orientation offset `mark_to_tcp` from wrist patch to TCP, and the required remaining travel `goal_m`. Orient unit `rail_unit` toward the desired travel. The short pull and re-contact waypoint are complete absolute world-frame `ee_pose` rows, with `xyz` selecting their translation channels. The re-contact waypoint unloads and approaches the handle along a verified clear path.

```python
# Feedback cell
pull = robot.submit("ee_pose", pull_row, cameras=[camera], depth=True)
if pull.status == "completed" and not pull.feedback.get("done"):
    points = surface_centres(robot, pull, camera, bands)
    if points is None:
        side = robot.observe(cameras=[side_camera], depth=True)
        if side.images:
            show(side.images[0])
    else:
        front, frame, wrist = points
        progress = rail_travel(front_before, frame_before, front, frame, rail_unit)
        hand_progress = rail_travel(wrist_before, frame_before, wrist, frame, rail_unit)
        remaining = goal_m - progress
        if progress > noise_m and remaining > stop_margin_m:
            advance = np.array(pull_row, dtype=float, copy=True)
            advance[xyz] = wrist + mark_to_tcp + min(max_step_m, remaining) * rail_unit
            follow = robot.submit("ee_pose", advance, cameras=[camera], depth=True)
        elif abs(progress) <= noise_m and hand_progress > noise_m:
            follow = robot.submit("ee_pose", recontact_row, cameras=[camera], depth=True)
        elif remaining > stop_margin_m and pull.images:
            show(pull.images[0])
```

At the measured goal this cell ends the pull. If the front disappears, it returns the alternate view before issuing another motion.
