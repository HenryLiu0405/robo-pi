# 01 Search with a question

Choose a view that separates two explanations for the missing object. If a container wall hides its floor, move a camera above the rim. If the object left the image during transport, start at its last measured location and extend the view along its observed motion. Keep the observation ID, camera pose and a landmark beside the last sighting.

On a mobile base, sweep neighbouring sectors with overlapping views and record which sectors actually showed the search surface. Travel to a new vantage when another turn would expose the same occluder. Verify a candidate by its relationship to the landmark, shape or a second visible feature. If the target is present but the tool returns a background region, select a pixel inside its visible boundary. Once a usable approach is visible, take it and reacquire during the approach.

When a doorway, junction or foot of a bed looks familiar and you need to choose an exit, use `robot.recall_ego(mode="landmarks", current=observation_id, limit=3)` if available. Use the candidate labels and visual match evidence to choose which saved views to inspect. Compare doorway edges and nearby obstacles with the current view, taking the approach side into account. Use a confirmed match and its tried exit to choose an untested route. If the match is uncertain, choose a view that can distinguish the places. [Mark a route decision](../navigation-support/28-approach-and-detour.md#mark-route-decisions) when it will help you recover the route later.

## Reacquire a verified visual feature

Use a fixed overview that shows a known landmark. Save a small search box `gate` around the target's predicted position relative to that landmark. Sample `lo` and `hi` from a distinctive target patch and choose `patch_pixels` for its expected image size. The colour alone does not identify the target. Prepare a short, already checked `approach_row` and select an oblique `side` camera that looks behind the obstruction.

```python
# Feedback cell
scan = robot.observe(cameras=[overview], depth=False)
if scan.status == "completed" and not scan.feedback.get("done"):
    found = robot.fit_geometry(kind="components", observation=scan.observation_id,
                               camera=overview, rgb_min=lo, rgb_max=hi, min_pixels=patch_pixels)
    x0, y0, x1, y1 = gate
    matches = [r for r in found["value"].get("components", [])
               if x0 <= r["pixel_centre"][0] < x1 and y0 <= r["pixel_centre"][1] < y1]
    if len(matches) == 1:
        robot.submit(action_type, approach_row, cameras=[overview])
    else:
        alternate = robot.observe(cameras=[side])
        if alternate.images:
            show(alternate.images[0])
```
