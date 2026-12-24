/* The film's times in one place, read by film.js, film.mjs and tools/speedcheck.mjs. sound/score.py keeps its own copy.
   They are film seconds: 24 frames count as one second, and the finished film plays 30 frames a second, so a time in the player is 0.8 times the number here.
   Every cut sits on a beat, which is 0.625 film seconds. */
var TIMELINE = (function () {
	var B = 17.5,
		P = 40.625,
		Q = 51.875,
		E = 61.875,
		end = 68.125;
	return {
		B: B,
		P: P,
		Q: Q,
		E: E,
		end: end,
		/* the label in the corner: from, to, speed, sign after it. The speed is that of the finished film; "" shows only "Simulation". */
		speed: [
			[5.3, 10, "2"],
			[B + 0.4, B + 10.4, "2"],
			[B + 10.65, P, "4"],
			[P + 0.3, Q, ""],
			[Q + 0.3, Q + 4.875, "6"],
			[Q + 4.875, E, "5", "+"],
		],
		/* the short cut: its own time, and the moment of the full film it shows from there on */
		short: [
			[0, 1.875],
			[3.125, 5],
			[9.375, 11.25],
			[13.75, B + 4.375],
			[17.5, B + 17.5],
			[23.125, E],
			[29.375, end],
		],
	};
})();
