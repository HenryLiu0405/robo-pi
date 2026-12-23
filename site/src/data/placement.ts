import type { CellKey } from "./ablations";

export interface Cell {
	key: CellKey;
	speed: "fast" | "slow";
	undo: "reversible" | "irreversible";
	owner: "core" | "model";
	ownerLabel: string;
	title: string;
	rule: string;
	items: string[];
	teaser: string;
	verdict: string;
	points: string[];
}

export const cells: Cell[] = [
	{
		key: "fast-rev",
		speed: "fast",
		undo: "reversible",
		owner: "core",
		ownerLabel: "Runtime, for efficiency",
		title: "Make it cheap",
		rule: "The model could do it, but every call costs time and tokens.",
		items: ["observation IDs", "caching", "image budget"],
		teaser: "Tunable: all three image caps land inside the noise band",
		verdict: "Efficiency settings are tunable, not load-bearing.",
		points: [
			"Capping the images sent to the model at 5 or 10 per request solves 5 and 3 fewer tasks on valid attempts (6 and 5 counting all attempts), inside run-to-run noise.",
			"The cap of 50 solves 7 fewer on valid attempts. Counting all attempts it looks worse, 16 fewer, because most of that loss sits in the slow-provider window.",
			"So the runtime provides these to save time and tokens, and the exact setting is a dial, not a wall.",
		],
	},
	{
		key: "fast-irr",
		speed: "fast",
		undo: "irreversible",
		owner: "core",
		ownerLabel: "Runtime owns it",
		title: "Own the control",
		rule: "It must run at the robot's pace, and a mistake cannot be taken back.",
		items: ["action execution", "low-level controllers", "the action gate", "learned policies"],
		teaser: "15 fewer tasks without action helpers, on valid attempts",
		verdict: "Take execution away and the model plans forever.",
		points: [
			"Over valid attempts on the 180 tasks, Robo-Pi solves 15 fewer without the action execution helpers; counting all attempts, 26 fewer.",
			"Counting all attempts, RoboDojo attempts that never sent a single action rose from 4 to 18; 9 of the 18 had slow provider responses.",
			"Sweeping blocks into a dustpan, the model located all three blocks, solved IK and wrote its own interpolation, and at cell 24 was still analysing orientations. The full harness was moving by cell 26.",
		],
	},
	{
		key: "slow-rev",
		speed: "slow",
		undo: "reversible",
		owner: "model",
		ownerLabel: "Model or extension",
		title: "Leave it to the model",
		rule: "Slow enough to write on the spot, and safe to get wrong.",
		items: ["geometry", "planning", "reading skills", "tools the model writes"],
		teaser: "Remove projection and the model writes it back, 54 of 54 times",
		verdict: "Remove the geometry helpers and the model writes them back.",
		points: [
			"Without the pixel-to-world helper, the model wrote its own back-projection in 54 of 54 RoboDojo attempts; 40 named the function pixel_to_world.",
			"Without the spatial helpers Robo-Pi solves 5 fewer on valid attempts, inside the noise; counting all attempts it is 17 fewer, most of it in the slow-provider window. The optional helpers as a group go the same way: 9 fewer on valid attempts, 20 counting all.",
			"Skills hold either way: 15 fewer tasks without them, on valid and on all attempts. They are packages that teach the model to use the runtime, which is why they ship as extensions and still matter.",
		],
	},
	{
		key: "slow-irr",
		speed: "slow",
		undo: "irreversible",
		owner: "core",
		ownerLabel: "Runtime supervises",
		title: "Keep the books",
		rule: "Slow to unfold, but an ended episode or a spent budget does not come back.",
		items: ["stop conditions", "deadline", "action budget"],
		teaser: "Failed runs spend 98 of 100 actions; coding harnesses keep no count",
		verdict: "Nobody keeps the books, so budgets run out unnoticed.",
		points: [
			"There is no switch to ablate here, because none of the coding harnesses has this layer at all. The evidence is how runs end without it.",
			"In HumanCLAW sitting tasks, failed attempts used a median of 98 of their 100 actions; successful ones used 51.",
			"Of the 77 paired tasks the coding harnesses lost, 39 timed out and 8 never acted. Robo-Pi's action receipts record the remaining budget where the environment reports it, though the model does not yet see all of it.",
		],
	},
];
