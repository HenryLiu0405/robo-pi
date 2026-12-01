# 19 Check the setting the control produced

Measure the knob handle, pointer or lever relative to a fixed mark. Identify public feedback for the controlled device, such as illumination, fluid flow or a displayed setting. Determine which direction moves toward the requested state with one observable adjustment. A cyclic dial may wrap or have detents.

When angular readings use radians on the same axis, use `atan2(sin(goal-current), cos(goal-current))` for shortest signed displacement only if the dial permits that direction across the wrap. For a hard-stop valve, follow its allowed arc instead. Inspect the device response after unloading. A hand that turns without a pointer change needs a different grip; a changed pointer with delayed device output needs observation of that output. For an ambiguous toggle, obtain the present state before toggling again.

When the public layout exposes a **measured dial angle** and a **device output** (for example a flow reading), bind their exact field names to `angle_key` and `output_key`. Save the pre-turn measured angle `angle_before`. Use the goal and tolerance in the device reading's native units, and radians for this cyclic-dial example. For an instrument read visually, use a calibrated pointer and output region in the returned view in place of those channels. Batch a short probe turn with its unconditional unload, keeping contact for another increment. Prepare short positive/negative turns and a view of the output itself.

```python
# Feedback cell
import numpy as np

test = robot.submit("ee_pose", [trial_turn_row, unload_row], cameras=[camera])
if test.status == "completed" and test.observation_id and not test.feedback.get("done"):
    state = robot.read_proprioception(observation=test.observation_id)
    payload = state["value"]
    readings = dict(zip(payload.get("layout", []), payload.get("values", [])))
    angle = readings.get(angle_key)
    output = readings.get(output_key)
    if angle is None or output is None or not np.isfinite([angle, output]).all():
        if test.images:
            show(test.images[0])
    else:
        gap = goal_angle_rad - angle
        error = np.arctan2(np.sin(gap), np.cos(gap))
        change = np.arctan2(np.sin(angle - angle_before), np.cos(angle - angle_before))
        if abs(error) > angle_tol_rad and abs(change) <= pointer_noise_rad:
            if test.images:
                show(test.images[0])  # Inspect the grip before turning again.
        elif abs(error) > angle_tol_rad:
            step_row = positive_turn_row if error > 0 else negative_turn_row
            follow = robot.submit("ee_pose", step_row, cameras=[camera])
        elif abs(output - goal_output) > output_tolerance:
            effect = robot.observe(cameras=[output_camera])
            if effect.images:
                show(effect.images[0])
```

When the measured pointer is set but the output still disagrees, the next request inspects the device instead of turning past the mark. When both agree, the cell sends no further request.
