// step.mjs : the recorded step take B shows at each hundredth of a film second, for score.py
import fs from "node:fs";
import { stepB } from "../scene/timing.js";

const LENGTH = 23.125;
const steps = Array.from({ length: Math.ceil(LENGTH * 100) }, (_, k) => +stepB(k / 100).toFixed(4));
fs.mkdirSync(new URL("../build/", import.meta.url), { recursive: true });
fs.writeFileSync(new URL("../build/steps.json", import.meta.url), JSON.stringify(steps));
