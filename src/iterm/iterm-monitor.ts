import type { Log } from "../server/hook-server";
import { type ITermTab, parseReport, STATUS_ORDER } from "./tabs";
import type { Watch } from "./watcher";

/** What is known about iTerm's tabs. */
export type ITermSnapshot =
	| {
			/** Nothing has been read yet: iTerm is not being watched, or is being asked for the first time. */
			status: "loading";
	  }
	| {
			/** iTerm is not running. */
			status: "off";
	  }
	| {
			/** iTerm could not be asked, so nothing is known. */
			status: "unreadable";

			/** Whether macOS refused: Stream Deck is not allowed to control iTerm, which only the user can change. */
			denied: boolean;
	  }
	| {
			status: "ok";

			/** The tabs that have a status, in the order of their windows and then of the tab bar. */
			tabs: ITermTab[];
	  };

/** Options of {@link ITermMonitor}. */
export type ITermMonitorOptions = {
	/** Starts what reports on iTerm's tabs; see {@link watchITerm}. */
	watch: Watch;

	/** Delay before iTerm is asked again after it could not be, in milliseconds; doubled at each failure in a row. */
	retryMs: number;

	/** The longest that delay gets, in milliseconds. */
	maxRetryMs: number;

	/** How long the watcher may stay silent before it is taken for stuck and started again, in milliseconds. */
	silenceTimeoutMs: number;

	log: Log;
};

/** The error AppleScript reports when macOS does not let a program send Apple events to another. */
const NOT_ALLOWED = -1743;

/**
 * Keeps a snapshot of what iTerm's tabs say about themselves: the status iTerm shows under a tab's title, which a
 * program in the tab reports (Claude Code and OpenCode do: working, waiting, done, idle).
 *
 * iTerm tells nobody when a status changes, and scripts can only ask. So a script asks, at intervals, for as long
 * as it is wanted: between {@link ITermMonitor.start} and {@link ITermMonitor.stop}, which the key's action calls
 * as its keys appear and disappear. When the script ends, the snapshot says that nothing is known rather than show
 * what may no longer be true, and the script is started again after a while.
 */
export class ITermMonitor {
	readonly #options: ITermMonitorOptions;
	readonly #listeners = new Set<() => void>();
	#snapshot: ITermSnapshot = { status: "loading" };

	/** Names the watcher that is running, so that one that was replaced is no longer listened to. */
	#run?: object;

	/** Stops the watcher that is running. */
	#stopWatcher?: () => void;

	#retry?: NodeJS.Timeout;
	#silence?: NodeJS.Timeout;

	/** How many watchers in a row have ended without a reading. */
	#failures = 0;

	/** The last report, so that one that says the same again is not read again. */
	#lastReport?: string;

	/** The number of the error the running watcher reported: what it is about to end with. */
	#error?: number;

	/** What was last logged, so that it is said once rather than at every reading. */
	#logged?: string;

	constructor(options: ITermMonitorOptions) {
		this.#options = options;
	}

	/**
	 * Gets what is currently known.
	 * @returns The snapshot.
	 */
	snapshot(): ITermSnapshot {
		return this.#snapshot;
	}

	/**
	 * Subscribes to changes of the snapshot.
	 * @param listener Invoked after every change.
	 * @returns A function that removes the subscription.
	 */
	subscribe(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => void this.#listeners.delete(listener);
	}

	/** Starts asking iTerm, and keeps trying while it cannot be asked. */
	start(): void {
		if (this.#run === undefined && this.#retry === undefined) {
			this.#failures = 0;
			this.#launch();
		}
	}

