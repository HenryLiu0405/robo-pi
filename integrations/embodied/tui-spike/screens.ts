import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { Markdown } from "../../../packages/tui/src/components/markdown.ts";
import { C, bgc, bold, center, fit, footer, frame, halfBlocks, header, hjoin, italic, panel, right, t, type Img, type Screen } from "./kit.ts";
import { toSvg } from "./svg.ts";

const W = 150, H = 44;
const ASSETS = process.argv[2]!;
const OUT = process.argv[3]!;
const ROOT = new URL("../", import.meta.url).pathname;
const obs = JSON.parse(readFileSync(ROOT + "examples/observation.json", "utf8"));
const sp = (n: number) => " ".repeat(n);
const ok = t.green("✓"), bad = t.red("✗"), skip = t.dim("○"), warn = t.yellow("!");
const pill = (s: string, c: number[], b: number[]) => bgc(b as any)("\x1b[38;2;" + c.join(";") + "m " + s + " \x1b[39m");

// 1. Home: first launch with no arguments.
function home(): Screen {
	const L = 70, R = W - L - 8;
	const welcome = panel("", [
		t.violet("◆") + " " + bold(t.text("Robo-Pi")) + t.dim("  v0.5 · Pi 1.2 · " + "henryliu0405/robo-pi"),
		"  " + t.muted("Test your robotics model inside a Pi agent."),
	], W - 4, 4, { pad: 1 });
	const start = [
		t.dim("START HERE"),
		"",
		bgc(C.selBg)(fit(" " + t.violet("▌") + " 1  " + bold(t.text("Watch a recorded trial")) + sp(14) + t.green("30 s") + t.dim(" · no install"), L - 4)),
		fit("   2  " + t.text("Run your Tool on a recording") + sp(8) + t.text("2 min") + t.dim(" · Python 3.12"), L - 4),
		fit("   3  " + t.text("Check this machine") + t.dim(" (doctor)") + sp(9) + t.dim("Docker · EFE · model key"), L - 4),
		fit("   4  " + t.text("Run a live EFE task") + sp(17) + t.yellow("3 blockers") + t.dim(" · see doctor"), L - 4),
		"",
		t.dim("BROWSE"),
		"",
		"   " + t.text("s") + t.dim("  Skills     ") + t.text("35") + t.dim(" methods in 8 groups"),
		"   " + t.text("t") + t.dim("  Tools      ") + t.text("22") + t.dim(" official · ") + t.text("4") + t.dim(" example"),
		"   " + t.text("m") + t.dim("  Models     ") + t.text("4") + t.dim(" profiles · ") + t.yellow("0 ready"),
		"   " + t.text("r") + t.dim("  Runs       ") + t.text("3") + t.dim(" on this machine"),
		"",
		t.dim("RECENT"),
		"",
		"   " + ok + " " + t.text("kitchen-fish") + t.dim("        bundled demo · verifier passed"),
		"   " + ok + " " + t.text("local · demo_rl") + t.dim("     12 s ago · 1 cell · 1 tool call"),
		"   " + bad + " " + t.text("reach-i00") + t.dim("           yesterday · ") + t.red("AZURE_OPENAI_API_KEY unset"),
	];
	const story = [
		bold(t.text("Watch a recorded trial")),
		t.muted("Gemini 4 Argon moves a fish from the fridge to a cutting board in"),
		t.muted("a RoboCasa365 kitchen. Step through what it thought, which Skill it"),
		t.muted("read, the robot.call it made and the receipt the simulator returned."),
		"",
		t.violet("◇ think") + t.faint(" ─▶ ") + t.blue("▸ python") + t.faint(" ─▶ ") + t.cyan("⚙ robot.call") + t.faint(" ─▶ ") + t.orange("⇢ act") + t.faint(" ─▶ ") + t.green("✓ receipt"),
		"",
		"", "", "", "", "", "", "", "", "", "",
		t.dim("start · fridge open") + sp(13) + t.dim("end · fish on board ") + ok,
		t.dim("Same as  ") + t.text("pi robo replay examples/trials/kitchen-fish"),
	];
	const body = hjoin([start, story], [L, R], 4);
	const lines = [header(["home"], t.dim("~/CascadeProjects/robo-pi"), W), "", ...welcome.map((l) => "  " + l), "", ...body.map((l) => "  " + l)];
	const images: Img[] = [{ x: 2 + L + 4, y: lines.length - body.length + 7, w: 30, h: 10, path: ASSETS + "/e17_fridge_start.jpg" },
		{ x: 2 + L + 4 + 32, y: lines.length - body.length + 7, w: 30, h: 10, path: ASSETS + "/c3_3a_v05_end_f0.jpg" }];
	const out = frame([...lines, ""], W, H - 1);
	return { lines: [...out, footer([["↑↓", "move"], ["enter", "open"], ["d", "doctor"], ["/", "search"], ["?", "keys"], ["q", "quit"]], W, t.dim("python ") + ok + t.dim("  node ") + ok + t.dim("  docker ") + bad + t.dim("  model key ") + bad)], images };
}

