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
		ownerLabel: "Core, for efficiency",
		title: "Make it cheap",
		rule: "The model could do it, but every call costs time and tokens.",
		items: ["observation IDs", "caching", "image budget"],
		teaser: "Tunable: all three image caps land inside the noise band",
		verdict: "Efficiency settings are tunable, not load-bearing.",
		points: [
			"Capping the images sent to the model at 5 or 10 per request solves 6 and 5 fewer of 180 tasks, inside run-to-run noise.",
			"The cap of 50 looks worse, 16 fewer, but most of that loss sits in the slow-provider window: without those pairs it is 7 fewer.",
			"So the core provides these to save time and tokens, and the exact setting is a dial, not a wall.",
		],
	},
	{
		key: "fast-irr",
		speed: "fast",
		undo: "irreversible",
		owner: "core",
		ownerLabel: "Core owns it",
		title: "Own the control",
		rule: "It must run at the robot's pace, and a mistake cannot be taken back.",
		items: ["action execution", "low-level controllers", "balance", "the action gate"],
		teaser: "26 fewer of 180 tasks without action helpers; 18 runs never moved",
		verdict: "Take execution away and the model plans forever.",
		points: [
			"Without the action execution helpers, Robo-Pi solves 26 fewer of 180 tasks, and still 15 fewer after dropping slow-provider pairs.",
			"On RoboDojo, attempts that never sent a single action rose from 4 to 18.",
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
		items: ["geometry", "planning", "tools the model writes", "skills"],
		teaser: "Remove projection and the model writes it back, 54 of 54 times",
		verdict: "Remove the geometry helpers and the model writes them back.",
		points: [
			"Without the pixel-to-world helper, the model wrote its own back-projection in 54 of 54 RoboDojo attempts; 40 named the function pixel_to_world.",
			"Without spatial helpers Robo-Pi solves 17 fewer, but only 5 fewer, inside the noise, once slow-provider pairs are dropped. Optional helpers go the same way, from 20 fewer to 9.",
			"Skills are the one entry that holds either way: 15 fewer of 180 without them. They are packages that teach the model to use the core, which is why they ship as extensions and still matter.",
		],
	},
	{
		key: "slow-irr",
		speed: "slow",
		undo: "irreversible",
		owner: "core",
		ownerLabel: "Core supervises",
		title: "Keep the books",
		rule: "Slow to unfold, but an ended episode or a spent budget does not come back.",
		items: ["stop conditions", "action budget", "deadlines"],
		teaser: "Failed runs spend 98 of 100 actions; coding harnesses keep no count",
		verdict: "Nobody keeps the books, so budgets run out unnoticed.",
		points: [
			"There is no switch to ablate here, because none of the coding harnesses has this layer at all. The evidence is how runs end without it.",
			"In HumanCLAW sitting tasks, failed attempts used a median of 98 of their 100 actions; successful ones used 51.",
			"Of the 77 paired tasks the coding harnesses lost, 39 timed out and 8 never acted. Robo-Pi puts the remaining budget into every action receipt.",
		],
	},
];
