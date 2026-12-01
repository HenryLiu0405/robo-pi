"""Public RGB-D landmarks and independent expected EFE commands for methods 10–19."""

import math

import numpy as np

from conftest import frame
from pi_embodied.wire import unpack


CAMERA = "camera-0"
SIDE = "camera-1"
COLOURS = [(235, 20, 30), (40, 225, 50), (30, 60, 230), (210, 180, 15)]


def pose(x=.10, y=.20, z=1., yaw=0., grip=.7):
    return [x, y, z, math.cos(yaw / 2), 0., 0., math.sin(yaw / 2), grip]


def configure_capture(landmarks=(), *, lamp=None, dial=None):
    """Inject a single post-probe capture. At depth 1 m the centre of (u,v)'s patch is (u/100,v/100,1)."""
    def configure(sim):
        sim.calibration = {
            "intrinsic_cv": [[100., 0., .5], [0., 100., .5], [0., 0., 1.]],
            "extrinsic_cv": np.eye(4).tolist(),
        }
        if dial is not None:
            sim.spec["proprio_layout"] = ["pointer_rad", "output_lpm"]
            sim.spec["proprio_groups"] = {}
        original = sim.observation

        def observation(request, executed_rows=None):
            meta, parts = unpack(original(request, executed_rows))
            arrays = {k: value for k, (_, value) in parts.items()}
            submissions = sum(path == "/submit" for path, _, _ in sim.calls)
            if request.get("type") == "ee_pose" and submissions == 1:
                rgb = np.zeros((28, 32, 3), dtype=np.uint8)
                depth = np.ones((28, 32), dtype=np.float32)
                for colour, patch in zip(COLOURS, landmarks):
                    if patch is not None:
                        u, v = patch[:2]
                        rgb[v:v+2, u:u+2] = colour
                        depth[v:v+2, u:u+2] = patch[2] if len(patch) == 3 else 1.
                if lamp is not None:
                    rgb[2:5, 2:5] = lamp
                if dial is not None:
                    meta["proprio"]["now"] = list(dial)
                    arrays["proprio"] = np.asarray([dial], dtype=np.float32)
                arrays[f"last/{CAMERA}"] = rgb
                if f"last_depth/{CAMERA}" in arrays:
                    arrays[f"last_depth/{CAMERA}"] = depth
            return frame(meta, arrays)

        sim.observation = observation
    return configure


def bindings(num_marks=0, **inputs):
    # Rows and all measurements in the prelude are fixed across variants.
    values = {"camera": CAMERA, "side_camera": SIDE, "output_camera": SIDE, "xyz": [0, 1, 2],
              "bands": [(list(colour), list(colour)) for colour in COLOURS[:num_marks]], **inputs}
    lines = []
    for name, value in values.items():
        literal = repr(value)
        if isinstance(value, list) and name not in ("xyz", "bands"):
            literal = f"np.array({literal}, dtype=float)"
        lines.append(f"{name} = {literal}")
    return "\n".join(lines)


def check(number, run_skill, setup, probe, variants, *, vision=True):
    for capture, expected in variants:
        calls = run_skill(number, setup=setup, configure=capture, helpers=(3,) if vision else ())
        first_path, first_args, first_rows = calls[0]
        assert first_path == "/submit" and first_args["type"] == "ee_pose" and first_args["cameras"] == [CAMERA]
        np.testing.assert_allclose(first_rows, np.atleast_2d(probe), atol=1e-7)
        if expected is None:
            assert len(calls) == 1
            continue
        assert len(calls) == 2
        path, args, rows = calls[1]
        if expected == SIDE:
            assert path == "/observe" and args["cameras"] == [SIDE] and rows is None
        else:
            assert path == "/submit" and args["type"] == "ee_pose" and args["cameras"] == [CAMERA]
            np.testing.assert_allclose(rows, [expected], atol=1e-7)


def target(number, run_skill):
    setup = bindings(3, probe_row=pose(), mark_to_tcp=[.004, -.003, 0.], tolerance_m=.005, max_correction_m=.05)
    # Keep wrist and target fixed; only the held feature moves across the target.
    check(number, run_skill, setup, pose(), [
        (configure_capture([(10, 12), (8, 6), (12, 6)]), pose(x=.144, y=.117)),
        (configure_capture([(10, 12), (16, 6), (12, 6)]), pose(x=.064, y=.117)),
    ])


def insertion(number, run_skill):
    setup = bindings(3, probe_row=pose(), withdraw_row=pose(y=.16), into=[0., 1., 0.], tip_to_tcp=[0., -.03, .01],
                     clearance_m=.025, seating_depth_m=.015, axial_step_m=.01)
    check(number, run_skill, setup, pose(), [
        (configure_capture([(10, 8), (6, 12), (14, 12)]), pose(y=.06, z=1.01)),
        (configure_capture([(18, 8), (6, 12), (14, 12)]), pose(y=.16)),
        (configure_capture([None, (6, 12), (14, 12)]), SIDE),
    ])


def turn(number, run_skill):
    setup = bindings(2, turn_row=pose(yaw=.30), next_turn_row=pose(yaw=.45), unload_row=pose(yaw=.25, grip=.55),
                     axis_centre=[.10, .10, 1.], axis_unit=[0., 0., 1.], part_before=[1., 0., 0.],
                     wrist_before=[1., 0., 0.], mark_uncertainty_m=.005, detectable_turn_rad=.10,
                     remaining_before_rad=.60, next_increment_rad=.15)
    check(number, run_skill, setup, pose(yaw=.30), [
        (configure_capture([(19, 13), (21, 17)]), pose(yaw=.45)),
        (configure_capture([(19, 10), (21, 17)]), pose(yaw=.25, grip=.55)),
    ])


