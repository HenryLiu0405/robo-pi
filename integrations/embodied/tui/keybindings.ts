import { type KeybindingDefinitions, type KeybindingsConfig, KeybindingsManager } from "@earendil-works/pi-tui";

/** Every Robo-Pi key. Screens match these ids, never raw keys, so users can rebind them. */
export const ROBO_KEYBINDINGS = {
	"robo.play": { defaultKeys: "space", description: "Play or pause the replay" },
	"robo.stepBack": { defaultKeys: "left", description: "Previous step" },
	"robo.stepForward": { defaultKeys: "right", description: "Next step" },
	"robo.up": { defaultKeys: ["up", "k"], description: "Previous Python cell, or previous row" },
	"robo.down": { defaultKeys: ["down", "j"], description: "Next Python cell, or next row" },
	"robo.pane": { defaultKeys: "tab", description: "Focus the next pane" },
	"robo.expand": { defaultKeys: "enter", description: "Expand the selected cell, or open the selected item" },
	"robo.camera": { defaultKeys: "i", description: "Next camera" },
	"robo.recheck": { defaultKeys: "r", description: "Run the checks again" },
	"robo.keys": { defaultKeys: "?", description: "Show all keys" },
	"robo.glossary": { defaultKeys: "g", description: "Explain the robotics terms" },
	"robo.back": { defaultKeys: ["q", "escape"], description: "Close the overlay, or go back" },
	"robo.filter": { defaultKeys: "/", description: "Filter the list" },
	"robo.erase": { defaultKeys: "backspace", description: "Delete the last character, or remove a list item" },
	"robo.toggle": { defaultKeys: "space", description: "Include or exclude for the next run, or pick the profile" },
	"robo.doctor": { defaultKeys: "d", description: "Home: check this machine" },
	"robo.skills": { defaultKeys: "s", description: "Home: browse Skills" },
	"robo.tools": { defaultKeys: "t", description: "Home: browse Tools" },
	"robo.models": { defaultKeys: "m", description: "Home: set up Models" },
	"robo.environments": { defaultKeys: "e", description: "Home: set up Environments" },
	"robo.clear": { defaultKeys: "ctrl+u", description: "Setup: clear a field" },
	"robo.runs": { defaultKeys: "r", description: "Home: browse runs" },
	"robo.newRun": { defaultKeys: "n", description: "Home, Library: new run with the current selection" },
	"robo.run": { defaultKeys: "enter", description: "New run: run the command, or keep an edit" },
	"robo.prepareOnly": { defaultKeys: "p", description: "New run: stage the job without running it" },
	"robo.edit": { defaultKeys: "e", description: "New run: edit the selected field" },
	"robo.previous": { defaultKeys: "left", description: "New run: previous choice" },
	"robo.next": { defaultKeys: "right", description: "New run: next choice" },
	"robo.interrupt": { defaultKeys: "ctrl+c", description: "New run: stop the running command (asks first)" },
	"robo.done": { defaultKeys: "escape", description: "New run: finish editing the code" },
	"robo.follow": { defaultKeys: "f", description: "Live trial: keep the newest step selected" },
	"robo.openReplay": { defaultKeys: "o", description: "Live trial: open the finished trial in replay" },
	"robo.detach": {
		defaultKeys: ["escape", "ctrl+c"],
		description: "Live trial: stop watching (the trial keeps running)",
	},
} as const satisfies KeybindingDefinitions;

export type RoboKeybinding = keyof typeof ROBO_KEYBINDINGS;
type RoboKeybindings = { [K in RoboKeybinding]: true };

declare module "@earendil-works/pi-tui" {
	interface Keybindings extends RoboKeybindings {}
}

export function createKeybindings(userBindings: KeybindingsConfig = {}): KeybindingsManager {
	return new KeybindingsManager(ROBO_KEYBINDINGS, userBindings);
}