// 2. Replay: the 30-second demo. Timeline, transcript in Pi's own grammar, evidence inspector.
function replay(): Screen {
	const TL = 34, IN = 50, TR = W - TL - IN - 2;
	const row = (n: string, g: string, label: string, note: string, sel = false) => {
		const s = " " + t.dim(n.padStart(2)) + " " + g + " " + fit(label, 11) + t.dim(note);
		return sel ? bgc(C.selBg)(fit(t.violet("▌") + s.slice(1), TL - 4)) : s;
	};
	const tl = [
		right(ok + " " + t.green("verifier passed"), t.dim("1m48s"), TL - 4),
		t.dim("RoboCasa365 · fish → board"),
		"",
		row("1", t.violet("◇"), t.muted("think"), "read the spec"),
		row("2", t.blue("▸"), t.text("cell 1"), "robot.brief()"),
		row("3", t.blue("▸"), t.text("cell 2"), "read_method"),
		"      " + t.yellow("⌁") + t.dim(" grasp-transport/06"),
		row("4", t.violet("◇"), t.muted("think"), "plan grasp"),
		row("5", t.blue("▸"), t.text("cell 3"), "find the fish"),
		"      " + t.cyan("⚙") + t.dim(" ground_object fish"),
		row("6", t.blue("▸"), t.text("cell 4"), "approach"),
		"      " + t.orange("⇢") + t.dim(" ee_pose ×3  ") + ok,
		row("7", t.blue("▸"), bold(t.text("cell 5")), "lift + check", true),
		"      " + t.cyan("⚙") + t.dim(" demo_wam score ×4"),
		"      " + t.orange("⇢") + t.dim(" ee_delta ×1  ") + ok,
		row("8", t.violet("◇"), t.muted("think"), "lift verified"),
		row("9", t.blue("▸"), t.text("cell 6"), "carry"),
		"      " + t.orange("⇢") + t.dim(" ee_pose ×4  ") + ok,
		row("10", t.blue("▸"), t.text("cell 7"), "release"),
		"      " + t.orange("⇢") + t.dim(" gripper open ") + ok,
		row("11", t.blue("▸"), t.text("cell 8"), "confirm"),
		row("12", t.green("◉"), t.green("verifier"), "reward 1.0"),
	];
	const code = [
		t.blue("pre") + t.muted(" = ") + t.text("robot.observe(cameras=[") + t.orange('"front"') + t.text("], depth=") + t.green("True") + t.text(")"),
		t.blue("cands") + t.muted(" = ") + t.text("[[") + t.green("0") + t.text(", ") + t.green("0") + t.text(", ") + t.green("0.04") + t.text("], [") + t.green("0.01") + t.text(", ") + t.green("0") + t.text(", ") + t.green("0.04") + t.text("], …]"),
		t.blue("best") + t.muted(" = ") + t.text("robot.call(") + t.orange('"demo_wam"') + t.text(", {") + t.orange('"position"') + t.text(": tcp, …})"),
		t.blue("lift") + t.muted(" = ") + t.text("robot.submit(") + t.orange('"ee_delta"') + t.text(", best, proposal_id=best[") + t.orange('"call_id"') + t.text("])"),
		t.violet("print") + t.text("(follow_residuals(old, new, lift.tcp - pre.tcp))"),
	];
	const cw = TR - 4;
	const tr = [
		t.violet("◇ ") + italic(t.dim("Gripper closed on the fish at 0.018 m. Closure alone can't")),
		"  " + italic(t.dim("tell a grasp from a slip, so the skill says: lift 4 cm,")),
		"  " + italic(t.dim("then compare hand and payload residuals.")),
		"",
		right(t.blue("▸ ") + bold(t.text("python")) + t.dim("  cell 5"), t.dim("2.4 s · 1 tool · 1 action"), cw),
		bgc(C.surface)(fit("", cw)),
		...code.map((l) => bgc(C.surface)(fit("  " + l, cw))),
		bgc(C.surface)(fit("", cw)),
		"",
		"  " + t.cyan("⚙ robot.call") + " " + t.text("demo_wam") + t.dim("  4 candidates · best −0.006 · 0.09 s"),
		"  " + t.faint("⎿ ") + t.dim("call 2415…37c7 · version d8ca…fdae · external:policies"),
		"  " + t.orange("⇢ submit") + " " + t.text("ee_delta ×1") + t.dim("  proposal 2415…37c7  ") + pill("executed", C.green, C.okBg),
		"  " + t.faint("⎿ ") + t.dim("request 7f2c…91 · control steps 1 248 → 1 284 · late 0"),
		"",
		"  " + t.dim("stdout"),
		"  " + t.text("residuals [0.004 0.006]  → payload followed the hand ") + ok,
		"",
		t.violet("◇ ") + italic(t.dim("Lift verified. Carry it to the board in 4 poses.")),
		"",
		"", "",
		t.dim("  ↑ 6 earlier steps") + sp(8) + t.dim("enter") + t.faint(" expand · ") + t.dim("c") + t.faint(" copy · ") + t.dim("o") + t.faint(" files"),
	];
	const ins = [
		right(t.muted("front") + t.dim(" · step 1 284"), t.dim("1/3 cams  ") + t.text("i"), IN - 4),
		...Array(12).fill(""),
		t.dim("RECEIPT ") + t.text("7f2c…91"),
		"  " + fit(t.dim("status"), 14) + t.green("executed"),
		"  " + fit(t.dim("action"), 14) + t.text("ee_delta [0.00 0.00 0.04 0.00]"),
		"  " + fit(t.dim("tcp before"), 14) + t.text("0.412 −0.118 0.931"),
		"  " + fit(t.dim("tcp after"), 14) + t.text("0.412 −0.118 0.971") + t.green("  +4.0 cm"),
		"  " + fit(t.dim("ee_residual"), 14) + t.text("0.004 m"),
		"",
		t.dim("EVIDENCE CHAIN"),
		"  " + t.cyan("call") + t.faint(" ─▶ ") + t.orange("proposal") + t.faint(" ─▶ ") + t.text("request") + t.faint(" ─▶ ") + t.green("receipt"),
		"  " + t.dim("tool-calls.jsonl") + t.faint(" · ") + t.dim("receipts.jsonl"),
		"",
		t.dim("SKILL ") + t.yellow("grasp-transport/06") + t.dim(" · read in cell 2"),
	];
	const body = hjoin([
		panel("Trial", tl, TL, 34),
		panel("Transcript", tr, TR, 34, { focus: true, meta: t.dim("cell 5 of 8") }),
		panel("Evidence", ins, IN, 34),
	], [TL, TR, IN], 1);
	const pos = 0.47, barW = W - 52;
	const done = Math.round(barW * pos);
	const marks = [0.18, 0.31, 0.47, 0.62, 0.78];
	let bar = "";
	for (let i = 0; i < barW; i++) {
		const m = marks.some((p) => Math.round(p * barW) === i);
		bar += i === done ? t.text("●") : m ? (i < done ? t.orange("┃") : t.orange("╻")) : i < done ? t.violet("━") : t.faint("─");
	}
	const scrub = "  " + t.text("▶") + "  " + bar + "  " + t.text("0:51") + t.dim(" / 1:48   ") + t.text("1×") + t.dim("   ⇢ = action");
	const lines = [
		header(["runs", "kitchen-fish"], t.dim("gemini-4-argon · medium   8 cells · 7 actions · 38.2k tok   ") + pill("PASSED", C.green, C.okBg), W),
		"",
		...body,
		"",
		scrub,
		"",
	];
	return { lines: [...frame(lines, W, H - 1), footer([["space", "play"], ["← →", "step"], ["↑↓", "cell"], ["tab", "pane"], ["i", "camera"], ["e", "export .rrd"], ["?", "keys"], ["q", "back"]], W, t.dim("replay · bundled demo"))], images: [{ x: TL + TR + 2 + 2, y: 4, w: IN - 4, h: 12, path: ASSETS + "/c3_3a_v05_end_f0.jpg" }] };
}

