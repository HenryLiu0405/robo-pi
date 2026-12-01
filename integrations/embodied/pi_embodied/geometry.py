"""Measured camera geometry and rigid pose operations."""

from collections.abc import Mapping

import numpy as np
from scipy import ndimage
from scipy.spatial.transform import Rotation, Slerp


def finite_array(value, shape, label):
    array = np.asarray(value, dtype=float)
    if array.shape != shape or not np.isfinite(array).all():
        raise ValueError(f"{label} must be finite and have shape {shape}")
    return array


def pose_matrix(value, quaternion_order):
    pose = np.asarray(value, dtype=float)
    if pose.shape == (4, 4):
        return finite_array(pose, (4, 4), "Pose matrix")
    pose = finite_array(pose, (7,), "Pose (xyz and quaternion)")
    quaternion = np.roll(pose[3:], -1) if quaternion_order == "wxyz" else pose[3:]
    result = np.eye(4)
    result[:3, :3] = Rotation.from_quat(quaternion).as_matrix()
    result[:3, 3] = pose[:3]
    return result


def matrix_pose(matrix, quaternion_order):
    quaternion = Rotation.from_matrix(matrix[:3, :3]).as_quat()
    if quaternion_order == "wxyz":
        quaternion = np.roll(quaternion, 1)
    return np.r_[matrix[:3, 3], quaternion]


def pose_path(poses, steps, quaternion_order):
    if len(poses) < 2:
        raise ValueError("Provide a goal or at least one waypoint")
    matrices = [pose_matrix(pose, quaternion_order) for pose in poses]
    t = np.linspace(0, 1, steps)
    segments = []
    for a, b in zip(matrices, matrices[1:]):
        rotations = Rotation.from_matrix(np.stack((a[:3, :3], b[:3, :3])))
        quaternions = Slerp([0, 1], rotations)(t).as_quat()
        if quaternion_order == "wxyz":
            quaternions = np.roll(quaternions, 1, axis=1)
        position = a[:3, 3] + t[:, None] * (b[:3, 3] - a[:3, 3])
        segment = np.column_stack((position, quaternions))
        segments.append(segment[1:] if segments else segment)
    return np.concatenate(segments)


def _camera_to_frame(extrinsic, cam2world):
    if extrinsic is not None:
        transform = np.asarray(extrinsic, dtype=float)
        if transform.shape == (3, 4):
            transform = np.vstack((transform, [0, 0, 0, 1]))
        return np.linalg.inv(finite_array(transform, (4, 4), "World to camera extrinsics"))
    if cam2world is not None:
        return finite_array(cam2world, (4, 4), "Camera to world transform") @ np.diag([1, -1, -1, 1])
    return np.eye(4)


class Projection:
    def __init__(self, depth, intrinsic, extrinsic=None, cam2world=None, *, scale=1, invalid=(0,)):
        depth = np.asarray(depth)
        self.depth = depth[-1] if depth.ndim == 3 and len(depth) else depth
        if self.depth.ndim != 2 or not self.depth.size:
            raise ValueError("Projection needs a nonempty depth image")
        self.inv_intrinsic = np.linalg.inv(finite_array(intrinsic, (3, 3), "Camera intrinsics"))
        self.frame = "world" if extrinsic is not None or cam2world is not None else "camera_cv"
        self.transform = _camera_to_frame(extrinsic, cam2world)
        self.scale, self.invalid = scale, invalid

    def rays(self, pixels):
        return np.column_stack((pixels, np.ones(len(pixels)))) @ self.inv_intrinsic.T @ self.transform[:3, :3].T

    def unproject(self, pixels):
        pixels = np.asarray(pixels, dtype=float).reshape(-1, 2)
        height, width = self.depth.shape
        inside = (
            np.isfinite(pixels).all(axis=1) & (pixels[:, 0] >= 0) & (pixels[:, 0] < width)
            & (pixels[:, 1] >= 0) & (pixels[:, 1] < height)
        )
        x, y = pixels[inside].astype(int).T
        depths = np.full(len(pixels), np.nan)
        depths[inside] = self.depth[y, x]
        valid = np.isfinite(depths) & (depths > 0) & ~np.isin(depths, self.invalid)
        points = np.full((len(pixels), 3), np.nan)
        points[valid] = self.rays(pixels[valid]) * (depths[valid, None] * self.scale) + self.transform[:3, 3]
        return points, valid

    def project(self, pixels):
        points, valid = self.unproject(pixels)
        return {"points": [point.tolist() if ok else None for point, ok in zip(points, valid)],
                "valid": valid.tolist(), "frame": self.frame, "units": "m"}

    def cloud(self, mask=None, stride=1):
        y, x = np.mgrid[:self.depth.shape[0]:stride, :self.depth.shape[1]:stride]
        if mask is not None:
            if mask.shape != self.depth.shape:
                raise ValueError("Mask dimensions must match the depth image")
            keep = mask[y, x].astype(bool)
            y, x = y[keep], x[keep]
        pixels = np.column_stack((x.ravel(), y.ravel()))
        points, valid = self.unproject(pixels)
        return points[valid], pixels[valid]


