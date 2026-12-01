"""Wire-level decisions from the navigation and whole-body Markdown examples."""

import numpy as np
import pytest

from conftest import frame
from pi_embodied.balance import BALANCE_CHANNELS
from pi_embodied.wire import unpack


RED, GREEN, BLUE = [230, 0, 0], [0, 230, 0], [0, 0, 230]


def with_sample(sim, measure, *, realtime=False, advance=True):
    """A Realtime /submit only queues. A subsequent /observe samples the stepped fixture."""
    original = sim.observation
    boundary = None

    def observation(request, executed_rows=None):
        nonlocal boundary
        if realtime and executed_rows is None and boundary is not None and advance:
            sim.step = max(sim.step, boundary)
        meta, parts = unpack(original(request, executed_rows))
        if realtime and executed_rows is not None:
            first = request.get("at", sim.step)
            start = max(first, sim.step)
            late = start - first
            boundary = start + max(0, executed_rows - late)
            meta.pop("executed_rows", None)
            meta.update(start_step=start, plan_end_step=boundary, late_steps=late, n_rows=executed_rows)
        arrays = {key: arr for key, (_, arr) in parts.items()}
        # Test edits the returned sensors independently from the submitted targets.
        measure(meta, arrays)
        return frame(meta, arrays)

    sim.observation = observation


def proprio(meta, arrays, values):
    meta["proprio"]["now"] = list(values)
    arrays["proprio"] = np.asarray([values], dtype=np.float32)


def marks(arrays, points):
    rgb = np.zeros((6, 8, 3), dtype=np.uint8)
    for (x, y), colour in points:
        rgb[y, x] = colour
    arrays["last/camera"] = rgb


def assert_next(calls, sequence, row=None):
    assert [p for p, _, _ in calls] == sequence
    if row is not None:
        assert calls[-1][1]["type"] == "joint_position"
        np.testing.assert_allclose(calls[-1][2], np.asarray(row).reshape(-1, len(row)))


def approach(number, run_skill):
    setup = """camera = "camera"
landmark_band = ([220,0,0], [240,5,5])
width_noise_px = 0.5
action_type = "joint_position"
probe_row, continue_row, detour_row = [0.1,0,0,0], [0.2,0,0,0], [0,0.2,0,0]"""
    for grew, expected in ((True, [0.2, 0, 0, 0]), (False, [0, 0.2, 0, 0])):
        def configure(sim):
            def measure(meta, arrays):
                width = 2 + int(grew and meta["control_steps"] > 0)
                marks(arrays, [((2+x, 2), RED) for x in range(width)])
            with_sample(sim, measure)
        calls = run_skill(number, setup=setup, configure=configure, cameras=1)
        assert_next(calls, ["/observe", "/submit", "/submit"], expected)


def seat(number, run_skill):
    setup = """first_descent, smaller_descent = [4, 0.40], [4, 0.38]
aligned_over_seat = True
reserve_steps, noise_cm = 2, 1.0
before = robot.observe(cameras=["ego"])"""
    for measured_height, continues in ((-0.21, True), (-0.102, False)):
        def configure(sim):
            sim.cameras = ["ego"]
            sim.spec.update(cameras={"ego": {"rgb": True}}, default_cameras=["ego"],
                            proprio_layout=["pelvis_rise_m", "actions_left"])
            sim.spec["action_types"]["skill"].update(units="one control step per row",
                                                    actions={"4": "sit; requested height in m"})
            def measure(meta, arrays):
                proprio(meta, arrays, [measured_height if meta["control_steps"] else -0.10, 10-meta["control_steps"]])
            with_sample(sim, measure)
        calls = run_skill(number, setup=setup, configure=configure, protocol="eai-standard/2.1")
        assert [p for p, _, _ in calls] == ["/submit"] * (2 if continues else 1)
        assert calls[0][1]["type"] == "skill"
        np.testing.assert_allclose(calls[-1][2], [[4, 0.38 if continues else 0.40]])


def recover(number, run_skill):
    setup = """transfer_row = [0,0.1,0,0]
replant_by_roll_sign = {-1:[0,-0.22,0,0], 1:[0,0.22,0,0]}
continue_row = [0,0.12,0,0]
noise_rad, stable_tilt_rad, stable_rate_rad_s = 0.01, 0.06, 0.20"""
    for gravity_y, expected in ((-0.25, 0.22), (-0.02, 0.12)):
        def configure(sim):
            sim.spec.update(simulator="humanoidbench", proprio_layout=["imu_gyro_x", "imu_gravity_x",
                                                                      "imu_gravity_y", "imu_gravity_z"])
            with_sample(sim, lambda meta, arrays: proprio(meta, arrays, [
                0.12, 0., gravity_y if meta["control_steps"] else -0.02, -1.,
            ]))
        calls = run_skill(number, setup=setup, configure=configure, helpers=(31,))
        assert_next(calls, ["/observe", "/submit", "/submit"], [0, expected, 0, 0])


