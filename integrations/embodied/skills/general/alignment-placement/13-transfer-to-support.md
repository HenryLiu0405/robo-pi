# 13 Transfer weight before withdrawing

Measure the receiver's support patches and the payload footprint. For a bridge or board, identify both supporting ends and their elevations. Place the projected centre of mass inside the supported region when that estimate is available. On a long part, keep both ends over their intended patches as you approach.

Lower until movement or load feedback indicates first support. Relax the grip or unload slightly while the hand is still near the part. Compare both end heights, relative tilt and lateral drift before and after unloading. If one end sags, take the weight back and change the span or centring before opening fully. If the object is stable but follows the retracting fingers, change the withdrawal direction to clear neighboring geometry. Check once the hand has actually cleared.

The [two-support lift example](../grasp-transport/08-share-the-load.md) also measures a board during unloading. Compare its signed end-height difference just before and after the fingers withdraw against the intended support slope.

While the fingers can still retake the load, save the two measured endpoint positions `before_ends` over their support patches. Use the same ordered patches in the [bound RGB-D measurement](../perception-localization/03-measure-a-feature.md). `up` is the world unit vertical. Choose drift limits from the remaining support margins and allowed settling. Prepare three full native rows for partial unloading, taking the weight back, and clearing both ends.

```python
# Feedback cell
unload = robot.submit("ee_pose", unload_row, cameras=[camera], depth=True)
if unload.status == "completed" and not unload.feedback.get("done"):
    ends = surface_centres(robot, unload, camera, bands)
    if ends is None:
        if unload.images:
            show(unload.images[0])
    else:
        shift = ends - before_ends
        vertical = shift @ up
        sideways = shift - np.outer(vertical, up)
        stable = (np.max(np.abs(vertical)) <= settle_m
                  and abs(vertical[0] - vertical[1]) <= slope_change_m
                  and np.max(np.linalg.norm(sideways, axis=1)) <= patch_margin_m)
        next_row = withdraw_row if stable else retake_row
        follow = robot.submit("ee_pose", next_row, cameras=[camera], depth=True)
```

Stable endpoints allow the hand to clear. Sag or drift calls for supporting the payload before another positioning attempt.