def stereo_camera(declaration):
    """Derive a centered pinhole model in a public camera pose's declared frame."""
    if not isinstance(declaration, Mapping) or not isinstance(declaration.get("pose"), Mapping):
        raise ValueError("A public camera pose is required")
    pose = declaration["pose"]
    frame = pose.get("frame")
    if not isinstance(frame, str) or not frame.strip():
        raise ValueError("A public camera pose must declare its frame")
    height, width = finite_array(declaration.get("hw"), (2,), "Camera height and width")
    if min(height, width) <= 0:
        raise ValueError("Camera dimensions must be positive")
    try:
        fovy = float(declaration.get("fovy_deg"))
    except (TypeError, ValueError) as exc:
        raise ValueError("Camera vertical field of view is required") from exc
    if not 0 < fovy < 180:
        raise ValueError("Camera vertical field of view must be between 0 and 180 degrees")
    position = finite_array(pose.get("position_m"), (3,), "Camera position")
    right = finite_array(pose.get("right"), (3,), "Camera right axis")
    up = finite_array(pose.get("up"), (3,), "Camera up axis")
    forward = finite_array(pose.get("forward"), (3,), "Camera forward axis")
    rotation = np.column_stack((right, -up, forward))
    # Public declarations may round unit vectors. Validate them before removing roundoff.
    if not _proper_rotation(rotation, atol=2e-3):
        raise ValueError("Camera axes must describe a rigid right-handed CV frame")
    rotation = Rotation.from_matrix(rotation).as_matrix()
    focal = height / (2 * np.tan(np.deg2rad(fovy) / 2))
    # Integer image coordinates refer to pixel centers, starting at (0, 0).
    intrinsic = [[focal, 0, (width - 1) / 2], [0, focal, (height - 1) / 2], [0, 0, 1]]
    extrinsic = np.column_stack((rotation.T, -rotation.T @ position)).tolist()
    return {"intrinsic_cv": intrinsic, "extrinsic_cv": extrinsic, "frame": frame}


def _proper_rotation(rotation, *, atol=1e-6):
    return np.allclose(rotation.T @ rotation, np.eye(3), rtol=0, atol=atol) and np.linalg.det(rotation) > 0


def _stereo_calibration(calibration):
    intrinsic = finite_array(calibration.get("intrinsic_cv"), (3, 3), "Camera intrinsics")
    if not np.allclose(intrinsic[2], [0, 0, 1]) or min(intrinsic[0, 0], intrinsic[1, 1]) <= 0:
        raise ValueError("Camera intrinsics must describe a pinhole camera")
    transform = _camera_to_frame(calibration.get("extrinsic_cv"), calibration.get("cam2world_gl"))
    rotation = transform[:3, :3]
    if (
        not np.isfinite(transform).all()
        or not np.allclose(transform[3], [0, 0, 0, 1])
        # Camera extrinsics published to six decimals can exceed 1e-6 after inversion.
        or not _proper_rotation(rotation, atol=2e-6)
    ):
        raise ValueError("Camera extrinsics must describe a rigid transform")
    inverse_intrinsic = np.linalg.inv(intrinsic)
    if not np.isfinite(inverse_intrinsic).all():
        raise ValueError("Camera intrinsic inverse must be finite")
    return intrinsic, inverse_intrinsic, rotation, transform[:3, 3]


def _stereo_pixels(value):
    pixels = np.asarray(value, dtype=float)
    if pixels.shape in ((0,), (2,)):
        return pixels.reshape(-1, 2)
    if pixels.ndim != 2 or pixels.shape[1] != 2:
        raise ValueError("Stereo pixels must be an [x, y] pair or an array of [x, y] pairs")
    return pixels


