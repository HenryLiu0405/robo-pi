"""Calibrated RGB-D, panel and event-counter observations for methods 20–27."""

import numpy as np

from conftest import frame
from pi_embodied.wire import unpack


COLOURS = [[215, 30, 35], [15, 205, 50], [40, 60, 220]]
EE_SETUP = f"""import numpy as np
camera = 'camera-0'
xyz_cols = [0, 1, 2]
up = np.array([0., 0., 1.])
bands = {[(c, c) for c in COLOURS]!r}
base_row = np.array([0., 0., 1., 1., 0., 0., 0., 0.55])
"""


def install_scene(sim, *, landmarks=None, paint=None, counter=None):
    """Render named surface patches at world points using the published camera matrix."""
    sim.calibration = {"intrinsic_cv": [[100, 0, 40], [0, 100, 40], [0, 0, 1]],
                       "extrinsic_cv": [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]]}
    original = sim.observation
    if counter is not None:
        sim.spec["proprio_layout"] = ["acknowledged_events"]
        sim.q = [5.]

    def observation(request, executed_rows=None):
        meta, parts = unpack(original(request, executed_rows))
        arrays = {name: part for name, (_, part) in parts.items()}
        acted = executed_rows is not None
        if counter is not None:
            meta["proprio"]["now"] = [counter if acted else 5.]
        for cam in request.get("cameras", sim.cameras):
            rgb = np.zeros((80, 80, 3), np.uint8)
            depth = np.zeros((80, 80), np.float32)
            for colour, (x, y, z) in zip(COLOURS, landmarks(acted) if landmarks else []):
                u, v = round(40 + 100 * x / z), round(40 + 100 * y / z)
                rgb[v-1:v+2, u-1:u+2] = colour
                depth[v-1:v+2, u-1:u+2] = z
            if paint is not None:
                paint(rgb)
            arrays[f"last/{cam}"] = rgb
            if f"last_depth/{cam}" in arrays:
                arrays[f"last_depth/{cam}"] = depth
        return frame(meta, arrays)

    sim.observation = observation


def next_row(calls):
    assert [path for path, _, _ in calls] == ["/submit", "/submit"]
    assert calls[1][1]["type"] == "ee_pose"
    return calls[1][2][0]


def outlet(number, run_skill):
    setup = EE_SETUP + """
probe_row = base_row.copy()
probe_rotation = np.eye(3)
next_tilt_row = probe_row.copy()
angle = 0.2
next_tilt_row[3:7] = [np.cos(angle/2), 0, np.sin(angle/2), 0]
next_rotation = np.array([[np.cos(angle), 0, np.sin(angle)], [0,1,0], [-np.sin(angle),0,np.cos(angle)]])
wrist_to_outlet = np.array([0., 0., 0.1])
centre_tolerance_m, correction_limit_m = 0.02, 0.05
"""
    for offset in (0., 0.12):
        def configure(sim):
            install_scene(sim, landmarks=lambda acted: [(offset, 0., 1.1), (-0.10, -0.10, 1.), (0.10, 0.10, 1.)])

        row = next_row(run_skill(number, setup=setup, configure=configure, helpers=(3,)))
        if offset:
            np.testing.assert_allclose(row[3:7], [1, 0, 0, 0])
            assert 0.06 < row[0] < 0.08
        else:
            assert row[5] > 0.09 and row[0] < 0


def tool_tip(number, run_skill):
    setup = EE_SETUP + """
bands = bands[:2]
before = robot.observe(cameras=[camera], depth=True)
tangent, normal = np.array([1.,0,0]), up
surface_point = np.array([0.,0.,1.])
surface_tolerance_m, min_travel_m = 0.01, 0.04
test_stroke, continue_row, backoff_row = (base_row.copy() for _ in range(3))
test_stroke[0], continue_row[0], backoff_row[2] = 0.1, 0.2, 1.06
"""
    for advanced in (True, False):
        def configure(sim):
            install_scene(sim, landmarks=lambda acted: [(0.1 if acted and advanced else 0., -0.15, 1.),
                                                         (0.1 if acted else 0., 0.1, 1.)])

        row = next_row(run_skill(number, setup=setup, configure=configure, helpers=(3,)))
        np.testing.assert_allclose(row[:3], [0.2, 0, 1] if advanced else [0, 0, 1.06])


def coverage(number, run_skill):
    setup = EE_SETUP + """
stroke_row = base_row.copy()
patch_box, registration_pixel = (10, 10, 20, 20), (30, 30)
registration_rgb, colour_tolerance = [150, 150, 10], 5
residue_low, residue_high, allowed_residue_fraction = [150, 0, 0], [255, 10, 10], 0.1
surface_low, surface_high, max_unknown_fraction = [0,0,0], [5,5,5], 0.05
strip_start, strip_end = np.array([0.,0.,1.]), np.array([0.12,0.,1.])
across, normal = np.array([0.,1.,0.]), up
footprint_m, overlap_m, return_lift_m = 0.05, 0.01, 0.02
"""
    for remaining in (False, True):
        def paint(rgb):
            rgb[30, 30] = [150, 150, 10]
            if remaining:
                rgb[10:20, 10:20] = [200, 0, 0]

        row = next_row(run_skill(number, setup=setup, configure=lambda sim: install_scene(sim, paint=paint)))
        np.testing.assert_allclose(row[:3], [0, 0, 1] if remaining else [0.12, 0.04, 1.02])


