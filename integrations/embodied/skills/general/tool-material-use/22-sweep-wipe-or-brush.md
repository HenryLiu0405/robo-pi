# 22 Cover a surface with contact strokes

Measure the patch to treat, surface normal, tool footprint, and any receptacle edge. For wiping, cover adjacent strips; for sweeping, direct loose material toward the collector mouth. Pick a tangent direction that keeps the tool's working face in contact and leaves room for returning above the surface.

Estimate a strip spacing smaller than the measured effective footprint so adjacent contact traces overlap. Inspect a strip after the first pass. A visible streak outside the contact patch calls for lateral realignment. A patch missed under a tilted tool calls for a change in angle or support. If material piles against a collector lip, align the mouth flush with the surface and approach along its opening. Lift the tool on the return stroke when dragging backward would undo the work.

Express endpoints in the surface frame. From the second stroke onward, use the verified footprint width and desired overlap in the same length units.

```python
def next_strip(start, end, cross_track_unit, footprint_width, overlap):
    offset = (footprint_width - overlap) * cross_track_unit
    return start + offset, end + offset
```

For a fixed camera, select a patch wholly inside the test strip and a stationary registration mark. Sample the residue's RGB bounds and the mark's appearance first. Use this measurement only while the patch is unobstructed and the foreground colour distinguishes residue from the tool and surface. Supply the surface-frame endpoints as world-metre coordinates, a unit cross-track direction and normal, and the native EE translation indices. Keep the orientation and grip columns of `stroke_row`.

```python
# Feedback cell
from PIL import Image

stroke = robot.submit("ee_pose", stroke_row, cameras=[camera])
if stroke.status == "completed" and stroke.images and not stroke.feedback.get("done"):
    view = stroke.images[0]
    with Image.open(view["path"]) as picture:
        rgb = np.asarray(picture.convert("RGB"), dtype=float)
    x0, y0, x1, y1 = patch_box
    patch = rgb[y0:y1, x0:x1]
    gx, gy = registration_pixel
    if not patch.size or np.linalg.norm(rgb[gy, gx] - registration_rgb) > colour_tolerance:
        show(view)
    else:
        residue = np.all((patch >= residue_low) & (patch <= residue_high), axis=2)
        clean = np.all((patch >= surface_low) & (patch <= surface_high), axis=2)
        if np.mean(~(residue | clean)) > max_unknown_fraction:
            show(view)  # The tool, a shadow or another object may be covering the strip.
        else:
            row = stroke_row.copy()
            if residue.mean() > allowed_residue_fraction:
                row[xyz_cols] = strip_start  # Reverse over this strip in contact.
            else:
                _, next_end = next_strip(strip_start, strip_end, across, footprint_m, overlap_m)
                row[xyz_cols] = next_end + return_lift_m * normal
            next_pass = robot.submit("ee_pose", row, cameras=[camera])
```

Sample the clean surface as well as the residue and set the allowable unclassified fraction from a clear reference view. Use the reverse pass only for a reversible operation such as wiping. For a directional sweep, prepare a lifted return to the start of the unfinished strip.
