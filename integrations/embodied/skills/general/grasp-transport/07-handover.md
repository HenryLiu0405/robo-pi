# 07 Transfer a held object between hands

Choose a handover pose reachable by both hands with room for the receiver to approach an unoccupied surface and for the donor to retract. For a keyed part, choose the receiver's grasp so its remaining wrist range permits the intended turn. Estimate the held feature relative to the donor at the handover pose.

The donor supports the load while the receiver closes. Check receiver aperture/contact if available, and partially unload the donor over a nearby support. Observe whether the payload stays with the receiver during a small separating motion. Then open and clear the donor. If the receiver closes on air, keep the donor in place and change the receiver approach. If both grips twist the part in opposite directions, stop separating, unload onto a surface and regrasp from that known pose.

## Test which hand carries the load

With the donor still able to catch the load above support, bind the last RGB-D receipt as `before`. Mark distinctive patches on donor, receiver and payload in that order for the [surface patch reader](../perception-localization/03-measure-a-feature.md#track-distinct-surface-patches). Prepare a small separating probe with the receiver closed. Measure donor travel relative to the receiver and drift of the payload relative to the receiver. Keep orientation fixed to make these short relative translations comparable. Prepare one row that opens the donor and another that returns both hands to the supported handover configuration while retaining the donor grip.

```python
# Feedback cell
start = surface_centres(robot, before, camera, bands, patch_pixels)
if start is None:
    if before.images:
        show(before.images[0])
elif not before.feedback.get("done"):
    probe = robot.submit(action_type, separate_row, cameras=[camera], depth=True)
    if probe.status == "completed" and not probe.feedback.get("done"):
        end = surface_centres(robot, probe, camera, bands, patch_pixels)
        if end is None:
            if probe.images:
                show(probe.images[0])
        else:
            donor, receiver, load = end - start
            test_travel = np.linalg.norm(donor - receiver)
            drift = np.linalg.norm(load - receiver)
            if test_travel > min_separation_m:
                row = release_donor_row if drift <= retention_tol_m else restore_support_row
                robot.submit(action_type, row, cameras=[camera])
            elif probe.images:
                show(probe.images[0])
```
