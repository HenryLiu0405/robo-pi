from copy import deepcopy

import pytest

from pi_embodied.actions import compose_action
from pi_embodied.replay import compare_actions, load_observations, replay


def test_compose_action_checks_ownership_before_running_any_policy():
    action = {"layout": ["arm", "hip", "other"]}
    observation = {"roll": 0.25}
    readings = []

    def support(obs):
        readings.append(obs)
        return [-obs["roll"]]

    with pytest.raises(ValueError, match="multiple owners"):
        compose_action(action, observation, [0, 0, 0.1], (["hip"], support), (["hip"], support))
    assert not readings
    row = compose_action(action, observation, [0, 0, 0.1], (["hip"], support), (["arm"], lambda _: [0.8]))
    assert readings[0] is observation
    assert row.tolist() == [0.8, -0.25, 0.1]


def test_replay_compares_one_perturbed_input_without_mutating_originals(tmp_path):
    trace = tmp_path / "observations.jsonl"
    trace.write_text('{"imu": 1.5}\n{"imu": 0.2}\n')
    observations = load_observations(trace)
    initial = {"steps": 0}
    params = {"gain": 1.0}

    def policy(obs, state, settings):
        row = [settings["gain"] * obs.pop("imu"), state["steps"] * 0.1]
        state["steps"] += 1
        settings["gain"] += 1
        return row, state

    before = replay(policy, trace, initial, params)
    perturbed = deepcopy(observations)
    perturbed[0]["imu"] += 0.5
    after = replay(policy, perturbed, initial, params)
    result = compare_actions(before, after, layout=["hip", "knee"], bounds=(-1, 1))
    assert result["observations_compared"] == result["rows_compared"] == 2
    assert result["channels"]["hip"] == {"max_abs_delta": 0.5, "changed_rows": 1,
                                         "clipped_max_abs_delta": 0.0, "clipped_changed_rows": 0}
    assert result["channels"]["knee"]["changed_rows"] == 0
    assert observations == [{"imu": 1.5}, {"imu": 0.2}]
    assert initial == {"steps": 0} and params == {"gain": 1.0}
    assert perturbed[0]["imu"] == 2.0


def test_replay_tracks_changed_plan_lengths_and_checks_alignment():
    def old_policy(obs, state, params):
        return [[obs, 0.3], [obs, 0.4]], state

    def new_policy(obs, state, params):
        return [obs + 0.1, 0.3], state

    observations = [0.0, 0.1]
    before = replay(old_policy, observations, None, {})
    after = replay(new_policy, observations, None, {})
    report = compare_actions(before, after)
    assert report["plan_length_changes"] == report["rows_compared"] == 2
    assert report["channels"]["0"]["max_abs_delta"] == pytest.approx(0.1)
    assert report["channels"]["1"]["changed_rows"] == 0
    with pytest.raises(ValueError, match="same nonempty observation"):
        compare_actions(before, after[:1])
    with pytest.raises(ValueError, match="finite action rows"):
        replay(lambda obs, state, params: ([float("nan")], state), observations, None, {})
