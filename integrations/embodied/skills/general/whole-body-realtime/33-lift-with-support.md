# 33 Raise and hold a load with whole-body support

Use this method in Standard or Realtime when both feet are planted and stable and you need to move an arm or a held object. If `robot_spec` includes `balance_hold_example`, use that loop as the template for `gen.py`. Capture the nominal leg angles once and keep the same support update and stance when changing arm targets. Each control step, give `step_smooth` and the `balance_hold` update the same latest `result.meta`, combine their leg and arm channels with `compose_action`, and submit one row. Keep the existing finger or gripper commands in the reference row so the grasp carries through the move.

Locate the load, both contacts, the floor support, and the intended lift direction. Observe how the load responds as contact is taken up. Use actual motion or force feedback where available to identify a loose grasp or uneven load sharing.

Bring the body over a stable base and begin a short coordinated lift with the load near the support line. Compare movement of both load ends with the hands and check foot contact and torso angular velocity. Move higher once the load travels with the body. Recheck load height and tilt during a hold. If one end lags, settle onto support and correct that contact. If the feet slip or the torso rotates before the load rises, change stance or leverage. Upright posture alone leaves the height and stability of the load unresolved.

The [end-height example](../grasp-transport/08-share-the-load.md) distinguishes rising on one side from a coordinated lift. Combine it with the [controller feedback sample](31-adjust-the-step.md) over the same interval.

## Keep the stance active between arm increments

Load [executed-sample and patch tracking](31-adjust-the-step.md#read-an-executed-segment) and [marker_points](32-clear-and-land.md#check-the-crossing-sample). Choose two visible load ends with known colour bands in a calibrated frame. Start with planted feet, a valid reference row carrying the finger commands, and a small shoulder target in radians. Increase the arm target only when both ends rise together and the measured tilt remains in the stable band. Reuse the original stance targets for both submissions.

```python
# Feedback cell
import numpy as np
from pi_embodied.actions import compose_action, step_smooth
from pi_embodied.balance import BALANCE_CHANNELS, balance_hold

def lift_segment():
    spec = robot.capabilities()["spec"]
    action = spec["action_types"]["joint_position"]
    with_depth = len(cameras) == 1
    start = robot.observe(cameras=cameras, depth=with_depth)
    if not start.observation_id or start.feedback.get("done"):
        return
    old = marker_points(start, cameras, end_bands, frame)
    if old is None:
        if start.images:
            show(start.images[0])
        return
    initial = robot.read_proprioception(observation=start.observation_id)["value"]
    stance = balance_hold(spec, {c: initial["joints"][c]["position_rad"] for c in BALANCE_CHANNELS})

    def row(reading, target):
        meta = {"proprio": {"now": reading["values"]}}
        def shoulder(m):
            return step_smooth(spec, m, {arm: target}, fraction=arm_fraction, channels=[arm])
        return compose_action(action, meta, reference_row, (BALANCE_CHANNELS, stance), ([arm], shoulder))

    first = row(initial, first_target_rad)
    ticket = robot.submit("joint_position", first, cameras=cameras, depth=with_depth)
    seen = executed_sample(ticket, cameras, depth=with_depth)
    if seen is None:
        return
    ends = marker_points(seen, cameras, end_bands, frame)
    if ends is None:
        if seen.images:
            show(seen.images[0])
        return
    reading = robot.read_proprioception(observation=seen.observation_id)["value"]
    rise = (ends - old) @ up_axis
    tilt = reading["imu"]["tilt_rad"]
    if tilt is None or tilt > recover_tilt_rad:
        return  # Hand the next decision to the stance-recovery phase.
    coordinated = min(rise) > noise_m and abs(rise[0] - rise[1]) <= skew_limit_m
    hold_angle = reading["joints"][arm]["position_rad"]
    next_target = next_lift_rad if coordinated and tilt < lift_tilt_rad else hold_angle
    robot.submit("joint_position", row(reading, next_target), cameras=cameras, depth=with_depth)

lift_segment()
```

When one end lags, the next row holds the arm at its measured angle and continues the leg feedback. Re-establish shared support before adjusting either grip.
