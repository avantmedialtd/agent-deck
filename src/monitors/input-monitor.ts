import type { Log } from "../server/hook-server";
import type { Answer, M1ddc } from "./m1ddc";

/** What is known about the input a monitor shows. */
export type InputSnapshot =
	/** Nothing has been read yet. */
	| { status: "loading" }
	| {
			status: "ok";

			/** The input's code. */
			input: number;

			/** Whether the latest attempt to read it failed, so that this is only what was known last. */
			stale: boolean;
	  }
	/** m1ddc is not installed. */
	| { status: "missing" }
	/** The monitor has not answered. */
	| { status: "unavailable" };

/** Options of {@link InputMonitor}. */
export type InputMonitorOptions = {
	m1ddc: Pick<M1ddc, "getInput" | "setInput">;

	/** How long after a reading the next one is made, in milliseconds. */
	pollMs: number;

	/** How long a monitor is left alone after it was told to switch, in milliseconds. */
	settleMs: number;

	log: Log;
};

/** A monitor that is being watched. */
type Watched = {
	snapshot: InputSnapshot;
	timer?: NodeJS.Timeout;

	/** What was last logged, so that it is said once rather than at every reading. */
	logged?: string;
};

/** The switches a monitor was asked for. */
type Switches = {
	/** How many there were, so that a reading from before one can be told. */
	count: number;

	/** How many of them are not through yet. */
	pending: number;

	/** The input the monitor was last told to show, and until when it may still name another. */
	told?: { input: number; until: number };
};

const LOADING: InputSnapshot = { status: "loading" };

/**
 * Knows which input each monitor shows, and switches them.
 *
 * A monitor tells nobody when its input changes, so those that are watched are asked at intervals. A monitor need
 * not answer while it shows another computer, and may still take a command then: a failed reading leaves what was
 * known in place, marked as stale, and never keeps a switch from being tried.
 */
export class InputMonitor {
	readonly #options: InputMonitorOptions;
	readonly #listeners = new Set<() => void>();

	/** The monitors being watched, by serial number. */
	readonly #watched = new Map<string, Watched>();

	/** Which monitors each of those who watch any wants watched. */
	readonly #wanted = new Map<unknown, Set<string>>();

	/** The switches of each monitor, watched or not: a page may be left and come back to while one is under way. */
	readonly #switches = new Map<string, Switches>();

	constructor(options: InputMonitorOptions) {
		this.#options = options;
	}

	/**
	 * Gets what is known about a monitor.
	 * @param serial Its serial number.
	 * @returns The snapshot.
	 */
	snapshot(serial: string): InputSnapshot {
		return this.#watched.get(serial)?.snapshot ?? LOADING;
	}

	/**
	 * Subscribes to changes of any snapshot.
	 * @param listener Invoked after every change.
	 * @returns A function that removes the subscription.
	 */
	subscribe(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => void this.#listeners.delete(listener);
	}

