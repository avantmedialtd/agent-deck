import type { Log } from "../server/hook-server";
import type { FetchResult, UsageSnapshot, UsageSource } from "./types";

/** Options of {@link UsageMonitor}. */
export type UsageMonitorOptions = {
	/** Name of the provider, for the log. */
	name: string;

	/** Reads the provider's usage once. */
	fetch: UsageSource;

	/** How often the usage is read, in milliseconds. */
	refreshMs: number;

	/** The least time between two readings, in milliseconds, however often one is asked for. */
	minRefreshMs: number;

	/** How long the provider is left alone after it limits the rate without saying for how long, in milliseconds. */
	backoffMs: number;

	/** The longest the provider is left alone, in milliseconds, whatever it asks for. */
	maxBackoffMs: number;

	/** Clock, in epoch milliseconds; replaceable for tests. */
	now?: () => number;

	log: Log;
};

/** The snapshot before anything has been read. */
const LOADING: UsageSnapshot = { status: "loading", stale: false, windows: [] };

/**
 * Works out the snapshot that follows an attempt to read the usage.
 *
 * A failure that says nothing about the usage itself (no connection, a rate limit) does not wipe a reading: the
 * last one stays, marked as stale.
 * @param previous The snapshot before the attempt.
 * @param result What the attempt came to; `undefined` when there were no usable credentials.
 * @returns The snapshot after it.
 */
export function nextSnapshot(previous: UsageSnapshot, result: FetchResult | undefined): UsageSnapshot {
	switch (result?.kind) {
		case "ok":
			return { status: "ok", stale: false, windows: result.windows };
		case undefined:
		case "unauthenticated":
			return { status: "unauthenticated", stale: false, windows: [] };
		case "unavailable":
			return { status: "unavailable", stale: false, windows: [] };
		case "rateLimited":
		case "transient":
			return previous.status === "ok"
				? { ...previous, stale: true }
				: { status: "unavailable", stale: false, windows: [] };
	}
}

/**
 * Keeps a snapshot of one provider's usage limits, read at intervals for as long as someone is looking.
 *
 * It reads only between {@link UsageMonitor.start} and {@link UsageMonitor.stop}, which the key's action calls as
 * its keys appear and disappear: with no usage key on the deck, no credentials are read and nothing is sent. One
 * reading is under way at a time, and a provider that limits the rate is left alone for as long as it asks.
 */
export class UsageMonitor {
	readonly #options: UsageMonitorOptions;
	readonly #now: () => number;
	readonly #listeners = new Set<() => void>();
	#snapshot = LOADING;
	#started = false;
	#timer?: NodeJS.Timeout;

	/** The reading under way. */
	#reading?: Promise<void>;

	/** When the last reading was started. */
	#lastRead?: number;

	/** Until when the provider is to be left alone. */
	#backoffUntil?: number;

	/** What the last reading came to, so that the log says so once rather than at every attempt. */
	#outcome?: string;

	constructor(options: UsageMonitorOptions) {
		this.#options = options;
		this.#now = options.now ?? Date.now;
	}

	/**
	 * Gets what is currently known.
	 * @returns The snapshot.
	 */
	snapshot(): UsageSnapshot {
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

	/** Starts reading the usage at intervals. A reading that is recent enough is not repeated at once. */
	start(): void {
		if (!this.#started) {
			this.#started = true;
			this.#schedule();
		}
	}

	/** Stops reading. What is known stays, and is refreshed when reading starts again. */
	stop(): void {
		this.#started = false;
		clearTimeout(this.#timer);
		this.#timer = undefined;
	}

	/**
	 * Reads the usage now, unless that happened a moment ago or the provider is to be left alone.
	 * @returns Whether the snapshot is a fresh reading once this is done.
	 */
	async refresh(): Promise<boolean> {
		const now = this.#now();
		// A reading from the future means the clock was set back: its age says nothing.
		const age = this.#lastRead === undefined ? undefined : now - this.#lastRead;
		const tooSoon = age !== undefined && age >= 0 && age < this.#options.minRefreshMs;
		const backoff = this.#backoffUntil === undefined ? 0 : this.#backoffUntil - now;
		const leftAlone = backoff > 0 && backoff <= this.#options.maxBackoffMs;
		if (this.#reading === undefined && !tooSoon && !leftAlone) {
			clearTimeout(this.#timer);
			this.#timer = undefined;
			this.#read();
		}

		await this.#reading;
		return this.#snapshot.status === "ok" && !this.#snapshot.stale;
	}

	/** Sets the timer for the next reading, which is due at once when there has been none yet. */
	#schedule(): void {
		const afterInterval = this.#lastRead === undefined ? 0 : this.#lastRead + this.#options.refreshMs;
		const due = Math.max(afterInterval, this.#backoffUntil ?? 0);
		// No wait is longer than the interval or the longest backoff. One that is comes from a clock that was set
		// back, and would otherwise hold the readings up until the clock has caught up.
		const { refreshMs, maxBackoffMs } = this.#options;
		const wait = due - this.#now();
		clearTimeout(this.#timer);
		this.#timer = setTimeout(() => this.#read(), wait > Math.max(refreshMs, maxBackoffMs) ? 0 : Math.max(0, wait));
		// Must not keep the process alive by itself; see HookServer.
		this.#timer.unref();
	}

	/** Starts a reading, unless one is under way, and schedules the next one once it is done. */
	#read(): void {
		this.#timer = undefined;
		this.#reading ??= this.#readOnce()
			.catch((error: unknown) => void this.#options.log.error("Failed to take in a usage reading", error))
			.finally(() => {
				this.#reading = undefined;
				// Also when a timer is set already, by a start during the reading: that one was set before the
				// reading said whether the provider wants to be left alone.
				if (this.#started) {
					this.#schedule();
				}
			});
	}

	/** Reads the usage and takes the result in. */
	async #readOnce(): Promise<void> {
		const { name, fetch, backoffMs, maxBackoffMs, log } = this.#options;
		this.#lastRead = this.#now();

		let result: FetchResult | undefined;
		try {
			result = await fetch();
		} catch (error) {
			log.error(`Failed to read ${name}'s usage`, error);
			result = { kind: "transient" };
		}

		if (result?.kind === "rateLimited") {
			const wait = result.retryAfterSecs === undefined ? backoffMs : result.retryAfterSecs * 1000;
			this.#backoffUntil = this.#now() + Math.min(maxBackoffMs, wait);
		}

		const outcome = result === undefined ? "no usable credentials" : result.kind;
		if (outcome !== this.#outcome) {
			this.#outcome = outcome;
			log.info(`${name}'s usage: ${outcome}`);
		}

		const next = nextSnapshot(this.#snapshot, result);
		if (JSON.stringify(next) !== JSON.stringify(this.#snapshot)) {
			this.#snapshot = next;
			for (const listener of this.#listeners) {
				try {
					listener();
				} catch (error) {
					log.error("A usage subscriber failed", error);
				}
			}
		}
	}
}
