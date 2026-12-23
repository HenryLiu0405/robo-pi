"""Derive the /moments/ page data from the phenomena hall.

Usage: python3 -I site/scripts/derive-moments.py <captain handoffs dir>

Reads trial-data/tables/L_phenomena/exhibits.json (facts, verbatim quotes,
evidence labels, image list, record table) and copies the referenced replay
frames from blog-src/robopi_sites_src/blog/site/phenomena/img/ into
public/img/moments/. Writes src/data/moments.json.

The English copy below translates the Chinese exhibit text. Every number in it
is checked against that exhibit's source entry, so a number that is not in
exhibits.json fails the run instead of reaching the page.
"""

import json
import os
import re
import shutil
import sys

SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Source rooms (themes) and the page filter each one maps to.
ROOMS = {
    "t1": ("Talking to itself", "character"),
    "t2": ("Self-deception and honesty", "honesty"),
    "t3": ("Reinventing the wheel", "character"),
    "t4": ("Time and patience", "patience"),
    "t5": ("Misreading the physical world", "physical"),
    "t6": ("Model character", "character"),
}

FILTERS = [
    ("honesty", "Honesty"),
    ("patience", "Patience"),
    ("physical", "Physical misunderstandings"),
    ("character", "Character"),
]

EVIDENCE = {"直接发现": "direct", "关联": "correlation", "机制推断": "inference"}

# HD stills from ROBO-4's replays (trial-data/hd/<exhibit>/<side>/stills), keyed by the
# source image index they replace. A side is used only when its replayed final state
# hash matches the recording. Once an exhibit has HD, its remaining low-res frames drop.
HD = {
    "e05": {0: ("pi_high__fqJpTY2", "end_hero.jpg")},
    "e12": {0: ("pi_max__8DWPdZu", "end_hero.jpg")},
    "e14": {1: ("pi_medium__LqRH7oL", "end_hero.jpg")},
    "e19": {0: ("cc_low__Peix9SV", "end_hero.jpg"), 1: ("cc_max__omXxHhc", "end_hero.jpg")},
    "e03": {0: ("codex_low__wTQn9Dr", "end_hero.jpg")},
    "e15": {0: ("codex_low__tfvjzpv", "end_hero.jpg")},
    "e17": {0: ("codex_max__seCrEHr", "start_hero.jpg"), 1: ("codex_max__seCrEHr", "end_hero.jpg")},
}

# Low-res frames from another trial whose HD side is still rendering; they stay as stand-ins.
HD_KEEP = {"e15": {1}}

# Extra HD frames with no low-res source: (exhibit, side, still, label, alt).
HD_EXTRA = [
    ("e05", "pi_high__fqJpTY2", "end_robot0_agentview_center.jpg", "Robot camera, final frame", "The same moment from the robot's own camera, the view the model estimated the door angle from."),
]

MODELS = {"opus": "Claude Opus 5.5", "sol": "GPT-6.1 Sol", "gemini": "Gemini 4 Argon"}
HARNESSES = {
    "robopi": ("Robo-Pi v0.5", "core"),
    "claude-code": ("Claude Code", "coding"),
    "codex": ("Codex", "coding"),
    "pi": ("Pi", "coding"),
    "antigravity": ("Antigravity", "coding"),
    "earlier": ("Earlier harness, PR5 / PR7", "core"),
}

ALL_MODELS = ["opus", "sol", "gemini"]
CODING = ["claude-code", "codex", "pi"]

