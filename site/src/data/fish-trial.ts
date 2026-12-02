import replay from "./fish-replay.json";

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
}

const startAlt =
	"Robot camera view into an open fridge: the fish sits on a white plate on the middle shelf, and the arm is at its start pose.";
const { claudeCode: cc, roboPi: rp } = replay;
const last = rp.frames.length - 1;

// Frames and timings are derived from the trial bundles by scripts/derive-data.py.
export const fishTrial = {
	suite: "RoboCasa365",
	task: "Take the fish out of the fridge and put it on the cutting board on the kitchen island.",
	model: "Gemini 4 Argon",
	span: Math.ceil(rp.end),
	runs: [
		{
			key: "claude-code",
			harness: "Claude Code",
			tone: "other",
			end: cc.end,
			outcome: "stalled",
			frames: cc.frames.map((f) => ({ ...f, alt: startAlt })),
			endLabel: "Ended",
			endStats: `${cc.actions} actions`,
			quote: "Next Steps: Write an inverse kinematics solver and verify reachability",
			quoteNote: "The model's turn ended, and Claude Code took that as the end of the task.",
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
						: i === last
							? "The robot has driven to the kitchen island; the fish lies on the cutting board next to the sink."
							: "",
			})),
			endLabel: "Success",
			endStats: `${rp.requests} requests · ${rp.controlSteps} control steps`,
			quote: "lowered the fish onto the center of the cutting board, released the gripper, lifted clear…",
			quoteNote: "The environment's verifier confirmed it.",
		},
	] satisfies TrialRun[],
};
