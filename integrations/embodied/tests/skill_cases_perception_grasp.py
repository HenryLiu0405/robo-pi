"""Perturb one measured sensor sample and compare the next request in methods 01–09."""

import numpy as np

from conftest import frame
from pi_embodied.wire import unpack


# Exact one-pixel landmarks keep the controlled change to one depth or RGB sample.
PIXELS = [(3, 3), (7, 3), (5, 5)]
COLORS = [(210, 25, 25), (25, 210, 25), (25, 25, 210)]
BASE = """camera = overview = "camera-0"
side = oblique = "camera-1"
action_type = "ee_pose"
lift_row = [0., 0., 1.02, 1., 0., 0., 0., 0.4]
carry_row = [0.03, 0., 1.02, 1., 0., 0., 0., 0.4]
lower_row = [0., 0., 1.00, 1., 0., 0., 0., 0.4]
approach_row = [0.01, 0., 1., 1., 0., 0., 0., 0.4]
up = np.array([0., 0., 1.])
patch_pixels = 1
lo, hi = [200, 20, 20], [220, 30, 30]
bands = [(lo, hi), ([20, 200, 20], [30, 220, 30])]
"""
BEFORE = 'before = robot.observe(cameras=[camera], depth=True)\n'


def scene(number, changed):
    def configure(sim):
        sim.calibration = {"intrinsic_cv": [[100., 0., 0.], [0., 100., 0.], [0., 0., 1.]],
                           "extrinsic_cv": np.eye(4).tolist()}
        if number == 4:
            sim.spec["action_types"]["base"] = {"dim": 2, "layout": ["forward_m", "yaw_rad"]}
            sim.spec["proprio_layout"] = ["base_x", "base_y", "base_yaw", "grip"]
        if number == 6:
            sim.spec["proprio_layout"] = ["tcp_x", "tcp_y", "tcp_z", "grip"]
        if number in (7, 8):
            fields = ("x", "y", "z", "qw", "qx", "qy", "qz", "grip")
            layout = [f"{side}_{field}" for side in ("left", "right") for field in fields]
            sim.spec["action_types"]["ee_pose"] = {"dim": len(layout), "layout": layout}
        original = sim.observation

        def observation(request, executed_rows=None):
            meta, parts = unpack(original(request, executed_rows))
            arrays = {key: value for key, (_, value) in parts.items()}
            moved = executed_rows is not None
            if number in (4, 6):
                measured = ([0.01, 0., -0.2 if changed else 0., 0.4] if number == 4 else
                            [0., 0., 1.02 if moved else 1., 0.4])
                meta["proprio"]["now"] = measured
                arrays["proprio"] = np.asarray([measured], dtype=np.float32)
            for cam in request.get("cameras", sim.cameras):
                rgb = np.zeros((8, 10, 3), dtype=np.uint8)
                for index, (x, y) in enumerate(PIXELS):
                    rgb[y, x] = COLORS[0] if number == 2 and index == 1 else COLORS[index]
                if changed and number in (1, 2):
                    x, y = PIXELS[number - 1]
                    rgb[y, x, 0] = 0
                arrays[f"last/{cam}"] = rgb
                if f"last_depth/{cam}" in arrays:
                    depth = np.ones((8, 10), dtype=np.float32)
                    if number == 3 and changed:
                        depth[2, 2] = 0.
                    if moved and number in (5, 6, 7, 8, 9):
                        for i, (x, y) in enumerate(PIXELS):
                            if number in (5, 6, 8):
                                depth[y, x] = 1.02
                            if number == 7 and i == 0:
                                depth[y, x] = 1.02
                        if changed:
                            index = 2 if number == 7 else 1
                            x, y = PIXELS[index]
                            depth[y, x] = {5: 1.006, 6: 1., 7: 1.02, 8: 1.006, 9: 1.03}[number]
                    arrays[f"last_depth/{cam}"] = depth
            return frame(meta, arrays)

        sim.observation = observation
    return configure


def run_pair(run_skill, number, setup, *, cameras=2, helpers=()):
    calls = [run_skill(number, setup=BASE + setup, configure=scene(number, changed), cameras=cameras, helpers=helpers)
             for changed in (False, True)]
    first, second = [trace[0] for trace in calls]
    assert first[0] == second[0]
    # The HTTP effect and requested sensors are identical before the measurement.
    for key in ("type", "cameras", "depth", "include_depth", "video", "interpolate"):
        assert first[1].get(key) == second[1].get(key)
    np.testing.assert_array_equal(first[2], second[2])
    assert all(len(trace) == 2 for trace in calls), [[step[0] for step in trace] for trace in calls]
    return calls[0][1], calls[1][1]


def assert_submit(request, action_type, row):
    path, data, actions = request
    assert path == "/submit" and data["type"] == action_type
    np.testing.assert_allclose(actions, [row], atol=1e-6)


def search(number, run_skill):
    good, lost = run_pair(run_skill, number, "gate = (2, 2, 5, 5)\n")
    assert_submit(good, "ee_pose", [.01, 0, 1, 1, 0, 0, 0, .4])
    assert lost[0] == "/observe" and lost[1]["cameras"] == ["camera-1"]


