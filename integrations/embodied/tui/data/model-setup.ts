import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { hasLogin, type LoginAccount, resolveLogin } from "./pi-auth.ts";

/** Only the masked editor writes key. Saved secrets never go back into a draft. */
export interface ModelDraft {
	name: string;
	auth: "bearer" | "azure" | "google";
	model: string;
	url: string;
	key: string;
	saved: boolean;
	login?: LoginAccount;
	contextWindow: string;
	maxOutputTokens: string;
	maxImages: string;
	thinking: string;
}

interface Profile {
	model: string;
	api: "openai-responses" | "google-generative-ai";
	auth: ModelDraft["auth"];
	url?: string;
	url_env?: string;
	key_env: string;
	context_window: number;
	max_output_tokens: number;
	max_images: number;
	thinking?: string;
	max_input_tokens?: number;
	fallbacks?: { key_env: string }[];
}

type Profiles = Record<string, Profile>;
interface Credentials {
	selected?: string;
	keys: Record<string, string>;
}

let templates: Profiles | undefined;
function builtins(): Profiles {
	templates ??= JSON.parse(readFileSync(resolve(import.meta.dirname, "../../models.json"), "utf8")) as Profiles;
	return templates;
}

function files() {
	const dir = join(homedir(), ".robo-pi");
	return { profiles: join(dir, "models.json"), credentials: join(dir, "model-credentials.json") };
}

export function modelProfilesPath(): string | undefined {
	const { profiles } = files();
	return existsSync(profiles) ? profiles : undefined;
}

function readPrivate<T>(path: string, fallback: T): T {
	const stat = lstatSync(path, { throwIfNoEntry: false });
	if (!stat) return fallback;
	if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()) {
		throw new Error(`Expected a private file owned by you (mode 600) at ${path}`);
	}
	try {
		const value = JSON.parse(readFileSync(path, "utf8"));
		if (value && typeof value === "object" && !Array.isArray(value)) return value;
	} catch {
		// JSON parser errors can include credentials. Never pass those messages to the screen.
	}
	throw new Error(`Cannot read Robo-Pi model settings at ${path}`);
}

function writePrivate(path: string, value: unknown): void {
	const tmp = `${path}.${randomUUID()}.tmp`;
	try {
		writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: "wx" });
		renameSync(tmp, path);
	} finally {
		rmSync(tmp, { force: true });
	}
}

function credentials(): Credentials {
	const data = readPrivate<Credentials>(files().credentials, { keys: {} });
	if (!data.keys || typeof data.keys !== "object" || Array.isArray(data.keys)) {
		throw new Error("Invalid Robo-Pi credential file");
	}
	return data;
}

function profiles(): Profiles {
	return { ...builtins(), ...readPrivate<Profiles>(files().profiles, {}) };
}

export function modelDefault(): string | undefined {
	const selected = credentials().selected;
	return selected && Object.hasOwn(profiles(), selected) ? selected : undefined;
}

/** Bind the key to the exact destination, including the base path, even if the JSON is edited by hand. */
function keyName(name: string, auth: ModelDraft["auth"], url: string): string {
	const digest = createHash("sha256")
		.update(JSON.stringify([name, auth, url]))
		.digest("hex")
		.slice(0, 24);
	return `ROBO_PI_MODEL_KEY_${digest.toUpperCase()}`;
}

// The Python profile stays a normal Responses profile. Its reserved key name identifies
// the credential source, and only the managed profile store may enable that source.
const SUBSCRIPTIONS = {
	openai: { key: "ROBO_PI_LOGIN_OPENAI_TOKEN", url: "https://api.openai.com/v1", model: "gpt-5.5" },
	"openai-codex": {
		key: "ROBO_PI_LOGIN_CODEX_TOKEN",
		url: "https://chatgpt.com/backend-api/codex",
		model: "gpt-6.1-sol",
	},
};

function boundLogin(profile: Profile): LoginAccount | undefined {
	if (profile.auth !== "bearer" || profile.api !== "openai-responses" || profile.url_env || profile.fallbacks?.length)
		return undefined;
	return (["openai", "openai-codex"] as const).find((provider) => {
		const { key, url } = SUBSCRIPTIONS[provider];
		return profile.key_env === key && profile.url === url;
	});
}

/** Choose an existing subscription profile on reconnect without overwriting a user-defined API profile. */
export function connectLogin(account: LoginAccount, model?: string) {
	const info = SUBSCRIPTIONS[account];
	const items = listModels();
	const existing = items.find((p) => p.login === account);
	const base = "pi-chatgpt";
	let name = base;
	for (let n = 2; items.some((p) => p.name === name); n++) name = `${base}-${n}`;
	const draft = existing ?? { ...newModel(), name, login: account, model: info.model, url: info.url };
	const path = saveModel({ ...draft, model: model ?? draft.model });
	return { path, name: draft.name, model: model ?? draft.model };
}

