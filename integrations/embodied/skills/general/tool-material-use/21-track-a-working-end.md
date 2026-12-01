# 21 Control the working end of a tool

Identify the usable end and measure its offset and direction relative to the grip. Choose a handle grasp that leaves room for the working end to touch and move. Position the wrist from the desired tip pose as in [held-feature targeting](../alignment-placement/10-target-the-held-feature.md). For a long implement, check clearance along the shaft too.

Touch down at an observable location. Watch for contact at the tip, deflection or a local change in the workpiece. If the grip moves but the tip stalls, inspect grip slip and tool orientation. If the wrong part touches first, change the pitch or roll while preserving the intended tip location. Re-estimate the offset after regrasping before replaying a stroke.

For a short tangential test stroke, identify patches at the working tip and grip and load [the surface reader](../perception-localization/03-measure-a-feature.md#track-distinct-surface-patches). Use a recent bound `before` observation with both patches in view, a unit stroke direction, a travel threshold above tracking noise, and a measured surface-height tolerance. Prepare native EE rows for the test stroke, a continuation, and unloading the tip for realignment. This check applies where tip travel and height are visible; an occluded tip needs another view.

```python
# Feedback cell
start = surface_centres(robot, before, camera, bands)
if start is None or before.feedback.get("done"):
    if before.images:
        show(before.images[0])
else:
    stroke = robot.submit("ee_pose", test_stroke, cameras=[camera], depth=True)
    end = surface_centres(robot, stroke, camera, bands)
    if end is not None and not stroke.feedback.get("done"):
        tip_advance, grip_advance = (end - start) @ tangent
        tip_gap = (end[0] - surface_point) @ normal
        if tip_advance >= min_travel_m and abs(tip_gap) <= surface_tolerance_m:
            follow = robot.submit("ee_pose", continue_row, cameras=[camera], depth=True)
        elif grip_advance >= min_travel_m or abs(tip_gap) > surface_tolerance_m:
            unload = robot.submit("ee_pose", backoff_row, cameras=[camera], depth=True)
        elif stroke.images:
            show(stroke.images[0])
    elif stroke.status == "completed" and stroke.images:
        show(stroke.images[0])
```