def step(number, run_skill):
    setup = """camera = "camera"
pelvis_band = ([230,0,0], [230,0,0])
stance_band = ([0,230,0], [0,230,0])
floor_band = ([0,0,230], [0,0,230])
probe_row, next_support_row = [0,0,0,0], [0.2,0.,0.,0.6]
control_dt, signed_m_per_px, speed_gain_s, target_m_s = 0.10, 0.01, 0.5, 0.10
nominal_step_m, leg_m, max_shift_m, hip_sign = 0.1, 0.6, 0.08, 1
hip_index, hip_low_rad, hip_high_rad = 1, -1., 1.
max_tilt_rad, stance_drift_px = 0.15, 0.25"""
    for dx, advance, missing_end in ((1, True, False), (0, True, False), (1, False, False), (1, True, True)):
        def configure(sim):
            sim.spec.update(simulator="humanoidbench", proprio_layout=[f"imu_gravity_{axis}" for axis in "xyz"])
            def measure(meta, arrays):
                if missing_end:
                    meta.pop("plan_end_step", None)
                proprio(meta, arrays, [0., 0., -1.])
                marks(arrays, [((2 + (dx if meta["control_steps"] else 0), 2), RED), ((1, 4), GREEN), ((5, 4), BLUE)])
            with_sample(sim, measure, realtime=True, advance=advance)
        calls = run_skill(number, mode="realtime", setup=setup, configure=configure, cameras=1)
        seq = ["/observe", "/submit", "/observe"]
        if missing_end:
            assert_next(calls, ["/observe", "/submit"])
        elif not advance:
            assert_next(calls, seq)
        else:
            dhip = np.arcsin((0.10 + 0.5*(0.1-dx*0.1))/0.6) - np.arcsin(0.1/0.6)
            assert_next(calls, seq + ["/submit"], [0.2, dhip, 0., 0.6])
            assert "at" not in calls[-1][1]


CALIBRATED = """import numpy as np
cameras, frame = ["camera"], "world"
red = ([230,0,0],[230,0,0])
green = ([0,230,0],[0,230,0])
blue = ([0,0,230],[0,0,230])
up_axis = np.array([0.,0.,1.])"""


def crossing(number, run_skill):
    setup = CALIBRATED + """
toe_band, heel_band, lip_band = red, green, blue
forward_axis = np.array([1.,0.,0.])
height_margin_m, far_margin_m = 0.1, 0.05
crossing_row, raise_swing, advance_swing, lower_for_touchdown = [
    [v,0,0,0] for v in (0.10, 0.21, 0.32, 0.43)]"""
    for toe_depth, expected in ((1.01, 0.21), (1.22, 0.32)):
        def configure(sim):
            def measure(meta, arrays):
                marks(arrays, [((3,2), RED), ((2,2), GREEN), ((6,2), BLUE)])
                depths = np.ones((6, 8), dtype=np.float32)
                depths[2, 3] = toe_depth if meta["control_steps"] else 1.
                depths[2, 2] = 1.24
                arrays["last_depth/camera"] = depths
            with_sample(sim, measure, realtime=True)
        calls = run_skill(number, helpers=(31,), setup=setup, cameras=1, configure=configure, mode="realtime")
        assert_next(calls, ["/submit", "/observe", "/submit"], [expected,0,0,0])


def load_spec(sim):
    joints = [*BALANCE_CHANNELS, "left_shoulder_pitch"]
    links = [name + "_link" for name in joints]
    layout = [*joints, "finger_tendon"]
    imu = [f"imu_{kind}_{a}" for kind in ("gyro", "gravity") for a in "xyz"]
    sim.spec.update(simulator="humanoidbench", proprio_layout=[*(f"{j}_pos" for j in joints), *imu],
                    proprio={"joints": joints, "axis": [[0,0,1],[1,0,0], *([[0,1,0]]*3)]*2 + [[0,1,0]],
                             "position_m": [[0,0,0]]*len(joints)},
                    imu={"frame": "pelvis: x forward, y left, z up"},
                    links={"names": ["pelvis", *links], "parent": [None, "pelvis", *links[:4], "pelvis", *links[5:9], "pelvis"],
                           "com_m": [[0,0,0]]*(1+len(links)), "mass_kg": [10]+[0]*len(links),
                           "feet": {"left_ankle_link": [[-0.10,0.07,-1.0],[0.10,0.13,-0.91]],
                                    "right_ankle_link": [[-0.10,-0.13,-1.0],[0.10,-0.07,-0.91]]}})
    sim.spec["action_types"]["joint_position"] = {"dim": len(layout), "layout": layout, "range_rad": [[-1,1]]*len(layout)}


