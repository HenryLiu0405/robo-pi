# 30 Recover a standing support phase

Use a time window of gravity direction, angular velocity, foot contacts or visible foot motion, and the body position relative to the supporting feet. Identify the support phase. Only build a support polygon from feet that can actually bear load. The instantaneous tilt by itself does not tell whether the body is recovering.

When tilt is increasing toward a free side, shift the next reachable support toward the measured fall or delay unloading a foot that still carries weight. Choose a correction allowed by the public action channels and observed clearance. If angular velocity falls and contact remains stable, reassess before another correction. If both feet slide, change the contact or shorten the transfer before changing swing timing. If the putative support foot lifts, reidentify the stance phase. A widening stance on the wrong side can increase the observed tilt.

Use the [body sample example](../whole-body-realtime/31-adjust-the-step.md) at successive measured steps. A declining tilt with angular velocity reversing toward the support calls for a different correction from the same tilt increasing toward the edge.

## Test the weight transfer

Use the [executed sample helper](../whole-body-realtime/31-adjust-the-step.md#read-an-executed-segment) and a verified support phase. For this example the pelvis IMU has x forward, y left and z up. Compare lateral tilt with its earlier value; positive roll velocity increases positive roll in this convention. Prepare a short weight-transfer row, a recovery row that replants the foot on the measured fall side, and a continuation row for the same support phase. Choose a tilt-change noise bound from still samples. Run only while that fall side is reachable and the stance foot remains planted.

```python
# Feedback cell
from math import atan2, copysign

def lateral_state(result):
    raw = robot.read_proprioception(observation=result.observation_id)["value"]
    imu = raw.get("imu", {})
    gravity, gyro = imu.get("gravity"), imu.get("gyro_rad_s")
    if gravity and gyro and None not in (gravity[1], gravity[2], gyro[0]) and gravity[2] < 0:
        return atan2(-gravity[1], -gravity[2]), gyro[0]

start = robot.observe(cameras=[])
prior = lateral_state(start) if start.observation_id else None
if prior and not start.feedback.get("done"):
    transfer = robot.submit("joint_position", transfer_row, cameras=[])
    sample = executed_sample(transfer, [])
    now = lateral_state(sample) if sample else None
    if now:
        roll, rate = now
        outward = abs(roll) > abs(prior[0]) + noise_rad and roll * rate > 0
        if outward:
            recovery = replant_by_roll_sign[int(copysign(1, roll))]
            robot.submit("joint_position", recovery, cameras=[])
        elif abs(roll) <= stable_tilt_rad and abs(rate) <= stable_rate_rad_s:
            robot.submit("joint_position", continue_row, cameras=[])
```

A mixed trend leaves the stance in place for another executed sample. If foot contact or the fall direction is uncertain, inspect the support before advancing the transfer.
