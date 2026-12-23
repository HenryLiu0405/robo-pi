import table from "./ablations.json";
import methods from "./methods.json";

export type CellKey = "fast-rev" | "fast-irr" | "slow-rev" | "slow-irr";

export interface PairedResult {
	pairs: number;
	gains: number;
	losses: number;
	net: number;
	p: number;
}

export interface Ablation {
	key: string;
	label: string;
	cell: CellKey | null;
	all: PairedResult;
	clean: PairedResult;
}

type ArmKey = keyof typeof table.arms;

// Gemini 4 Argon on Robo-Pi, 180 tasks, paired against the full harness.
// "clean" drops pairs where either trial fell in the 2026-11-27 slow-provider window.
// Numbers come from tables/A_v05/sensitivity.csv via scripts/derive-data.py.
const arms: { key: ArmKey; label: string; cell: CellKey | null }[] = [
	{ key: "action_helpers_off", label: "No action helpers", cell: "fast-irr" },
	{ key: "optional_robot_tools_off", label: "No optional helpers", cell: "slow-rev" },
	{ key: "spatial_off", label: "No spatial helpers", cell: "slow-rev" },
	{ key: "no_skills", label: "No general skills", cell: "slow-rev" },
	{ key: "effort_low", label: "Low effort", cell: null },
	{ key: "cap50", label: "Image cap 50", cell: "fast-rev" },
	{ key: "gdm_skills_on", label: "+ 19 external skills", cell: "slow-rev" },
	{ key: "sam3_on", label: "+ SAM3 segmentation", cell: "slow-rev" },
	{ key: "cap5", label: "Image cap 5", cell: "fast-rev" },
	{ key: "cap10", label: "Image cap 10", cell: "fast-rev" },
	{ key: "embodied_prompt", label: "Embodied prompt", cell: null },
	{ key: "effort_high", label: "High effort", cell: null },
];

export const ablations: Ablation[] = arms.map((a) => ({ ...a, ...table.arms[a.key] }));

export const noiseBand = { lo: methods.noise.bands.all.lo, hi: methods.noise.bands.all.hi };
