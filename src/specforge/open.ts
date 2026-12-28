import { SPECFORGE_BUNDLE_ID } from "../config";
import type { Log } from "../server/hook-server";
import { run } from "../sessions/processes";
import { webUiUrl } from "./service";

/** How SpecForge was brought to the front. */
export type OpenResult =
	/** Its desktop app was activated, or started. */
	| "app"
	/** Its web UI was opened in the browser. */
	| "browser"
	/** Nothing could be opened. */
	| "none";

/** What opening asks of the system; replaced in tests. */
export type OpenSystem = {
	/** Runs a command; see {@link run}. */
	run: typeof run;
};

const SYSTEM: OpenSystem = { run };

/**
 * Brings the application a process is to the front, whether or not it has a bundle: a development build of
 * SpecForge's app is a bare executable, which `open` would run a second time, in a terminal. Argument: the pid.
 * Prints `app` when it was activated, `failed` and the error's number when it could not be, and nothing when the
 * process is no application, as SpecForge's standalone server is none.
 *
 * It sends what `open` sends an application that runs: that it was reopened, at which SpecForge shows a window
 * that was closed to the menu bar, and that it is to come forward. `NSRunningApplication` has a method for the
 * second, which is of no use here: macOS ignores it when a program in the background calls it, and it answers
 * that it worked.
 */
const ACTIVATE_SCRIPT = `
ObjC.import("AppKit");

function run(argv) {
	const pid = Number(argv[0]);
	if ($.NSRunningApplication.runningApplicationWithProcessIdentifier(pid).isNil()) {
		return "";
	}

	const code = (name) => [...name].reduce((sum, letter) => sum * 256 + letter.charCodeAt(0), 0);
	const target = $.NSAppleEventDescriptor.descriptorWithProcessIdentifier(pid);
	const send = (eventClass, eventId) => {
		const event = $.NSAppleEventDescriptor.appleEventWithEventClassEventIDTargetDescriptorReturnIDTransactionID(
			code(eventClass), code(eventId), target, -1, 0);
		const error = Ref();
		const waitForReply = 3;
		return event.sendEventWithOptionsTimeoutError(waitForReply, 3, error).isNil() ? Number(error[0].code) : 0;
	};

	send("aevt", "rapp");
	const failure = send("misc", "actv");
	return failure === 0 ? "app" : "failed " + failure;
}
`;

/**
 * Reads out of what `lsof -Fpn` printed which processes get what the plugin sends to the port.
 *
 * Two programs can hold one port at a time, one on the loopback address and one on every address, and what is
 * sent to the loopback address then goes to the first alone. So a process that listens on every address is only
 * named when none listens on the loopback address itself.
 * @param output Output of lsof: a `p` line for each process, followed by an `n` line for each of its sockets.
 * @param port The port that was asked about.
 * @returns The pid of each process that listens on the port on the loopback address; when there is none, of each
 * that listens on it on every address.
 */
export function parseListenerPids(output: string, port: number): number[] {
	const exact = new Set<number>();
	const wildcard = new Set<number>();
	let pid: number | undefined;
	for (const line of output.split("\n")) {
		if (line.startsWith("p")) {
			const value = Number.parseInt(line.slice(1), 10);
			pid = Number.isInteger(value) && value > 1 ? value : undefined;
		} else if (pid !== undefined && line === `n127.0.0.1:${port}`) {
			exact.add(pid);
		} else if (pid !== undefined && line === `n*:${port}`) {
			wildcard.add(pid);
		}
	}

	return [...(exact.size > 0 ? exact : wildcard)];
}

/**
 * Tells which application bundle an executable belongs to.
 * @param command The executable of a process, as `ps -o comm=` prints it.
 * @returns Absolute path of the bundle, or `undefined` for an executable that is not the program of one, such as
 * SpecForge's standalone server or a development build of its app.
 */
export function bundleOf(command: string): string | undefined {
	return /^(\/.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(command)?.[1];
}

/**
 * Brings the application that serves on a port to the front.
 * @param port The port.
 * @param log Logger.
 * @param system What to run commands with.
 * @returns Whether one was; `false` too when what serves is not an application.
 */
async function activateServingApp(port: number, log: Log, system: OpenSystem): Promise<boolean> {
	const listeners = await system.run("/usr/sbin/lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpn"], 3_000);
	for (const pid of listeners.ok ? parseListenerPids(listeners.stdout, port) : []) {
		const process = await system.run("/bin/ps", ["-o", "comm=", "-p", String(pid)]);
		if (!process.ok) {
			continue;
		}

		const bundle = bundleOf(process.stdout.trim());
		if (bundle !== undefined) {
			if ((await system.run("/usr/bin/open", [bundle], 3_000)).ok) {
				log.info("Activated the SpecForge app");
				return true;
			}

			continue;
		}

		// May need the user's leave to control the application, for which macOS then asks.
		const { ok, stdout } = await system.run("/usr/bin/osascript", ["-l", "JavaScript", "-e", ACTIVATE_SCRIPT, "--", String(pid)], 8_000);
		const answer = stdout.trim();
		if (ok && answer === "app") {
			log.info("Activated a development build of the SpecForge app");
			return true;
		}

		if (!ok || answer !== "") {
			log.warn(`Could not activate the program that serves SpecForge: ${ok ? answer : "osascript failed or timed out"}`);
		}
	}

	return false;
}

/**
 * Brings SpecForge to the front.
 *
 * SpecForge takes no link that leads anywhere in particular, so this goes to whatever it was showing:
 *
 * 1. While its server is being watched and a desktop app is what serves, that app is activated: the very one that
 *    serves, which for someone with more than one copy is not necessarily the installed one. Activating it also
 *    brings back a window that was closed to the menu bar. A development build is activated too.
 * 2. While the server is being watched and no app serves, as with the standalone server, or the app that does
 *    cannot be activated, the web UI is opened in the browser.
 * 3. While no server is being watched, the installed app is activated, or started.
 * @param port The port of the server being watched, or `undefined` while none is.
 * @param log Logger.
 * @param system What to run commands with.
 * @returns How SpecForge was brought to the front.
 */
export async function openSpecForge(port: number | undefined, log: Log, system: OpenSystem = SYSTEM): Promise<OpenResult> {
	if (port !== undefined) {
		if (await activateServingApp(port, log, system)) {
			return "app";
		}

		if ((await system.run("/usr/bin/open", [webUiUrl(port)], 3_000)).ok) {
			log.info("Opened SpecForge's web UI in the browser: no desktop app that serves it was activated");
			return "browser";
		}
	}

	const opened = (await system.run("/usr/bin/open", ["-b", SPECFORGE_BUNDLE_ID], 3_000)).ok;
	log.info(opened ? "Opened the SpecForge app" : "Failed to open the SpecForge app");
	return opened ? "app" : "none";
}
