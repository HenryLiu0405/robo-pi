# 05 Choose a grasp that leaves the next operation possible

Work backward from the use pose. Mark the part that must remain free (an aperture, spout, blade or mating face), the distal end's sweep, and the available finger contact surfaces. Choose opposing contacts that leave space for both the next motion and finger withdrawal. A side grasp can keep a top surface free but adds a larger moment if it is far from the mass centre.

Check the approach, carry and use orientations with the same hand and payload offset. If the use pose is unreachable, change the approach side or stage a supported regrasp before lifting. After closing, perform a short lift with clear space underneath. Inspect whether both the object and its functional end moved with the hand. If the object tips in the fingers, lower it and shift the contact pair toward the loaded side.

## Test the grasp under load

Keep the jaw command and wrist orientation fixed for a small lift. Select two separated patches on the object, one on its functional end. Bind `before` to the saved pre-lift RGB-D receipt. Use the [surface patch reader](../perception-localization/03-measure-a-feature.md#track-distinct-surface-patches), a measured unit up-vector and limits derived from tracking noise and allowable tilt. Prepare native rows for the lift, a short carry in clear space and lowering to the original support while keeping the grasp closed.

```python
# Feedback cell
p0 = surface_centres(robot, before, camera, bands, patch_pixels)
if p0 is None:
    if before.images:
        show(before.images[0])
elif not before.feedback.get("done"):
    lift = robot.submit(action_type, lift_row, cameras=[camera], depth=True)
    if lift.status == "completed" and not lift.feedback.get("done"):
        p1 = surface_centres(robot, lift, camera, bands, patch_pixels)
        if p1 is None:
            if lift.images:
                show(lift.images[0])
        else:
            axis0, axis1 = p0[1] - p0[0], p1[1] - p1[0]
            scale = np.linalg.norm(axis0) * np.linalg.norm(axis1)
            if scale > 0:
                tilt = np.arccos(np.clip(axis0 @ axis1 / scale, -1, 1))
                both_rose = np.min((p1 - p0) @ up) > min_rise_m
                row = carry_row if both_rose and tilt <= tilt_limit_rad else lower_row
                robot.submit(action_type, row, cameras=[camera])
            elif lift.images:
                show(lift.images[0])
```
