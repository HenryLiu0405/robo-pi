# 03 Measure the functional geometry

Name the feature that will make contact. For a peg, measure its tip and another point on its shaft. For a support, measure the contact patches. For an opening, measure solid rim points distributed around the aperture and locate its centre in the image. An empty hole's centre pixel can see a background surface far behind the part.

For a visible surface with valid z-depth, use `robot.pixel_to_world(...)` with the saved `observation`, its `camera`, and full-frame `pixels=[[x, y]]`. Check `valid` and the output `frame` before using the point.

When exposed, `ground_feature` can return a zoomed crop and its `view_ref`. Annotate that view, carry its reference, and request `geometry.kind="opening"` with solid boundary support. Read the returned validity and original-frame coordinates. A box around the rim only bounds a search. If part of the rim is hidden or the rays skim its plane, obtain an oblique second view with the same object still in place. Use the size/clearance of the mating feature to decide whether the estimate is already precise enough for an observable approach.

Build the annotation from a single crop after inspecting it. Pass the resulting dictionary to the feature tool exposed by the session.

```python
def opening_query(view_ref, centre_px, solid_rim_pixels):
    return dict(view_ref=view_ref, points=[centre_px], boundary=solid_rim_pixels,
                segment=False, geometry={"kind": "opening"})
```

## Measure with two RGB views

When two views would improve a 3D measurement, choose a pair from `robot.robot_spec()["value"].get("stereo_camera_pairs", [])` if listed. Otherwise choose two public cameras whose calibration for the capture is known in a shared metric frame. Request them together with `capture = robot.observe(cameras=[left, right], depth=False, video="none")`. Mark the same physical landmarks in the same order as `[x, y]` pixels in each full frame. For example, mark a peg tip first and the same sharp feature on its shaft second in both images.

When `stereo_triangulate` is registered, prefer the tool. Use the `observation` ID from the capture and the pixel lists you just marked.

```python
query = dict(observation=capture.observation_id, left_camera=left, right_camera=right,
             left_pixels=[tip_left, shaft_left], right_pixels=[tip_right, shaft_right])
measurement = robot.stereo_triangulate(**query)["value"]
```

If the tool is unavailable, use the Python function with both calibrations from the same saved capture. Copy each verified camera pose into `poses_at_capture`, keyed by camera name, as `{"extrinsic_cv": matrix}` or `{"cam2world_gl": matrix}`. Use the metadata exported by `save_observation` or the last pose in a captured `extrinsic_cv/<camera>` array for a wrist camera's capture-time pose. Leave the stereo estimate unavailable if only the wrist's startup or mount pose is available.

```python
from pi_embodied.geometry import stereo_triangulate

calibrations = [
    {"intrinsic_cv": capture.receipt["resources"][f"image/{camera}"]["calibration"]["intrinsic_cv"],
     **poses_at_capture[camera]}
    for camera in (left, right)
]
measurement = stereo_triangulate(left_pixels, right_pixels, *calibrations, frame=shared_frame)
```

Check `valid` for each point and read `reasons` when a point is rejected. Check both `reprojection_error_px` values for accepted points. Remeasure ambiguous matches or points with low disparity. Read `frame` before comparing the points to other coordinates. The published rig calibration uses the reference pose named in the result.

## Track distinct surface patches

After visually verifying distinctive solid patches, record one RGB band per patch as a pair of lower and upper RGB triplets. Choose `min_pixels` for the smallest patch you can resolve. For a short motion that keeps the same surfaces visible, this reader returns one world point per band, in the order you supplied. Verify visually again if the contour, lighting or visible face changes. For similar patches track a separate spatial region or use the stereo procedure above.

```python
import numpy as np

def surface_centres(robot, receipt, camera, bands, min_pixels=3):
    if receipt.status != "completed" or not receipt.observation_id or len(bands) == 0:
        return None
    points = []
    for lo, hi in bands:
        reply = robot.fit_geometry(kind="components", observation=receipt.observation_id,
                                   camera=camera, rgb_min=lo, rgb_max=hi, min_pixels=min_pixels)
        regions = reply["value"].get("components", [])
        if len(regions) != 1:
            return None
        patch = regions[0]
        if (patch.get("frame") != "world" or patch.get("units") != "m"
                or patch.get("valid_depth_pixels", 0) < max(min_pixels, 0.75 * patch["count"])):
            return None
        points.append(patch["centre"])
    return np.asarray(points)
```

For a surface point, keep the arm, scene and camera fixed after marking `uv`. Supply the last measured TCP position, the world-frame pre-contact offset, a maximum approach distance, and a full native Cartesian row with the current grasp and orientation. Identify its three world XYZ columns from the declared layout. If the previous action already returned RGB-D of the marked surface, use its receipt as `capture` and skip the observation call. The Cartesian branch needs a checked approach corridor and absolute world-frame position targets.

```python
# Feedback cell
capture = robot.observe(cameras=[camera], depth=True)
if capture.status == "completed" and not capture.feedback.get("done"):
    reply = robot.pixel_to_world(observation=capture.observation_id, camera=camera, pixels=[uv])
    value = reply["value"]
    if value.get("valid") == [True] and value.get("frame") == "world" and value.get("units") == "m":
        offset = np.asarray(value["points"][0]) + stand_off_world - measured_tcp_world
        length = np.linalg.norm(offset)
        if length > position_tolerance_m:
            row = np.array(pose_row, dtype=float)
            row[list(xyz_columns)] = measured_tcp_world + offset * min(1.0, max_approach_m / length)
            robot.submit("ee_pose", row, cameras=[camera])
    else:
        alternate = robot.observe(cameras=[oblique])
        if alternate.images:
            show(alternate.images[0])
```