// 3. Doctor: real results from Leo's MacBook Pro on 2026-12-03.
function doctor(): Screen {
	const L = 92, R = W - L - 5;
	const item = (g: string, name: string, detail: string, sel = false) => {
		const s = "  " + g + " " + fit(t.text(name), 30) + detail;
		return sel ? bgc(C.selBg)(fit(t.violet("▌") + s.slice(1), L - 4)) : s;
	};
	const group = (name: string, status: string) => right(bold(t.muted(name)), status, L - 4);
	const left = [
		group("RECORDED  no simulator, no model", t.green("ready")),
		item(ok, "Python 3.12+", t.dim("3.12.8 · ~/.local/bin/python3.12")),
		item(ok, "pi_embodied", t.dim("editable install · integrations/embodied")),
		item(ok, "Example Tool bundle", t.dim("4 tools load · demo_rl demo_vla demo_vln demo_wam")),
		item(ok, "Recorded observation", t.dim("metaworldplus-reach-i00 · 8×6 RGB · front")),
		"",
		group("LIVE EFE TRIAL", t.red("3 blockers")),
		item(ok, "Node 22.19+", t.dim("v26.5.0")),
		item(bad, "Docker or Podman", t.red("not found on PATH"), true),
		item(bad, "Harbor CLI", t.red("not installed") + t.dim(" · comes with the [efe] extra")),
		item(bad, "EFE checkout", t.red("EFE_ROOT is unset")),
		item(skip, "Agent image", t.dim("pi-embodied:extensions · waits for Docker")),
		item(t.yellow("⠼"), "Model catalogue", t.dim("checking npm run hydrate:model-data …")),
		"",
		group("MODEL PROFILES  integrations/embodied/models.json", t.yellow("0 of 4 ready")),
		item(bad, "astra   gpt-6-astra", t.dim("needs ") + t.text("AZURE_OPENAI_BASE_URL") + t.dim(" + ") + t.text("AZURE_OPENAI_API_KEY")),
		item(bad, "sol     gpt-6.1-sol", t.dim("needs ") + t.text("AZURE_BASE_URL_1") + t.dim(" + ") + t.text("AZURE_API_KEY_1")),
		item(bad, "terra   gpt-6.1-terra", t.dim("needs ") + t.text("AZURE_BASE_URL_2") + t.dim(" + ") + t.text("AZURE_API_KEY_2")),
		item(bad, "gemini  gemini-4-argon", t.dim("needs ") + t.text("GEMINI_API_KEY") + t.dim("  · public endpoint, easiest start")),
		"",
		group("OPTIONAL", ""),
		item(skip, "SAM3 grounding", t.dim("--sam3-url or --sam3-root; saved masks work without it")),
	];
	const next = [
		t.green("You can start now"),
		t.muted("Everything for recorded runs passed."),
		"",
		"  " + t.dim("1  ") + t.text("Watch the kitchen trial") + t.dim("   enter"),
		"  " + t.dim("2  ") + t.text("Run demo_rl on a recording"),
		"",
		t.faint("─".repeat(R - 4)),
		"",
		t.red("Docker or Podman") + t.dim("  blocker 1 of 3"),
		t.muted("Harbor runs each EFE task in a container."),
		t.muted("Install one, start it, then re-check."),
		"",
		bgc(C.surface)(fit("  " + t.dim("$ ") + t.text("brew install --cask docker"), R - 4)),
		bgc(C.surface)(fit("  " + t.dim("$ ") + t.text("open -a Docker"), R - 4)),
		"",
		t.dim("Linux GPU worker? Use ") + t.text("--environment podman"),
		t.dim("and set ") + t.text("EFE_PODMAN_GPUS") + t.dim("."),
		"",
		t.faint("─".repeat(R - 4)),
		t.dim("Then: ") + t.text("Harbor CLI") + t.faint(" → ") + t.text("EFE checkout") + t.faint(" → ") + t.text("a model key"),
	];
	const body = hjoin([panel("Checks", left, L, 30, { focus: true, meta: t.dim("12 checks · 1.4 s") }), panel("Next step", next, R, 30)], [L, R], 1);
	const lines = [header(["doctor"], t.dim("leonardo's MacBook Pro · macOS 27.2 · arm64"), W), "", ...body.map((l) => " " + l)];
	return { lines: [...frame(lines, W, H - 1), footer([["↑↓", "move"], ["enter", "fix"], ["c", "copy command"], ["r", "re-check"], ["j", "json"], ["esc", "back"]], W, t.dim("also: ") + t.text("pi robo doctor --json"))], images: [] };
}

