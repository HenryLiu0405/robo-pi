"""The same declarations drive the native Pi tool list and input validation."""

from jsonschema import Draft202012Validator


def obj(properties, *required):
    return {"type": "object", "properties": properties, "required": list(required), "additionalProperties": False}


def choices(*values):
    return {"type": "string", "enum": list(values)}


def array(items):
    return {"type": "array", "items": items}


TEXT = {"type": "string", "minLength": 1}
BOOL = {"type": "boolean"}
NUM = {"type": "number"}
POSITIVE = {"type": "number", "exclusiveMinimum": 0}
VECTOR = array(NUM)
MATRIX = array(VECTOR)
XY = {**VECTOR, "minItems": 2, "maxItems": 2}
POINTS = {**array(XY), "minItems": 1}
BOX = {**VECTOR, "minItems": 4, "maxItems": 4, "description": "Half-open pixel bounds [x0,y0,x1,y1]."}
DATA = {"description": "Inline array, resource ID/handle, workspace file, or {reference, pointer} selecting a saved result."}
ACTION_ROW = {**VECTOR, "minItems": 1}
ACTION_DATA = {
    "description": "One numeric row, a nonempty matrix of numeric rows, or a saved array reference.",
    "anyOf": [
        ACTION_ROW, {**array(ACTION_ROW), "minItems": 1}, TEXT,
        {"type": "object",
         "properties": {"id": TEXT, "path": TEXT, "reference": TEXT,
                        "pointer": {"type": "string", "pattern": "^(?:/.*)?$"}},
         "anyOf": [{"required": [key]} for key in ("id", "path", "reference")]},
    ],
}
ORDER = choices("wxyz", "xyzw")
OBS = {"observation": {**TEXT, "description": "Saved observation ID, first or latest in the current episode."}}
CAM = {**OBS, "camera": TEXT}
GEOMETRY = {
    **CAM, "depth": DATA, "intrinsic_cv": MATRIX, "extrinsic_cv": MATRIX, "cam2world_gl": MATRIX,
    "depth_scale": POSITIVE, "invalid_values": VECTOR,
}
STEREO_CALIBRATION = obj({
    "intrinsic_cv": MATRIX, "extrinsic_cv": MATRIX, "cam2world_gl": MATRIX,
    "frame": {**TEXT, "description": "Shared metric reference frame for both cameras. Defaults to world."},
}, "intrinsic_cv")
SENSORS = {
    "cameras": array(TEXT), "depth": {"description": "true/last, false/none, or frames."},
    "video": choices("none", "frames", "mp4", "both"), "video_fps": POSITIVE,
    "request_id": {**TEXT, "description": "Optional request ID. An identical repeat returns the recorded receipt."},
}
MOTION = {
    **SENSORS, "note": {"type": "string"}, "dt": POSITIVE, "interpolate": choices("hold", "linear"),
    "at": {"type": "integer", "minimum": 0, "description": "Start step for an environment with realtime scheduling."},
}
TARGETS = {"type": "object", "additionalProperties": DATA}
COMMANDS = {"type": "object", "additionalProperties": NUM, "minProperties": 1}
PROMPT = {
    "text": TEXT, "points": POINTS, "labels": array({"type": "integer", "enum": [0, 1]}), "bbox": BOX,
    "multimask": BOOL, "max_masks": {"type": "integer", "minimum": 1},
    "min_score": {"type": "number", "minimum": 0, "maximum": 1},
}
GROUND_GEOMETRY_KINDS = ("none", "point", "pointcloud", "line", "plane", "box", "opening")
GROUND = {
    **CAM, "target": TEXT, "view_ref": TEXT, "mask_ref": TEXT, "segment": BOOL, "preview": BOOL,
    "geometry": obj({"kind": choices(*GROUND_GEOMETRY_KINDS)}, "kind"),
}