	/**
	 * Says which monitors somebody wants watched from now on. One that was not watched is read at once; what is known
	 * of one that nobody wants watched any more is dropped.
	 * @param owner Who wants them watched. What others asked for stays as it is.
	 * @param serials Their serial numbers; none ends the owner's watching.
	 */
	watch(owner: unknown, serials: Iterable<string>): void {
		this.#wanted.set(owner, new Set(serials));
		const wanted = new Set([...this.#wanted.values()].flatMap((some) => [...some]));
		for (const [serial, monitor] of this.#watched) {
			if (!wanted.has(serial)) {
				clearTimeout(monitor.timer);
				this.#watched.delete(serial);
			}
		}

		for (const serial of wanted) {
			if (!this.#watched.has(serial)) {
				const monitor: Watched = { snapshot: LOADING };
				this.#watched.set(serial, monitor);
				this.#begin(serial, monitor);
			}
		}
	}

	/**
	 * Makes a monitor show an input.
	 * @param serial The monitor's serial number.
	 * @param input The input's code.
	 * @returns Whether the monitor was told to. Whether it does, the next reading says.
	 */
	async switchTo(serial: string, input: number): Promise<boolean> {
		const switches = this.#switches.get(serial) ?? { count: 0, pending: 0 };
		this.#switches.set(serial, switches);
		switches.count += 1;
		switches.pending += 1;
		clearTimeout(this.#watched.get(serial)?.timer);

		const answer = await this.#options.m1ddc.setInput(serial, input);
		if (answer.kind === "ok") {
			this.#options.log.info(`Switched monitor ${serial} to input ${input}`);
		} else {
			this.#options.log.warn(`Could not switch monitor ${serial} to input ${input}: ${why(answer)}`);
		}

		const { settleMs } = this.#options;
		switches.pending -= 1;
		if (answer.kind === "ok") {
			switches.told = { input, until: performance.now() + settleMs };
		}

		const monitor = this.#watched.get(serial);
		if (monitor !== undefined) {
			if (switches.pending === 0) {
				this.#schedule(serial, monitor, settleMs);
			}

			if (answer.kind === "ok") {
				// Shown at once. The monitor needs a while to switch, and says the old input until it has.
				this.#set(monitor, { status: "ok", input, stale: false });
			}
		}

		return answer.kind === "ok";
	}

	/**
	 * Begins to watch a monitor: with a reading, unless it was told to switch a moment ago.
	 * @param serial The monitor's serial number.
	 * @param monitor The monitor.
	 */
	#begin(serial: string, monitor: Watched): void {
		const { pending = 0, told } = this.#switches.get(serial) ?? {};
		if (pending > 0) {
			// The switch sees to the first reading once it is through.
			return;
		}

		const left = told === undefined ? 0 : told.until - performance.now();
		if (told !== undefined && left > 0) {
			monitor.snapshot = { status: "ok", input: told.input, stale: false };
			this.#schedule(serial, monitor, left);
		} else {
			void this.#read(serial, monitor);
		}
	}

	/**
	 * Sets the timer for a monitor's next reading.
	 * @param serial The monitor's serial number.
	 * @param monitor The monitor.
	 * @param delay How long until then, in milliseconds.
	 */
	#schedule(serial: string, monitor: Watched, delay: number): void {
		clearTimeout(monitor.timer);
		monitor.timer = setTimeout(() => void this.#read(serial, monitor), delay);
		// Must not keep the process alive by itself; see HookServer.
		monitor.timer.unref();
	}

	/**
	 * Reads which input a monitor shows, and sees to the next reading.
	 * @param serial The monitor's serial number.
	 * @param monitor The monitor.
	 */
	async #read(serial: string, monitor: Watched): Promise<void> {
		const count = this.#switches.get(serial)?.count;
		const answer = await this.#options.m1ddc.getInput(serial);

		// Nobody watches the monitor any more; or it was told to switch meanwhile, which sees to the next reading.
		if (this.#watched.get(serial) !== monitor || this.#switches.get(serial)?.count !== count) {
			return;
		}

		const said = answer.kind === "ok" ? `Monitor ${serial} is on input ${answer.value}` : `Could not read monitor ${serial}: ${why(answer)}`;
		if (said !== monitor.logged) {
			monitor.logged = said;
			this.#options.log[answer.kind === "ok" ? "info" : "warn"](said);
		}

		this.#schedule(serial, monitor, this.#options.pollMs);
		this.#set(monitor, nextSnapshot(monitor.snapshot, answer));
	}

	/**
	 * Replaces what is known about a monitor, and tells the listeners when that changed something.
	 * @param monitor The monitor.
	 * @param snapshot What is known now.
	 */
	#set(monitor: Watched, snapshot: InputSnapshot): void {
		const changed = JSON.stringify(snapshot) !== JSON.stringify(monitor.snapshot);
		monitor.snapshot = snapshot;
		if (!changed) {
			return;
		}

		for (const listener of this.#listeners) {
			try {
				listener();
			} catch (error) {
				this.#options.log.error("A subscriber to the monitors' inputs failed", error);
			}
		}
	}
}

/**
 * Works out what is known after an attempt to read a monitor's input.
 * @param previous What was known before.
 * @param answer What the attempt came to.
 * @returns What is known now.
 */
function nextSnapshot(previous: InputSnapshot, answer: Answer<number>): InputSnapshot {
	switch (answer.kind) {
		case "ok":
			return { status: "ok", input: answer.value, stale: false };
		case "missing":
			return { status: "missing" };
		case "failed":
			return previous.status === "ok" ? { ...previous, stale: true } : { status: "unavailable" };
	}
}

/**
 * Says for the log why something did not work.
 * @param answer What m1ddc was asked and did not do.
 * @returns The reason.
 */
function why(answer: Exclude<Answer<unknown>, { kind: "ok" }>): string {
	return answer.kind === "missing" ? "m1ddc is not installed (brew install m1ddc)" : answer.reason;
}