// 4. Skills browser: real skill tree and a real method rendered with pi-tui Markdown.
function skills(): Screen {
	const TL = 40, PV = 74, SD = W - TL - PV - 2;
	const groups: [string, number, boolean][] = [["perception-localization", 4, false], ["grasp-transport", 5, true], ["alignment-placement", 6, false], ["articulated-controls", 4, false], ["tool-material-use", 5, false], ["dynamic-sequences", 3, false], ["navigation-support", 3, false], ["whole-body-realtime", 5, false]];
	const tree: string[] = [t.dim("official · general skills ") + t.green("on")];
	tree.push("");
	for (const [g, n, open] of groups) {
		tree.push(t.dim(open ? "▾ " : "▸ ") + (open ? t.text(g) : t.muted(g)) + " " + t.dim(String(n)));
		if (open) for (const [i, m] of [["05", "choose a useful grasp"], ["06", "verify the lift"], ["07", "handover"], ["08", "share the load"], ["09", "carry through clearance"]] as const) {
			const sel = i === "06";
			const s = "   " + t.green("●") + " " + t.dim(i) + " " + (sel ? bold(t.text(m)) : t.text(m));
			tree.push(sel ? bgc(C.selBg)(fit(t.violet("▌") + s.slice(1), TL - 4)) : s);
		}
	}
	tree.push("", t.dim("project bundles"), "");
	tree.push(t.dim("▾ ") + t.text("reach-feedback") + " " + t.dim("1  ") + t.cyan("--skill"));
	const md = readFileSync(ROOT + "skills/general/grasp-transport/06-verify-the-lift.md", "utf8");
	const theme = {
		heading: (s: string) => bold(t.yellow(s)), link: t.blue, linkUrl: t.dim, code: t.violet, codeBlock: t.green, codeBlockBorder: t.faint,
		quote: t.muted, quoteBorder: t.faint, hr: t.faint, listBullet: t.violet, bold, italic, strikethrough: (s: string) => s, underline: (s: string) => s,
	};
	const preview = new Markdown(md, 0, 0, theme as any).render(PV - 4);
	const side = [
		t.dim("WHEN TO READ"),
		t.muted("Choose or change a grasp"),
		t.muted("when a payload slips, needs"),
		t.muted("a second hand, or must pass"),
		t.muted("through a tight space."),
		"",
		t.dim("IN THE NEXT RUN"),
		ok + t.text(" readable") + t.dim(" · general on"),
		t.dim("reading  ") + t.text("required"),
		t.dim("before the first action"),
		"",
		t.dim("TOOLS IT USES"),
		t.cyan("read_proprioception"),
		t.cyan("observe_rgbd"),
		"",
		t.dim("READ IN RUNS"),
		t.text("kitchen-fish") + t.dim(" cell 2"),
		"",
		t.dim("x ") + t.muted("exclude"),
		t.dim("r ") + t.muted("replace with my bundle"),
		t.dim("y ") + t.muted("copy flag"),
	];
	const tabs = " " + [["Skills", "35", true], ["Tools", "26", false], ["Models", "4", false], ["Runs", "3", false]].map(([n, c, a]) => a ? bgc(C.raised)(" " + bold(t.text(n as string)) + " " + t.violet(c as string) + " ") : " " + t.muted(n as string) + " " + t.dim(c as string) + " ").join(" ") + "      " + t.dim("/ ") + t.faint("filter skills, methods, tools…");
	const body = hjoin([panel("Library", tree, TL, 35), panel("06-verify-the-lift.md", preview, PV, 35, { focus: true, meta: t.dim("grasp-transport") }), panel("", side, SD, 35)], [TL, PV, SD], 1);
	const lines = [header(["library", "skills"], t.dim("selection applies to the next run"), W), "", tabs, "", ...body];
	return { lines: [...frame(lines, W, H - 1), footer([["tab", "next tab"], ["↑↓", "move"], ["space", "toggle"], ["enter", "read"], ["/", "filter"], ["n", "new run with selection"], ["esc", "back"]], W, t.dim("35 readable · 0 excluded"))], images: [] };
}