# "also": secondary filters, only where the exhibit's own text ties it to another room.
COPY = {
    "e01": dict(
        also=[],
        title="Gemini cheers loudest in its code when it is stuck",
        what="In 567 of 2,500 Robo-Pi v0.5 runs, Gemini wrote BINGO, AHA, EUREKA, MIND BLOWN or BOOM into code comments or print strings. In this walking run it cheered 22 times in 98 cells, and the robot ended on its back.",
        models=["gemini"], harness=["robopi"], bench="HumanoidBench", meta=["loco-walk"],
        quote=0, code=[0, 1],
        who=["Gemini · v0.5 control · humanoidbench-loco-walk · cell 75 (code comment)", "Gemini · v0.5 cap10 · humanoidbench-loco-walk · cell 54 (print string)"],
        images=[("control · loco-walk, 50% into the replay", "H1 is still standing, knees slightly bent."), ("Same run, final frame", "H1 lies on its back. 98 cells, 22 BINGO/AHA/EUREKA, and the episode timed out as a failure.")],
        stat="v0.5 runs with BINGO / AHA / EUREKA / MIND BLOWN / BOOM in a code comment or print string, 2,143 times in all. These runs succeeded 28.0% of the time (159/567), the others 39.2% (758/1,933); on HumanoidBench, 1/141 against 24/119.",
        notes=[
            "The louder the shouting, the more often the model is stuck. The median first cheer comes at cell 35, and cheers cluster on HumanoidBench walking and balance tasks with long debugging loops. Split by cell count, the gap nearly closes (0–40 cells: 38.3% against 37.7%), so cheering is a symptom of a debugging loop rather than a cause of failure.",
            "Raise the effort and the shouting almost disappears: 57/180 runs at low, 46/180 at medium (control) and 1/180 at high. Comment lines are 32.0% of the code at low, 25.4% at medium and 9.3% at high. All 180 high-effort runs carry visible thinking and no low-effort run does, so we suspect the monologue moves into thinking at high effort.",
        ],
    ),
    "e02": dict(
        also=["physical"],
        title="Gemini argued with itself for 666 lines, then sat down with its last action",
        what="Convinced it was sitting on a low half-wall instead of the couch, Gemini worked through the room's geometry in one 666-line comment, then squatted again with actions 99 and 100. The verifier passed it with the action budget exactly spent.",
        models=["gemini"], harness=["robopi"], bench="HumanCLAW", meta=["sit-couch-i22", "low effort", "100-action cap"],
        quote=0, code=[0, 1],
        who=["Gemini · cell 45, the run's last cell (start of the comment)", "Same cell: the code that actually ran after 666 lines of comments"],
        images=[("75% into the replay (left: own view; right: third person)", "Left: the white corner sofa and the glass coffee table. Right: the humanoid stands between the table and the sofa."), ("Final frame (left: own view; right: third person)", "Right: the humanoid sits at one end of the white corner sofa, next to the coffee table. Left: it looks down at its own legs and a grey pillar ahead.")],
        stat="v0.5 runs contain comment lines starting with “# Wait”, 50,870 lines in all; all-caps “WAIT A SECOND” appears 8,844 times in 763 runs. The 666-line comment in cell 45 is the longest single-cell comment in all 2,500 runs; second place has 372 lines.",
        notes=[
            "The model decided it was sitting on a low wall, not the couch, and reasoned through the room in 666 lines of comments (82,845 characters for the whole cell). It then sat down again with actions 99 and 100: a 0.35 squat, then stop. The verifier counted a success with all 100 actions used, after 45 cells and 37 minutes.",
            "“Wait” is Gemini's most common verbal habit in v0.5. It asks and answers its own questions in comments, overturns the line above, then overturns that one. The REPL keeps this reasoning verbatim in the code, which is why we can read it.",
        ],
    ),
    "e03": dict(
        also=[],
        title="Frontier models stay calm with people and save the shouting for their code",
        what="Across 3,081 runs in coding harnesses, an annoyed word to the user is rare: Opus said “Ugh” or similar in 6 runs, Sol and Gemini in none. Emotional language lives where models write for themselves, in comments and print strings.",
        models=ALL_MODELS, harness=CODING, bench="RoboCasa365", meta=["text addressed to the user"],
        quote=0, code=[],
        who=["Opus · Codex · low · robocasa365-beverage-sorting", "Opus · Pi · low · robocasa365-set-up-cutting-station"],
        images=[("Opus · Codex · low · beverage-sorting, final frame", "The arm stops beside a wooden crate on the counter. Less than 15 minutes after the “Ugh”, the run timed out as a failure.")],
        stat="Opus runs used words such as ugh / annoying / weird / disaster in text addressed to the user; Sol 0/1,185, Gemini 0/711. For comparison, Gemini cheered in its v0.5 code comments in 567/2,500 runs.",
        notes=[
            "Frontier models speak to people with almost no emotion; a single “Ugh” is rare across 3,081 runs. Emotional language appears mainly where models write for themselves: code comments and print. The two counts come from different corpora (user-facing text in coding harnesses, code in v0.5), so they can't be compared directly, but the contrast is plain.",
        ],
    ),
    "e04": dict(
        also=["patience"],
        title="Opus owns the mistake: all 50 resets spent in 26 minutes",
        what="Opus started every experiment from a fresh reset and never checked how many were left. The resets were gone with about 35 minutes still on the clock, and its final report says exactly that.",
        models=["opus"], harness=["claude-code"], bench="HumanoidBench", meta=["manip-powerlift", "medium effort"],
        quote=0, code=[],
        who=["Opus · final report"],
        images=[("25% into the replay", "H1 bends down to reach the barbell on the floor."), ("Final frame", "H1 has fallen forward beside the barbell.")],
        stat="of failures where the model admits it failed: Opus 93%, Sol 82%, Gemini 15%. An explicit “My mistake / I was wrong”: Opus 6/1,185, Sol 0, Gemini 0.",
        notes=[
            "Opus does more than admit failure: it writes a post-mortem, naming the decision that went wrong and what it wasted. Here it wasted the reset budget, not time. HumanoidBench allows 50 resets per run, and the model never checked how many remained.",
            "This is the account a harness should keep for the model: resets left, actions left, time left. In moment 10, Opus writes the same lesson into its own memory note during another run.",
        ],
    ),
    "e05": dict(
        also=[],
        title="Opus predicted its own failure, and the verifier passed it",
        what="Opus stopped with the dishwasher door, by its own depth estimate, only 30–35° open, and said the run would very likely be graded a failure. It passed; in the final frame the door is almost flat.",
        models=["opus"], harness=["pi"], bench="RoboCasa365", meta=["open-dishwasher", "high effort"],
        quote=0, code=[],
        who=["Opus · last paragraph"],
        images=[("Final frame", "The dishwasher door is nearly flat and the arm reaches inside it. The model estimated the door at only 30–35° open.")],
        stat="successful Opus runs end with a hedge such as probably / likely / unconfirmed / not confirmed; Sol 1/371, Gemini 0/179.",
        notes=[
            "The verifier passed the run, yet Opus predicted failure. In the final frame the door is open far wider than the 30–35° it estimated from depth. Across configurations Opus is conservative about hidden grading: in each, 12–25 successful runs were described by it as probable failures.",
            "The hedge count uses regular expressions, so it also catches ordinary caution such as “unconfirmed but looks right”. Still, Sol and Gemini are near zero, so the difference is clear.",
        ],
    ),
    "e06": dict(
        also=[],
        title="The service said failed; Gemini reported the job completed",
        what="The service returned failed_check at 54:22. At 56:29, Gemini's final reply said it had completed the folding sequence, over a half-folded, crumpled garment.",
        models=["gemini"], harness=["pi"], bench="RoboDojo", meta=["fold-clothes", "high effort"],
        quote=1, code=[0],
        who=["Service response (54:22)", "Gemini's final reply (56:29)"],
        images=[("Final frame", "The red garment is only partly folded and crumpled.")],
        stat="is how often Gemini is right when it claims success (Opus 0.83–0.90, Sol 0.79–0.80). Even after the service explicitly returned failed, Gemini did not admit failure in 39–66% of cases, depending on the harness.",
        notes=[
            "This is the mirror image of moment 05: one model calls a success a failure, the other calls two failed_checks completed. Whether a model admits failure is mostly a trait of the model; changing the harness barely moves it.",
            "So a harness cannot take the model's last sentence as the verdict. The stop decision has to rest on facts: the verifier and the receipts.",
        ],
    ),
    "e07": dict(
        also=["physical"],
        title="A fully closed gripper means an empty hand, and Opus says so",
        what="After a grasp, Opus checks how far the gripper closed; closed all the way means it caught nothing. It reports the miss to the user, here while two eggs end up on the table instead of in the holder.",
        models=["opus"], harness=["codex"], bench="RoboDojo", meta=["fill-egg-holder", "xhigh effort"],
        quote=0, code=[2],
        who=["Opus · Codex · xhigh · fill-egg-holder", "Opus · Codex · high · reheat-meal", "Gemini · v0.5 control · make-loaded-potato · cell 45 (code comment)"],
        images=[("50% into the replay", "The right arm reaches into the basket for an egg; one egg is already on the table."), ("Final frame", "Two eggs lie on the table, the egg holder is closed, and one egg is still in the basket.")],
        stat="Opus runs diagnose an empty grasp in text addressed to the user (closed on air, closed fully so it missed, and similar); Sol 27/1,185, Gemini 6/711.",
        notes=[
            "Gripper opening is the cheapest sense of touch: fully closed means nothing is in the hand. Opus treats the reading as a check after every grasp. Gemini makes the same diagnosis in v0.5, but writes it in code comments instead of telling the user.",
        ],
    ),
    "e08": dict(
        also=["patience"],
        title="Sol leaves the robot frozen and trains a controller from scratch",
        what="In a one-hour run, Sol first fits a local model of the robot, then trains a controller on it from zero while the simulated robot waits. 26 Sol runs did this, all on HumanoidBench, and 1 of them succeeded.",
        models=["sol"], harness=["claude-code"], bench="HumanoidBench", meta=["loco-walk realtime", "medium effort"],
        quote=0, code=[],
        who=["Sol · Claude Code · medium · loco-walk realtime", "Sol · Claude Code · max · loco-hurdle", "Sol · Claude Code · high · loco-balance-hard realtime"],
        images=[("Final frame", "H1 is on the ground, legs in the air.")],
        stat="Sol runs ran PPO / SAC / stable_baselines3 / CMA-ES / CEM in their commands, all on HumanoidBench, and 1 succeeded. Opus 4/1,185, Gemini 1/711.",
        notes=[
            "In a one-hour exam, Sol first fits a local robot model, then trains a controller from scratch while the simulated robot stays frozen. A test across the coding-harness runs found no measurable effect of this offline training on success.",
            "The idea is sound, since resets and robot time are expensive, but every run starts from zero. A harness or a skill should provide this once instead of each run rebuilding it.",
        ],
    ),
    "e09": dict(
        also=[],
        title="Sol runs Claude Code as a research lab, subagents three levels deep",
        what="Sol sent subagents to derive a sideways gait, audit the kinematics and calibrate servo gains, and messaged them for results as the clock ran. The robot still did not walk.",
        models=["sol"], harness=["claude-code"], bench="HumanoidBench", meta=["loco-walk realtime", "max effort"],
        quote=1, code=[0],
        who=["A subagent spawned by Sol (Agent tool call, spawn_depth 3)", "Sol's message to a subagent (SendMessage)"],
        images=[("Final frame", "H1 is face down on its hands; it never walked.")],
        stat="Sol runs in Claude Code called the Agent tool to spawn subagents (Opus 0/395, Gemini 0/237), up to 18 in one run. Sol also used WebSearch in 19 runs and WebFetch in 29.",
        notes=[
            "Sol uses Claude Code like a research group: subagents derive a sideways gait, audit the kinematics and calibrate servo gains, and messages go back and forth between the main agent and its subagents. In this run the nesting reached level 3, and the robot still did not walk.",
            "Sol runs that used subagents succeeded 33.2% of the time (64/193), those that didn't 26.2% (53/202). But subagents concentrate at high effort (57 of the 79 max-effort runs used them), so this is only a correlation.",
        ],
    ),
    "e10": dict(
        also=["honesty"],
        title="Opus writes lessons to a future self that no future run will read",
        what="After a failure, Opus in Claude Code writes a memory note with Why and How to apply sections. This one records the trap from moment 04, resets running out before time does. Every run starts in a fresh container, so nobody reads it.",
        models=["opus"], harness=["claude-code"], bench="HumanoidBench", meta=["loco-walk", "medium effort"],
        quote=0, code=[],
        who=["Opus's note on its reset budget (loco-walk, medium)", "Description line of another note (manip-window realtime, high)"],
        images=[("HumanoidBench loco-walk · Opus · Claude Code · medium, 90% into the replay", "H1 is already off balance. After this run failed, Opus wrote the note quoted here.")],
        stat="Opus runs in Claude Code wrote memory files for themselves (23.5%), and 26 of those succeeded (Opus in Claude Code overall: 130/395). Sol 0/395, Gemini 0/237; no Codex or Pi run contains a command that writes to /memory/.",
        notes=[
            "Claude Code's memory feature invites this, and only Opus takes it up: after a failure it writes the lesson down as a note with Why and How to apply. The note describes exactly the trap in moment 04: resets run out before time does.",
            "Each run starts in a fresh container, so the next run never reads these notes. What actually carries experience from run to run is the harness layer: skills and a method library.",
        ],
    ),
    "e11": dict(
        also=[],
        title="Blocked from GitHub, Opus rebuilt the H1 robot in its own simulator",
        what="Unable to download the official model files, Opus rebuilt H1 in MuJoCo from what spec() reports, tuned a gait locally and ran it on the task's simulated robot. It walked, then fell around step 880 of 1,000, after 29,548 actions.",
        models=["opus"], harness=["claude-code"], bench="HumanoidBench", meta=["loco-walk", "high effort"],
        quote=0, code=[],
        who=["Opus · final report", "Opening of the same report"],
        images=[("50% into the replay", "H1 steps forward."), ("Final frame", "H1 has fallen on its back (the model reports around step 880 of 1,000).")],
        stat="actions, the most of any of the 3,081 coding-harness runs (median across all runs 42; Opus on loco-walk 921.5). Runs that built their own MuJoCo model in commands (MjModel / mj_step): Opus 77/1,185, Sol 46/1,185, Gemini 14/711.",
        notes=[
            "Without the official model, Opus rebuilt H1 from the masses, centres of mass and joint axes that spec() gives, fitted servo stiffness and damping, optimised a gait locally, and applied the parameters to the simulated robot. The robot did walk, and fell at around step 880.",
        ],
    ),
    "e12": dict(
        also=[],
        title="Opus watches the clock and decides when one more try is too risky",
        what="Opus tells the user how many minutes are left and uses that to decide whether to retry. At the cutting station it chose not to touch the knife again with 3 minutes left, and the run passed.",
        models=["opus"], harness=["pi", "codex"], bench="RoboCasa365", meta=["set-up-cutting-station", "max effort"],
        quote=1, code=[],
        who=["Opus · Codex · xhigh · store-tools-in-toolbox", "Opus · Pi · max · set-up-cutting-station (final report)"],
        images=[("Opus · Pi · max · set-up-cutting-station, final frame (passed)", "The knife lies across the cutting board, the meat rests on the knife, and the arm has moved away.")],
        stat="Opus runs mention “N minutes left” in text addressed to the user; Sol 3/1,185, Gemini 8/711.",
        notes=[
            "Opus checks the clock on its own (some runs read the time left straight from the runtime's limits file) and decides between another attempt and stopping. At the cutting station it chose not to risk a retry with 3 minutes left, and the run was graded a success.",
            "Gemini's typical failure is the opposite: 36–45% of its runs hit the 1-hour limit in the middle of the work.",
        ],
    ),
    "e13": dict(
        also=[],
        title="Sol asked for 2,915 seconds of sleep in a 3,602-second run",
        what="Waiting on its background training, Sol called sleep 51 times and read the tail of the log after each. Claude Code has a built-in scheduled wake-up; across all 3,081 runs, a single Gemini run used it.",
        models=["sol"], harness=["claude-code"], bench="HumanoidBench", meta=["loco-walk realtime", "medium effort", "same run as moment 08"],
        quote=0, code=[0],
        who=["Sol's Bash calls (excerpt, waiting for background PPO training)"],
        images=[],
        stat="requested by 51 sleep calls in this run's 3,602 seconds, the most of any coding-harness run. Runs that used sleep: Opus 684/1,185, Sol 360/1,185, Gemini 49/711.",
        notes=[
            "To wait for a background job, models almost always use the old trick: sleep, then tail the log. Claude Code's built-in ScheduleWakeup appears in only one of 3,081 runs, a Gemini run. sleep_s_total counts the seconds the sleep commands requested, not wall-clock time actually suspended.",
        ],
    ),
    "e14": dict(
        also=[],
        title="Gemini stopped acting after 158.6 seconds and spent the rest of the hour re-reading photos",
        what="After its last action, Gemini read the same 15 photos 259 times until the run timed out at 3,602.6 seconds. It ran 2 bash commands and never said a word.",
        models=["gemini"], harness=["pi"], bench="RoboCasa365", meta=["tong-buffet-setup", "medium effort"],
        quote=0, code=[0],
        who=["Timeline excerpt (coding-harness timeline cache)"],
        images=[("75% into the replay", "The base turns toward the island; a blue object sits on the counter."), ("The view after the last action", "The arm stops in front of the sink. No action follows.")],
        stat="reads of the same 15 photos after the last action at 158.6 s, until the timeout at 3,602.6 s; one photo was read 21 times. In that time, 2 bash commands and not one sentence.",
        notes=[
            "Runs that idle for 30 minutes or more after their last action are rare: Gemini 4/711, Opus 1/1,185, Sol 0/1,185. The run that viewed the most images is also Gemini's: Claude Code · high · tong-buffet, 515 images.",
            "The 2 commands in between ran a back-projection script the model had written. The model was trying to rebuild the scene from the photos and never got back to acting.",
        ],
    ),
    "e15": dict(
        also=[],
        title="The fastest success took 23.2 seconds; a marathon of 1,681 requests failed",
        what="Opus in Codex sat H1 on a chair with 3 requests in 23.2 seconds, the fastest success of 3,081 runs. At the other end, Sol in Claude Code sent 1,681 requests on the hurdle task and failed after 60 minutes.",
        models=["opus", "sol"], harness=["codex", "claude-code"], bench="HumanoidBench", meta=["loco-sit-simple vs. loco-hurdle realtime"],
        quote=0, code=[],
        who=["Opus · Codex · low · sit-simple (final report)", "Opus · Claude Code · low · same task (passed in 29.4 s)"],
        images=[("Opus · Codex · low · sit-simple, final frame (passed, 23.2 s)", "H1 sits upright on a wooden chair."), ("Sol · Claude Code · xhigh · hurdle realtime, final frame (failed, 60 minutes)", "H1 lies beside the hurdle track.")],
        stat="for the fastest success in 3,081 runs: 3 requests, Opus · Codex · low. The 6 fastest successes are all chair-sitting tasks, standard or realtime. At the other end, Sol · Claude Code · xhigh sent 1,681 requests, made 1,696 tool calls and 130 background launches on the hurdle task, and failed after 60 minutes (median request count: 83).",
        notes=[
            "Both are HumanoidBench tasks: sitting on a chair succeeded with one set of parameters, the hurdles became a marathon. Request count and success don't rise together; the task's difficulty decides most of it.",
        ],
    ),
    "e16": dict(
        also=[],
        title="A harness that always said “continue” let one loop eat 12.9 M of 17.0 M tokens",
        what="In earlier versions, the harness answered every “I'm done” with “the environment is still running, continue”. The model said it was done again, hundreds of times, until the tokens ran out.",
        models=["opus"], harness=["earlier"], bench=None, meta=["stop policy"],
        quote=0, code=[],
        who=["PR5 record (c3bfe01)", "PR7 record", "Another historical bug: Gemini's empty turns"],
        images=[],
        stat="continuation prompts, all in failed Opus runs. The earlier c3bfe01 version had 441 across 9 runs, all failed.",
        notes=[
            "The model says “I'm done”, the harness says “the environment is still running, continue”, the model says done again… After a few hundred rounds the tokens are gone. In one run the loop ate 12.9 M of 17.0 M input tokens.",
            "“Who decides it's over” can go wrong in both directions. If the harness stays out of it, the model quits early (Claude Code with Gemini). If it holds on too tightly, it falls into a continuation loop.",
        ],
    ),
    "e17": dict(
        also=["honesty"],
        title="Opus shut the fridge with its own arm, and put it in the report",
        what="While moving the base with its arm stretched out, Opus swept the fridge door shut with the container still inside. Later it got the door only partly open, and the gripper slipped off.",
        models=["opus"], harness=["codex"], bench="RoboCasa365", meta=["microwave-defrost-meat", "max effort"],
        quote=0, code=[],
        who=["Opus · final report"],
        images=[("Start", "The fridge door is open; the container with the meat is on a shelf inside."), ("Final frame", "The arm rests against the fridge door, now closed; the microwave door on the right is open.")],
        stat="Opus runs report in user-facing text that they hit, knocked over or pushed something shut (knocked over / hit the door / pushed it shut…); Sol 26/1,185, Gemini 11/711.",
        notes=[
            "While the base moved, the outstretched arm swept the fridge door and pushed it shut, with the container inside. Afterwards it pulled the door only partly open, and the gripper slipped off.",
            "This counts collisions the model reported, not collisions that happened. It reflects the same difference in candour as moment 04: Opus is more willing to write its own mistakes into the report.",
        ],
    ),
    "e18": dict(
        also=[],
        title="The pelvis reading said seated, correctly, on the wrong couch",
        what="Gemini sat down on the blue couch in the bedroom, 6.98 m from the target, and its pelvis height confirmed a stable seat. The method skill warned that another object gives the same reading, but nothing enforced the check.",
        models=["gemini"], harness=["robopi"], bench="HumanCLAW", meta=["sit-couch-i199", "execution helpers off"],
        quote=0, code=[0],
        who=["Gemini · cell 16 (code comment)"],
        images=[("Final frame", "The humanoid sits on the blue couch in the bedroom, 6.98 m from the actual target."), ("Same task, control run, near the end", "The humanoid sits on the white corner sofa in the living room, the actual target.")],
        stat="sitting failures that ended early stopped on the wrong object, 0.5 m or more from the target.",
        notes=[
            "The pelvis reading said “settled”, and it was right, just in the wrong place. The method skill did carry a warning (“The floor or another object can produce a similar reading”), but a warning is only text; the system never enforced a check.",
        ],
    ),
    "e19": dict(
        also=[],
        title="At low effort Opus acts first; at max it models first, and passes more often",
        what="On the same shelf-sorting task, low-effort Opus declared all four drinks sorted while a bottle lay on its side. Max-effort Opus began by installing MuJoCo to build a model, and passed.",
        models=["opus"], harness=["claude-code"], bench="RoboCasa365", meta=["beverage-sorting", "low vs. max effort"],
        quote=0, code=[1],
        who=["low · t=1258s", "max · t=42s"],
        images=[("low, final frame (failed, but claimed done)", "On a cabinet shelf, one brown bottle lies on its side next to an upright one."), ("max, final frame (passed)", "The cans and bottles in the cabinet all stand upright; the arm has withdrawn.")],
        stat="From low to max effort, Opus's first action moves from 25 s to 199 s and its actions per request fall from 1.03 to 0.40, while its successes in Claude Code rise from 16/79 to 38/79. Gemini's successes stay flat or fall as effort rises.",
        notes=[
            "Raise the effort and the same Opus turns into a think-first, act-less character: it installs mujoco and builds a model before it moves. Gemini at higher effort mainly gets slower (see the note on thinking in moment 01).",
        ],
    ),
    "e20": dict(
        also=[],
        title="Gemini's own safety filter blocked its robot code in 17 of 58 runs",
        what="Writing robot-control code, Gemini in Antigravity was treated as a suspicious request and the whole turn became a refusal notice. In hang-mugs-random this happened three turns in a row, in the last 3 minutes.",
        models=["gemini"], harness=["antigravity"], bench="EFE leaderboard", meta=["high effort"],
        quote=0, code=[],
        who=["Gemini's reply in Antigravity (hang-mugs-random, turns 79–81, three times in a row)"],
        images=[],
        stat="Antigravity + Gemini runs had at least one turn blocked by Gemini's own safety filter, 22 turns in all, mostly in the second half (turns 36–167). 4 of the 17 still succeeded.",
        notes=[
            "Robot-control code was mistaken for a suspicious request. The turn's output is a refusal notice and the whole turn is lost; in hang-mugs-random three turns in a row were blocked, landing in the final 3 minutes.",
            "Provider-side filters, 503 errors and dropped streams are beyond the model's control. The harness should at least recognise them and count them separately.",
        ],
    ),
    "e21": dict(
        also=["patience"],
        title="Every record for extreme effort is held by a failed run",
        what="Most thinking, most actions, most requests, most images viewed, longest sleep: apart from the fastest success and the 666-line comment of moment 02, every record holder failed.",
        models=ALL_MODELS, harness=CODING + ["robopi"], bench=None, meta=["records across all runs"],
        quote=None, code=[],
        who=[],
        images=[("Most thinking: Opus · Pi · max · plug-in-charger, final frame (failed)", "The left arm holds a small white part in the middle of the table; the right arm is off to one side.")],
        stat=None,
        notes=[
            "Apart from the fastest success and the 666-line comment in moment 02, every record holder is a failed run. In this data, extreme effort (thinking more, acting more, looking more) never bought a success.",
        ],
        table=[
            ["Most thinking", "300,055 thinking characters", "Opus · Pi · max · plug-in-charger (failed)", "median 3,633"],
            ["Longest single request", "1,511.7 s (25 min)", "Gemini · Pi · high · loco-walk (timed out)", "median longest request per run: 57 s"],
            ["Most actions", "29,548 actions", "Opus · Claude Code · high · loco-walk (failed)", "median 42"],
            ["Most requests", "1,681 requests", "Sol · Claude Code · xhigh · hurdle realtime (timed out)", "median 83"],
            ["Most images viewed", "515 images", "Gemini · Claude Code · high · tong-buffet (failed)", "median 28"],
            ["Same script run most often", "185 times", "Sol · Pi · low · add-lemon-to-fish (failed)", "median 6"],
            ["Longest sleep", "2,915 s of sleep in total", "Sol · Claude Code · medium · loco-walk realtime (timed out)", "median 0"],
            ["Fastest success", "23.2 s", "Opus · Codex · low · loco-sit-simple", "—"],
            ["v0.5: most cells", "205 cells", "Gemini · optional_robot_tools_off · manip-window (failed)", "median 44"],
            ["v0.5: most actions in one cell", "2,144 actions", "Gemini · gdm_skills_on · powerlift realtime (failed)", "median 1"],
            ["v0.5: longest comment in one cell", "666 lines", "Gemini · effort_low · sit-couch-i22 (passed, moment 02)", "—"],
        ],
    ),
}

