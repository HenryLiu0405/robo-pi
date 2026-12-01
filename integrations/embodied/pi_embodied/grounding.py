"""Agent annotations and optional segmentation against the original saved frame."""

from __future__ import annotations

import base64
import io
import re
import time

import numpy as np
from PIL import Image, ImageDraw

from .geometry import fit, grasp_geometry, opening, stored_cloud
from .resources import encode, png, sha
from .schemas import PROMPT
from .wire import Endpoint, LostResponse, unpack


class Sam3:
    def __init__(self, url, deadline):
        self.endpoint = Endpoint(url, deadline)
        self.deadline = deadline
        self.identity = None
        self.known = set()
        self.cache = {}

    def call(self, path, body=None):
        failure = None
        for attempt in range(2):
            try:
                reply = self.endpoint.request("GET" if body is None else "POST", path, None if body is None else encode(body))
                if reply.status not in {429, 502, 503, 504}:
                    return reply.status, unpack(reply.body)[0]
                failure = f"HTTP {reply.status}"
            except LostResponse as error:
                failure = str(error)
            if attempt == 0:
                time.sleep(self.deadline.remaining(0.2))
        raise ValueError(f"SAM3 {path} unavailable: {failure}")

    def health(self):
        status, info = self.call("/health")
        if status != 200 or info.get("ok") is not True:
            raise ValueError("SAM3 health check failed")
        identity = {key: info.get(key) for key in ("pid", "version", "commit", "checkpoint", "checkpoint_sha256")}
        if identity != self.identity:
            self.known.clear()
            self.cache.clear()
            self.identity = identity
        return identity

    def segment(self, rgb, prompt):
        height, width = rgb.shape[:2]
        data = np.ascontiguousarray(rgb).tobytes()
        image = sha(f"{height}x{width}:".encode() + data)
        if self.identity is None:
            self.health()
        key = (image, encode(prompt))
        if key in self.cache:
            return self.cache[key], self.identity, True
        for attempt in range(2):
            if image not in self.known:
                status, reply = self.call("/image", {"rgb_b64": base64.b64encode(data).decode(), "shape": [height, width]})
                if status != 200 or (reply.get("image_id"), reply.get("h"), reply.get("w")) != (image, height, width):
                    raise ValueError("SAM3 did not confirm the original image identity and dimensions")
                self.known.add(image)
            status, reply = self.call("/segment", {"image_id": image, **prompt})
            if status == 404 and reply.get("error") == "unknown image" and attempt == 0:
                self.health()
                self.known.discard(image)
                continue
            if status != 200 or "error" in reply or not isinstance(reply.get("masks"), list):
                raise ValueError(f"SAM3 segmentation failed: {reply.get('error', 'malformed response')}")
            if (reply.get("h"), reply.get("w")) != (height, width):
                raise ValueError("SAM3 response dimensions differ from the source image")
            kind = "text" if "text" in prompt else "points+box" if "points" in prompt and "box" in prompt else (
                "points" if "points" in prompt else "box"
            )
            if reply.get("kind") != kind:
                raise ValueError("SAM3 returned a different prompt kind")
            masks = [self.mask(item, width, height) for item in reply["masks"]]
            self.cache[key] = masks
            return masks, self.identity, False
        raise RuntimeError("SAM3 reupload exhausted")

    @staticmethod
    def mask(item, width, height):
        score = item["score"]
        if type(score) not in (int, float) or not np.isfinite(score):
            raise ValueError("Invalid SAM3 score")
        raw = base64.b64decode(item["png_b64"], validate=True)
        with Image.open(io.BytesIO(raw)) as image:
            if image.format != "PNG" or image.size != (width, height) or image.mode not in {"1", "L"}:
                raise ValueError("SAM3 mask must be a full-size binary PNG")
            pixels = np.asarray(image)
        if not np.isin(pixels, [0, 1, 255]).all():
            raise ValueError("SAM3 mask pixels must be binary")
        mask = pixels != 0
        bbox = mask_box(mask)
        if not bbox or item["box"] != [bbox[0], bbox[1], bbox[2] - 1, bbox[3] - 1] or item["area"] != int(mask.sum()):
            raise ValueError("SAM3 mask does not agree with its bounds and area")
        return raw, mask, {"score": score, "bbox": bbox, "area": item["area"]}