def stirring(number, run_skill):
    setup = EE_SETUP + """
arc_row = base_row.copy()
plane_u, plane_v = np.array([1.,0.,0.]), np.array([0.,1.,0.])
shaft_to_tip, wrist_to_tip = -0.07 * up, -0.15 * up
working_depth_m, depth_tolerance_m, lower_increment_m = 0.08, 0.005, 0.02
radial_margin_m, radius_m, next_angle = 0.025, 0.10, 0.
"""
    for shaft_z in (1.07, 0.98):
        def configure(sim):
            install_scene(sim, landmarks=lambda acted: [(-0.16, 0., 1.), (0.16, 0., 1.), (0., 0.06, shaft_z)])

        row = next_row(run_skill(number, setup=setup, configure=configure, helpers=(3,)))
        if shaft_z > 1:
            np.testing.assert_allclose(row[:3], [0., 0.06, 1.13], atol=0.006)
        else:
            np.testing.assert_allclose(row[:3], [0.1, 0., 1.07], atol=1e-5)


def appliance(number, run_skill):
    setup = """action_type, activate_row = 'skill', [1, 0.35]
panel_camera, process_camera, interlock_camera = 'camera-0', 'camera-1', 'camera-2'
lamp_box = (20, 10, 25, 15)
lit_rgb, unlit_rgb, lamp_tolerance = [10, 220, 20], [30, 30, 30], 10.
"""
    for lit in (True, False):
        def paint(rgb):
            rgb[10:15, 20:25] = [10, 220, 20] if lit else [30, 30, 30]

        calls = run_skill(number, setup=setup, cameras=3, configure=lambda sim: install_scene(sim, paint=paint))
        assert [path for path, *_ in calls] == ["/submit", "/observe"]
        assert calls[1][1]["cameras"] == (["camera-1"] if lit else ["camera-2"])


def intercept_target(number, run_skill):
    setup = EE_SETUP + """
target_band, wrist_band = bands[:2]
before = robot.observe(cameras=[camera], depth=True)
control_hz, closing_time_s = 10., 0.1
approach_row = base_row.copy()
approach_row[1], approach_row[7] = 0.1, 0.8
close_row = approach_row.copy()
close_row[7] = 0.2
capture_offset, marker_to_wrist = np.array([0.,0.1,0.]), np.zeros(3)
capture_radius_m, tracking_reach_m = 0.015, 0.2
"""
    for moved_x in (0., 0.04):
        def configure(sim):
            install_scene(sim, landmarks=lambda acted: [(moved_x if acted else 0., 0., 1.), (0., 0.1, 1.)])

        row = next_row(run_skill(number, setup=setup, configure=configure, helpers=(3,)))
        np.testing.assert_allclose(row[[0, 1, 7]], [0.08, 0.1, 0.8] if moved_x else [0., 0.1, 0.2])


def folding(number, run_skill):
    setup = EE_SETUP + """
before = robot.observe(cameras=[camera], depth=True)
crease_start, crease_end = np.array([0., -0.2, 1.]), np.array([0., 0.2, 1.])
lift_row, set_down_row = base_row.copy(), base_row.copy()
lift_row[:3], set_down_row[:3] = [-0.12,-0.1,1.07], [-0.12,-0.1,1.]
lift_threshold_m, in_plane_tolerance_m, fold_increment_m = 0.03, 0.01, 0.04
"""
    for layers_follow in (False, True):
        def configure(sim):
            install_scene(sim, landmarks=lambda acted: [(-0.12,-0.1,1.07 if acted else 1.),
                                                         (0.,0.16,1.07 if acted else 1.),
                                                         (0.2,0.,1.07 if acted and layers_follow else 1.)])

        row = next_row(run_skill(number, setup=setup, configure=configure, helpers=(3,)))
        np.testing.assert_allclose(row[:3], [-0.12,-0.1,1.] if layers_follow else [-0.08,-0.1,1.07], atol=1e-5)


def event_sequence(number, run_skill):
    setup = """action_type, cue_camera = 'skill', 'camera-0'
before = robot.observe(cameras=[cue_camera])
counter_field, count_origin, event_index = 'acknowledged_events', 5, 0
event_rows, event_labels, release_row = [[1, 0.25], [2, 0.2]], ['tap', 'turn'], [0, 0.]
"""
    for count in (6, 5):
        calls = run_skill(number, setup=setup, configure=lambda sim: install_scene(sim, counter=count))
        if count == 6:
            assert [path for path, *_ in calls] == ["/submit", "/submit"]
            np.testing.assert_allclose(calls[-1][2], [[2, 0.2]])
        else:
            assert [path for path, *_ in calls] == ["/submit"]


CASES = {20: outlet, 21: tool_tip, 22: coverage, 23: stirring, 24: appliance, 25: intercept_target,
         26: folding, 27: event_sequence}
