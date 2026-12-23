const HUES: Record<string, string> = {
	"alignment-placement": "sky",
	"articulated-controls": "violet",
	"dynamic-sequences": "teal",
	"grasp-transport": "orange",
	"navigation-support": "green",
	"perception-localization": "peri",
	"tool-material-use": "ochre",
	"whole-body-realtime": "coral",
};

export const skillHueStyle = (group: string) => {
	const h = HUES[group];
	return `--hue-skill: var(--h-${h}); --hue-skill-ink: var(--h-${h}-ink); --hue-skill-wash: var(--h-${h}-wash);`;
};
