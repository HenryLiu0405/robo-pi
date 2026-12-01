# 24 Sequence loading, activation and retrieval

Represent the requested device sequence with observable milestones: receptacle accessible, item seated, access closed when required, control activated, process effect observed, shutoff and retrieval. Use the public device description to select the relevant subset and its order. Determine clearance for both loading and unloading before placing the item.

If activation has no effect, inspect seating, closure and the indicator before repeating the command. If the process has begun, direct the next observation toward its completion signal or elapsed native time. If the item is inaccessible at retrieval, clear the door or rail first. After extraction, confirm that the intended item moved, required contents remained inside it, and the final device setting matches the instruction.

For a device with a distinct running lamp, choose a fixed-camera crop covering just that lamp. Measure its lit and unlit RGB colours in this lighting and use a tolerance that keeps the two ranges separate. Select public camera names for observing the process and for checking the loading interlock. Issue a single activation after the loading preconditions have been verified.

```python
# Feedback cell
from PIL import Image

activation = robot.submit(action_type, activate_row, cameras=[panel_camera])
if activation.status == "completed" and activation.images and not activation.feedback.get("done"):
    panel = activation.images[0]
    with Image.open(panel["path"]) as image:
        crop = np.asarray(image.convert("RGB").crop(lamp_box), dtype=float)
    lamp = np.median(crop.reshape(-1, 3), axis=0)
    lit = np.linalg.norm(lamp - lit_rgb) <= lamp_tolerance
    unlit = np.linalg.norm(lamp - unlit_rgb) <= lamp_tolerance
    if lit == unlit:
        show(panel)
    else:
        camera = process_camera if lit else interlock_camera
        inspection = robot.observe(cameras=[camera])
        if inspection.images:
            show(inspection.images[0])
```

The next cell can judge completion from the process view or diagnose seating and closure from the interlock view. A dark lamp on its own does not justify toggling the control again.