def lift(number, run_skill):
    setup = CALIBRATED + """
end_bands = [red, green]
arm, arm_fraction = "left_shoulder_pitch", 0.5
reference_row = [0.0]*11 + [0.64]
first_target_rad, next_lift_rad = 0.2, 0.4
noise_m, skew_limit_m, lift_tilt_rad, recover_tilt_rad = 0.005, 0.025, 0.12, 0.25"""
    for right_rise, expected in ((0.04, 0.25), (0., 0.10)):
        def configure(sim):
            load_spec(sim)
            def measure(meta, arrays):
                moving = bool(meta["control_steps"])
                proprio(meta, arrays, [0.]*10 + [0.10 if moving else 0.] + [0.,0.05,0.,0.,0.,-1.])
                marks(arrays, [((2,2), RED), ((4,2), GREEN)])
                depths = np.ones((6,8), dtype=np.float32)
                if moving:
                    depths[2,2], depths[2,4] = 1.04, 1.0 + right_rise
                arrays["last_depth/camera"] = depths
            with_sample(sim, measure)
        calls = run_skill(number, helpers=(31,32), setup=setup, cameras=1, configure=configure)
        assert [p for p, _, _ in calls] == ["/observe", "/submit", "/submit"]
        submitted = calls[-1][2][0]
        assert submitted[-2:] == pytest.approx([expected,0.64])
        assert np.max(np.abs(submitted[:10])) > 0  # leg damping remains active with either arm decision


def late_plan(number, run_skill):
    setup = """stance_plan, desired_start_tick = [[0.1,0,0,0]]*2, 2
first_unsent_tick, continuation_rows = 4, [[0.2,0,0,0], [0.3,0,0,0]]
repair_row, support_joint, expected_stance_rad, tracking_band_rad = [0.4,0,0,0], "support", 0.1, 0.02"""
    for angle, advance in ((0.1, True), (0.25, True), (0.1, False)):
        def configure(sim):
            sim.step = 3  # the first tick of the submitted plan is already late
            sim.spec.update(simulator="humanoidbench", proprio_layout=["support_pos"])
            with_sample(sim, lambda meta, arrays: proprio(meta, arrays, [angle if meta["control_steps"] > 3 else 0.]),
                        realtime=True, advance=advance)
        calls = run_skill(number, setup=setup, configure=configure, mode="realtime")
        if not advance:
            assert [p for p, _, _ in calls] == ["/submit", "/observe"]
        else:
            assert [p for p, _, _ in calls] == ["/submit", "/observe", "/submit"]
            if angle == 0.1:
                assert calls[-1][1]["at"] == 4
                np.testing.assert_allclose(calls[-1][2], [[0.2,0,0,0], [0.3,0,0,0]])
            else:
                assert "at" not in calls[-1][1]
                np.testing.assert_allclose(calls[-1][2], [[0.4,0,0,0]])


def twist(number, run_skill):
    setup = CALIBRATED + """
from scipy.spatial.transform import Rotation
goal_R = Rotation.from_rotvec([0,0,1.25]).as_matrix()
object_bands, wrist_axis = [red, green, blue], up_axis
wrist_sign, wrist_joint, load_supported = 1, "wrist", True
marker_noise_m, angle_noise_rad, slip_tolerance_rad = 0.01, 0.03, 0.1
twist_probe, secure_grasp_row, positive_twist, negative_twist = [[v,0,0,0] for v in (0.1,0.2,0.3,-0.3)]"""
    for wrist_angle, expected in ((np.pi/4, 0.3), (0.25, 0.2)):
        def configure(sim):
            sim.spec.update(simulator="humanoidbench", proprio_layout=["wrist_pos"])
            def measure(meta, arrays):
                turned = bool(meta["control_steps"])
                proprio(meta, arrays, [wrist_angle if turned else 0.])
                marks(arrays, [((3,2), RED), ((4,3) if turned else (5,2), GREEN), ((2,3) if turned else (3,4), BLUE)])
                arrays["last_depth/camera"] = np.ones((6,8), dtype=np.float32)
            with_sample(sim, measure)
        calls = run_skill(number, helpers=(31,32), setup=setup, configure=configure, cameras=1)
        assert_next(calls, ["/observe", "/submit", "/submit"], [expected,0,0,0])


CASES = {28: approach, 29: seat, 30: recover, 31: step, 32: crossing, 33: lift, 34: late_plan, 35: twist}
