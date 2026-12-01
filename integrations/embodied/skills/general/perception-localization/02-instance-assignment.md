# 02 Keep object identities through a move

Record each visible instance once with its observation, appearance, pose in a common frame and occupied support. Assign destinations using the task's public rule. For similar objects, preserve their initial source positions before picking the first one. An empty source plus a matching arrival is stronger evidence of transfer than two matching current detections.

Associate new detections to existing IDs one-to-one. Exclude pairs that disagree on a visible distinguishing feature or require motion inconsistent with the last action. If two assignments remain plausible, use a view that separates the objects or manipulate one distinguishable instance and observe which one moved. Mark a transfer complete only after checking its destination. Count a cluster with unresolved occlusion as unresolved and retain previously confirmed instances.

## Decide which source to inspect

For two similar instances seen by a fixed overview camera, store their last full-frame pixel centres in ID order as `prior_px`. Predict them through the last action before using this gate. Identify the two supports in the same image by a vertical line at `split_x`. Set `detail_views` to the two public cameras that distinguish the respective supports and `separating_view` to a view useful when association fails. Calibrate the motion gate and assignment margin in pixels.

```python
# Feedback cell
capture = robot.observe(cameras=[overview], depth=False)
if capture.status == "completed" and not capture.feedback.get("done"):
    fit = robot.fit_geometry(kind="components", observation=capture.observation_id,
                             camera=overview, rgb_min=lo, rgb_max=hi, min_pixels=patch_pixels)
    pixels = np.array([r["pixel_centre"] for r in fit["value"].get("components", [])])
    chosen = separating_view
    if len(pixels) == 2:
        costs = [np.linalg.norm(order - prior_px, axis=1) for order in (pixels, pixels[::-1])]
        winner = int(costs[1].sum() < costs[0].sum())
        if costs[winner].max() <= motion_gate_px and abs(costs[1].sum() - costs[0].sum()) > margin_px:
            assigned = (pixels, pixels[::-1])[winner]
            chosen = detail_views[int(assigned[wanted_id, 0] >= split_x)]
    detail = robot.observe(cameras=[chosen])
    if detail.images:
        show(detail.images[0])
```

A tie changes the requested view and leaves the IDs unresolved. The cell ends with the selected frame so you can verify the assignment before contact.