	/** Stops asking. What was known is dropped at once. */
	stop(): void {
		clearTimeout(this.#retry);
		clearTimeout(this.#silence);
		this.#retry = undefined;
		this.#silence = undefined;
		this.#run = undefined;
		this.#stopWatcher?.();
		this.#stopWatcher = undefined;
		this.#logged = undefined;
		this.#set({ status: "loading" });
	}

	/** Starts a watcher. */
	#launch(): void {
		const run = (this.#run = {});
		this.#retry = undefined;
		this.#lastReport = undefined;
		this.#error = undefined;
		this.#heard();

		const stop = this.#options.watch({
			onReport: (text) => {
				if (this.#run === run) {
					this.#read(text);
				}
			},
			onEnd: () => {
				if (this.#run === run) {
					this.#ended();
				}
			},
		});

		// A watcher that ended as it was started has been dealt with already.
		if (this.#run === run) {
			this.#stopWatcher = stop;
		} else {
			stop();
		}
	}

	/** Notes that the watcher is alive, and gives it until the time limit to be heard from again. */
	#heard(): void {
		clearTimeout(this.#silence);
		this.#silence = setTimeout(() => {
			this.#stopWatcher?.();
			this.#ended();
		}, this.#options.silenceTimeoutMs);
	}

	/**
	 * Takes a report in.
	 * @param text The report.
	 */
	#read(text: string): void {
		this.#heard();
		if (text === this.#lastReport) {
			return;
		}

		this.#lastReport = text;
		const report = parseReport(text);
		if (report === undefined) {
			return;
		}

		if (report.kind === "error") {
			// The watcher ends with this; what follows from it, follows then.
			this.#error = report.number;
			return;
		}

		this.#failures = 0;
		if (report.kind === "off") {
			this.#set({ status: "off" });
			this.#say("iTerm is not running");
		} else {
			this.#set({ status: "ok", tabs: report.tabs });
			this.#say(`iTerm: ${summary(report.tabs)}`);
		}
	}

	/** Deals with a watcher that has ended: nothing is known until the next one has read something. */
	#ended(): void {
		const number = this.#error;
		clearTimeout(this.#silence);
		this.#silence = undefined;
		this.#run = undefined;
		this.#stopWatcher = undefined;

		const denied = number === NOT_ALLOWED;
		this.#set({ status: "unreadable", denied });
		this.#say(
			denied
				? "Not watching iTerm: Stream Deck is not allowed to control it (System Settings › Privacy & Security › Automation)"
				: number !== undefined
					? `Not watching iTerm: it could not be asked (error ${number})`
					: "Not watching iTerm: the script that asks it ended or went silent",
			"warn",
		);

		const delay = Math.min(this.#options.retryMs * 2 ** this.#failures, this.#options.maxRetryMs);
		this.#failures += 1;
		this.#retry = setTimeout(() => this.#launch(), delay);
	}

	/**
	 * Replaces the snapshot, and tells the listeners when that changed something they can see.
	 * @param snapshot The new snapshot.
	 */
	#set(snapshot: ITermSnapshot): void {
		const changed = JSON.stringify(snapshot) !== JSON.stringify(this.#snapshot);
		this.#snapshot = snapshot;
		if (!changed) {
			return;
		}

		for (const listener of this.#listeners) {
			try {
				listener();
			} catch (error) {
				this.#options.log.error("A subscriber to iTerm's tabs failed", error);
			}
		}
	}

	/**
	 * Logs something, unless it was the last thing logged.
	 * @param message What to log.
	 * @param level How.
	 */
	#say(message: string, level: "info" | "warn" = "info"): void {
		if (message !== this.#logged) {
			this.#logged = message;
			this.#options.log[level](message);
		}
	}
}

/**
 * Sums up the tabs for the log: how many there are of each status. Titles are left out, since they name what the
 * user is working on.
 * @param tabs The tabs.
 * @returns The summary.
 */
function summary(tabs: ITermTab[]): string {
	if (tabs.length === 0) {
		return "no tab has a status";
	}

	const counts = new Map<string, number>();
	for (const { status } of tabs) {
		const name = STATUS_ORDER.find((known) => known === status.toLowerCase()) ?? "other";
		counts.set(name, (counts.get(name) ?? 0) + 1);
	}

	const parts = [...STATUS_ORDER, "other"].filter((name) => counts.has(name)).map((name) => `${counts.get(name)} ${name}`);
	return `${tabs.length} ${tabs.length === 1 ? "tab" : "tabs"} with a status: ${parts.join(", ")}`;
}