/** Resolve on the host at trial start and renewal. Never pass a refresh token to Harbor. */
export async function trialLogin(name: string, key: string, model: string) {
	const profile = profiles()[name];
	const account = profile && boundLogin(profile);
	if (!account || profile?.key_env !== key || profile.model !== model)
		throw new Error("The selected subscription profile changed. Reopen Models.");
	return resolveLogin(account);
}

/** Only give a job the chosen credential. No saved secret is injected for an external --profiles file. */
export function applyModelCredentials(env: NodeJS.ProcessEnv, profilesPath = modelProfilesPath(), name?: string): void {
	if (!profilesPath || resolve(profilesPath) !== files().profiles) return;
	const { keys } = credentials();
	for (const [id, profile] of Object.entries(profiles())) {
		if ((name !== undefined && id !== name) || !profile.url) continue;
		const login = boundLogin(profile);
		if (login && hasLogin(login)) {
			// Harbor receives the profile name as a reference. No token is expanded into job.json or the command.
			env[profile.key_env] = id;
			continue;
		}
		const key = keyName(id, profile.auth, profile.url);
		if (profile.fallbacks?.some((route) => route.key_env === key)) continue;
		if (key === profile.key_env && keys[key]) env[key] = keys[key];
	}
}

export function newModel(auth: ModelDraft["auth"] = "bearer"): ModelDraft {
	const url = {
		bearer: "https://api.openai.com/v1",
		google: "https://generativelanguage.googleapis.com/v1beta",
		azure: "",
	};
	return {
		name: "",
		auth,
		model: "",
		url: url[auth],
		key: "",
		saved: false,
		contextWindow: "131072",
		maxOutputTokens: "16384",
		maxImages: "20",
		thinking: "medium",
	};
}

function endpoint(raw: string): string {
	const value = raw.trim();
	if (/^https?:\/\//i.test(value) && !/[?#\\\s]/.test(value) && URL.canParse(value)) {
		const url = new URL(value);
		const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
		if (!url.username && !url.password && (url.protocol === "https:" || local)) return url.href.replace(/\/+$/, "");
	}
	throw new Error("Use an HTTPS base URL or local HTTP URL without credentials, query or fragment.");
}

function profileUrl(p: Profile): string {
	const url = p.url ?? (p.url_env && process.env[p.url_env]);
	if (!url) return "";
	try {
		return endpoint(url);
	} catch {
		return "";
	}
}

function existingKey(name: string, profile: Profile, url: string, store: Credentials): string | undefined {
	if (!url || profileUrl(profile) !== url) return undefined;
	const key = keyName(name, profile.auth, url);
	if (profile.key_env === key) return store.keys[key];
	const builtin = builtins()[name];
	if (builtin && builtin.key_env === profile.key_env && builtin.auth === profile.auth && profileUrl(builtin) === url) {
		return process.env[profile.key_env];
	}
	return undefined;
}

export function listModels(): ModelDraft[] {
	const store = credentials();
	return Object.entries(profiles()).map(([name, p]) => {
		const url = profileUrl(p);
		const login = boundLogin(p);
		return {
			name,
			auth: p.auth,
			model: p.model,
			url,
			key: "",
			...(login ? { login } : {}),
			saved: login ? hasLogin(login) : Boolean(existingKey(name, p, url, store)),
			contextWindow: String(p.context_window),
			maxOutputTokens: String(p.max_output_tokens),
			maxImages: String(p.max_images),
			thinking: p.thinking ?? "medium",
		};
	});
}

