import { loadEnvironment } from "./environment-setup.ts";
import { applyModelCredentials, modelDefault, modelProfilesPath } from "./model-setup.ts";
import { formPath, type RunForm, workspaceProbe } from "./newrun.ts";
import type { Workspace } from "./workspace.ts";

/** Resolve settings on launch and after saving. Explicit profile files stay independent. */
export function readSetup(requested?: string) {
	const managed = modelProfilesPath();
	const profilesPath = requested ?? managed;
	const environment = loadEnvironment();
	const credentials: NodeJS.ProcessEnv = {};
	try {
		const profile = managed && managed === profilesPath ? modelDefault() : undefined;
		if (managed && managed === profilesPath) applyModelCredentials(credentials, managed);
		return { profilesPath, profile, configuredKeys: Object.keys(credentials), environment };
	} catch {
		// Models reports invalid permissions or malformed files. Keep the other screens usable.
		return { profilesPath: undefined, profile: undefined, configuredKeys: [], environment };
	}
}

/** Doctor and inventory only check presence. An external Tool bundle must never receive the stored keys. */
export function checkEnvironment(settings: Pick<Workspace, "environment" | "configuredKeys">): NodeJS.ProcessEnv {
	const env = { ...process.env, ...settings.environment };
	for (const name of settings.configuredKeys ?? []) env[name] = "configured";
	return env;
}

/** Only the selected deployment's evaluation can inherit its saved key, never a local cell or an unrelated file. */
export function runEnvironment(workspace: Workspace, form: RunForm, prepareOnly: boolean) {
	const probe = workspaceProbe(workspace);
	const secrets: NodeJS.ProcessEnv = {};
	if (!prepareOnly && form.kind !== "local" && form.trialKind === "evaluation" && form.profile && form.profiles) {
		const path = formPath(form.profiles, workspace.location, probe);
		if (path && path === workspace.profilesPath) applyModelCredentials(secrets, path, form.profile);
	}
	return { env: { ...probe.env, ...secrets }, redact: Object.values(secrets).filter((key): key is string => !!key) };
}
