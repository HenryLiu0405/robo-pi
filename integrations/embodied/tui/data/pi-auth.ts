import { loadOpenAIChatGPTOAuth, loadOpenAICodexOAuth } from "../../../../packages/ai/src/auth/oauth/load.ts";
import { refreshStoredOAuthCredential } from "../../../../packages/ai/src/auth/resolve.ts";
import type { Credential, OAuthCredential, ProviderAuthInteraction } from "../../../../packages/ai/src/auth/types.ts";
import { AuthStorage, readStoredCredential } from "../../../../packages/coding-agent/src/core/auth-storage.ts";
import { SettingsManager } from "../../../../packages/coding-agent/src/core/settings-manager.ts";

export type LoginAccount = "openai" | "openai-codex";

function valid(credential: Credential | undefined, provider: LoginAccount): credential is OAuthCredential {
	const token = (value: unknown) => typeof value === "string" && /^[!-~]+$/.test(value);
	return (
		credential?.type === "oauth" &&
		token(credential.access) &&
		token(credential.refresh) &&
		Number.isFinite(credential.expires) &&
		(provider === "openai-codex" ? token(credential.accountId) : provider === "openai" && token(credential.clientId))
	);
}

/** A raw lookup checks just the requested OAuth entry without evaluating API-key commands. */
export function hasLogin(provider: LoginAccount): boolean {
	return valid(readStoredCredential(provider), provider);
}

export function findPiLogin(): LoginAccount | undefined {
	return (["openai", "openai-codex"] as const).find(hasLogin);
}

export function existingPiLogin(): LoginAccount {
	const login = findPiLogin();
	if (!login) throw new Error("No ChatGPT subscription login found in Pi. Choose Sign in with ChatGPT in Models.");
	return login;
}

/** Share Pi's provider, device ID and auth store. Never silently replace a Pi API key. */
export async function signIn(interaction: ProviderAuthInteraction): Promise<LoginAccount> {
	const { signal } = interaction;
	if (signal.aborted) throw new Error("Login cancelled.");
	const old = readStoredCredential("openai");
	if (old && old.type !== "oauth")
		throw new Error("Pi already has an OpenAI API key. Use /login in Pi to switch to a ChatGPT subscription.");
	try {
		const settings = SettingsManager.create(process.cwd(), undefined, { projectTrusted: false });
		const oauth = await loadOpenAIChatGPTOAuth();
		const credential = await oauth.login(interaction, {
			agentName: "Robo-Pi",
			getDeviceId: () => settings.getOrCreateDeviceId(),
		});
		await settings.flush();
		if (!valid(credential, "openai")) throw new Error("Invalid login");
		await AuthStorage.create().modify(
			"openai",
			async (current) => {
				if (current && current.type !== "oauth") throw new Error("Pi credentials changed");
				return credential;
			},
			{ signal },
		);
		return "openai";
	} catch (error) {
		if (signal.aborted) throw new Error("Login cancelled.");
		if (error instanceof Error && error.message.startsWith("Port 1455 is in use"))
			throw new Error("Port 1455 is in use. Close the other sign-in window and try again.");
		// OAuth errors can include the entire token response.
		throw new Error("ChatGPT login failed. Check your connection and Pi settings.");
	}
}

export async function resolveLogin(provider: LoginAccount, signal: AbortSignal = new AbortController().signal) {
	if (signal.aborted) throw new Error("Login cancelled.");
	const stored = readStoredCredential(provider);
	if (!valid(stored, provider)) throw new Error("Missing ChatGPT subscription login. Reconnect in Models.");
	const due = (value: OAuthCredential) => value.expires < Date.now() + 60_000;
	try {
		let current: OAuthCredential | undefined = stored;
		if (due(stored)) {
			const oauth = provider === "openai" ? await loadOpenAIChatGPTOAuth() : await loadOpenAICodexOAuth();
			current = await refreshStoredOAuthCredential(AuthStorage.create(), provider, oauth, due, signal);
		}
		if (!valid(current, provider) || current.expires <= Date.now()) throw new Error();
		const { access, expires, accountId } = current;
		return { access, expires, ...(provider === "openai-codex" ? { accountId: String(accountId) } : {}) };
	} catch {
		if (signal.aborted) throw new Error("Login cancelled.");
		throw new Error("Could not refresh the ChatGPT subscription. Reconnect in Models.");
	}
}
