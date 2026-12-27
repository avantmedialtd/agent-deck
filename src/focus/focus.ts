import { existsSync } from "node:fs";

import type { Log } from "../server/hook-server";
import { findHostOf, type Host, run } from "../sessions/processes";
import { shortId } from "../sessions/short-id";
import type { Session } from "../sessions/types";

/** How precisely a session was brought to the front. */
export type FocusResult =
	/** The tab or pane running the session was selected, or the desktop app was sent to the session. */
	| "session"
	/** Only the application was activated. */
	| "app"
	/** Nothing could be activated. */
	| "none";

/** What focusing asks of the system; replaced in tests. */
export type FocusSystem = {
	/** Runs a command; see {@link run}. */
	run: typeof run;

	/** Finds the application a process runs under; see {@link findHostOf}. */
	findHostOf: typeof findHostOf;
};

const SYSTEM: FocusSystem = { run, findHostOf };

type Terminal = Exclude<Host, "claude-desktop">;

/** A desktop app that shows sessions, and opens one when sent a link. */
type DesktopApp = {
	/** Name, for the log. */
	name: string;

	/** Bundle id; links are sent to this application and no other that may have claimed the scheme. */
	bundleId: string;

	/** Builds the link that opens a session, or `undefined` for an id that is not safe to put in one. */
	link: (sessionId: string) => string | undefined;
};

const CLAUDE_DESKTOP: DesktopApp = {
	name: "Claude",
	bundleId: "com.anthropic.claudefordesktop",
	link: claudeDesktopLink,
};

const OPENCODE_DESKTOP: DesktopApp = {
	name: "OpenCode",
	bundleId: "ai.opencode.desktop",
	link: openCodeDesktopLink,
};

/** Name of the OpenCode desktop app's process. */
const OPENCODE_DESKTOP_PROCESS = "OpenCode";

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
 * Builds the link that makes the Claude desktop app show a session.
 *
 * `claude://resume` goes to the app's session that holds the given Claude Code session. Given a session that
 * runs in a terminal the app would copy it in as a new one of its own instead, so the link is only for sessions
 * the app itself runs.
 * @param sessionId Session id, as Claude Code's hooks report it.
 * @returns The link, or `undefined` when the id is not a UUID.
 */
export function claudeDesktopLink(sessionId: string): string | undefined {
	return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sessionId) ? `claude://resume?session=${sessionId}` : undefined;
}

/**
 * Builds the link that makes the OpenCode desktop app show a session.
 * @param sessionId Session id, as OpenCode's service reports it.
 * @returns The link, or `undefined` when the id holds anything but letters, digits, `_` and `-`.
 */
export function openCodeDesktopLink(sessionId: string): string | undefined {
	return /^[A-Za-z0-9_-]{1,128}$/.test(sessionId) ? `opencode://session?id=${sessionId}` : undefined;
}

/**
 * Brings a session to the front: in the desktop app that shows it, or else in a terminal, where its tab or pane
 * is selected when it can be found by tty or by working directory, and otherwise just the terminal application.
 * @param session The session; when `undefined`, only a terminal application is activated.
 * @param log Logger.
 * @param system What to run commands and look up processes with.
 * @returns How precisely the session was focused.
 */
export async function focusSession(session: Session | undefined, log: Log, system: FocusSystem = SYSTEM): Promise<FocusResult> {
	const host = session?.process ? await system.findHostOf(session.process.pid) : undefined;

	if (session) {
		const app = await desktopAppOf(session, host, system);
		const shown = app ? await focusInDesktopApp(app, session, log, system) : "none";
		if (shown !== "none") {
			return shown;
		}
	}

	const running = await runningTerminals(system);
	const own = host === "claude-desktop" ? undefined : host;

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
				const found =
					terminal === "iterm" ? await focusInITerm(byTty, byCwd, system) : await focusInWezTerm(byTty, byCwd, system);
				if (found) {
					log.info(`Focused session ${shortId(session.id)} in ${terminal} by ${byTty === "" ? "working directory" : "tty"}`);
					return "session";
				}
			}
		}
	}

	const fallback = order[0] ?? (existsSync("/Applications/iTerm.app") ? "iterm" : "wezterm");
	const activated = await activate(fallback, system);
	log.info(
		session
			? `Could not locate session ${shortId(session.id)}; ${activated ? "activated" : "failed to activate"} ${fallback}`
			: `No session is waiting or unseen; ${activated ? "activated" : "failed to activate"} ${fallback}`,
	);
	return activated ? "app" : "none";
}

