import * as k from "./iso-kit.mjs";

// A Control OS as a bench instrument. Left column, the slow loop: the model console (1) writes a cell
// card that a carriage carries to the Python cell (2), which reads skills from a drawer cabinet (3) and
// picks tools from a rack (4). Right column, the fast loop: the controller (5) drives the robot arm (6)
// and reads it back over a wire pair. The slow dial turns once per outer-loop round; the fast dial spins.

const WIDTH = 760;
const HEIGHT = 470;

const PLATE = { x: -196, y: -112, w: 392, d: 224, r: 9 };
const PLATE_H = 12;
const FOOT_H = 5;

const MODEL = { x: -180, y: -100, w: 84, d: 62, r: 4 };
const MODEL_H = 56;
const SLOW_DIAL = [-152, -69];
const SLOW_R = 17;

const RAILS = { y0: -36, y1: -10 };
const CARRIAGE = { x: -168, y: 0, w: 52, d: 10, r: 2 };
const CARD = { x: -160, y: 1.5, w: 36, d: 7, r: 1 };
const CARRIAGE_Z = 3;
export const CARRIAGE_TRAVEL = [RAILS.y0 + 2, RAILS.y1 - CARRIAGE.d - 1];

const REPL = { x: -184, y: -8, w: 88, d: 54, r: 4 };
const REPL_H = 24;
const SKILLS = { x: -184, y: 56, w: 92, d: 44, r: 3 };
const SKILLS_H = 34;
const TOOLS = { x: -78, y: -100, w: 74, d: 24, r: 3 };
const BUS = { x: -84, y: 8, w: 150, d: 10, r: 2 };

const CTRL = { x: 18, y: -100, w: 96, d: 62, r: 4 };
const CTRL_H = 40;
const FAST_DIAL = [46, -69];
const FAST_R = 15;

const ROBOT = [138, 42];
const BOARD = { x: 50, y: 22, w: 46, d: 34, r: 2 };

