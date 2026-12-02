// Editorial copy for the Skill Atlas (/skills/). Numbers live in skills.json (scripts/derive-skills.py);
// this file holds only words: situation labels, one-line checks paraphrased from each method's
// feedback section, and a caption for each replay trial ({pre} and {actions} are filled from the data).

export const groupCopy: Record<string, { name: string; situation: string }> = {
	"perception-localization": { name: "Perception & localisation", situation: "Can't find it, or can't tell it apart" },
	"grasp-transport": { name: "Grasp & carry", situation: "Has to pick it up and carry it" },
	"alignment-placement": { name: "Align & place", situation: "Has to put it exactly in place" },
	"articulated-controls": { name: "Articulated objects & controls", situation: "Doors, drawers, buttons and dials" },
	"tool-material-use": { name: "Tools & materials", situation: "Has to wipe, pour, stir or run an appliance" },
	"dynamic-sequences": { name: "Dynamics & sequences", situation: "Something moves, or order matters" },
	"navigation-support": { name: "Navigation & body support", situation: "Has to walk there, or sit down" },
	"whole-body-realtime": { name: "Whole-body & realtime", situation: "A humanoid balancing in real time" },
};

export const checks: Record<string, string> = {
	"search-and-reacquire": "After each approach step, look for the target patch in a small box near a known landmark, and confirm it from an oblique second view: colour alone does not identify it.",
	"instance-assignment": "After every move, match each new detection to an old identity inside a motion gate. If two assignments both fit, take a separating view before acting.",
	"measure-a-feature": "Measure the hole, tip or edge itself from solid points around it, not the empty centre, and check the depth reading is valid before moving to it.",
	"update-the-frame": "After the base moves, re-express the stored target from the base pose that was actually reached, not the one that was commanded.",
	"choose-a-useful-grasp": "After closing, lift a little and check that both marked patches, including the functional end, rose with the hand. If the object tilts, set it down and move the grasp.",
	"verify-the-lift": "After a short lift, compare how far the hand rose with how far the payload rose. Gripper closure alone cannot tell an empty grasp from a slip.",
	"handover": "During a small separating probe, check that the payload follows the receiving hand before the giving hand opens.",
	"share-the-load": "After a short lift, compare the rise at both ends. If only one end follows, put it back; if the slope grows, trim the hand heights.",
	"carry-through-clearance": "At the entrance, compare the payload's width plus the hands with the measured gap before advancing. If it does not fit, back out along the last clear stretch.",
	"target-the-held-feature": "At a clear waypoint, measure where the held feature is, not the wrist, and correct the remaining offset to the target in a capped step.",
	"seat-and-unjam": "After a short push along the insertion axis, check how far the tip went past the rim. If it stopped short, back out to clearance and realign.",
	"turn-about-an-axis": "After a short turn, compare how far a mark on the part turned with how far the wrist turned. If only the wrist turned, unload and re-index.",
	"transfer-to-support": "Unload partway first and check that neither end sinks or drifts. Only then open the hand and withdraw.",
	"pack-and-nest": "At the mouth, measure the margins between the part's edges and both walls. Go deeper only if both are clear; otherwise back out.",
	"push-and-exchange": "After a short push, re-measure the centre and heading. If the part turned when it should have slid, move the line of push toward its centre.",
	"latch-hinge-and-clear": "After a short opening motion, check that the door edge moved away from the frame, not just the handle, and recompute the pull direction from where the handle now is.",
	"slide-on-a-rail": "After a short pull, measure how far the drawer front moved against the fixed frame. Hand travel is not drawer travel.",
	"press-release-and-count": "Read the indicator from the same receipt as the press, and count a press only after a release has been seen.",
	"verify-a-setting": "After turning the control, read the device's own output rather than the dial, and correct in small turns until it is within tolerance.",
	"pivot-about-the-outlet": "During a small tilt, check that the outlet stays centred over the receiver's opening, and correct the wrist before tilting further.",
	"track-a-working-end": "During a short test stroke, track the tool tip rather than the grip, and check its travel and height against the surface.",
	"sweep-wipe-or-brush": "After each stroke, measure how much residue is left in a test patch before moving on or overlapping the next stroke.",
	"stir-inside-a-vessel": "Before each arc, estimate the hidden tip from the visible shaft and check its distance to the rim and the bottom.",
	"sequence-an-appliance": "Check the loading interlock before activating once, then read the running lamp before opening or retrieving.",
	"intercept-in-time": "Estimate where the moving target will be from two captures, and close the gripper only when that point falls inside the capture radius.",
	"fold-and-relocate": "After a small lift, check that the corner rose and the layer that should stay down did not, before folding along the crease.",
	"follow-an-event-sequence": "After each event, read the environment's acknowledgement counter and advance only when the event was counted.",
	"approach-and-detour": "During a straight probe, check that the landmark grew in the image. If it did not, the approach is blocked and a detour is due.",
	"seat-and-settle": "After one descent, read the change in pelvis height. If it is still lowering and the body is over the seat, descend again in a smaller step.",
	"recover-standing-support": "After a weight transfer, compare body tilt and roll rate with the earlier sample. If it is falling, replant the foot on the falling side.",
	"adjust-the-step": "After a step, measure the pelvis's actual progress in a side view and set the next swing-hip target from it.",
	"clear-and-land": "During the crossing, check the swing foot's height and horizontal margin over the obstacle's lip before lowering it.",
	"lift-with-support": "Raise the arm target only when both ends of the load rise together and body tilt stays inside the stable band.",
	"repair-a-late-plan": "Read the control clock. If the plan is late, schedule the next rows from the current tick, not from the original plan.",
	"correct-in-hand-orientation": "After a small wrist twist, measure the object's orientation from three markers. If it did not follow the wrist, tighten the grasp before twisting again.",
};

