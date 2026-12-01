# 20 Pour while keeping the outlet over the receiver

Measure the outlet rather than the object's overall centre. Locate the receiver's inner rim and free volume. If the body has a handle, avoid including it when estimating the opening centre. Set the outlet above the receiving aperture with clearance for rotation, using the actual held offset.

```python
# R maps wrist coordinates into the measurement frame.
def wrist_for_outlet(outlet_goal, R, wrist_to_outlet):
    return outlet_goal - R @ wrist_to_outlet
```

As tilt increases, update wrist translation to keep the outlet over the same point. Watch the stream or individual pieces, rim impact and recipient movement. If material strikes the near rim, correct the outlet/stream intersection before increasing tilt. If nothing leaves, inspect outlet orientation or obstruction. Bring the source upright **over the receiver** before departing, then read the settled quantity or public task signal.

Use this cell for a small tilt with a rigidly held source and a level receiver. Load [the RGB-D surface reader](../perception-localization/03-measure-a-feature.md#track-distinct-surface-patches). Set `bands` for the outlet and two opposite, visible rim patches. Bind `xyz_cols` to the world-metre translation columns of the declared EE row. Prepare two native rows and their wrist rotations, a measured wrist-to-outlet vector, the world up unit vector, and a centring tolerance inside the aperture. Preserve the grasp in both rows.

```python
# Feedback cell
tilt = robot.submit("ee_pose", probe_row, cameras=[camera], depth=True)
points = surface_centres(robot, tilt, camera, bands)
if points is None or tilt.feedback.get("done"):
    if tilt.status == "completed" and tilt.images:
        show(tilt.images[0])
else:
    outlet, rim_a, rim_b = points
    miss = outlet - (rim_a + rim_b) / 2
    lateral = miss - up * np.dot(miss, up)
    if np.linalg.norm(lateral) > centre_tolerance_m:
        row, rotation = probe_row.copy(), probe_rotation
        goal = outlet - lateral * min(1, correction_limit_m / np.linalg.norm(lateral))
    else:
        row, rotation = next_tilt_row.copy(), next_rotation
        goal = outlet
    row[xyz_cols] = wrist_for_outlet(goal, rotation, wrist_to_outlet)
    next_tilt = robot.submit("ee_pose", row, cameras=[camera], depth=True)
```

Only the centred branch increases tilt. Read the new frame before deciding whether more material should leave.
