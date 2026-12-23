export const HUE: Record<string, string> = {
	"Robo-Pi": "var(--h-coral)",
	"Codex": "var(--h-peri)",
	"Claude Code": "var(--h-teal)",
	"Generic Pi": "var(--h-ochre)",
};
export const fmt1 = (v: number) => (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, "");
export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
