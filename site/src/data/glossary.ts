export const glossary: Record<string, { term: string; def: string }> = {
	"noise-band": {
		term: "Noise band",
		def: "How much the result moves when nothing changes. Rerunning the same 180 tasks moves the count by up to about 11 tasks either way, so smaller differences are not evidence of anything.",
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
	ik: {
		term: "Inverse kinematics (IK)",
		def: "Working out the joint angles that put a robot's hand at a given position and orientation.",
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