TOOLS = {
    "robot_spec": ("Read the public robot specification and available tools.", obj({"refresh": BOOL})),
    "observe_rgbd": ("Capture the current RGB, depth and measured state supported by the environment.", obj(SENSORS)),
    "read_proprioception": (
        "Read measured state from a saved observation. Use observe_rgbd when a fresh reading is needed. "
        "HumanoidBench snapshots include named joint and IMU feedback. "
        "Pass one native joint_position_target row to compare in radians.",
        obj({**OBS, "group": TEXT, "now": BOOL, "joint_position_target": DATA}),
    ),
    "save_observation": ("Export a saved observation with an artifact manifest.", obj({**OBS, "name": TEXT})),
    "recall_ego": (
        "Recall a saved ego frame by observation ID or your label, with the latest saved ego and intervening "
        "executed skills and body readings. Use sit_attempts to review requested sit heights and saved body samples "
        "from a marked seat view. For a route decision, add landmark notes to a label, then use landmarks to compare "
        "the current view with earlier marked views. Select images to load only what you need.",
        obj({
            "mode": {**choices("compare", "sit_attempts", "landmarks"), "description": "Defaults to compare."},
            "reference": {**TEXT, "description": "Earlier ego observation ID or label. Sit review defaults to the "
                                                 "latest target mark or the first saved ego."},
            "current": {**TEXT, "description": "Saved observation ID or label. Sit review defaults to the latest "
                                               "saved observation and can end at a body-only sample. Other modes "
                                               "default to the latest ego frame."},
            "label": {**TEXT, "description": "Remember the referenced frame by this label. Omit reference to mark the latest."},
            "role": {**choices("target", "landmark"), "description": "Mark a target to prioritize its frame in skill feedback."},
            "landmark": obj({
                "doorway": TEXT, "tried_exit": TEXT, "obstacle": TEXT, "approach_side": TEXT,
            }),
            "limit": {"type": "integer", "minimum": 1, "maximum": 5, "description": "Landmark candidates to return. Defaults to 3."},
            "images": choices("none", "earlier", "both"),
        }),
    ),
    "pixel_to_world": (
        "Unproject pixel coordinates using z-depth and calibration. Reports invalid points and the output frame.",
        obj({**GEOMETRY, "pixels": POINTS}, "pixels"),
    ),
    "stereo_triangulate": (
        "Triangulate matching pixels in two RGB frames from one saved observation. Moving cameras use the "
        "capture-time calibration. Read the reported frame and per-point validity.",
        obj({**OBS, "left_camera": TEXT, "right_camera": TEXT, "left_pixels": POINTS, "right_pixels": POINTS,
             "left_calibration": {**STEREO_CALIBRATION, "description": "Optional calibration for a fixed or rig camera."},
             "right_calibration": {**STEREO_CALIBRATION, "description": "Optional calibration for a fixed or rig camera."},
             "min_ray_angle_deg": {"type": "number", "exclusiveMinimum": 0, "maximum": 90},
             "max_reprojection_error_px": {"type": "number", "minimum": 0}},
            "left_camera", "right_camera", "left_pixels", "right_pixels"),
    ),
    "depth_to_pointcloud": (
        "Store a depth point cloud and corresponding pixels. Optionally select a mask or subsample with stride.",
        obj({**GEOMETRY, "mask": DATA, "stride": {"type": "integer", "minimum": 1}}),
    ),
    "transform_pose": (
        "Apply a parent-frame transform and optional local TCP/tool offset to a pose. Poses are xyz+quaternion or 4x4.",
        obj({"pose": DATA, "transform": DATA, "inverse": BOOL, "tool_offset": DATA, "quaternion_order": ORDER},
            "pose", "transform"),
    ),
    "fit_geometry": (
        "Fit a line, plane or PCA box to points, or extract components from a mask or an explicit RGB range.",
        obj({**GEOMETRY, "kind": choices("line", "plane", "box", "components"), "points": DATA,
             "rgb": DATA, "mask": DATA, "rgb_min": VECTOR, "rgb_max": VECTOR,
             "min_pixels": {"type": "integer", "minimum": 1}}, "kind"),
    ),
    "generate_pose_path": (
        "Store an interpolated path with linear positions and SLERP rotations. This does not check collisions or move.",
        obj({"start": DATA, "goal": DATA, "waypoints": DATA, "quaternion_order": ORDER,
             "steps": {"type": "integer", "minimum": 2}}, "start"),
    ),
    "solve_ik": (
        "Ask the environment for IK solutions and residuals without moving. Use the frames and units in robot_spec.",
        obj({"targets": TARGETS, "seed": DATA, "base_pose": VECTOR, "tol_pos_m": POSITIVE, "tol_rot_rad": POSITIVE,
             "max_iters": {"type": "integer", "minimum": 1}}, "targets"),
    ),
    "forward_kinematics": (
        "Ask the environment for the poses of specified links without moving.",
        obj({"q": DATA, "links": array(TEXT), "base_pose": VECTOR}, "q"),
    ),
    "preview_action": (
        "Prepare a native operation and estimate its control cost when defined. This does not check collisions or move.",
        obj({"operation": TEXT, "arguments": {"type": "object"}}, "operation", "arguments"),
    ),
    "execute_joint_trajectory": ("Submit native joint_position rows in the declared order and units.",
                                 obj({**MOTION, "actions": DATA}, "actions")),
    "submit_actions": ("Submit rows of an action type declared by robot_spec.",
                       obj({**MOTION, "action_type": TEXT, "actions": ACTION_DATA}, "action_type", "actions")),
    "move_end_effector": (
        "Submit native ee_pose rows, frame targets, or a generated pose path. Named targets and paths need a saved state and FK.",
        obj({**MOTION, "poses": DATA, "targets": TARGETS, "path": DATA, "frame": TEXT, "grippers": COMMANDS}),
    ),
    "gripper_control": (
        "Set declared gripper columns in native units. Preserve absolute joint targets and modes and zero declared "
        "delta or velocity channels.",
        obj({**MOTION, "commands": COMMANDS, "current_action": DATA, "duration_s": POSITIVE}, "commands"),
    ),
    "watch": ("Hold the command and observe for the specified simulated seconds. May advance the environment.",
              obj({**SENSORS, "seconds": POSITIVE}, "seconds")),
    "return_to_pose": ("Move to explicit end-effector targets or a saved pose. The default is the first observation.",
                       obj({**MOTION, **OBS, "targets": TARGETS, "grippers": COMMANDS})),
    "ground_object": (
        "Ground agent-supplied text, points or a box using SAM3, or use an existing mask. Review the returned candidates. "
        "Geometry kind grasp estimates a visible top height, planar axis and candidate jaw-closing yaws from masked depth.",
        obj({**GROUND, **PROMPT, "geometry": obj({"kind": choices(*GROUND_GEOMETRY_KINDS, "grasp")}, "kind")}),
    ),
    "ground_feature": (
        "Inspect a feature you identify using a crop, points, boundary or support region. Opening geometry uses measured support.",
        obj({**GROUND, "feature_label": TEXT, "points": POINTS, "boundary": POINTS, "support_region": BOX,
             "crop": BOX, "zoom": POSITIVE, "segmentation": obj(PROMPT)}),
    ),
}

MATH = frozenset({"pixel_to_world", "depth_to_pointcloud", "transform_pose", "fit_geometry", "generate_pose_path"})
MOTION_TOOLS = frozenset({"execute_joint_trajectory", "submit_actions", "move_end_effector",
                         "gripper_control", "watch", "return_to_pose"})
SENSOR_TOOLS = MOTION_TOOLS | {"observe_rgbd"}
VALIDATORS = {name: Draft202012Validator(schema) for name, (_, schema) in TOOLS.items()}


def validate(name, arguments):
    schema = TOOLS[name][1]
    validator = VALIDATORS[name]
    # Some provider schemas encode omitted optionals as null.
    arguments = {
        key: value for key, value in arguments.items()
        if value is not None or key in schema["required"] or key not in schema["properties"]
    }
    error = next(validator.iter_errors(arguments), None)
    if error is not None:
        field = ".".join(map(str, error.path))
        raise ValueError(f"{field or 'Arguments'}: {error.message}")
    return arguments
