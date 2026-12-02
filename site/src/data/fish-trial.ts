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

const start: TrialFrame = {
	t: 0,
	src: "/img/fish-claude-code-end.jpg",
	alt: "Robot camera view into an open fridge: the fish sits on a white plate on the middle shelf, and the arm is at its start pose.",
};

export const fishTrial = {
	suite: "RoboCasa365",
	task: "Take the fish out of the fridge and put it on the cutting board on the kitchen island.",
	model: "Gemini 4 Argon",
	span: 1620,
	runs: [
		{
			key: "claude-code",
			harness: "Claude Code",
			tone: "other",
			end: 202,
			outcome: "stalled",
			frames: [start],
			endLabel: "Ended",
			endStats: "0 actions",
			quote: "Next Steps: Write an inverse kinematics solver and verify reachability",
			quoteNote: "The model's turn ended, and Claude Code took that as the end of the task.",
		},
		{
			key: "robo-pi",
			harness: "Robo-Pi",
			tone: "accent",
			end: 1620,
			outcome: "success",
			frames: [
				start,
				{
					t: 1620,
					src: "/img/fish-robo-pi-end.jpg",
					alt: "The robot has driven to the kitchen island; the fish lies on the cutting board next to the sink.",
				},
			],
			endLabel: "Success",
			endStats: "67 requests · 916 control steps",
			quote: "lowered the fish onto the center of the cutting board, released the gripper, lifted clear…",
			quoteNote: "The environment's verifier confirmed it.",
		},
	] satisfies TrialRun[],
};
