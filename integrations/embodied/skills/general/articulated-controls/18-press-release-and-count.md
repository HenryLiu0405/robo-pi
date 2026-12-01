# 18 Produce distinct presses and releases

Locate the active surface, its normal and its rest position. Keep a separate count of observed activation edges. Approach along the normal, press to a visible state change, then retract until the control returns to its released state or the native event is acknowledged. In rhythmic tasks, track event times using the environment's clock.

```python
def update_count(count, previous_active, active):
    return count + int(previous_active is False and active is True)
```

Here the booleans come from comparable observed states; initialize the first observation separately. If contact occurs without activation, change contact point or travel direction. If the control stays down, restore its release before trying another pulse. When a pulse falls between sampled images, use a public event or another effect signal if available. Preserve an ambiguous count separately so uncertainty does not automatically generate an extra press.

For a press with a visible hold indicator, verify that its brightness tracks the pressed state throughout contact. From the fixed camera, bind `roi` to its interior as `(left, top, right, bottom)` and sample the released and active luminance ranges (0–255). Start with `previous_active = False` only after observing release. Prepare a retract row and a distinct clearance waypoint from which to re-align a missed press. The view and the decision come from the same press receipt.

```python
# Feedback cell
from PIL import Image
import numpy as np

press = robot.submit("ee_pose", press_row, cameras=[camera])
picture = next((view for view in press.images if view["camera"] == camera), None)
if press.status == "completed" and not press.feedback.get("done") and picture is not None:
    brightness = np.nan
    with Image.open(picture["path"]) as img:
        left, top, right, bottom = roi
        if 0 <= left < right <= img.width and 0 <= top < bottom <= img.height:
            brightness = float(np.median(np.asarray(img.convert("L").crop(roi))))
    if brightness >= active_min:
        count = update_count(count, previous_active, True)
        previous_active = True
        released = robot.submit("ee_pose", retract_row, cameras=[camera])
    elif brightness <= released_max:
        previous_active = False
        aligned = robot.submit("ee_pose", realign_row, cameras=[camera])
    else:
        show(picture)
```

The active reading advances an observed edge and triggers retraction. A clearly released reading at the end of the attempted press sends the hand to re-align. If motion or occlusion invalidates the calibrated region, stop and locate it again before interpreting brightness. Verify release from the retraction receipt before another press.
