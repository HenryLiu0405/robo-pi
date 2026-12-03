// Plain-language wording for paired ablation results: "15 fewer of 180 tasks" instead of "−15".
export const delta = (net: number, pairs: number, noun = "tasks") =>
	net === 0 ? `the same number of ${pairs} ${noun}` : `${Math.abs(net)} ${net < 0 ? "fewer" : "more"} of ${pairs} ${noun}`;

export const band = (b: { lo: number; hi: number }) =>
	-b.lo === b.hi ? `up to ${b.hi} tasks either way` : `between ${Math.abs(b.lo)} fewer and ${b.hi} more tasks`;
