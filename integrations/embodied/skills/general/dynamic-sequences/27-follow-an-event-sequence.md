# 27 Advance an ordered sequence from observed events

Read the public cue or demonstration and represent the required order as events with distinguishable before and after states. Record the current index and the last confirmed event. For a repeated label, identify the separating transition, such as release, a new turn, or the cue returning to rest.

Issue the next operation when its precondition is visible. Compare the resulting indicator, contact, or turn change against that event. Advance the index once for that transition. If an action has been sent with an unknown result, inspect the existing receipt or current indicator before acting on the same event. If a cue has expired, locate the current phase from fresh evidence. If the object responded but the counter did not, check the required release or dwell using the declared task clock before choosing the next operation.

For two successive identical presses, the [activation-edge example](../articulated-controls/18-press-release-and-count.md) counts the second only after the observed signal has gone low and risen again. Substitute the event that the public task actually recognizes.

When the public state declares a cumulative acknowledgement counter for the requested event, read it from the bound observation. Identify its actual layout name and initial offset for this episode first. Prepare native rows for the required events and a release row for a repeated event. Where the environment exposes only a visual cue, use its image transition instead.

```python
def confirmed_count(robot, receipt, field):
    if receipt.status != "completed" or not receipt.observation_id:
        return None
    result = robot.read_proprioception(observation=receipt.observation_id)
    if result["isError"]:
        return None
    state = result["value"]
    value = dict(zip(state["layout"], state["values"])).get(field)
    if isinstance(value, (int, float)) and value >= 0 and float(value).is_integer():
        return int(value)
    return None
```

```python
# Feedback cell
old = confirmed_count(robot, before, counter_field)
if old == count_origin + event_index and event_index < len(event_rows) and not before.feedback.get("done"):
    sent = robot.submit(action_type, event_rows[event_index], cameras=[cue_camera])
    new = confirmed_count(robot, sent, counter_field)
    if new == old + 1:
        event_index += 1
        if event_index < len(event_rows) and not sent.feedback.get("done"):
            repeated = event_labels[event_index] == event_labels[event_index - 1]
            row = release_row if repeated else event_rows[event_index]
            follow = robot.submit(action_type, row, cameras=[cue_camera])
    elif sent.status == "completed" and sent.images:
        show(sent.images[0])
elif before.images:
    show(before.images[0])
```

Advance again only on another observed edge. An unchanged counter leaves the index in place and gives Pi the actual cue frame before any retry.
