export const glossary: Record<string, { term: string; def: string }> = {
	harness: {
		term: "Harness",
		def: "The software between a language model and the world it acts in: the tools the model can call, the loop that feeds results back, and the rules for when a run ends. Claude Code, Codex and Pi are harnesses built for code.",
	},
	"control-os": {
		term: "Control OS",
		def: "A harness that acts like an operating system for a robot: it provides drivers and services so the model does not rebuild them, and it runs the closed loop (look, act, check) that the model is too slow to run itself.",
	},
	ablation: {
		term: "Ablation",
		def: "Switch off one feature, rerun the same tasks with everything else unchanged, and count how many tasks are lost or gained. Here each ablation is paired task by task against the full harness on 180 tasks.",
	},
	"noise-band": {
		term: "Noise band",
		def: "How much the result moves when nothing changes. Rerunning the same 180 tasks shifts the count by roughly -12 to +11 tasks, so smaller differences are not evidence of anything.",
	},
	"slow-window": {
		term: "Slow-provider window",
		def: "A stretch of time when the model provider returned bursts of HTTP 503 errors and very slow replies. Trials that fell in it failed for reasons unrelated to the harness, so we also report every result without them.",
	},
	receipt: {
		term: "Receipt",
		def: "A record Robo-Pi returns for every robot action: what was requested, whether it executed, and what the environment reported back. The model can check the world through receipts instead of trusting its own memory.",
	},
	efe: {
		term: "Embodied First Exam (EFE)",
		def: "A benchmark of simulated robot tasks graded by a verifier that reads the final state of the world. Its tasks span arms, dexterous hands, humanoids and musculoskeletal bodies.",
	},
	repl: {
		term: "Persistent REPL",
		def: "A Python session that stays alive across calls. Variables, functions and the robot connection defined in one cell are still there in the next.",
	},
	ik: {
		term: "Inverse kinematics (IK)",
		def: "Working out the joint angles that put a robot's hand at a given position and orientation.",
	},
	vla: {
		term: "VLA",
		def: "Vision-language-action model: a learned policy that maps camera images and an instruction directly to robot actions.",
	},
};

export const evidence = {
	direct: {
		glyph: "●",
		label: "Direct measurement",
		def: "Counted straight from trajectories, logs or verifier results.",
	},
	correlation: {
		glyph: "◐",
		label: "Correlation",
		def: "An association in the data, without controls for every confounder.",
	},
	inference: {
		glyph: "○",
		label: "Our interpretation",
		def: "What we read from trajectories. Plausible, not measured.",
	},
} as const;

export type EvidenceKind = keyof typeof evidence;
