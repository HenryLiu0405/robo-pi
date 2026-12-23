export const HUE: Record<string, string> = {
	"Robo-Pi": "var(--hue-robopi)",
	"Codex": "var(--hue-codex)",
	"Claude Code": "var(--hue-cc)",
	"Generic Pi": "var(--hue-pi)",
};
export const fmt1 = (v: number) => (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, "");
export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
