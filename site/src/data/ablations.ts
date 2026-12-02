export type CellKey = "fast-rev" | "fast-irr" | "slow-rev" | "slow-irr";

export interface Ablation {
	key: string;
	label: string;
	cell: CellKey | null;
	all: { net: number; p: number };
	clean: { net: number; p: number; n: number };
}

// Gemini 4 Argon on Robo-Pi, 180 tasks, paired against the full harness.
// "clean" drops pairs where either trial fell in the 2026-11-27 slow-provider window.
// Source: analysis/A_v05/sensitivity.csv (bench = ALL), as plotted in the published forest figure.
export const ablations: Ablation[] = [
	{ key: "action_helpers_off", label: "No action helpers", cell: "fast-irr", all: { net: -26, p: 0.0007 }, clean: { net: -15, p: 0.032, n: 144 } },
	{ key: "optional_robot_tools_off", label: "No optional helpers", cell: "slow-rev", all: { net: -20, p: 0.0029 }, clean: { net: -9, p: 0.14, n: 144 } },
	{ key: "spatial_off", label: "No spatial helpers", cell: "slow-rev", all: { net: -17, p: 0.024 }, clean: { net: -5, p: 0.49, n: 134 } },
	{ key: "no_skills", label: "No general skills", cell: "slow-rev", all: { net: -15, p: 0.024 }, clean: { net: -15, p: 0.024, n: 166 } },
	{ key: "effort_low", label: "Low effort", cell: null, all: { net: -17, p: 0.021 }, clean: { net: -12, p: 0.088, n: 147 } },
	{ key: "cap50", label: "Image cap 50", cell: "fast-rev", all: { net: -16, p: 0.019 }, clean: { net: -7, p: 0.28, n: 143 } },
	{ key: "gdm_skills_on", label: "+ 19 external skills", cell: "slow-rev", all: { net: -12, p: 0.13 }, clean: { net: -11, p: 0.15, n: 172 } },
	{ key: "sam3_on", label: "+ SAM3 segmentation", cell: "slow-rev", all: { net: -12, p: 0.11 }, clean: { net: -9, p: 0.23, n: 161 } },
	{ key: "cap5", label: "Image cap 5", cell: "fast-rev", all: { net: -6, p: 0.43 }, clean: { net: -5, p: 0.51, n: 160 } },
	{ key: "cap10", label: "Image cap 10", cell: "fast-rev", all: { net: -5, p: 0.56 }, clean: { net: -3, p: 0.77, n: 160 } },
	{ key: "embodied_prompt", label: "Embodied prompt", cell: null, all: { net: -3, p: 0.77 }, clean: { net: -3, p: 0.75, n: 160 } },
	{ key: "effort_high", label: "High effort", cell: null, all: { net: 10, p: 0.13 }, clean: { net: 11, p: 0.08, n: 158 } },
];

export const noiseBand = { lo: -12, hi: 11 };
