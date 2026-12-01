# 29 Align to a seat, transfer weight and check support

Identify the seat front, surface, clearance behind the body, and body orientation using public observations. Estimate the projected pelvis position relative to the usable seat area. With an egocentric view, note the seat edge and its position relative to a nearby fixed landmark before turning. After turning, use the landmark and the observed movement to check heading and offset, especially when the seat is behind you.

When available, save a useful view of the seat with `robot.recall_ego(label="target seat", role="target")`. Use `robot.recall_ego(reference="target seat", images="both")` to compare the saved view with the latest view and the actions between them.

Turn to the required orientation and back into alignment if the seat is behind the body. Use the declared sit action or a supported descent once the pelvis is over the seat area. After each attempt, use `robot.recall_ego(mode="sit_attempts", reference="target seat", images="both")` when available to review the saved attempt evidence from that seat view. You can pass its observation ID as `reference` and omit `images` when you only need the records. Compare the seat edge and landmark, executed movement and pelvis measurements. A batch measured only at its boundaries gives one change for the whole request. As the pelvis lowers, check whether the body remains over the seat and stable.

- If the body stays aligned over the seat and the pelvis is still lowering without tipping or sliding, continue the supported descent in a short increment and check again.
- If you see the knees bend while the seat is still beside the body, regain a supported stance, correct heading and offset, and approach again. If the body tips or slides while aligned, adjust the weight transfer before lowering farther.
- If the pelvis settles after a lower height request, use that reading together with seat alignment and any public support evidence to decide whether to stop. The floor or another object can produce a similar reading. If the support surface is unclear, obtain a view that distinguishes it before choosing the next action.

When a calibrated view or public pose supplies spatial measurements, express the pelvis relative to the seat's usable centre before descending.

```python
def seat_offsets(pelvis, seat_centre, seat_right, seat_front):
    delta = pelvis - seat_centre
    return delta @ seat_right, delta @ seat_front
```

The offsets use unit axes of the seat. Compare them with its usable footprint and the body's width. With image-only feedback, use the visible alignment checks above.

## Decide from one descent

Start from a checked pose over the usable seat, with heading and lateral alignment verified in the saved ego view. Read the native skill rows and height units from this session. Choose a first descent and one smaller, lower target within the remaining budget. Establish a pelvis reading first if the trial has no measured starting sample. In this short probe, keep heading and base position fixed; use the pelvis change in centimetres reported for **this request**.

```python
# Feedback cell
descent = robot.submit("skill", first_descent, cameras=["ego"], video="none")
if descent.status == "completed" and descent.observation_id and not descent.feedback.get("done"):
    drop = descent.feedback.get("pelvis_rise_m", {}).get("delta_cm")
    left = descent.feedback.get("actions_left", {}).get("current")
    if aligned_over_seat and left is not None and left > reserve_steps and drop is not None and drop < -noise_cm:
        robot.submit("skill", smaller_descent, cameras=["ego"], video="none")
    elif descent.ego_image:
        show(descent)  # Inspect the seat edge relative to the body before choosing another row or Stop.
```

If the reference alignment is stale, the body has shifted sideways, or the pelvis has stopped descending, compare the current ego against the saved seat view. Contact and the identity of the supporting surface still require independent evidence.
