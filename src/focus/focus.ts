import { existsSync } from "node:fs";

import type { Log } from "../server/hook-server";
import { findTerminalOf, run } from "../sessions/processes";
import type { Session } from "../sessions/types";

/** How precisely a session's terminal was brought to the front. */
export type FocusResult =
	/** The tab or pane running the session was selected. */
	| "session"
	/** Only the terminal application was activated. */
	| "app"
	/** Nothing could be activated. */
	| "none";

type Terminal = "iterm" | "wezterm";

const ITERM_BUNDLE_ID = "com.googlecode.iterm2";
const WEZTERM_BUNDLE_ID = "com.github.wez.wezterm";
const WEZTERM_CLI = "/Applications/WezTerm.app/Contents/MacOS/wezterm";

/**
 * Selects the iTerm session attached to a tty, or failing that the first one whose working directory matches,
 * and brings its window to the front. Arguments: the tty and the directory; either may be empty. Prints `session`
 * when one was selected, and nothing otherwise. Values are passed as arguments, never spliced into the script.
 */
const ITERM_SCRIPT = `
on run argv
	set targetTty to item 1 of argv
	set targetCwd to item 2 of argv
	tell application id "${ITERM_BUNDLE_ID}"
		if targetTty is not "" then
			repeat with w in windows
				repeat with t in tabs of w
					repeat with s in sessions of t
						if ((tty of s) as text) is targetTty then
							tell w to select
							tell t to select
							tell s to select
							activate
							return "session"
						end if
					end repeat
				end repeat
			end repeat
		end if
		if targetCwd is not "" then
			repeat with w in windows
				repeat with t in tabs of w
					repeat with s in sessions of t
						set sessionPath to ""
						try
							tell s to set sessionPath to (variable named "path") as text
						end try
						if sessionPath is targetCwd then
							tell w to select
							tell t to select
							tell s to select
							activate
							return "session"
						end if
					end repeat
				end repeat
			end repeat
		end if
	end tell
	return ""
end run
`;

/**
 * Brings the terminal of a session to the front: its tab or pane when it can be found by tty or by working
 * directory, otherwise just the terminal application.
 * @param session The session; when `undefined`, only a terminal application is activated.
 * @param log Logger.
 * @returns How precisely the terminal was focused.
 */
export async function focusSession(session: Session | undefined, log: Log): Promise<FocusResult> {
	const running = await runningTerminals();
	const own = session?.process ? await findTerminalOf(session.process.pid) : undefined;

	// Look in the terminal the session's process descends from first; a background agent descends from none.
	const order: Terminal[] = [
		...(own ? [own] : []),
		...(["iterm", "wezterm"] as const).filter((terminal) => terminal !== own && running.has(terminal)),
	];

	if (session) {
		// The tty identifies the session exactly, so look for it everywhere before settling for a tab that merely
		// sits in the same directory.
		const tty = session.process?.tty ?? "";
		const attempts: [tty: string, cwd: string][] = [
			...(tty === "" ? [] : [[tty, ""] as [string, string]]),
			...(session.cwd === "" ? [] : [["", session.cwd] as [string, string]]),
		];
		for (const [byTty, byCwd] of attempts) {
			for (const terminal of order) {
				const found = terminal === "iterm" ? await focusInITerm(byTty, byCwd) : await focusInWezTerm(byTty, byCwd);
				if (found) {
					log.info(`Focused session ${shortId(session.id)} in ${terminal} by ${byTty === "" ? "working directory" : "tty"}`);
					return "session";
				}
			}
		}
	}

	const fallback = order[0] ?? (existsSync("/Applications/iTerm.app") ? "iterm" : "wezterm");
	const activated = await activate(fallback);
	log.info(
		session
			? `Could not locate session ${shortId(session.id)}; ${activated ? "activated" : "failed to activate"} ${fallback}`
			: `No session is waiting; ${activated ? "activated" : "failed to activate"} ${fallback}`,
	);
	return activated ? "app" : "none";
}

/**
 * Selects a session in iTerm.
 * @param tty Tty of the session's process, or an empty string.
 * @param cwd Working directory of the session, or an empty string.
 * @returns `true` when a session was selected.
 */
async function focusInITerm(tty: string, cwd: string): Promise<boolean> {
	// The first run asks the user to let Stream Deck control iTerm; until that is granted this fails.
	const { ok, stdout } = await run("/usr/bin/osascript", ["-e", ITERM_SCRIPT, tty, cwd], 5_000);
	return ok && stdout.trim() === "session";
}

/** A pane as listed by `wezterm cli list --format json`. */
type WezTermPane = { pane_id: number; tab_id: number; cwd?: string; tty_name?: string };

/**
 * Selects a pane in WezTerm.
 * @param tty Tty of the session's process, or an empty string.
 * @param cwd Working directory of the session, or an empty string.
 * @returns `true` when a pane was selected.
 */
async function focusInWezTerm(tty: string, cwd: string): Promise<boolean> {
	if (!existsSync(WEZTERM_CLI)) {
		return false;
	}

	const { ok, stdout } = await run(WEZTERM_CLI, ["cli", "list", "--format", "json"], 3_000);
	if (!ok) {
		return false;
	}

	let panes: WezTermPane[];
	try {
		panes = JSON.parse(stdout) as WezTermPane[];
	} catch {
		return false;
	}

	const pane =
		(tty !== "" ? panes.find((candidate) => candidate.tty_name === tty) : undefined) ??
		(cwd !== "" ? panes.find((candidate) => wezTermPath(candidate.cwd) === cwd) : undefined);
	if (!pane) {
		return false;
	}

	await run(WEZTERM_CLI, ["cli", "activate-tab", "--tab-id", String(pane.tab_id)], 3_000);
	await run(WEZTERM_CLI, ["cli", "activate-pane", "--pane-id", String(pane.pane_id)], 3_000);
	await activate("wezterm");
	return true;
}

/**
 * Converts the working directory WezTerm reports for a pane, a `file://` URL, to a path.
 * @param cwd Value of the pane's `cwd`.
 * @returns The path, without a trailing slash.
 */
function wezTermPath(cwd: string | undefined): string | undefined {
	if (!cwd) {
		return undefined;
	}

	try {
		const path = cwd.startsWith("file://") ? decodeURIComponent(new URL(cwd).pathname) : cwd;
		return path.length > 1 ? path.replace(/\/$/, "") : path;
	} catch {
		return undefined;
	}
}

/**
 * Brings a terminal application to the front. Needs no permission, unlike scripting it.
 * @param terminal The terminal.
 * @returns `true` when the application was activated.
 */
async function activate(terminal: Terminal): Promise<boolean> {
	const bundleId = terminal === "iterm" ? ITERM_BUNDLE_ID : WEZTERM_BUNDLE_ID;
	return (await run("/usr/bin/open", ["-b", bundleId], 3_000)).ok;
}

/**
 * Determines which of the supported terminals are running.
 * @returns The running terminals.
 */
async function runningTerminals(): Promise<Set<Terminal>> {
	const [iterm, wezterm] = await Promise.all([
		run("/usr/bin/pgrep", ["-x", "iTerm2"], 2_000),
		run("/usr/bin/pgrep", ["-x", "wezterm-gui"], 2_000),
	]);
	const running = new Set<Terminal>();
	if (iterm.ok) {
		running.add("iterm");
	}
	if (wezterm.ok) {
		running.add("wezterm");
	}

	return running;
}

/**
 * Shortens a session id for logging.
 * @param id Session id.
 * @returns The first characters of the id.
 */
function shortId(id: string): string {
	return id.slice(0, 8);
}
