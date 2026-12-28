import { ITERM_BUNDLE_ID } from "../config";
import type { Log } from "../server/hook-server";
import { run } from "../sessions/processes";
import { SELECT_SCRIPT } from "./script";
import { isSessionId } from "./tabs";

/** How precisely a tab was brought to the front. */
export type SelectResult =
	/** The tab was selected. */
	| "session"
	/** Only iTerm was activated. */
	| "app"
	/** Nothing could be activated. */
	| "none";

/** What selecting asks of the system; replaced in tests. */
export type SelectSystem = {
	/** Runs a command; see {@link run}. */
	run: typeof run;
};

/**
 * Brings a tab of iTerm to the front: its window, the tab, and in it the pane whose status the key shows. When
 * the tab is gone, or there is none to go to, iTerm alone is brought to the front, which starts it when it is not
 * running.
 * @param sessionId Id of the session to select; `undefined` when the key shows no tab.
 * @param log Logger.
 * @param system What to run commands with.
 * @returns How precisely the tab was brought to the front.
 */
export async function selectITermTab(sessionId: string | undefined, log: Log, system: SelectSystem = { run }): Promise<SelectResult> {
	// The id comes from a report of what is in iTerm's tabs. One that is not an id is not handed on, and `--` keeps
	// `osascript` from reading the one that is as an option.
	if (sessionId !== undefined && isSessionId(sessionId)) {
		// Needs the user's leave to control iTerm, like the watching that named the session.
		const { ok, stdout } = await system.run("/usr/bin/osascript", ["-e", SELECT_SCRIPT, "--", sessionId], 5_000);
		if (ok && stdout.trim() === "session") {
			return "session";
		}
	}

	const activated = (await system.run("/usr/bin/open", ["-b", ITERM_BUNDLE_ID], 3_000)).ok;
	log.info(
		`${sessionId === undefined ? "The key shows no tab" : "Could not find the tab"}; ` +
			`${activated ? "activated" : "failed to activate"} iTerm`,
	);
	return activated ? "app" : "none";
}
