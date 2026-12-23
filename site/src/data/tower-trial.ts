import replay from "./tower-replay.json";

export interface TrialFrame {
	t: number;
	src: string;
	alt: string;
}

export interface TrialRun {
	key: string;
	harness: string;
	tone: "accent" | "other";
	end: number;
	outcome: "success" | "stalled";
	frames: TrialFrame[];
	endLabel: string;
	endStats: string;
	quote: string;
	quoteNote: string;
	how: string;
	events: { t: number; label: string }[];
}

const startAlt =
	"The head camera of a two-arm ARX robot: eight wooden blocks lie flat on a table, two long boards in the middle, white pillars, a tan plank, a green roof.";
const { genericPi: gp, roboPi: rp } = replay;
const lastRp = rp.frames.length - 1;
const lastGp = gp.frames.length - 1;

// Frames and timings come from the two trial records (see tower-replay.json "source").
// Both clocks start when the agent session starts; the task budget is one hour.
export const towerTrial = {
	suite: "RoboDojo",
	task: "Build the three-level tower: pillars, long board, pillars, short board, plank, roof.",
	model: "Gemini 4 Argon",
	span: Math.ceil(gp.end),
	runs: [
		{
			key: "generic-pi",
			harness: "Generic Pi",
			tone: "other",
			end: gp.end,
			outcome: "stalled",
			frames: gp.frames.map((f, i) => ({
				...f,
				alt:
					i === 0
						? startAlt
						: i === lastGp
							? "The arms hold the long board in the air; the pillars under it are scattered and the tower is not standing."
							: "",
			})),
			how: "sends end-effector targets, reads the warning afterwards",
			events: [{ t: 2121, label: "tower falls" }],
			endLabel: "Timeout, tower down",
			endStats: `${gp.turns} model turns · ${gp.controlSteps} control steps`,
			quote: "left_arm: reached 0.022 m from the target",
			quoteNote:
				"The receipt for the short-board placement at minute 35. The warning was there, but the board had already landed on a pillar's edge and the tower was down. The next image showed it, and the model spent its last 25 minutes rebuilding.",
		},
		{
			key: "robo-pi",
			harness: "Robo-Pi",
			tone: "accent",
			end: rp.end,
			outcome: "success",
			frames: rp.frames.map((f, i) => ({
				...f,
				alt:
					i === 0
						? startAlt
						: i === lastRp
							? "The three-level tower stands in the middle of the table with the green roof on top; both arms are back at their start poses."
							: "",
			})),
			how: "checks reachability first, sends joint trajectories, re-measures each layer",
			events: [{ t: 1584, label: "verified" }],
			endLabel: "Success, verified",
			endStats: `${rp.turns} model turns · ${rp.controlSteps} control steps`,
			quote: "The three-level wooden tower has been assembled and the episode finished.",
			quoteNote: "Same model, same blocks, same plan. Each pose was checked for reachability before it was sent, and after each layer the model measured what stood. The verifier agreed at minute 26.",
		},
	] satisfies TrialRun[],
};
