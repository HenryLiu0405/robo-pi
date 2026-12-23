// Positioning strings in one place.
export const copy = {
	home: {
		tagline: "The minimal harness for robots",
		lede: "Plug any model into a robot.",
		support: "Robo-Pi is Pi plus a small runtime for the part a model cannot do for itself: the fast, irreversible part. The model gets one tool: a Python REPL that stays connected to the robot. The runtime executes and gates every action sent through the robot interface, returns a receipt for it, and runs the model's controllers at the robot's rate.",
	},
	blog: {
		title: "How much harness does a robot need?",
		dek: "Across more than 5,000 simulated episodes, models wrote back the slow, reversible helpers we removed, such as pixel-to-3D projection in 54 of 54 attempts, but solved 15 fewer tasks, over valid attempts on 180 tasks, when the helpers that execute actions were taken away. Robo-Pi is Pi plus a small runtime for that fast, irreversible part; everything else is left to the model or to optional skills.",
	},
	whyPi: {
		title: "Why build on Pi?",
		lede: "Pi keeps its core minimal on purpose, and that is the thesis here too. Robo-Pi leaves Pi's packages untouched and adds only the fast, irreversible part a model cannot write for itself; skills and robot tools are optional.",
	},
};
