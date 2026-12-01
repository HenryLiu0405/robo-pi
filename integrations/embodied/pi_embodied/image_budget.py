"""Apply an image cap to Pi's serialized request, leaving its session intact."""

from copy import deepcopy


OMITTED = "[Image omitted from this request. Use the original attachment or the saved observation/image path in the tool result.]"


def is_responses_image(part):
    return isinstance(part, dict) and part.get("type") == "input_image"


def is_google_image(part):
    if not isinstance(part, dict):
        return False
    blob = part.get("inlineData") or part.get("fileData") or {}
    return isinstance(blob, dict) and str(blob.get("mimeType", "")).startswith("image/")


def image_groups(payload, api):
    """Return (parts, optional function response, is direct user attachment)."""
    if api == "openai-responses":
        items = payload.get("input", [])
        if isinstance(items, list):
            for item in items:
                field = "output" if item.get("type") in {"function_call_output", "custom_tool_call_output"} else "content"
                parts = item.get(field)
                if isinstance(parts, list):
                    yield parts, None, field == "content" and item.get("role") == "user"
        return
    instruction = payload.get("systemInstruction") or {}
    if isinstance(instruction, dict) and isinstance(instruction.get("parts"), list):
        yield instruction["parts"], None, False
    for message in payload.get("contents", []):
        parts = message.get("parts", [])
        if not isinstance(parts, list):
            continue
        direct = message.get("role") == "user" and not any(
            "functionResponse" in part or part.get("text") == "Tool result image:" for part in parts
        )
        yield parts, None, direct
        for part in parts:
            function = part.get("functionResponse")
            if isinstance(function, dict) and isinstance(function.get("parts"), list):
                yield function["parts"], function, False


def limit_images(payload, api, limit):
    """Prefer the latest explicit attachment group, then the newest remaining images."""
    matches = is_responses_image if api == "openai-responses" else is_google_image
    groups = list(image_groups(payload, api))
    before = sum(matches(part) for parts, _, _ in groups for part in parts)
    if before <= limit:
        return payload, before, before

    payload = deepcopy(payload)
    groups = list(image_groups(payload, api))
    locations = [[index for index, part in enumerate(parts) if matches(part)] for parts, _, _ in groups]
    last_attachment = next((i for i in reversed(range(len(groups))) if groups[i][2] and locations[i]), None)
    ordered = [(i, index) for i in reversed(range(len(groups))) for index in reversed(locations[i])]
    if last_attachment is not None:
        ordered.sort(key=lambda location: location[0] != last_attachment)
    keep = set(ordered[:limit])
    for i, (parts, function, _) in enumerate(groups):
        omit = set(locations[i]) - {index for group, index in keep if group == i}
        if not omit:
            continue
        if function is not None:
            # Google FunctionResponsePart accepts blobs/file data, not text.
            function["parts"] = [part for index, part in enumerate(parts) if index not in omit]
            if not function["parts"]:
                del function["parts"]
            function.setdefault("response", {})["omitted_images"] = len(omit)
        else:
            replacement = {"type": "input_text", "text": OMITTED} if api == "openai-responses" else {"text": OMITTED}
            parts[:] = [replacement if index in omit else part for index, part in enumerate(parts)]
    after = sum(matches(part) for parts, _, _ in image_groups(payload, api) for part in parts)
    if after > limit:
        raise ValueError("Serialized model request exceeds its image budget")
    return payload, before, after