def mask_box(mask):
    ys, xs = np.nonzero(mask)
    return [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1] if len(xs) else None


def map_points(points, transform):
    width, height = transform["size"]
    positions = np.asarray(points, dtype=float)
    if not np.isfinite(positions).all() or np.any(positions < 0) or np.any(positions >= [width, height]):
        raise ValueError("Points must belong to the selected image or crop")
    return ((positions + 0.5) / transform["scale_xy"] - 0.5 + transform["crop"][:2]).tolist()


def map_box(box, transform):
    width, height = transform["size"]
    x0, y0, x1, y1 = box
    if not (0 <= x0 < x1 <= width and 0 <= y0 < y1 <= height):
        raise ValueError("Box must be nonempty and belong to the selected image or crop")
    result = np.asarray(box) / np.tile(transform["scale_xy"], 2) + np.tile(transform["crop"][:2], 2)
    return result.tolist()


def crop(rgb, box, zoom):
    if not np.isfinite(zoom):
        raise ValueError("Zoom must be finite")
    x0, y0 = np.floor(box[:2]).astype(int)
    x1, y1 = np.ceil(box[2:]).astype(int)
    size = [max(1, round((x1 - x0) * zoom)), max(1, round((y1 - y0) * zoom))]
    if size[0] * size[1] > Image.MAX_IMAGE_PIXELS:
        raise ValueError("Requested crop is too large")
    image = Image.fromarray(rgb[y0:y1, x0:x1]).resize(tuple(size), Image.Resampling.BICUBIC)
    return png(np.asarray(image)), {"crop": [int(x0), int(y0), int(x1), int(y1)], "size": size,
                                   "scale_xy": [size[0] / (x1 - x0), size[1] / (y1 - y0)]}


def overlay(rgb, candidates):
    image = Image.fromarray(rgb)
    draw = ImageDraw.Draw(image)
    for index, item in enumerate(candidates, 1):
        if item.get("bbox") is not None:
            x0, y0, x1, y1 = item["bbox"]
            draw.rectangle((x0, y0, x1 - 1, y1 - 1), outline="red")
            draw.text((x0, y0), str(index), fill="red")
        for x, y in item.get("points", []):
            draw.ellipse((x - 2, y - 2, x + 2, y + 2), outline="red")
    return png(np.asarray(image))


