"""Compare an ego image with saved landmark views."""

import numpy as np
from PIL import Image

from .skill_feedback import view


THUMBNAIL_SIZE = 48
ALIGNMENT_RADIUS = 3
MIN_EDGE_RMS = 0.012
MIN_SIMILARITY = 0.75
MIN_SCORE_GAP = 0.08


def _image_features(resources, observation):
    resource = observation["resources"].get("image/ego")
    if resource is None:
        return None
    try:
        image = Image.fromarray(resources.array(resource)).convert("RGB")
        thumbnail = image.resize((THUMBNAIL_SIZE, THUMBNAIL_SIZE), Image.Resampling.BILINEAR)
    except (OSError, TypeError, ValueError, Image.DecompressionBombError):
        return None
    rgb = np.asarray(thumbnail, dtype=np.float32) / 255
    edges = np.concatenate((
        np.diff(rgb, axis=0, prepend=rgb[:1]),
        np.diff(rgb, axis=1, prepend=rgb[:, :1]),
    ), axis=2)
    return rgb, edges


def _frame_similarity(current, earlier):
    """Compare the same central area over small image-plane alignments."""
    start, end = ALIGNMENT_RADIUS, THUMBNAIL_SIZE - ALIGNMENT_RADIUS
    current_rgb, current_edges = (array[start:end, start:end] for array in current)
    current_power = float(np.mean(current_edges ** 2))
    earlier_rgb, earlier_edges = earlier
    shifts = range(-ALIGNMENT_RADIUS, ALIGNMENT_RADIUS + 1)
    best = (-1.0, 0.0, None)
    for dy in shifts:
        for dx in shifts:
            crop = np.s_[start + dy:end + dy, start + dx:end + dx]
            color = 1 - float(np.mean(np.abs(current_rgb - earlier_rgb[crop])))
            candidate_edges = earlier_edges[crop]
            candidate_power = float(np.mean(candidate_edges ** 2))
            edge = None
            if min(current_power, candidate_power) >= MIN_EDGE_RMS ** 2:
                cosine = float(np.mean(current_edges * candidate_edges)) / (current_power * candidate_power) ** 0.5
                edge = min(1.0, max(0.0, cosine))
            score = 0.4 * color + 0.6 * (edge or 0)
            if score > best[0]:
                best = score, color, edge
    return best


def match_landmarks(resources, current, candidates, *, limit=3):
    """Rank earlier ego views by thumbnail color and edge agreement.

    Supply grouped observations and their annotations in preferred order.
    Close scores and low visual evidence are flagged. The score compares
    images and carries no estimate of heading, location, or contact.
    """
    if limit <= 0 or (features := _image_features(resources, current)) is None:
        return []
    ranked = []
    seen = {current["id"]}
    for observation, annotations in candidates:
        if observation["id"] in seen:
            continue
        seen.add(observation["id"])
        if (earlier := _image_features(resources, observation)) is not None:
            ranked.append((_frame_similarity(features, earlier), observation, annotations))

    ranked.sort(key=lambda row: row[0][0], reverse=True)
    results = []
    for index, ((score, color, edge), observation, annotations) in enumerate(ranked[:limit]):
        gap = min((abs(score - candidate[0][0]) for offset, candidate in enumerate(ranked) if offset != index),
                  default=None)
        status = "similar"
        if score < MIN_SIMILARITY or edge is None:
            status = "weak"
        elif gap is not None and gap < MIN_SCORE_GAP:
            status = "ambiguous"
        results.append({
            "view": view(observation),
            "annotations": annotations,
            "match": {
                "status": status,
                "ambiguous": status != "similar",
                "score": round(score, 3),
                "color_similarity": round(color, 3),
                "edge_similarity": round(edge, 3) if edge is not None else None,
                "score_gap": round(gap, 3) if gap is not None else None,
            },
        })
    return results