def identify(number, run_skill):
    good, lost = run_pair(run_skill, number, """prior_px = np.array([[3, 3], [7, 3]])
detail_views = ["camera-1", "camera-2"]
separating_view = "camera-3"
wanted_id, split_x, motion_gate_px, margin_px = 1, 5, 2, 1
""", cameras=4)
    assert good[0] == lost[0] == "/observe"
    assert (good[1]["cameras"], lost[1]["cameras"]) == (["camera-2"], ["camera-3"])


def feature(number, run_skill):
    good, lost = run_pair(run_skill, number, """uv = [2, 2]
measured_tcp_world = np.array([0.02, 0.02, 1.05])
stand_off_world = np.array([0, 0, 0.02])
pose_row = [*measured_tcp_world, 1., 0., 0., 0., 0.4]
xyz_columns = (0, 1, 2)
position_tolerance_m, max_approach_m = 0.001, 0.02
""")
    assert_submit(good, "ee_pose", [.02, .02, 1.03, 1, 0, 0, 0, .4])
    assert lost[0] == "/observe" and lost[1]["cameras"] == ["camera-1"]


def frame_update(number, run_skill):
    good, yawed = run_pair(run_skill, number, """action_type = "base"
p_old = [0.5, 0., 0.]
world_from_old = np.eye(4)
base_fields = ["base_x", "base_y", "base_yaw"]
base_probe_row, advance_row, left_row, right_row = [0.01, 0.], [0.03, 0.], [0., 0.1], [0., -0.1]
stand_off_m, yaw_deadband = 0.05, 0.05
""")
    assert_submit(good, "base", [.03, 0.])
    assert_submit(yawed, "base", [0., .1])


def grasp(number, run_skill):
    if number == 5:
        setup = "min_rise_m, tilt_limit_rad = 0.005, 0.1\n"
    else:
        setup = "min_rise_m, slip_limit_m = 0.005, 0.005\ntcp_fields = ['tcp_x', 'tcp_y', 'tcp_z']\n"
    retained, slipped = run_pair(run_skill, number, setup + BEFORE, helpers=(3,))
    assert_submit(retained, "ee_pose", [.03, 0, 1.02, 1, 0, 0, 0, .4])
    assert_submit(slipped, "ee_pose", [0, 0, 1., 1, 0, 0, 0, .4])


def handover(number, run_skill):
    stable, drift = run_pair(run_skill, number, """bands += [([20, 20, 200], [30, 30, 220])]
min_separation_m, retention_tol_m = 0.01, 0.005
donor = [0.03, 0.03, 1., 1., 0., 0., 0., 0.4]
receiver = [0.07, 0.03, 1., 1., 0., 0., 0., 0.5]
restore_support_row = donor + receiver
separate_row = restore_support_row.copy()
separate_row[2] += 0.02
release_donor_row = separate_row.copy()
release_donor_row[7] = 0.8
""" + BEFORE, helpers=(3,))
    receiver = [.07, .03, 1., 1., 0., 0., 0., .5]
    assert_submit(stable, "ee_pose", [.03, .03, 1.02, 1., 0., 0., 0., .8] + receiver)
    assert_submit(drift, "ee_pose", [.03, .03, 1., 1., 0., 0., 0., .4] + receiver)


def balance_ends(number, run_skill):
    stable, tilted = run_pair(run_skill, number, """lift_row *= 2
carry_row *= 2
lower_row *= 2
left_xyz, right_xyz = [0, 1, 2], [8, 9, 10]
min_rise_m, level_tol_m, max_trim_m = 0.003, 0.004, 0.005
""" + BEFORE, helpers=(3,))
    assert_submit(stable, "ee_pose", [.03, 0, 1.02, 1, 0, 0, 0, .4] * 2)
    assert_submit(tilted, "ee_pose", [0, 0, 1.015, 1, 0, 0, 0, .4, 0, 0, 1.025, 1, 0, 0, 0, .4])


def entrance(number, run_skill):
    clear, narrow = run_pair(run_skill, number, """up, across = np.array([0., 1., 0.]), np.array([0., 0., 1.])
gap_centre = np.array([0.05, 0.03, 1.])
length_m, width_m, gap_width_m = 0.04, 0.018, 0.05
hand_overhang_m, reserve_m, level_tol_m, min_axis_m = 0.002, 0.004, 0.005, 0.01
advance_row = [0.03, 0., 1., 1., 0., 0., 0., 0.4]
retreat_row = [0., 0., 1., 1., 0., 0., 0., 0.4]
""", helpers=(3,))
    assert_submit(clear, "ee_pose", [.03, 0, 1., 1, 0, 0, 0, .4])
    assert_submit(narrow, "ee_pose", [0, 0, 1., 1, 0, 0, 0, .4])


CASES = {1: search, 2: identify, 3: feature, 4: frame_update, 5: grasp, 6: grasp,
         7: handover, 8: balance_ends, 9: entrance}