/**
 * Determines which desktop app shows a session.
 *
 * A Claude Code session belongs to the Claude desktop app when its process runs under it. An OpenCode session
 * has no process of its own, and its service does not say where it is open; the OpenCode desktop app shows every
 * session of that service, so while it is running it is where the session is sure to be found.
 * @param session The session.
 * @param host The application the session's process runs under, when known.
 * @param system What to run commands with.
 * @returns The app, or `undefined` when the session is to be looked for in a terminal.
 */
async function desktopAppOf(session: Session, host: Host | undefined, system: FocusSystem): Promise<DesktopApp | undefined> {
	if (session.agent === "claude") {
		return host === "claude-desktop" ? CLAUDE_DESKTOP : undefined;
	}

	return (await system.run("/usr/bin/pgrep", ["-x", OPENCODE_DESKTOP_PROCESS], 2_000)).ok ? OPENCODE_DESKTOP : undefined;
}

/**
 * Sends a desktop app to a session, which also brings the app to the front.
 * @param app The app.
 * @param session The session.
 * @param log Logger.
 * @param system What to run commands with.
 * @returns `session` when the app took the link, `app` when it could only be activated, `none` when not even that.
 */
async function focusInDesktopApp(app: DesktopApp, session: Session, log: Log, system: FocusSystem): Promise<FocusResult> {
	// Whether the app found the session cannot be known: it takes the link and answers nothing.
	const link = app.link(session.id);
	if (link && (await system.run("/usr/bin/open", ["-b", app.bundleId, link], 3_000)).ok) {
		log.info(`Sent the ${app.name} desktop app to session ${shortId(session.id)}`);
		return "session";
	}

	const activated = (await system.run("/usr/bin/open", ["-b", app.bundleId], 3_000)).ok;
	log.info(
		`Could not send the ${app.name} desktop app to session ${shortId(session.id)}; ` +
			(activated ? "activated it" : "failed to activate it"),
	);
	return activated ? "app" : "none";
}

/**
 * Selects a session in iTerm.
 * @param tty Tty of the session's process, or an empty string.
 * @param cwd Working directory of the session, or an empty string.
 * @param system What to run commands with.
 * @returns `true` when a session was selected.
 */
async function focusInITerm(tty: string, cwd: string, system: FocusSystem): Promise<boolean> {
	// The first run asks the user to let Stream Deck control iTerm; until that is granted this fails.
	const { ok, stdout } = await system.run("/usr/bin/osascript", ["-e", ITERM_SCRIPT, tty, cwd], 5_000);
	return ok && stdout.trim() === "session";
}

/** A pane as listed by `wezterm cli list --format json`. */
type WezTermPane = { pane_id: number; tab_id: number; cwd?: string; tty_name?: string };

/**
 * Selects a pane in WezTerm.
 * @param tty Tty of the session's process, or an empty string.
 * @param cwd Working directory of the session, or an empty string.
 * @param system What to run commands with.
 * @returns `true` when a pane was selected.
 */
async function focusInWezTerm(tty: string, cwd: string, system: FocusSystem): Promise<boolean> {
	if (!existsSync(WEZTERM_CLI)) {
		return false;
	}

	const { ok, stdout } = await system.run(WEZTERM_CLI, ["cli", "list", "--format", "json"], 3_000);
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

	await system.run(WEZTERM_CLI, ["cli", "activate-tab", "--tab-id", String(pane.tab_id)], 3_000);
	await system.run(WEZTERM_CLI, ["cli", "activate-pane", "--pane-id", String(pane.pane_id)], 3_000);
	await activate("wezterm", system);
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
 * @param system What to run commands with.
 * @returns `true` when the application was activated.
 */
async function activate(terminal: Terminal, system: FocusSystem): Promise<boolean> {
	const bundleId = terminal === "iterm" ? ITERM_BUNDLE_ID : WEZTERM_BUNDLE_ID;
	return (await system.run("/usr/bin/open", ["-b", bundleId], 3_000)).ok;
}

/**
 * Determines which of the supported terminals are running.
 * @param system What to run commands with.
 * @returns The running terminals.
 */
async function runningTerminals(system: FocusSystem): Promise<Set<Terminal>> {
	const [iterm, wezterm] = await Promise.all([
		system.run("/usr/bin/pgrep", ["-x", "iTerm2"], 2_000),
		system.run("/usr/bin/pgrep", ["-x", "wezterm-gui"], 2_000),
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
