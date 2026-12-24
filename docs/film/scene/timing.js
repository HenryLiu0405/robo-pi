/* When take B shows each recorded step. The recording holds 25 steps a second. 24 frames of film time play in 0.8 s, so 40 steps a film second are twice the recorded speed and 80 are four times, as the label in the corner says.
   No Blender import here, because sound/step.mjs and tools/speedcheck.mjs load this file in Node. */
export const RUN = 4.375,
	FAST = 10.65;
const fast = (x) =>
	x < 0.25 ? 160 * x * x : x < 9.225 ? 80 * (x - 0.125) : x < 9.475 ? 738 - 160 * (9.475 - x) ** 2 : 738;
/* r is film seconds since the take began; the result is a step of motion.json, with fractions */
export const stepB = (r) => (r < RUN ? 0 : r < RUN + 3.75 ? (r - RUN) * 40 : r < FAST ? 150 : 150 + fast(r - FAST));