def stereo_triangulate(
    left_pixels, right_pixels, left_calibration, right_calibration,
    *, frame="world", min_ray_angle_deg=0.1, max_reprojection_error_px=2.0,
):
    """Triangulate matching pinhole pixels from one instant and a shared metric frame.

    Supply ``intrinsic_cv`` and either ``extrinsic_cv`` (frame to CV) or
    ``cam2world_gl`` (GL camera to frame) for each camera. Reprojection errors
    are Euclidean pixel distances in left, right order. Ray angle gives the
    acute angle between the viewing lines, including for unrectified cameras.
    """
    left_pixels, right_pixels = _stereo_pixels(left_pixels), _stereo_pixels(right_pixels)
    if left_pixels.shape != right_pixels.shape:
        raise ValueError("Stereo inputs need the same number of left and right pixels")
    if not isinstance(frame, str) or not frame.strip():
        raise ValueError("Stereo outputs need a named shared frame")
    if not 0 < min_ray_angle_deg <= 90:
        raise ValueError("Minimum ray angle must be in (0, 90] degrees")
    if not np.isfinite(max_reprojection_error_px) or max_reprojection_error_px < 0:
        raise ValueError("Maximum reprojection error must be finite and nonnegative")

    result = {"points": [], "valid": [], "reasons": [], "ray_angle_deg": [], "reprojection_error_px": [],
              "frame": frame, "units": "m"}
    counts = len(left_pixels)
    calibrations = (left_calibration, right_calibration)
    reason = None
    if any(
        not isinstance(calibration, Mapping) or calibration.get("intrinsic_cv") is None
        or (calibration.get("extrinsic_cv") is None and calibration.get("cam2world_gl") is None)
        for calibration in calibrations
    ):
        reason = "missing_calibration"
    elif any(calibration.get("frame") not in (None, frame) for calibration in calibrations):
        reason = "frame_mismatch"
    else:
        try:
            left, right = (_stereo_calibration(calibration) for calibration in calibrations)
        except (TypeError, ValueError, np.linalg.LinAlgError):
            reason = "invalid_calibration"
        else:
            baseline = right[3] - left[3]
            if not np.isfinite(baseline).all() or np.linalg.norm(baseline) <= 1e-9:
                reason = "degenerate_baseline"
    if reason is not None:
        result.update(points=[None] * counts, valid=[False] * counts, reasons=[reason] * counts,
                      ray_angle_deg=[None] * counts, reprojection_error_px=[None] * counts)
        return result

    for left_pixel, right_pixel in zip(left_pixels, right_pixels):
        point, reason, angle, errors = _triangulate_pair(
            (left_pixel, right_pixel), (left, right), baseline, min_ray_angle_deg, max_reprojection_error_px,
        )
        result["points"].append(point)
        result["valid"].append(reason is None)
        result["reasons"].append(reason)
        result["ray_angle_deg"].append(angle)
        result["reprojection_error_px"].append(errors)
    return result


def _triangulate_pair(pixels, cameras, baseline, min_ray_angle, max_reprojection_error):
    if not np.isfinite(pixels).all():
        return None, "invalid_pixels", None, None
    rays = []
    for pixel, (_, inverse_intrinsic, rotation, _) in zip(pixels, cameras):
        ray = rotation @ (inverse_intrinsic @ np.r_[pixel, 1])
        norm = np.linalg.norm(ray)
        if not np.isfinite(norm) or norm == 0:
            return None, "invalid_ray", None, None
        rays.append(ray / norm)
    left_ray, right_ray = rays
    normal = np.cross(left_ray, right_ray)
    sine_squared = normal @ normal
    angle = float(np.rad2deg(np.arcsin(np.sqrt(min(1.0, sine_squared)))))
    if angle < min_ray_angle:
        return None, "low_disparity", angle, None

    # Reconstruct the midpoint between the closest points on the two viewing lines.
    left_distance = (np.cross(baseline, right_ray) @ normal) / sine_squared
    right_distance = (np.cross(baseline, left_ray) @ normal) / sine_squared
    if min(left_distance, right_distance) <= 0:
        return None, "behind_camera", angle, None
    point = ((cameras[0][3] + left_distance * left_ray) + (cameras[1][3] + right_distance * right_ray)) / 2
    errors = []
    for pixel, (intrinsic, _, rotation, origin) in zip(pixels, cameras):
        camera_point = rotation.T @ (point - origin)
        if not np.isfinite(camera_point).all():
            return None, "invalid_point", angle, None
        if camera_point[2] <= 0:
            return None, "behind_camera", angle, None
        projected = (intrinsic @ camera_point)[:2] / camera_point[2]
        error = float(np.linalg.norm(projected - pixel))
        if not np.isfinite(error):
            return None, "invalid_point", angle, None
        errors.append(error)
    if max(errors) > max_reprojection_error:
        return None, "reprojection_error", angle, errors
    return point.tolist(), None, angle, errors