// 5. Launch: every prepare/batch flag group as a form, with the exact command it runs.
function launch(): Screen {
	const L = 78, R = W - L - 5;
	const f = (k: string, v: string, sel = false, hint = "") => {
		const s = "  " + fit(t.dim(k), 18) + v + (hint ? "  " + t.dim(hint) : "");
		return sel ? bgc(C.selBg)(fit(t.violet("▌") + s.slice(1), L - 4)) : s;
	};
	const radio = (opts: string[], on: number) => opts.map((o, i) => (i === on ? t.violet("◉ ") + t.text(o) : t.faint("○ ") + t.muted(o))).join("  ");
	const tog = (on: boolean) => (on ? t.green("● on ") : t.faint("○ off"));
	const form = [
		t.dim("TASK"),
		f("Kind", radio(["single task", "batch", "recorded cell"], 1)),
		f("Tasks", t.text("metaworldplus-reach-i00-standard") + t.dim("  ✕")),
		f("", t.text("metaworldplus-assembly-i00-standard") + t.dim("  ✕")),
		f("", t.faint("+ add task  ") + t.dim("(fuzzy search over EFE tasks)")),
		f("Trial kind", radio(["evaluation", "regression"], 0)),
		"",
		t.dim("MODEL"),
		f("Profile", t.text("gemini") + t.dim("  gemini-4-argon · 20 images/request"), true),
		f("", t.red("✗ GEMINI_API_KEY unset") + t.dim("  · thinking medium")),
		"",
		t.dim("SKILLS"),
		f("General skills", tog(true) + t.dim("  35 methods")),
		f("Project skill", t.cyan("./my-skill") + t.dim("  reach-feedback")),
		f("Reading", radio(["required first", "on demand", "off"], 0)),
		"",
		t.dim("TOOLS"),
		f("Official tools", tog(true) + t.dim("  22")),
		f("Project tools", t.cyan("./my-tools") + t.dim("  demo_rl demo_vla demo_vln demo_wam")),
		f("Tool hosts", t.faint("none")),
		"",
		t.dim("ENVIRONMENT"),
		f("Runtime", radio(["docker", "podman"], 0)),
		f("Agent image", t.text("pi-embodied:extensions") + t.yellow("  not built") + t.dim(" · b build")),
		f("Advanced", t.dim("▸ grounding (SAM3) · execution mode · transparent egress · output")),
	];
	const cmd = [
		t.dim("$ ") + t.text("python -m pi_embodied ") + t.violet("batch") + t.text(" \\"),
		t.text("    --environment ") + t.orange("docker") + t.text(" \\"),
		t.text("    --efe-root ") + t.orange("$EFE_ROOT") + t.text(" \\"),
		t.text("    --profile ") + bgc(C.selBg)(t.orange("gemini")) + t.text(" \\"),
		t.text("    --agent-image ") + t.orange("…/image/agent-image.json") + t.text(" \\"),
		t.text("    --output ") + t.orange("runs/2026-12-03-reach") + t.text(" \\"),
		t.text("    --task ") + t.orange("metaworldplus-reach-i00-standard") + t.text(" \\"),
		t.text("    --task ") + t.orange("metaworldplus-assembly-i00-…") + t.text(" \\"),
		t.text("    --skill ") + t.orange("./my-skill") + t.text(" --tool ") + t.orange("./my-tools"),
	];
	const right_ = [
		...cmd.map((l) => bgc(C.surface)(fit(" " + l, R - 4))),
		"",
		t.dim("WHAT GETS RECORDED  per task"),
		"  " + t.text("manifest.json") + t.dim("        EFE commit · seed · hashes"),
		"  " + t.text("harness-result.json") + t.dim("  loaded skills + tools"),
		"  " + t.text("model-requests.jsonl") + t.dim(" methods delivered"),
		"  " + t.text("tool-calls.jsonl") + t.dim("     every robot.call"),
		"  " + t.text("receipts.jsonl") + t.dim("       measured actions"),
		"  " + t.text("verifier/reward.json") + t.dim(" task score"),
		"",
		t.dim("CHECKS"),
		"  " + bad + t.muted(" GEMINI_API_KEY unset") + t.dim("      enter shows the fix"),
		"  " + bad + t.muted(" Docker not found") + t.dim("          from doctor"),
		"  " + ok + t.muted(" reading has a readable entry"),
		"  " + ok + t.muted(" fresh output directory"),
		"",
		t.dim("p still works: it writes job.json and the"),
		t.dim("manifests so you can inspect them first."),
	];
	const body = hjoin([panel("New run", form, L, 33, { focus: true }), panel("Command", right_, R, 33, { meta: t.dim("y copy") })], [L, R], 1);
	const lines = [header(["runs", "new"], t.dim("2 tasks"), W), "", ...body.map((l) => " " + l)];
	return { lines: [...frame(lines, W, H - 1), footer([["↑↓", "field"], ["← →", "choose"], ["enter", "run"], ["p", "prepare only"], ["y", "copy command"], ["esc", "cancel"]], W, t.yellow("2 blockers") + t.dim(" · p prepare only works"))], images: [] };
}

