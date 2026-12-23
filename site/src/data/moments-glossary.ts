// Terms used on /moments/ that the shared glossary does not define yet.
// Same shape as glossary.ts, so they can move there unchanged.
export const momentsGlossary: Record<string, { term: string; def: string }> = {
	verifier: {
		term: "Verifier",
		def: "The benchmark's own grader. It checks the final state of the simulated world and decides pass or fail, whatever the model says about its run.",
	},
	effort: {
		term: "Reasoning effort",
		def: "A setting that controls how much a model thinks before it answers, from low to max. Higher effort means more thinking per request and fewer requests per minute.",
	},
	cell: {
		term: "Cell",
		def: "One block of Python the model sends to the persistent REPL in Robo-Pi. A run is a sequence of cells, and every cell, comments included, is kept in the log.",
	},
};