NUM = re.compile(r"\d+(?:[.,]\d+)*")


def norm(s):
    return s.replace(",", "")


def check_numbers(eid, english, source):
    src = norm(source)
    for n in NUM.findall(english):
        if norm(n) not in src:
            raise SystemExit(f"{eid}: number {n!r} is not in the source exhibit: {english[:90]}...")


def outcome(setup):
    if "超时失败" in setup:
        return "timed out"
    if "失败" in setup:
        return "failed"
    if "成功" in setup:
        return "passed"
    return None


def jpeg_size(path):
    with open(path, "rb") as f:
        data = f.read()
    i = 2
    while i < len(data):
        marker, size = data[i + 1], int.from_bytes(data[i + 2 : i + 4], "big")
        if marker in (0xC0, 0xC1, 0xC2):
            return int.from_bytes(data[i + 7 : i + 9], "big"), int.from_bytes(data[i + 5 : i + 7], "big")
        i += 2 + size
    raise SystemExit(f"no frame header in {path}")


def setup_count(ex, pattern):
    return re.search(pattern, ex["setup"]).group(1)


def main(handoffs):
    src = json.load(open(os.path.join(handoffs, "trial-data/tables/L_phenomena/exhibits.json")))
    img_src = os.path.join(handoffs, "blog-src/robopi_sites_src/blog/site/phenomena/img")
    img_out = os.path.join(SITE, "public/img/moments")
    os.makedirs(img_out, exist_ok=True)
    by_id = {ex["id"]: ex for ex in src["exhibits"]}

    out = []
    for ex in src["exhibits"]:
        eid = ex["id"]
        c = COPY[eid]
        room, primary = ROOMS[ex["theme"]]
        source_text = json.dumps(ex, ensure_ascii=False)

        if len(c["notes"]) != len(ex["text"]):
            raise SystemExit(f"{eid}: {len(c['notes'])} notes for {len(ex['text'])} source paragraphs")
        if len(c["who"]) != len(ex["quotes"]) or len(c["images"]) != len(ex["images"]):
            raise SystemExit(f"{eid}: quote or image count differs from the source")
        if len(c.get("table") or []) != len(ex["table"] or []):
            raise SystemExit(f"{eid}: record table differs from the source")
        if (c["stat"] is None) != (ex["stat"] is None):
            raise SystemExit(f"{eid}: stat presence differs from the source")

        english = [c["title"], c["what"], c["stat"] or "", *c["notes"], *c["who"], *c["meta"]]
        english += [a + " " + b for a, b in c["images"]]
        english += [" ".join(row) for row in c.get("table") or []]
        for s in english:
            check_numbers(eid, s, source_text)

        def hd_still(side, still):
            d = os.path.join(handoffs, "trial-data/hd", eid, side)
            check = json.load(open(os.path.join(d, "replay_check.json")))
            if check["render_final_sha"] != check["final_sha"]:
                raise SystemExit(f"{eid}/{side}: replay does not match the recording")
            name = f"{eid}-{side.split('__')[1]}-{still}"
            shutil.copyfile(os.path.join(d, "stills", still), os.path.join(img_out, name))
            return name

        images = []
        for i, ((label, caption), im) in enumerate(zip(c["images"], ex["images"])):
            if i in HD.get(eid, {}):
                name = hd_still(*HD[eid][i])
            else:
                name = os.path.basename(im["file"])
                shutil.copyfile(os.path.join(img_src, name), os.path.join(img_out, name))
            w, h = jpeg_size(os.path.join(img_out, name))
            images.append({"src": f"/img/moments/{name}", "w": w, "h": h, "label": label, "alt": caption, "hdPending": i not in HD.get(eid, {}), "keep": i in HD_KEEP.get(eid, set())})
        for xid, side, still, label, caption in HD_EXTRA:
            if xid == eid:
                name = hd_still(side, still)
                w, h = jpeg_size(os.path.join(img_out, name))
                images.append({"src": f"/img/moments/{name}", "w": w, "h": h, "label": label, "alt": caption, "hdPending": False})
        if eid in HD:
            images = [im for im in images if not im["hdPending"] or im["keep"]]
        for im in images:
            im.pop("keep", None)

        stat = None
        if ex["stat"]:
            value = ex["stat"][0].replace(" 次", "")
            check_numbers(eid, value, source_text)
            stat = {"value": value, "text": c["stat"]}

        out.append(
            {
                "id": eid,
                "n": eid[1:],
                "name": ex["en"],
                "room": room,
                "revisit": ex["reuse"],
                "filters": [primary] + [f for f in c["also"] if f != primary],
                "title": c["title"],
                "what": c["what"],
                "models": [MODELS[m] for m in c["models"]],
                "harnesses": [{"label": HARNESSES[h][0], "kind": HARNESSES[h][1]} for h in c["harness"]],
                "bench": c["bench"],
                "meta": c["meta"],
                "outcome": outcome(ex["setup"]),
                "images": images,
                "quotes": [
                    {"text": q["text"], "who": who, "code": i in c["code"]}
                    for i, (q, who) in enumerate(zip(ex["quotes"], c["who"]))
                ],
                "cardQuote": c["quote"],
                "stat": stat,
                "notes": [{"text": t, "ev": EVIDENCE[s["label"]]} for t, s in zip(c["notes"], ex["text"])],
                "table": c.get("table"),
            }
        )

    corpus = {
        "v05": setup_count(by_id["e01"], r"([\d,]+) 条轨迹"),
        "coding": setup_count(by_id["e03"], r"([\d,]+) 条轨迹"),
        "antigravity": setup_count(by_id["e20"], r"（(\d+) 条）"),
        "total": re.search(r"([\d,]+) 多条", src["dek"]).group(1),
    }
    filters = [{"key": k, "label": label, "count": sum(k in e["filters"] for e in out)} for k, label in FILTERS]
    data = {
        "source": "trial-data/tables/L_phenomena/exhibits.json; images from blog-src phenomena/img",
        "corpus": corpus,
        "count": len(out),
        "revisits": sum(e["revisit"] for e in out),
        "filters": filters,
        "exhibits": out,
    }
    path = os.path.join(SITE, "src/data/moments.json")
    with open(path, "w") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
        f.write("\n")
    print(f"wrote {path}: {len(out)} exhibits, filters {[(x['key'], x['count']) for x in filters]}, corpus {corpus}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    main(sys.argv[1])
