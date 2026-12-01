# 32 Clear an obstacle and establish the landing support

Measure the obstacle's near edge, height, far edge, landing area, and approach direction in a common frame. Locate both feet and the currently loaded side. Select an approach that leaves enough room to place the leading foot beyond the far edge while the trailing foot still supports the body.

Lift the leading foot along a path that clears the measured top. Inspect toe and heel clearance, actual forward progress, and touchdown. Transfer weight only when the landing location and support response allow it. If the foot clips the near edge, revise lift timing or the approach distance. If it clears but lands short, change placement or approach geometry. If the far foot skids during transfer, re-establish support before advancing the trailing leg. When the landing surface is hidden, change viewpoint or take a supported approach step to reveal it.

For a horizontal obstacle top, express each visible foot landmark and a point on that top in one calibrated frame.

```python
def swing_clearance(toe, heel, obstacle_top, up_unit):
    return min((toe - obstacle_top) @ up_unit, (heel - obstacle_top) @ up_unit)
```

Use that height margin while the foot is actually crossing the obstacle. Check horizontal clearance separately.

## Check the crossing sample

Use the [executed sample and unique patch helpers](31-adjust-the-step.md#read-an-executed-segment). Select distinguishable solid patches on the toe, heel, and far lip of the obstacle. Bind their verified RGB bands to those names. In a public depth camera, use the valid measured centre; with two synchronized RGB cameras, match each unique patch in both images and triangulate. Select cameras and the shared frame from the current spec. Tune colours and measurement noise on a saved view before moving.

```python
def marker_points(result, cameras, bands, frame):
    matched = [[unique_patch(result, cam, band) for band in bands] for cam in cameras]
    if len(matched) not in (1, 2) or any(p is None for view in matched for p in view):
        return None
    if len(cameras) == 1:
        if any(p.get("frame") != frame or p.get("units") != "m" or "centre" not in p for p in matched[0]):
            return None
        return np.asarray([p["centre"] for p in matched[0]])
    left, right = [[p["pixel_centre"] for p in view] for view in matched]
    stereo = robot.stereo_triangulate(observation=result.observation_id, left_camera=cameras[0],
                                      right_camera=cameras[1], left_pixels=left, right_pixels=right)["value"]
    if stereo.get("frame") == frame and stereo.get("valid") == [True] * len(bands):
        return np.asarray(stereo["points"])
```

The example applies during crossing while the trailing foot supports the body. Supply a unit up axis and a horizontal forward axis in the measured frame, the two clearance margins, and reachable native swing rows. The top lip is the reference for both height and horizontal clearance.

```python
# Feedback cell
import numpy as np

with_depth = len(cameras) == 1
swing = robot.submit("joint_position", crossing_row, cameras=cameras, depth=with_depth)
seen = executed_sample(swing, cameras, depth=with_depth)
if seen:
    points = marker_points(seen, cameras, [toe_band, heel_band, lip_band], frame)
    if points is None:
        if seen.images:
            show(seen.images[0])
    else:
        toe, heel, lip = points
        beyond = min((toe - lip) @ forward_axis, (heel - lip) @ forward_axis)
        if beyond >= far_margin_m:
            row = lower_for_touchdown
        elif swing_clearance(toe, heel, lip, up_axis) < height_margin_m:
            row = raise_swing
        else:
            row = advance_swing
        robot.submit("joint_position", row, cameras=cameras, depth=with_depth)
```

Lowering into the verified landing area leaves weight on the old support. Use the subsequent touchdown and load response to decide when to transfer weight.
