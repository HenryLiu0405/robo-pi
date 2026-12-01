# 31 Adjust a step from support and measured progress

Align observation time, the row executed at that time, support-foot evidence, gravity direction, and angular velocity. Measure forward translation over the same window using a stationary landmark or public body position. Decode the existing result locally in the controller.

As soon as a foot starts to lift, switch from the double-support `balance_hold` to separate stance-foot and swing-foot control.

```python
from pi_embodied.proprioception import decode_humanoidbench

def sample(spec, result, row_at_sample=None):
    return decode_humanoidbench(spec, result.meta, row_at_sample)
```

If the executed row cannot be identified, omit it and use the measured joints and IMU. A queued target ahead of the sampled state gives a misleading tracking error. Use signed gravity and gyro components in their declared frame to choose the side of the correction. If the swing foot fails to clear while the stance side holds, adjust swing clearance or timing. If the body tips during weight transfer, change the next support point or delay unloading. Compare tilt trend, foot support, joint tracking where available, and forward progress over the following phase. Accurate joints with stalled progress call for changing contact or step geometry.

## Read an executed segment

In a single-owner loop, compare the clock on the action receipt with the exclusive end of the short segment. If the receipt is early, take one public observation; if that is early too, leave the existing plan in force and check later. A reset, terminal result or missing clock makes the outcome unavailable.

```python
def executed_sample(ticket, cameras, depth=False):
    if ticket.status == "completed":
        return ticket if ticket.observation_id and not ticket.feedback.get("done") else None
    if ticket.status != "scheduled" or ticket.feedback.get("done"):
        return None
    start, end = ticket.feedback.get("start_step"), ticket.feedback.get("plan_end_step")
    if type(start) is not int or type(end) is not int or end <= start or ticket.after_episode is None:
        return None
    seen = ticket
    clock = seen.feedback.get("control_steps")
    if type(clock) is not int or clock < end:
        seen = robot.observe(cameras=cameras, depth=depth)
        if seen.status != "completed":
            return None
        clock = seen.feedback.get("control_steps")
    if (seen.after_episode == ticket.after_episode and seen.observation_id and not seen.feedback.get("done")
            and type(clock) is int and clock >= end):
        return seen

def unique_patch(result, camera, band):
    query = robot.fit_geometry(kind="components", observation=result.observation_id, camera=camera,
                               rgb_min=band[0], rgb_max=band[1])
    blobs = query["value"].get("components", [])
    return blobs[0] if len(blobs) == 1 else None
```

For a short sagittal step, measure a pelvis feature against a stationary reference in a fixed side camera. Calibrate signed metres per horizontal pixel in this depth range and direction. Keep the same stance foot throughout the probe and confirm the swing side from the support phase. For its next supported row, change the swing hip's normalized target using the declared radian range, calibrated hip sign and effective leg length. Preserve the other channels from the nominal next row, including its stance correction.

```python
# Feedback cell
import numpy as np

def offsets_px(result):
    pelvis = unique_patch(result, camera, pelvis_band)
    stance = unique_patch(result, camera, stance_band)
    fixed = unique_patch(result, camera, floor_band)
    if pelvis and stance and fixed:
        return (pelvis["pixel_centre"][0] - fixed["pixel_centre"][0],
                stance["pixel_centre"][0] - fixed["pixel_centre"][0])

start = robot.observe(cameras=[camera])
old = offsets_px(start) if start.observation_id else None
if old is None:
    if start.images:
        show(start.images[0])
elif not start.feedback.get("done"):
    ticket = robot.submit("joint_position", probe_row, cameras=[camera])
    now = executed_sample(ticket, [camera])
    if now:
        new = offsets_px(now)
        imu = robot.read_proprioception(observation=now.observation_id)["value"].get("imu", {})
        tilt = imu.get("tilt_rad")
        first_tick, last_tick = start.feedback.get("control_steps"), now.feedback.get("control_steps")
        if new is None:
            if now.images:
                show(now.images[0])
        elif (type(first_tick) is int and type(last_tick) is int and last_tick > first_tick
              and tilt is not None and tilt < max_tilt_rad
              and abs(new[1] - old[1]) <= stance_drift_px):
            ticks = last_tick - first_tick
            speed = (new[0] - old[0]) * signed_m_per_px / (ticks * control_dt)
            dx = np.clip(speed_gain_s * (target_m_s - speed), -max_shift_m, max_shift_m)
            # Local sagittal model x = L sin(q); calibrated hip_sign converts forward to joint sign.
            reach = np.clip((nominal_step_m + dx) / leg_m, -0.95, 0.95)
            dq = hip_sign * (np.arcsin(reach) - np.arcsin(nominal_step_m / leg_m))
            row = np.array(next_support_row, dtype=float)
            row[hip_index] = np.clip(row[hip_index] + 2 * dq / (hip_high_rad - hip_low_rad), -1, 1)
            robot.submit("joint_position", row, cameras=[camera])
```

Use this update only while the pelvis stays upright, the support foot holds, and the scale calibration remains valid. Recheck the next landing and forward translation; toe motion alone cannot establish forward travel.