class Grounding:
    def __init__(self, robot, projection, segmenter):
        self.robot = robot
        self.resources = robot.resources
        self.projection = projection
        self.segmenter = segmenter

    def ref(self, reference, kind):
        record = self.resources.describe(reference)
        if record.get("grounding_kind") != kind:
            raise ValueError(f"Use a returned {kind} reference")
        return record

    def call(self, name, arguments):
        args = dict(arguments)
        is_object = name == "ground_object"
        prompt = {key: args[key] for key in PROMPT if key in args} if is_object else dict(args.get("segmentation", {}))
        has_prompt = any(field in prompt for field in ("text", "points", "bbox"))
        segment = args.get("segment", is_object and has_prompt)
        if args.get("mask_ref") and (segment or (is_object and prompt)):
            raise ValueError("An existing mask and a new segmentation prompt are mutually exclusive")
        if "text" in prompt and (not prompt["text"].strip() or any(k in prompt for k in ("points", "bbox", "labels"))):
            raise ValueError("Use nonempty text or points/box for segmentation")
        if "text" in prompt and not segment:
            raise ValueError("Text grounding requires segmentation")
        if segment and not has_prompt:
            raise ValueError("Segmentation needs an explicit prompt")
        if "labels" in prompt and "points" not in prompt:
            raise ValueError("Point labels require points")

        refs = {field: self.ref(args[field], kind) for field, kind in
                (("target", "candidate"), ("view_ref", "view"), ("mask_ref", "mask")) if field in args}
        for record in refs.values():
            args.setdefault("observation", record["origin"]["observation"])
            args.setdefault("camera", record["origin"]["camera"])
        observation, camera = self.robot.camera(args, ("last/",))
        image_ref = observation["resources"][f"last/{camera}"]
        rgb = self.resources.array(image_ref)
        if rgb.ndim != 3 or rgb.shape[2] != 3 or rgb.dtype != np.uint8:
            raise ValueError("Grounding needs an RGB uint8 image")
        height, width = rgb.shape[:2]
        origin = {"observation": observation["id"], "camera": camera, "image_ref": image_ref["id"],
                  "size": [width, height], "rgb_sha256": image_ref["sha256"]}
        if any(record["origin"] != origin for record in refs.values()):
            raise ValueError("The target, mask and view must belong to the same observation and camera")
        transform = refs.get("view_ref", {}).get(
            "transform", {"crop": [0, 0, width, height], "size": [width, height], "scale_xy": [1, 1]},
        )
        for field in ("points", "boundary"):
            if field in args:
                args[field] = map_points(args[field], transform)
        for field in ("bbox", "support_region", "crop"):
            if field in args:
                args[field] = map_box(args[field], transform)
        if "points" in prompt:
            labels = prompt.setdefault("labels", [1] * len(prompt["points"]))
            if len(labels) != len(prompt["points"]) or ("bbox" not in prompt and 1 not in labels):
                raise ValueError("Supply one label per point and at least one positive point for a point-only prompt")
            prompt["points"] = map_points(prompt["points"], transform)
            if is_object:
                args["labels"] = labels
        if "bbox" in prompt:
            x0, y0, x1, y1 = map_box(prompt.pop("bbox"), transform)
            if segment and (x1 - x0 <= 1 or y1 - y0 <= 1):
                raise ValueError("A SAM3 box must span more than one pixel per axis")
            prompt["box"] = [x0, y0, x1 - 1, y1 - 1]
        target = self.resources.load(refs["target"]) if "target" in refs else {}
        annotation_fields = ("points", "labels", "boundary", "bbox", "support_region", "feature_label")
        if target and not segment:
            keep_labels = "points" not in args
            for field in annotation_fields:
                if field in target and (field != "labels" or keep_labels):
                    args.setdefault(field, target[field])
        mask_id = args.get("mask_ref") or (target.get("mask_ref") if not segment else None)
        result = {"origin": origin, "coordinate_system": "original_image_pixel_centres_uv",
                  "bbox_convention": "half_open_xyxy", "candidates": []}
        if segment:
            if not self.segmenter:
                raise ValueError("SAM3 is disabled. Use explicit annotations or an existing mask.")
            masks, identity, cached = self.segmenter.segment(rgb, prompt)
            result["segmentation"] = {"backend": identity, "result_cache_hit": cached}
            candidates = [
                ({**fields, "source": "sam3", "mask_ref": self.resources.save(
                    raw, "grounding-mask", codec="png", grounding_kind="mask", origin=origin,
                    score=fields["score"], backend=identity,
                )["id"]}, mask) for raw, mask, fields in masks
            ]
        elif mask_id:
            record = self.ref(mask_id, "mask")
            mask = self.resources.array(record) > 0
            if record["origin"] != origin or mask.shape != (height, width):
                raise ValueError("Mask provenance or shape differs from the selected RGB image")
            candidates = [({"source": "reused_mask", "mask_ref": mask_id, "score": record.get("score"),
                            "bbox": mask_box(mask)}, mask)]
        else:
            if is_object and not (has_prompt or target):
                raise ValueError("Use a prompt, candidate target or mask reference")
            candidates = [({"source": "agent_annotation", **({"bbox": args["bbox"]} if "bbox" in args else {})}, None)]

        errors = []
        for candidate, mask in candidates:
            candidate.update(origin=origin, **{k: args[k] for k in annotation_fields if k in args and k != "bbox"})
            kind = args.get("geometry", {}).get("kind", "none")
            if kind != "none":
                try:
                    candidate["geometry"] = self.measure(args, kind, origin, mask)
                except (ValueError, KeyError, np.linalg.LinAlgError) as error:
                    errors.append(str(error))
                    candidate["geometry"] = {"status": "unavailable", "error": str(error)}
            resource = self.resources.save(candidate, "grounding-candidate", grounding_kind="candidate", origin=origin)
            result["candidates"].append({**candidate, "candidate_ref": resource["id"]})
        result["grounding_status"] = ("candidates" if candidates else "no_candidates") if segment else "annotations"

        feature_view = not is_object and (
            "crop" in args or "zoom" in args or not any(k in args for k in ("points", "boundary", "geometry"))
        )
        preview = args.get("preview", feature_view)
        images = []
        if preview or feature_view:
            if is_object:
                raw, view = overlay(rgb, result["candidates"]), {
                    "crop": [0, 0, width, height], "size": [width, height], "scale_xy": [1, 1],
                }
            else:
                region = args.get("crop") or target.get("bbox") or [0, 0, width, height]
                raw, view = crop(rgb, region, args.get("zoom", 1))
            saved = self.resources.save(raw, "grounding-view", codec="png", grounding_kind="view", origin=origin,
                                        transform=view)
            result.update(view_ref=saved["id"], view_path=saved["path"], view_transform=view)
            if preview:
                result["preview_ref"] = saved["id"]
                images.append({"path": saved["path"], "mimeType": "image/png"})
        if errors:
            result["errors"] = errors
        result["status"] = "partial" if errors else "completed"
        return result, images, bool(errors)

    def measure(self, args, kind, origin, mask):
        projection, _ = self.projection({"observation": origin["observation"], "camera": origin["camera"]})
        if projection.depth.shape != tuple(reversed(origin["size"])):
            raise ValueError("Grounding requires aligned RGB and depth")
        if kind == "point":
            if "points" not in args:
                raise ValueError("Point geometry needs explicitly annotated surface pixels")
            points = args["points"]
            return projection.project([point for point, label in zip(points, args.get("labels", [1] * len(points))) if label])
        if "boundary" in args:
            support, good = projection.unproject(args["boundary"])
            support = support[good]
        else:
            if "support_region" in args:
                x0, y0, x1, y1 = args["support_region"]
                y, x = np.ogrid[:projection.depth.shape[0], :projection.depth.shape[1]]
                region = (x >= x0) & (x < x1) & (y >= y0) & (y < y1)
                mask = region if mask is None else mask & region
            if mask is None:
                raise ValueError("Geometry needs a mask, measured boundary or explicit support region. A box is an ROI.")
            if kind == "pointcloud":
                return stored_cloud(self.resources, projection, mask, basis=origin)
            support, _ = projection.cloud(mask)
        if kind == "opening":
            if "points" not in args:
                raise ValueError("Annotate the opening centre pixels")
            value = opening(projection, args["points"], support)
        elif kind == "grasp":
            spec = self.robot.saved(origin["observation"])["spec"]
            up = (spec.get("world") or {}).get("up") if projection.frame == "world" else None
            if up is None and projection.frame == "world":
                frames = spec.get("frames")
                if isinstance(frames, str) and frames.startswith("world frame:"):
                    match = re.search(r"(?<!\w)([+-]?[xyz])[- ]up\b", frames, re.IGNORECASE)
                    up = match[1] if match else None
            if isinstance(up, str):
                axis = up.lower().lstrip("+-")
                up = (np.eye(3)["xyz".index(axis)] * (-1 if up.startswith("-") else 1)
                      if axis in {"x", "y", "z"} else None)
            value = grasp_geometry(support, frame=projection.frame, up=up)
        elif kind == "pointcloud":
            value = {"points": self.resources.save(support, "feature-boundary", frame=projection.frame, units="m"),
                     "count": len(support)}
        else:
            value = fit(support, kind)
        return {**value, "frame": projection.frame, "units": "m", "basis": origin}
