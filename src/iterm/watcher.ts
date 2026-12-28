import { spawn } from "node:child_process";

import { REPORT_END, WATCH_SCRIPT } from "./script";

/** What a watcher tells whoever started it. */
export type WatcherEvents = {
	/** Invoked with each report, without what ends it. */
	onReport: (text: string) => void;

	/** Invoked once, when the watcher has ended by itself; never after it was stopped. */
	onEnd: () => void;
};

/**
 * Starts something that reports on iTerm's tabs until it is stopped.
 * @returns A function that stops it.
 */
export type Watch = (events: WatcherEvents) => () => void;

/** The most a report may hold, in characters: far more than any number of tabs, far less than would hurt. */
const MAX_REPORT_LENGTH = 1024 * 1024;

/**
 * Builds what starts {@link WATCH_SCRIPT}: one `osascript` that stays, and writes a report at every reading.
 *
 * The first reading makes macOS ask whether Stream Deck may control iTerm, unless that was settled before.
 * @param pollMs The pause between two readings, in milliseconds.
 * @returns What starts the script.
 */
export function watchITerm(pollMs: number): Watch {
	return watchCommand("/usr/bin/osascript", ["-e", WATCH_SCRIPT, String(Math.round(pollMs))]);
}

/**
 * Builds what starts a program that writes reports to its standard output, each ended by {@link REPORT_END}.
 * @param file Absolute path of the executable.
 * @param args Arguments; passed as they are, without a shell.
 * @returns What starts the program.
 */
export function watchCommand(file: string, args: string[]): Watch {
	return ({ onReport, onEnd }) => {
		const child = spawn(file, args, { stdio: ["ignore", "pipe", "ignore"] });

		let stopped = false;
		let ended = false;
		const end = (): void => {
			if (!ended) {
				ended = true;
				process.off("exit", kill);
				if (!stopped) {
					onEnd();
				}
			}
		};

		const kill = (): void => void child.kill();
		const stop = (): void => {
			stopped = true;
			kill();
		};

		// A plugin that ends takes the program with it. One that is killed cannot; the script then ends at its
		// next report, which has nowhere to go.
		process.once("exit", kill);

		let pending = "";
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			pending += chunk;
			for (let at = pending.indexOf(REPORT_END); at !== -1; at = pending.indexOf(REPORT_END)) {
				const report = pending.slice(0, at);
				pending = pending.slice(at + 1);
				if (!stopped) {
					onReport(report);
				}
			}

			if (pending.length > MAX_REPORT_LENGTH) {
				// Not a report: whatever writes this is not the script.
				kill();
			}
		});
		child.stdout.on("error", () => {});

		// Both are needed: a program that cannot be started has an error and no exit.
		child.on("error", end);
		child.on("close", end);

		return stop;
	};
}