export const trialCopy: Record<string, { label: string; story: string }> = {
	"control:humanclaw-sit-couch-i164-standard": {
		label: "Sit on the living-room sofa",
		story: "Saved a view of the target seat, sat, and asked for a second, lower sit only after the pelvis reading showed the first one had lowered it.",
	},
	"no_skills:humanclaw-sit-couch-i164-standard": {
		label: "Same sofa, skills removed",
		story: "No method to read. It backed up and sat in a single call, with no saved view and no reading checked, and stopped in front of the sofa.",
	},
	"action_helpers_off:humanclaw-sit-couch-i199-standard": {
		label: "The wrong sofa",
		story: "Copied the seat-and-settle feedback cell line by line. The pelvis reading said settled, so it stopped, on a sofa 6.98 m from the target.",
	},
	"control:humanclaw-sit-toilet-i112-standard": {
		label: "Sit on the toilet",
		story: "Read seat-and-settle in cell 1 and search-and-reacquire in cell 2, one of the few runs that opens a second method after the first cell.",
	},
	"control:humanclaw-nav-tv-i110-standard": {
		label: "Walk to the TV",
		story: "Read search-and-reacquire, then spent the whole action budget walking: almost every cell is a step, and it ended outside a glass door.",
	},
	"control:robocasa365-clear-sink-i00-standard": {
		label: "Clear the vegetables into the sink",
		story: "Read two methods in the first cell, then spent {pre} cells looking and computing before the first action. {actions} action calls finished the job.",
	},
	"control:robocasa365-microwave-defrost-meat-i00-standard": {
		label: "Defrost meat in the microwave",
		story: "Read sequence-an-appliance, which rarely precedes a success, and ran into the 60-minute limit.",
	},
	"control:robodojo-pour-balls-into-vase-i00-standard": {
		label: "Pour balls into a vase",
		story: "Read pivot-about-the-outlet and measured the cup's rim instead of its centre, keeping the outlet over the vase. {actions} action calls.",
	},
	"control:robodojo-hang-mugs-i00-standard": {
		label: "Hang mugs on a rack",
		story: "Read target-the-held-feature, measured for {pre} cells before the first action, and hit the 60-minute limit with the task unfinished.",
	},
	"control:humanoidbench-loco-hurdle-i00-realtime": {
		label: "Humanoid hurdle, realtime",
		story: "Read four whole-body methods at once, came back for repair-a-late-plan late in the run, and never cleared the hurdle.",
	},
};
