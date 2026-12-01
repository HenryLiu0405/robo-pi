# 34 Repair a late realtime plan from the current clock

Read the public timing contract and echoed receipt. In the step-indexed realtime protocol, control_steps counts elapsed control steps; plan_end_step is the exclusive end of the scheduled plan. late_steps measures lateness in control ticks. Action rows with a duration can cover multiple ticks. Use only fields the service actually returned.

```python
def unsent_window(first_tick, actions, next_free_tick):
    # Here each NEW, unsent row occupies exactly one control tick.
    skip = max(0, next_free_tick - first_tick)
    return actions[skip:]
```

Compare the measured state to the phase that should be active now. Determine what remains scheduled and whether it still serves the current goal. Schedule a compatible continuation at the confirmed boundary if that future phase still fits. For immediate correction, omit `at` on protocols that document immediate replacement and compute the command from the current observation. Never apply the suffix calculation to an already accepted plan. If the service omitted a scheduling field, inspect the native clock or plan status before submitting a conflicting segment. Check the next receipt and actual movement separately.

## Schedule from the executed phase

Use this example when the public clock defines an exclusive plan end, each unsent row occupies one control tick, and your program owns the schedule. Prepare a short stance plan, the absolute tick of its first unsent continuation row, and the subsequent native rows. Choose a measured support joint and a radian band reached *during* the stance phase. The repair row must be reachable from that support pose. The omitted-`at` recovery branch requires the protocol's immediate-replacement semantics.

```python
# Feedback cell
def repair_stance_plan():
    ticket = robot.submit("joint_position", stance_plan, at=desired_start_tick, cameras=[])
    ack = ticket.feedback
    if ticket.status != "scheduled" or ack.get("done"):
        return
    start, end = ack.get("start_step"), ack.get("plan_end_step")
    clock = ack.get("control_steps")
    if None in (clock, start, end) or start >= end or ticket.after_episode is None:
        return
    seen = ticket
    if clock <= start:
        seen = robot.observe(cameras=[])
        clock = seen.feedback.get("control_steps")
        if seen.status != "completed" or seen.after_episode != ticket.after_episode:
            return
    if clock is None or clock <= start or seen.feedback.get("done") or not seen.observation_id:
        return  # Nothing from this stance plan has executed in the sample.
    data = robot.read_proprioception(observation=seen.observation_id)["value"]
    angle = data.get("joints", {}).get(support_joint, {}).get("position_rad")
    if angle is None:
        return
    if abs(angle - expected_stance_rad) > tracking_band_rad:
        return robot.submit("joint_position", repair_row, cameras=[])
    boundary = max(clock, end, first_unsent_tick)
    remaining = unsent_window(first_unsent_tick, continuation_rows, boundary)
    if len(remaining):
        return robot.submit("joint_position", remaining, at=boundary, cameras=[])

repair_stance_plan()
```

Read the new ticket to check timing. Verify the outcome on a later physical sample. `late_steps` describes the scheduling request; the measured support joint decides whether its continuation still fits.