// 6. Live trial: the same three panes, fed by Pi's RPC event stream instead of a recording.
function live(): Screen {
	const TL = 34, IN = 50, TR = W - TL - IN - 2;
	const row = (n: string, g: string, label: string, note: string) => " " + t.dim(n.padStart(2)) + " " + g + " " + fit(label, 11) + t.dim(note);
	const tl = [
		right(t.yellow("⠹ running"), t.dim("0:38"), TL - 4),
		t.dim("RoboCasa365 · fish → board"),
		"",
		row("1", t.violet("◇"), t.muted("think"), "read the spec"),
		row("2", t.blue("▸"), t.text("cell 1"), "robot.brief()"),
		row("3", t.blue("▸"), t.text("cell 2"), "read_method"),
		"      " + t.yellow("⌁") + t.dim(" grasp-transport/06"),
		row("4", t.violet("◇"), t.muted("think"), "plan grasp"),
		bgc(C.selBg)(fit(t.violet("▌") + " " + t.dim(" 5") + " " + t.yellow("⠹") + " " + fit(bold(t.text("cell 3")), 11) + t.dim("find the fish"), TL - 4)),
		"      " + t.cyan("⚙") + t.dim(" observe_rgbd front ") + ok,
		"      " + t.cyan("⚙") + t.dim(" ground_object ") + t.yellow("…"),
	];
	const cw = TR - 4;
	const tr = [
		t.violet("◇ ") + italic(t.dim("Skill read. The fridge is open; a plate is on the middle")),
		"  " + italic(t.dim("shelf. Ground the fish in the front view before planning.")),
		"",
		right(t.blue("▸ ") + bold(t.text("python")) + t.dim("  cell 3"), t.yellow("⠹ ") + t.dim("running 1.2 s"), cw),
		bgc(C.surface)(fit("", cw)),
		bgc(C.surface)(fit("  " + t.blue("obs") + t.muted(" = ") + t.text("robot.observe(cameras=[") + t.orange('"front"') + t.text("], depth=") + t.green("True") + t.text(")"), cw)),
		bgc(C.surface)(fit("  " + t.blue("fish") + t.muted(" = ") + t.text("robot.ground_object(observation=obs.observation_id,"), cw)),
		bgc(C.surface)(fit("  " + t.text("                          camera=") + t.orange('"front"') + t.text(", query=") + t.orange('"fish"') + t.text(")"), cw)),
		bgc(C.surface)(fit("  " + t.violet("print") + t.text("(fish[") + t.orange('"value"') + t.text("])"), cw)),
		bgc(C.surface)(fit("", cw)),
		"",
		"  " + t.cyan("⚙ robot.call") + " " + t.text("observe_rgbd") + t.dim("  front · rgb+depth · 0.31 s  ") + ok,
		"  " + t.cyan("⚙ robot.call") + " " + t.text("ground_object") + t.dim("  waiting on SAM3 ") + t.yellow("⠹"),
		"",
		"",
		"",
		"",
		"",
		bgc(C.raised)(fit(" " + t.faint("›") + " " + t.dim("Read-only: steering would change the score."), cw)),
	];
	const bar = (label: string, used: number, max: number, unit: string, w = IN - 30) => {
		const n = Math.round((used / max) * w);
		const color = used / max > 0.8 ? t.red : used / max > 0.5 ? t.yellow : t.green;
		return fit(t.dim(label), 14) + color("━".repeat(n)) + t.faint("─".repeat(w - n)) + " " + t.text(unit);
	};
	const ins = [
		right(t.muted("front") + t.dim(" · step 412 · live"), t.dim("1/3 cams  ") + t.text("i"), IN - 4),
		...Array(12).fill(""),
		t.dim("BUDGETS"),
		bar("control steps", 412, 4000, "412/4k"),
		bar("images/req", 9, 20, "9/20"),
		bar("input tokens", 21.4, 110, "21k/110k"),
		bar("wall clock", 38, 600, "0:38/10:00"),
		bar("resets", 0, 1, "1 left"),
		"",
		t.dim("LAST RECEIPT ") + t.dim("none yet · no action this trial"),
		"",
		t.dim("SKILL ") + t.yellow("grasp-transport/06") + t.dim(" · read in cell 2"),
		t.dim("movement ") + t.green("unlocked") + t.dim(" after the next request"),
	];
	const body = hjoin([panel("Trial", tl, TL, 34), panel("Transcript", tr, TR, 34, { focus: true, meta: t.yellow("✻ streaming") }), panel("Evidence", ins, IN, 34)], [TL, TR, IN], 1);
	const lines = [
		header(["runs", "kitchen-fish", "live"], t.dim("gemini-4-argon · medium   3 cells · 0 actions   ") + pill("● LIVE", C.red, C.errBg), W),
		"",
		...body,
		"",
		"  " + t.dim("trial dir ") + t.text("runs/2026-12-03-fish/agent/pi-embodied/") + t.dim("   recording as it runs · replay any time with ") + t.text("pi robo replay"),
		"",
	];
	return { lines: [...frame(lines, W, H - 1), footer([["f", "follow"], ["↑↓", "cell"], ["tab", "pane"], ["i", "camera"], ["o", "open files"], ["ctrl+c", "stop trial"], ["q", "detach"]], W, t.dim("harbor · docker"))], images: [{ x: TL + TR + 2 + 2, y: 4, w: IN - 4, h: 12, path: ASSETS + "/e17_fridge_start.jpg" }] };
}


mkdirSync(OUT, { recursive: true });
const all: [string, string, Screen][] = [["01-home", "robo-pi", home()], ["02-replay", "robo-pi — replay kitchen-fish", replay()], ["03-doctor", "robo-pi — doctor", doctor()], ["04-skills", "robo-pi — library", skills()], ["05-launch", "robo-pi — new run", launch()], ["06-live", "robo-pi — live kitchen-fish", live()]];
for (const [name, title, s] of all) {
	writeFileSync(OUT + "/" + name + ".ansi", s.lines.join("\n") + "\n");
	writeFileSync(OUT + "/" + name + ".svg", toSvg(s.lines, s.images, W, title));
}
console.log("rendered", all.length);