function limit(input: string, field: string): number {
	const value = Number(input);
	if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${field} must be a positive integer.`);
	return value;
}

function prepare(draft: ModelDraft) {
	const { auth, thinking } = draft;
	const name = draft.name.trim();
	const model = draft.model.trim();
	if (!/^\w[\w.-]*$/.test(name) || name === "__proto__")
		throw new Error("Use letters, digits, _, . or - for the profile name.");
	if (!model || /[\s\x00-\x1f\x7f]/.test(model)) throw new Error("Enter a model or deployment ID without spaces.");
	if (!["bearer", "azure", "google"].includes(auth)) throw new Error("Choose a supported API.");
	const google = auth === "google";
	if (!["low", "medium", "high"].includes(thinking) && (google || thinking !== "xhigh"))
		throw new Error("Choose a thinking level supported by this provider.");
	const url = endpoint(draft.url);
	if (!google && url.endsWith("/responses")) throw new Error("Enter the base URL without /responses.");
	const context = limit(draft.contextWindow, "Context window");
	const output = limit(draft.maxOutputTokens, "Max output tokens");
	if (output >= context) throw new Error("Max output tokens must be less than the context window.");
	const all = profiles();
	const store = credentials();
	const old = Object.hasOwn(all, name) ? all[name] : undefined;
	const login = draft.login && SUBSCRIPTIONS[draft.login];
	if (draft.login && (auth !== "bearer" || url !== login?.url || draft.key || !hasLogin(draft.login)))
		throw new Error("Reconnect your ChatGPT subscription in Models. Its provider and endpoint are fixed.");
	const previous = !login && old && old.auth === auth ? existingKey(name, old, url, store) : undefined;
	const key = draft.key.trim() || previous;
	if (!login && !key) throw new Error("Enter an API key for this profile and endpoint.");
	if (key && !/^[!-~]+$/.test(key)) throw new Error("The API key contains spaces or invalid characters.");
	const keyEnv = login?.key ?? (draft.key.trim() || !old ? keyName(name, auth, url) : old.key_env);
	const profile: Profile = {
		model,
		auth,
		api: google ? "google-generative-ai" : "openai-responses",
		url,
		key_env: keyEnv,
		context_window: context,
		max_output_tokens: output,
		max_images: limit(draft.maxImages, "Max images"),
		thinking,
	};
	if (
		old?.model === model &&
		old.context_window === context &&
		old.max_output_tokens === output &&
		old.max_input_tokens
	)
		profile.max_input_tokens = old.max_input_tokens;
	return { name, url, profile, key, store, all };
}

/** Keep Python's profile file free of credentials. Do not copy a shell-provided key to disk. */
export function saveModel(draft: ModelDraft): string {
	const { name, url, profile, key, store, all } = prepare(draft);
	const path = files();
	mkdirSync(dirname(path.profiles), { recursive: true, mode: 0o700 });
	const old = all[name];
	if (old?.url && old.key_env === keyName(name, old.auth, old.url)) delete store.keys[old.key_env];
	if (key && profile.key_env === keyName(name, profile.auth, url)) store.keys[profile.key_env] = key;
	store.selected = name;
	writePrivate(path.profiles, { ...all, [name]: profile });
	writePrivate(path.credentials, store);
	return path.profiles;
}

/** An explicit, potentially billable test using the same path and auth headers as pi_embodied.gateway. */
export async function testModel(draft: ModelDraft, signal?: AbortSignal): Promise<string> {
	const { profile, key: apiKey, url } = prepare(draft);
	const login = draft.login && (await resolveLogin(draft.login, signal));
	const key = login?.access ?? apiKey;
	const google = profile.auth === "google";
	const route = google ? `/models/${encodeURIComponent(profile.model)}:streamGenerateContent?alt=sse` : "/responses";
	const header = { bearer: "Authorization", azure: "api-key", google: "x-goog-api-key" }[profile.auth];
	const text = "Reply OK.";
	const body = google
		? { contents: [{ role: "user", parts: [{ text }] }], generationConfig: { maxOutputTokens: 16 } }
		: login
			? {
					model: profile.model,
					input: [{ role: "user", content: text }],
					stream: true,
					store: false,
					...(login.accountId ? { instructions: "Reply briefly." } : {}),
				}
			: { model: profile.model, input: text, stream: true, store: false, max_output_tokens: 16 };
	const timeout = AbortSignal.timeout(30_000);
	let response: Response;
	let payload = "";
	try {
		response = await fetch(url + route, {
			method: "POST",
			redirect: "error",
			signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
			headers: {
				"Content-Type": "application/json",
				Accept: "text/event-stream",
				[header]: profile.auth === "bearer" ? `Bearer ${key}` : key!,
				...(login?.accountId
					? { "chatgpt-account-id": login.accountId, originator: "pi", "OpenAI-Beta": "responses=experimental" }
					: {}),
			},
			body: JSON.stringify(body),
		});
		if (!response.ok) await response.body?.cancel();
		else if (response.body) {
			const decoder = new TextDecoder();
			for await (const chunk of response.body) {
				payload += decoder.decode(chunk, { stream: true });
				if (payload.length > 256 * 1024) throw new Error("Oversized probe response");
			}
			payload += decoder.decode();
		}
	} catch {
		if (signal?.aborted) throw new Error("Connection check cancelled.");
		if (timeout.aborted) throw new Error("Connection timed out.");
		throw new Error("Cannot reach this endpoint. Check the base URL and network.");
	}
	if (!response.ok) throw new Error(`HTTP ${response.status}. Check the endpoint, model ID, key and quota.`);
	// A proxy's HTML login page or a 200 stream containing an upstream error is not a successful check.
	let accepted = false;
	for (const line of payload.split(/\r?\n/)) {
		if (!line.startsWith("data:") || line.slice(5).trim() === "[DONE]") continue;
		try {
			const event = JSON.parse(line.slice(5));
			if (event.error || event.response?.error || ["response.failed", "error"].includes(event.type))
				throw new Error();
			if (
				google
					? event.candidates?.length
					: ["response.completed", "response.incomplete", "response.done"].includes(event.type)
			)
				accepted = true;
		} catch {
			throw new Error("The model returned a streaming error. Check the deployment and API.");
		}
	}
	if (!accepted) throw new Error("No model response. Check that the endpoint supports streaming.");
	return "Connected. The model accepted a small test request.";
}