def support(number, run_skill):
    setup = bindings(2, unload_row=pose(grip=.5), retake_row=pose(grip=.7), withdraw_row=pose(y=.22, grip=.1),
                     before_ends=[[.08, .08, 1.], [.18, .08, 1.]], up=[0., 0., 1.], settle_m=.01,
                     slope_change_m=.01, patch_margin_m=.02)
    check(number, run_skill, setup, pose(grip=.5), [
        (configure_capture([(8, 8), (18, 8, 1.)]), pose(y=.22, grip=.1)),
        (configure_capture([(8, 8), (18, 8, .94)]), pose(grip=.7)),
    ])


def slot(number, run_skill):
    setup = bindings(4, entry_row=pose(), deeper_row=pose(y=.22), back_out_row=pose(y=.18),
                     across=[1., 0., 0.], left_margin_m=.025, right_margin_m=.025)
    check(number, run_skill, setup, pose(), [
        (configure_capture([(3, 4), (8, 7), (16, 7), (20, 4)]), pose(y=.22)),
        (configure_capture([(3, 4), (4, 7), (16, 7), (20, 4)]), pose(y=.18)),
    ])


def push(number, run_skill):
    setup = bindings(2, push_row=pose(), stand_off=[-.03, 0., .01], extend_row=pose(x=.12),
                     plane_axes=[[1., 0., 0.], [0., 1., 0.]], heading_before=[1., 0.], push_direction=[1., 0.],
                     centre_before=[.08, .08, 1.], allowed_yaw_rad=.1, mark_uncertainty_m=.01, detectable_travel_m=.01)
    check(number, run_skill, setup, pose(), [
        (configure_capture([(12, 8), (20, 8)]), pose(x=.12)),
        (configure_capture([(12, 8), (18, 12)]), pose(x=.09, y=.08, z=1.01)),
    ])


def hinge(number, run_skill):
    setup = bindings(3, probe_row=pose(), unload_latch_row=pose(x=.095),
                     leaf_before=[.06, .09, 1.], frame_before=[.02, .09, 1.], handle_before=[.12, .15, 1.],
                     opening_normal=[1., 0., 0.], hinge_centre=[.04, .03, 1.], hinge_axis=[0., 0., 1.], handle_to_tcp=[0., .015, 0.],
                     angle_step_rad=.1, seam_noise_m=.01, handle_noise_m=.008)
    check(number, run_skill, setup, pose(), [
        (configure_capture([(9, 9), (2, 9), (14, 15)]), pose(x=.128, y=.175)),
        (configure_capture([(6, 9), (2, 9), (14, 15)]), pose(x=.095)),
    ])


def rail(number, run_skill):
    setup = bindings(3, pull_row=pose(), recontact_row=pose(x=.09, y=.18), rail_unit=[1., 0., 0.], mark_to_tcp=[.01, 0., 0.],
                     front_before=[.10, .04, 1.], frame_before=[.02, .12, 1.], wrist_before=[.15, .15, 1.],
                     goal_m=.028, noise_m=.005, stop_margin_m=.003, max_step_m=.015)
    check(number, run_skill, setup, pose(), [
        (configure_capture([(12, 4), (2, 12), (18, 15)]), pose(x=.198, y=.15)),
        (configure_capture([(10, 4), (2, 12), (18, 15)]), pose(x=.09, y=.18)),
        (configure_capture([None, (2, 12), (18, 15)]), SIDE),
        (configure_capture([(13, 4), (2, 12), (18, 15)]), None),
    ])


def press(number, run_skill):
    setup = bindings(press_row=pose(), retract_row=pose(z=1.02), realign_row=pose(x=.105, z=1.02),
                     roi=(2, 2, 5, 5), active_min=175, released_max=60, previous_active=False, count=0)
    check(number, run_skill, setup, pose(), [
        (configure_capture(lamp=200), pose(z=1.02)), (configure_capture(lamp=25), pose(x=.105, z=1.02)),
        (configure_capture(lamp=120), None),
    ], vision=False)


def setting(number, run_skill):
    probe = [pose(yaw=.04), pose()]
    setup = bindings(trial_turn_row=probe[0], unload_row=probe[1], positive_turn_row=pose(yaw=.05), negative_turn_row=pose(yaw=-.05),
                     angle_key="pointer_rad", output_key="output_lpm", goal_angle_rad=.15, goal_output=1., angle_before=-.11, pointer_noise_rad=.01,
                     angle_tol_rad=.02, output_tolerance=.05)
    check(number, run_skill, setup, probe, [
        (configure_capture(dial=(-.05, .6)), pose(yaw=.05)),
        (configure_capture(dial=(.35, .6)), pose(yaw=-.05)),
        (configure_capture(dial=(.15, .6)), SIDE),
        (configure_capture(dial=(-.11, .6)), None),
    ], vision=False)


CASES = {10: target, 11: insertion, 12: turn, 13: support, 14: slot, 15: push, 16: hinge,
         17: rail, 18: press, 19: setting}