def stored_cloud(resources, projection, mask=None, stride=1, basis=None):
    points, pixels = projection.cloud(mask, stride)
    return {
        "points": resources.save(points, "pointcloud", frame=projection.frame, units="m", basis=basis),
        "pixels": resources.save(pixels, "pointcloud_pixels", basis=basis),
        "count": len(points),
        "bounds": [points.min(axis=0).tolist(), points.max(axis=0).tolist()] if len(points) else None,
        "frame": projection.frame,
        "units": "m",
    }


def fit(points, kind):
    points = np.asarray(points, dtype=float)
    if points.ndim != 2 or points.shape[1] != 3:
        raise ValueError("Geometry fits need points with shape (N, 3)")
    points = points[np.isfinite(points).all(axis=1)]
    minimum = 3 if kind == "plane" else 2
    if len(points) < minimum:
        raise ValueError(f"{kind} needs at least {minimum} finite points")
    centre = points.mean(axis=0)
    offsets = points - centre
    _, singular, axes = np.linalg.svd(offsets, full_matrices=len(points) < 3)
    result = {"kind": kind, "count": len(points), "centre": centre.tolist(), "singular_values": singular.tolist()}
    if kind == "box":
        local = offsets @ axes.T
        lo, hi = local.min(axis=0), local.max(axis=0)
        return {**result, "method": "PCA oriented box", "axes": axes.tolist(), "extent": (hi - lo).tolist(),
                "centre": (centre + ((lo + hi) / 2) @ axes).tolist()}
    if kind == "line":
        direction = axes[0]
        residuals = np.linalg.norm(offsets - np.outer(offsets @ direction, direction), axis=1)
        result["direction"] = direction.tolist()
    else:
        normal = axes[-1]
        residuals = np.abs(offsets @ normal)
        result.update(normal=normal.tolist(), offset=float(-normal @ centre))
    return {**result, "max_residual": float(residuals.max()), "rms_residual": float(np.sqrt(np.mean(residuals**2)))}


def _visible_top_support(points, up):
    """Find a supported, near-horizontal plane among the higher mask points."""
    rng = np.random.default_rng(0)
    sample = points if len(points) <= 4096 else points[rng.choice(len(points), 4096, replace=False)]
    heights = sample @ up
    upper = sample[heights >= np.median(heights)]
    triples = upper[rng.integers(len(upper), size=(96, 3))]
    normals = np.cross(triples[:, 1] - triples[:, 0], triples[:, 2] - triples[:, 0])
    lengths = np.linalg.norm(normals, axis=1)
    # Reject degenerate triples and faces more than 25 degrees from level.
    level = (lengths > 1e-10) & (np.abs(normals @ up) >= lengths * np.cos(np.deg2rad(25)))
    if not np.any(level):
        return None, None
    normals = normals[level] / lengths[level, None]
    seeds = triples[level, 0]
    offsets = np.sum(seeds * normals, axis=1)
    lo, hi = np.quantile(sample, [0.05, 0.95], axis=0)
    tolerance = float(np.clip(0.01 * np.linalg.norm(hi - lo), 0.0015, 0.003))
    counts = np.count_nonzero(np.abs(sample @ normals.T - offsets) <= tolerance, axis=0)
    best = np.lexsort((seeds @ up, counts))[-1]
    if counts[best] < max(9, 0.08 * len(sample)):
        return None, None
    support = points[np.abs(points @ normals[best] - offsets[best]) <= tolerance]
    return support, tolerance