export function buildControlLoop() {
	const P = k.fitProjection(
		[...k.boxCorners(PLATE, -PLATE_H - FOOT_H, 0), [ROBOT[0], ROBOT[1], 104], [MODEL.x, MODEL.y, MODEL_H + 8], [CTRL.x + CTRL.w, CTRL.y, CTRL_H + 10]],
		WIDTH,
		HEIGHT,
		{ pad: 34, azimuth: 45 },
	);
	const at = (p) => k.iso(p, P);
	const S = (paths, style) => k.solidSvg(paths, style);
	const L = (d, style) => k.lineSvg(d, style);
	const D = (pts, style) => k.dotsSvg(pts, style);
	const label = (x, y, z, text) => k.faceTextSvg(k.topMatrix([x, y], z, P, "x"), text, { size: 4.2, tone: "mid", anchor: "middle" });
	const tag = (x, y, z, n) => [
		S(k.slabOf({ x: x - 4.5, y: y - 3.2, w: 9, d: 6.4, r: 1.2 }, z, 0.6, P, 3), { tone: "lo", crease: "none" }),
		k.faceTextSvg(k.topMatrix([x, y + 1.6], z + 0.6, P, "x"), String(n), { size: 4.4, tone: "hi", anchor: "middle" }),
	].join("");

	const plate = () => {
		const out = [`<path class="iso-halo" d="${k.haloOf(PLATE, -PLATE_H - FOOT_H, PLATE_H, P)}"/>`];
		for (const [x, y] of k.corners(PLATE, 24)) {
			out.push(S(k.cylinder(x, y, 7.5, -PLATE_H - FOOT_H, 1.6, P, 28), { tone: "lo" }));
			out.push(S(k.cylinder(x, y, 5.8, -PLATE_H - FOOT_H + 1.6, FOOT_H - 1.6, P, 28), { tone: "mid" }));
		}
		out.push(S(k.slabOf(PLATE, -PLATE_H, PLATE_H, P, 8, 1.6), { tone: "mid" }));
		out.push(L(k.planOutline(k.insetPlan(PLATE, 5), 0, P), { tone: "lo" }));
		out.push(L(k.lineOnTop([-6, PLATE.y + 8], [-6, PLATE.y + PLATE.d - 26], 0, P), { tone: "faint" }));
		const screws = k.corners(PLATE, 11);
		out.push(L(screws.map(([x, y]) => k.ring(x, y, 2.3, 0, P, 16)).join(""), { tone: "lo" }));
		out.push(D(screws.map(([x, y]) => at([x, y, 0])), { size: 0.5 }));
		const strip = { x: -150, y: PLATE.y + PLATE.d - 16, w: 300, d: 7, r: 1 };
		out.push(S(k.slabOf(strip, 0, 0.6, P, 3), { tone: "lo", crease: "none" }));
		const ticks = k.topTicks(strip.x + 4, strip.x + strip.w - 4, 4, 5, strip.y + 0.8, 0.6, [2, 3.6], P);
		out.push(L(ticks.minor, { tone: "lo" }), L(ticks.major, { tone: "mid" }));
		out.push(D([at([strip.x + 2, strip.y + 3.5, 0.6]), at([strip.x + strip.w - 2, strip.y + 3.5, 0.6])], { size: 0.45 }));
		const plateLabel = { x: 120, y: 74, w: 52, d: 18, r: 1.5 };
		out.push(S(k.slabOf(plateLabel, 0, 0.8, P, 3), { tone: "lo", crease: "none" }));
		for (const [i, y] of [79, 83, 87].entries()) out.push(L(k.lineOnTop([plateLabel.x + 5, y], [plateLabel.x + 5 + [34, 26, 30][i], y], 0.8, P), { tone: "faint", free: true }));
		out.push(D([at([plateLabel.x + 2.5, plateLabel.y + 9, 0.8]), at([plateLabel.x + plateLabel.w - 2.5, plateLabel.y + 9, 0.8])], { size: 0.4 }));
		return out.join("");
	};

	const model = () => {
		const out = [];
		out.push(S(k.slabOf(MODEL, 0, 6, P, 6, 0.6), { tone: "mid" }));
		out.push(S(k.slabOf(k.insetPlan(MODEL, 1.5), 6, MODEL_H - 6, P, 6, 0.8), { tone: "mid" }));
		out.push(L(k.sideSeam(k.insetPlan(MODEL, 1.5), 30, P), { tone: "faint" }));
		const fy = MODEL.y + MODEL.d - 1.5;
		const screen = [[MODEL.x + 10, fy, 46], [MODEL.x + MODEL.w - 10, fy, 46], [MODEL.x + MODEL.w - 10, fy, 26], [MODEL.x + 10, fy, 26]];
		out.push(`<path class="iso-shade" data-shade="0" d="${k.pathOf(k.pointsAt(screen, P), true)}"/>`);
		out.push(L(k.pathOf(k.pointsAt(screen, P), true), { tone: "mid" }));
		for (const [i, z] of [42, 38, 34, 30].entries()) {
			out.push(L(k.segment([MODEL.x + 14, fy, z], [MODEL.x + 14 + [40, 28, 46, 20][i], fy, z], P), { tone: i === 3 ? "lit" : "lo", free: true }));
		}
		out.push(D([12, 18, 24].map((dx) => at([MODEL.x + dx, fy, 12])), { size: 0.7, tone: "mid" }));
		out.push(L(k.planOutline(k.insetPlan(MODEL, 6), MODEL_H, P), { tone: "faint" }));
		const [x, y] = SLOW_DIAL;
		out.push(S(k.cylinder(x, y, SLOW_R + 2, MODEL_H, 2, P, 48), { tone: "mid" }));
		out.push(S(k.cylinder(x, y, SLOW_R, MODEL_H + 2, 5, P, 64, 0.6), { tone: "hi", crease: "lo" }));
		out.push(L(k.knurl(x, y, SLOW_R, MODEL_H + 4, MODEL_H + 7, 72, P, 0.3), { tone: "lo" }));
		const t = k.radialTicks(x, y, SLOW_R - 2.5, 60, 5, MODEL_H + 7, [1.2, 2.6], P);
		out.push(L(t.minor, { tone: "lo" }), L(t.major, { tone: "mid" }));
		out.push(L(k.ring(x, y, 1.5, MODEL_H + 7, P, 16), { tone: "mid" }));
		const knob = [MODEL.x + MODEL.w - 14, MODEL.y + 14];
		out.push(S(k.cylinder(knob[0], knob[1], 5, MODEL_H, 5, P, 28), { tone: "mid" }));
		out.push(L(k.knurl(knob[0], knob[1], 5, MODEL_H, MODEL_H + 5, 30, P), { tone: "lo" }));
		out.push(tag(MODEL.x + 64, MODEL.y + 48, MODEL_H, 1));
		return out.join("");
	};

	const tools = () => {
		const out = [];
		out.push(S(k.slabOf(TOOLS, 0, 9, P, 4, 0.6), { tone: "mid" }));
		out.push(L(k.planOutline(k.insetPlan(TOOLS, 3), 9, P), { tone: "faint" }));
		const hs = [22, 30, 18, 26, 34];
		hs.forEach((h, i) => {
			const cx = TOOLS.x + 10 + i * 13.5;
			const cy = TOOLS.y + 12;
			out.push(S(k.cylinder(cx, cy, 4.2, 9, 3, P, 24), { tone: "lo" }));
			out.push(S(k.cylinder(cx, cy, 2.6, 12, h * 0.55, P, 20), { tone: "mid", crease: "none" }));
			out.push(S(k.cylinder(cx, cy, 3.4, 12 + h * 0.55, h * 0.45, P, 24, 0.5), { tone: "hi" }));
			out.push(L(k.knurl(cx, cy, 3.4, 12 + h * 0.55 + 1, 12 + h - 1, 14, P), { tone: "lo" }));
		});
		out.push(tag(TOOLS.x + TOOLS.w - 6, TOOLS.y + 6, 9, 4));
		return out.join("");
	};

	const ctrl = () => {
		const out = [];
		out.push(S(k.slabOf(CTRL, 0, 5, P, 6, 0.6), { tone: "mid" }));
		out.push(S(k.slabOf(k.insetPlan(CTRL, 1.5), 5, CTRL_H - 5, P, 6, 0.8), { tone: "mid" }));
		const fy = CTRL.y + CTRL.d - 1.5;
		for (let i = 0; i < 9; i++) {
			const x = CTRL.x + 40 + i * 5.5;
			out.push(L(k.segment([x, fy, 10], [x, fy, 28], P), { tone: "lo" }));
		}
		out.push(D([at([CTRL.x + 12, fy, 30]), at([CTRL.x + 20, fy, 30])], { size: 0.9, tone: "hi" }));
		out.push(L(k.sideSeam(k.insetPlan(CTRL, 1.5), 34, P), { tone: "faint" }));
		for (let i = 0; i < 7; i++) {
			const fin = { x: CTRL.x + 62 + i * 4.4, y: CTRL.y + 8, w: 1.8, d: 46, r: 0.6 };
			out.push(S(k.slabOf(fin, CTRL_H, 7, P, 2), { tone: "mid", crease: "none" }));
		}
		const [x, y] = FAST_DIAL;
		out.push(S(k.cylinder(x, y, FAST_R + 2, CTRL_H, 2, P, 48), { tone: "mid" }));
		out.push(S(k.cylinder(x, y, FAST_R, CTRL_H + 2, 5, P, 64, 0.6), { tone: "hi", crease: "lo" }));
		const t = k.radialTicks(x, y, FAST_R - 2.5, 40, 5, CTRL_H + 7, [1.2, 2.6], P);
		out.push(L(t.minor, { tone: "lo" }), L(t.major, { tone: "mid" }));
		out.push(L(k.ring(x, y, 1.5, CTRL_H + 7, P, 16), { tone: "mid" }));
		out.push(tag(CTRL.x + 50, CTRL.y + 10, CTRL_H, 5));
		return out.join("");
	};

	const rails = () => {
		const out = [];
		for (const x of [CARRIAGE.x + 6, CARRIAGE.x + CARRIAGE.w - 10]) {
			out.push(S(k.slabOf({ x, y: RAILS.y0, w: 4, d: RAILS.y1 - RAILS.y0, r: 1 }, 0, 3, P, 3, 0.4), { tone: "mid" }));
		}
		return out.join("");
	};

	const carriage = () => {
		const out = [`<path class="iso-halo" d="${k.haloOf(k.insetPlan(CARRIAGE, 2), CARRIAGE_Z, 0.1, P)}" style="filter:blur(3px)"/>`];
		out.push(S(k.slabOf(CARRIAGE, CARRIAGE_Z, 3, P, 3, 0.4), { tone: "mid" }));
		out.push(S(k.slabOf(CARD, CARRIAGE_Z + 3, 2.4, P, 3, 0.3), { tone: "hi", lit: true }));
		for (const [i, len] of [24, 16].entries()) out.push(L(k.lineOnTop([CARD.x + 4, CARD.y + 2.4 + i * 2.4], [CARD.x + 4 + len, CARD.y + 2.4 + i * 2.4], CARRIAGE_Z + 5.4, P), { tone: "lit", free: true }));
		return out.join("");
	};

	const repl = () => {
		const out = [];
		out.push(S(k.slabOf(REPL, 0, REPL_H, P, 6, 0.8), { tone: "mid" }));
		const slot = { x: REPL.x + 16, y: REPL.y + 4, w: 56, d: 5, r: 1 };
		out.push(S(k.slabOf(slot, REPL_H, 0.4, P, 2), { tone: "lo", crease: "none", flat: true }));
		out.push(L(k.planOutline(slot, REPL_H + 0.4, P, 2), { tone: "lo" }));
		for (let i = 0; i < 4; i++) {
			const cell = { x: REPL.x + 10 + i * 18, y: REPL.y + 18, w: 14, d: 26, r: 1.5 };
			out.push(S(k.slabOf(cell, REPL_H, 2.2 + (i === 3 ? 1.6 : 0), P, 3, 0.3), { tone: i === 3 ? "hi" : "mid" }));
			out.push(L(k.lineOnTop([cell.x + 3, cell.y + 6], [cell.x + 11, cell.y + 6], REPL_H + 2.2 + (i === 3 ? 1.6 : 0), P), { tone: "faint", free: true }));
		}
		out.push(L(k.sideSeam(REPL, 8, P), { tone: "faint" }));
		out.push(tag(REPL.x + 78, REPL.y + 46, REPL_H, 2));
		return out.join("");
	};

	const skills = () => {
		const out = [];
		out.push(S(k.slabOf(SKILLS, 0, SKILLS_H, P, 4, 0.6), { tone: "mid" }));
		const fy = SKILLS.y + SKILLS.d;
		for (const [i, z] of [3, 13.5, 24].entries()) {
			for (const [j, x] of [SKILLS.x + 4, SKILLS.x + 48].entries()) {
				const drawer = { x, y: fy - 0.2, w: 40, d: 1.6, r: 0.4 };
				const open = i === 1 && j === 1 ? 7 : 0;
				out.push(S(k.slabOf({ ...drawer, y: drawer.y + open }, z, 8.6, P, 2), { tone: open ? "hi" : "mid", crease: "none" }));
				out.push(D([at([x + 20, drawer.y + open + 1.6, z + 4.3])], { size: 0.9, tone: "hi" }));
				out.push(L(k.segment([x + 12, drawer.y + open + 1.6, z + 6.8], [x + 28, drawer.y + open + 1.6, z + 6.8], P), { tone: "faint", free: true }));
			}
		}
		out.push(L(k.planOutline(k.insetPlan(SKILLS, 4), SKILLS_H, P), { tone: "faint" }));
		out.push(tag(SKILLS.x + 80, SKILLS.y + 10, SKILLS_H, 3));
		return out.join("");
	};

	const bus = () => {
		const out = [];
		out.push(S(k.slabOf(BUS, 0, 2, P, 3, 0.3), { tone: "lo" }));
		for (let x = BUS.x + 10; x < BUS.x + BUS.w - 6; x += 14) out.push(D([at([x, BUS.y + 5, 2])], { size: 0.55, tone: "mid" }));
		return out.join("");
	};

	const board = () => {
		const out = [];
		out.push(S(k.slabOf(BOARD, 0, 3, P, 3, 0.4), { tone: "mid" }));
		out.push(L(k.planOutline(k.insetPlan(BOARD, 3), 3, P), { tone: "faint" }));
		out.push(S(k.slabOf({ x: BOARD.x + 12, y: BOARD.y + 12, w: 20, d: 10, r: 4.5 }, 3, 4.5, P, 6, 0.5), { tone: "hi" }));
		return out.join("");
	};

	const robot = () => {
		const out = [];
		const [x, y] = ROBOT;
		out.push(`<path class="iso-halo" d="${k.haloOf({ x: x - 24, y: y - 24, w: 48, d: 48, r: 24 }, 0, 0.1, P)}" style="filter:blur(5px)"/>`);
		out.push(S(k.cylinder(x, y, 24, 0, 6, P, 56, 0.6), { tone: "mid" }));
		out.push(D(k.circleRing(x, y, 20, 8).map(([px, py]) => at([px, py, 6])), { size: 0.5, tone: "mid" }));
		out.push(S(k.cylinder(x, y, 15, 6, 14, P, 48, 0.6), { tone: "mid" }));
		out.push(L(k.sideArc(x, y, 15, 14, P, 24), { tone: "faint" }));
		out.push(S(k.slabOf({ x: x - 8, y: y - 8, w: 16, d: 16, r: 3 }, 20, 58, P, 4, 0.5), { tone: "hi" }));
		out.push(L(k.sideSeam({ x: x - 8, y: y - 8, w: 16, d: 16, r: 3 }, 50, P, 4), { tone: "faint" }));
		out.push(S(k.slabOf({ x: x - 11, y: y - 11, w: 22, d: 22, r: 6 }, 78, 12, P, 8, 0.6), { tone: "mid" }));
		out.push(S(k.slabOf({ x: BOARD.x + 14, y: y - 6, w: x - 8 - BOARD.x - 14, d: 12, r: 2 }, 80, 9, P, 3, 0.5), { tone: "hi" }));
		out.push(D([at([x - 20, y + 6, 85]), at([x - 50, y + 6, 85])], { size: 0.55, tone: "lo" }));
		const wx = BOARD.x + 22;
		out.push(S(k.slabOf({ x: wx - 6, y: y - 7, w: 12, d: 14, r: 3 }, 58, 22, P, 4, 0.5), { tone: "mid" }));
		out.push(S(k.slabOf({ x: wx - 1.5, y: y - 6, w: 3, d: 2.6, r: 0.6 }, 44, 14, P, 2), { tone: "hi", lit: true }));
		out.push(S(k.slabOf({ x: wx - 1.5, y: y + 3.4, w: 3, d: 2.6, r: 0.6 }, 44, 14, P, 2), { tone: "hi", lit: true }));
		out.push(tag(x + 12, y + 18, 6, 6));
		return out.join("");
	};

	const slowWire = k.wireSvg(at([-112, -38, 40]), at([-112, -8, 18]), { via: [at([-112, -26, 40]), at([-112, -20, 18])], tone: "blue", flow: true });
	const handoff = k.wireSvg(at([-96, 14, 12]), at([40, -38, 14]), { via: [at([-84, 14, 2]), at([-6, 14, 2]), at([24, 14, 2]), at([40, -10, 2])], tone: "blue", flow: true });
	const fastOut = k.wireSvg(at([86, -38, 10]), at([120, 30, 4]), { via: [at([86, -22, 1]), at([96, 18, 1]), at([116, 30, 1])], tone: "green", flow: true });
	const fastBack = k.wireSvg(at([126, 22, 5]), at([98, -38, 10]), { via: [at([126, 14, 1]), at([108, 0, 1]), at([98, -22, 1])], tone: "green", flow: true });

	const needle = (dial, r, z, turn, tone) => {
		const a = turn * Math.PI * 2;
		return k.lineOnTop([dial[0] - Math.sin(a) * 3, dial[1] + Math.cos(a) * 3], [dial[0] + Math.sin(a) * (r - 4), dial[1] - Math.cos(a) * (r - 4)], z + 0.2, P);
	};

	const svg = k.figureSvg({
		width: WIDTH,
		height: HEIGHT,
		label:
			"A Control OS drawn as a bench instrument. On the left, the slow loop: a model console writes a cell card that a carriage carries to a Python cell block, beside a drawer cabinet of skills and a rack of tools. A cable hands work to a controller on the right, which drives a robot arm over a pair of wires and reads it back: the fast loop. A slow dial on the console turns once per round; a fast dial on the controller spins.",
		body: [
			plate(),
			bus(),
			model(),
			`<path data-part="slow-needle" class="iso-line" data-tone="hi" data-free="start" d="${needle(SLOW_DIAL, SLOW_R, MODEL_H + 7, 0, "hi")}" style="stroke-width:1.1"/>`,
			tools(),
			ctrl(),
			`<path data-part="fast-needle" class="iso-line" data-tone="hi" data-free="start" d="${needle(FAST_DIAL, FAST_R, CTRL_H + 7, 0, "hi")}" style="stroke-width:1.1"/>`,
			rails(),
			slowWire,
			`<g data-part="carriage" transform="${k.translateAlong(P, [0, CARRIAGE_TRAVEL[0], 0])}">${carriage()}</g>`,
			repl(),
			`<g data-loop="slow">${handoff}</g>`,
			skills(),
			`<g data-loop="fast">${fastOut}${fastBack}</g>`,
			board(),
			robot(),
		],
	});

	return {
		svg,
		live: { P, slowDial: SLOW_DIAL, slowR: SLOW_R, slowZ: MODEL_H + 7, fastDial: FAST_DIAL, fastR: FAST_R, fastZ: CTRL_H + 7, travel: CARRIAGE_TRAVEL },
	};
}