def grasp_geometry(points, *, frame, up):
    """Measure a visible top patch and propose geometric jaw-closing yaws.

    Points are metric, masked depth samples. Up is expressed in their frame.
    Height is relative to that frame's origin. The visible patch can be smaller
    than the object. Yaw candidates encode an axis, without gripper clearance
    or reachability information.
    """
    evidence = {"frame": frame, "units": "m", "method": "visible_top_plane_pca",
                "top_surface": None, "major_axis": None, "grasp_yaw_candidates_rad": []}
    if up is None:
        return {**evidence, "status": "unavailable", "reason": "up_not_declared"}
    up = finite_array(up, (3,), "Up direction")
    norm = np.linalg.norm(up)
    if not np.isfinite(norm) or norm <= 1e-12:
        raise ValueError("Up direction must be nonzero")
    up = up / norm
    evidence["up"] = up.tolist()
    points = np.asarray(points, dtype=float)
    if points.ndim != 2 or points.shape[1] != 3:
        raise ValueError("Grasp geometry needs masked points with shape (N, 3)")
    points = points[np.isfinite(points).all(axis=1)]
    if len(points) < 9:
        return {**evidence, "status": "unavailable", "reason": "insufficient_depth_support"}
    support, tolerance = _visible_top_support(points, up)
    if support is None or len(support) < 9:
        return {**evidence, "status": "unavailable", "reason": "no_visible_top_plane"}

    axes = np.asarray(fit(support, "box")["axes"])
    normal = axes[2] if axes[2] @ up >= 0 else -axes[2]
    centre = support.mean(axis=0)
    local = (support - centre) @ axes.T
    lo, hi = np.quantile(local[:, :2], [0.025, 0.975], axis=0)
    extent = hi - lo
    if min(extent) <= tolerance or normal @ up < np.cos(np.deg2rad(25)):
        return {**evidence, "status": "unavailable", "reason": "no_visible_top_plane"}
    # A thin slice across vertical sides can look planar while lacking face interior.
    bins = int(np.clip(np.sqrt(len(support)) / 2, 3, 8))
    cells, _, _ = np.histogram2d(*local[:, :2].T, bins=bins, range=np.column_stack((lo, hi)))
    coverage = float(np.count_nonzero(cells) / cells.size)
    if coverage < 0.5:
        return {**evidence, "status": "unavailable", "reason": "insufficient_top_coverage"}

    major, minor = np.argsort(extent)[::-1]
    ratio = float(extent[major] / extent[minor])
    evidence.update(
        top_surface={"height_m": float(centre @ up), "centre": centre.tolist(), "normal": normal.tolist(),
                     "count": len(support), "rms_residual_m": float(np.sqrt(np.mean(local[:, 2] ** 2))),
                     "fit_tolerance_m": tolerance, "coverage": coverage},
        footprint_extent_m=extent[[major, minor]].tolist(),
        footprint_aspect_ratio=ratio,
    )
    if ratio < 1.25:
        return {**evidence, "status": "ambiguous", "reason": "near_isotropic_footprint"}

    # Measure yaw from projected +X, or projected +Y when +X is vertical.
    reference = np.array([1.0, 0.0, 0.0])
    if abs(reference @ up) > 0.99:
        reference = np.array([0.0, 1.0, 0.0])
    reference -= (reference @ up) * up
    reference /= np.linalg.norm(reference)
    closing = np.cross(up, axes[major])
    yaw = float(np.arctan2(closing @ np.cross(up, reference), closing @ reference))
    opposite = yaw + np.pi if yaw < 0 else yaw - np.pi
    return {**evidence, "status": "estimated", "major_axis": axes[major].tolist(),
            "grasp_yaw_candidates_rad": [yaw, float(opposite)], "yaw_reference": reference.tolist(),
            "yaw_direction": "right_hand_about_up", "yaw_axis": "jaw_closing_direction"}


def components(mask, minimum):
    if mask.ndim != 2:
        raise ValueError("Components need a two-dimensional mask")
    labels, count = ndimage.label(mask.astype(bool))
    counts = np.bincount(labels.ravel(), minlength=count + 1)
    for label, region in enumerate(ndimage.find_objects(labels), 1):
        if counts[label] < minimum:
            continue
        y, x = np.nonzero(labels[region] == label)
        x, y = x + region[1].start, y + region[0].start
        yield {
            "count": len(x), "pixel_centre": [float(x.mean()), float(y.mean())],
            "bbox": [int(x.min()), int(y.min()), int(x.max()) + 1, int(y.max()) + 1],
        }, np.column_stack((x, y))


def opening(projection, pixels, support):
    plane = fit(support, "plane")
    singular = plane["singular_values"]
    if singular[0] == 0 or singular[1] / singular[0] <= 1e-8:
        return {"status": "unavailable", "reason": "collinear_support", "support_plane": plane}
    normal = np.asarray(plane["normal"])
    origin = projection.transform[:3, 3]
    estimate = []
    for ray in projection.rays(pixels):
        ray /= np.linalg.norm(ray)
        cosine = float(ray @ normal)
        if abs(cosine) <= 1e-4:
            estimate.append({"point": None, "reason": "ray_nearly_parallel"})
            continue
        distance = float((np.asarray(plane["centre"]) - origin) @ normal / cosine)
        if not np.isfinite(distance) or distance <= 0:
            estimate.append({"point": None, "reason": "intersection_not_in_front"})
        else:
            estimate.append({"point": (origin + distance * ray).tolist(), "ray_distance_m": distance})
    return {"status": "estimated" if any(item["point"] for item in estimate) else "unavailable",
            "method": "annotated_ray_intersect_measured_support_plane", "points": estimate, "support_plane": plane}
