import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

import { SseParser } from "../opencode/sse";
import type { SpecForgeSnapshot } from "../render/specforge-image";
import type { Log } from "../server/hook-server";
import { listPullRequests, PullRequestNews, type Signals } from "./pull-requests";
import { events, invoke, parseSettings, type ServerSettings, SpecForgeError } from "./service";
import { waitingOn } from "./waiting";

/** Options of {@link SpecForgeMonitor}. */
export type SpecForgeMonitorOptions = {
	/** Absolute path of SpecForge's settings file, which names the port its desktop app serves on. */
	settingsPath: string;

	/** Delay before looking for the server again after it could not be reached or the connection ended, in ms. */
	retryMs: number;

	/**
	 * How long the event stream may stay silent before the connection is taken for dead, in milliseconds. The
	 * server sends a heartbeat every 15 seconds.
	 */
	silenceTimeoutMs: number;

	/** Time limit of each request other than the event stream, in milliseconds. */
	requestTimeoutMs: number;

	/** The least time between two readings of the numbers, in milliseconds, however many events arrive. */
	minReadGapMs: number;

	/** How often the numbers are read when no event asks for it, in milliseconds. */
	rereadMs: number;

	log: Log;
};

/** A connection to the server, and everything that is only valid while it lasts. */
type Connection = {
	port: number;

	/** Ends the connection and every request made on its behalf. */
	controller: AbortController;

	/** Whether a reading is under way. */
	reading: boolean;

	/** Whether something happened after the reading under way was started, so that another one has to follow. */
	again: boolean;

	/** The reading that is due. */
	timer?: NodeJS.Timeout;

	/** When the last reading was started, on the clock of `performance.now()`. */
	lastRead?: number;

	/** Whether a reading has succeeded: until then it is not known that this is SpecForge. */
	watching: boolean;

	/** The signals of each pull request in the last reading, by key. */
	listed?: ReadonlyMap<string, Signals>;
};

/**
 * Keeps a snapshot of what SpecForge counts: the changes in flight, and of the pull requests it lists how many
 * there are, how many wait on the user and how many have changed since the user last looked.
 *
 * Nothing has to be installed into SpecForge for this, but its desktop app has to serve its web UI, or its
 * standalone server has to run. That server answers the commands its own web UI asks, and offers a stream of
 * events. The monitor listens to the stream and reads the numbers again whenever something happens, whatever it
 * is: the events are told apart by nobody here, so a new kind of event cannot leave the key behind.
 *
 * It listens only between {@link SpecForgeMonitor.start} and {@link SpecForgeMonitor.stop}, which the key's action
 * calls as its keys appear and disappear. Whenever the connection is lost the snapshot says so, rather than show
 * numbers that may no longer be true; and until the first attempt after a start has come to something, it says
 * that nothing is known yet, rather than that the server is out of reach.
 */
export class SpecForgeMonitor {
	readonly #options: SpecForgeMonitorOptions;
	readonly #listeners = new Set<() => void>();
	#snapshot: SpecForgeSnapshot = { status: "loading" };
	#connection?: Connection;

	/**
	 * How each pull request looked when the user last looked. Kept while the monitor is stopped and while the
	 * server is out of reach: what changed meanwhile is news all the same.
	 */
	readonly #news = new PullRequestNews();
	#stopping?: AbortController;

	/** Settles when the previous run has wound down, so that a restart never overlaps with it. */
	#finished: Promise<void> = Promise.resolve();

	/** What was last logged about the connection, so that it is said once rather than at every attempt. */
	#logged?: string;

	constructor(options: SpecForgeMonitorOptions) {
		this.#options = options;
	}

	/**
	 * Gets what is currently known.
	 * @returns The snapshot.
	 */
	snapshot(): SpecForgeSnapshot {
		return this.#snapshot;
	}

	/**
	 * Tells where the server that is being watched listens.
	 * @returns Its port, or `undefined` while none is being watched.
	 */
	port(): number | undefined {
		return this.#connection?.watching ? this.#connection.port : undefined;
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

	/**
	 * Notes what the user is looking at: every listed pull request as it is now, which is what the keys show.
	 *
	 * Seeing it is a second step, for the caller to take once it knows that the user was shown SpecForge. Between
	 * the two the monitor may be stopped, since the keys can leave the page as SpecForge comes to the front, and a
	 * pull request may change: the first must not lose the look, and the second was not looked at.
	 * @returns Takes those pull requests for seen as they were: none of them counts as updated until it changes
	 * again. Does nothing when no numbers were known at the look.
	 */
	look(): () => void {
		const looked = this.#snapshot.status === "ok" ? this.#connection?.listed : undefined;
		return () => {
			if (looked === undefined) {
				return;
			}

			this.#news.acknowledge(looked);

			// What is listed by now may differ from what was looked at, so it is counted again.
			const listed = this.#connection?.listed;
			if (listed !== undefined && this.#snapshot.status === "ok") {
				this.#publish({ ...this.#snapshot, updated: this.#news.take(listed) });
			}
		};
	}

	/** Starts watching the server, and keeps looking for it while it is not there. */
	start(): void {
		if (this.#stopping === undefined) {
			const { signal } = (this.#stopping = new AbortController());
			this.#finished = this.#finished
				.then(() => this.#run(signal))
				.catch((error: unknown) => void this.#options.log.error("Stopped watching SpecForge", error));
		}
	}

	/** Stops watching. What was known is dropped at once. */
	stop(): void {
		this.#stopping?.abort();
		this.#stopping = undefined;
		this.#disconnect({ status: "loading" });
	}

	/**
	 * Watches the server until told to stop, connecting again whenever the connection ends.
	 * @param stopping Aborted when the monitor is stopped.
	 */
	async #run(stopping: AbortSignal): Promise<void> {
		const { log, retryMs } = this.#options;
		while (!stopping.aborted) {
			let webOff = false;
			try {
				await this.#watch(stopping);
				if (!stopping.aborted) {
					this.#note("its event stream ended");
				}
			} catch (error) {
				if (error instanceof SpecForgeError) {
					webOff = error.code === "webOff";
					this.#note(error.message);
				} else {
					log.error("Failed to watch SpecForge", error);
				}
			}

			if (stopping.aborted) {
				// Stopping has dropped what was known already; why this attempt failed is nothing to show now.
				return;
			}

			this.#disconnect({ status: "offline", webOff });
			try {
				// Must not keep the process alive by itself; see `send`.
				await sleep(retryMs, undefined, { signal: stopping, ref: false });
			} catch {
				// Stopped.
			}
		}
	}

	/**
	 * Connects to the server and reads the numbers at every event until the stream ends.
	 * @param stopping Aborted when the monitor is stopped.
	 * @throws {SpecForgeError} When the server cannot be watched, or the connection fails.
	 */
	async #watch(stopping: AbortSignal): Promise<void> {
		const { rereadMs, silenceTimeoutMs } = this.#options;

		const settings = await this.#settings();
		if (stopping.aborted) {
			// Stopped while the file was being read; a signal that has fired already would not fire below.
			return;
		}

		const controller = new AbortController();
		const connection: Connection = { port: settings.port, controller, reading: false, again: false, watching: false };
		this.#connection = connection;
		stopping.addEventListener("abort", () => controller.abort(), { signal: controller.signal });

		// Silence means a dead connection: the server sends a heartbeat even when nothing happens.
		const watchdog = setTimeout(() => controller.abort(new SpecForgeError("its event stream went silent")), silenceTimeoutMs);
		watchdog.unref();

		// The server drops events for a reader that falls behind, so the numbers are also read now and then.
		const reread = setInterval(() => this.#schedule(connection), rereadMs);
		reread.unref();

		try {
			let response: AsyncIterable<Buffer>;
			try {
				response = await events(settings.port, controller.signal);
			} catch (error) {
				// Nothing listens, and the settings say why: more use to the user than "not running".
				if (error instanceof SpecForgeError && error.code === "refused" && settings.enabled === false) {
					throw new SpecForgeError("its web UI is switched off in its settings", "webOff");
				}

				throw error;
			}

			// The stream is open, and from here on nothing is missed: this is the moment to ask where things stand.
			this.#schedule(connection);

			const parser = new SseParser();
			const decoder = new TextDecoder();
			for await (const chunk of response) {
				watchdog.refresh();
				if (parser.push(decoder.decode(chunk, { stream: true })).length > 0) {
					this.#schedule(connection);
				}
			}
		} catch (error) {
			if (stopping.aborted) {
				return;
			}

			// When the connection was given up on purpose, the reason for that says more than how the stream failed.
			const reason: unknown = controller.signal.reason;
			if (reason instanceof SpecForgeError) {
				throw reason;
			}

			throw error instanceof SpecForgeError ? error : new SpecForgeError("its event stream failed");
		} finally {
			clearTimeout(watchdog);
			clearInterval(reread);
		}
	}

	/**
	 * Reads from SpecForge's settings where its server is.
	 * @returns What the settings say; the default port when there are none.
	 */
	async #settings(): Promise<ServerSettings> {
		try {
			return parseSettings(await readFile(this.#options.settingsPath, "utf8"));
		} catch {
			// The usual case on a machine where SpecForge has never run. Its standalone server may still be there.
			return parseSettings(undefined);
		}
	}

	/**
	 * Makes sure the numbers are read after this moment: at once, or as soon as the last reading is long enough
	 * ago. However many times this is called meanwhile, one reading follows.
	 * @param connection The connection to read over.
	 */
	#schedule(connection: Connection): void {
		if (this.#connection !== connection || connection.controller.signal.aborted) {
			return;
		}

		if (connection.reading) {
			// That reading may have asked before what happened just now.
			connection.again = true;
			return;
		}

		if (connection.timer !== undefined) {
			return;
		}

		const since = connection.lastRead === undefined ? undefined : performance.now() - connection.lastRead;
		const wait = since === undefined ? 0 : Math.max(0, this.#options.minReadGapMs - since);
		connection.timer = setTimeout(() => {
			connection.timer = undefined;
			void this.#read(connection);
		}, wait);
		// Must not keep the process alive by itself; see `send`.
		connection.timer.unref();
	}

	/**
	 * Reads the numbers and takes them in. Never rejects: a reading that fails ends the connection, which is then
	 * made again from the start.
	 * @param connection The connection to read over.
	 */
	async #read(connection: Connection): Promise<void> {
		const { log } = this.#options;
		if (this.#connection !== connection || connection.controller.signal.aborted) {
			return;
		}

		connection.reading = true;
		connection.lastRead = performance.now();
		try {
			const { changes, github, bitbucket } = await this.#ask(connection);
			if (this.#connection !== connection || connection.controller.signal.aborted) {
				return;
			}

			// Only an answer that is taken in may tell what the user has not seen yet.
			const waiting = waitingOn(github, bitbucket);
			const { listed, open, signals } = listPullRequests(github, bitbucket);
			connection.listed = signals;
			const snapshot: SpecForgeSnapshot = {
				status: "ok",
				changes,
				waiting: waiting.reviewRequested + waiting.changesRequested + waiting.failingChecks,
				open,
				updated: this.#news.take(signals),
				listed,
			};

			// Only now is the server being watched: an open stream alone does not make it SpecForge's.
			connection.watching = true;
			this.#log(`Watching SpecForge at http://127.0.0.1:${connection.port}`);
			this.#publish(snapshot);
		} catch (error) {
			if (!(error instanceof SpecForgeError)) {
				log.error("Failed to handle what SpecForge answered", error);
			}

			// Whatever the numbers are is now unknown: start over rather than show the last ones.
			connection.controller.abort(error instanceof SpecForgeError ? error : new SpecForgeError("what it answered could not be handled"));
		} finally {
			connection.reading = false;
			if (connection.again) {
				connection.again = false;
				this.#schedule(connection);
			}
		}
	}

	/**
	 * Asks the server for the number of changes and the lists of pull requests.
	 * @param connection The connection to ask over.
	 * @returns What it answered; `undefined` for a list it declined to give.
	 * @throws {SpecForgeError} When the server does not say how many changes are in flight.
	 */
	async #ask(connection: Connection): Promise<{ changes: number; github: unknown; bitbucket: unknown }> {
		const ask = (command: string): Promise<unknown> => {
			const timeout = AbortSignal.timeout(this.#options.requestTimeoutMs);
			return invoke(connection.port, command, AbortSignal.any([connection.controller.signal, timeout]));
		};

		// A SpecForge from before it followed pull requests declines these two commands. It still counts changes.
		const optional = async (command: string): Promise<unknown> => {
			try {
				return await ask(command);
			} catch (error) {
				if (error instanceof SpecForgeError && error.code === "declined") {
					return undefined;
				}

				throw error;
			}
		};

		const [changes, github, bitbucket] = await Promise.all([
			ask("get_active_count"),
			optional("get_github_pull_requests"),
			optional("get_bitbucket_pull_requests"),
		]);
		if (typeof changes !== "number" || !Number.isInteger(changes) || changes < 0) {
			throw new SpecForgeError("it did not say how many changes are in flight");
		}

		return { changes, github, bitbucket };
	}

	/**
	 * Takes a snapshot in, and tells the subscribers when it differs from the last one.
	 * @param snapshot The snapshot.
	 */
	#publish(snapshot: SpecForgeSnapshot): void {
		if (JSON.stringify(snapshot) === JSON.stringify(this.#snapshot)) {
			return;
		}

		this.#snapshot = snapshot;
		if (snapshot.status === "ok") {
			const { changes, waiting, open, updated, listed } = snapshot;
			const pullRequests = listed ? `${open} open, ${waiting} waiting, ${updated} updated` : "not listed";
			this.#options.log.info(`SpecForge: ${changes} in flight; pull requests: ${pullRequests}`);
		}

		for (const listener of this.#listeners) {
			try {
				listener();
			} catch (error) {
				this.#options.log.error("A SpecForge subscriber failed", error);
			}
		}
	}

	/**
	 * Ends the current connection, and drops the numbers: what they are is no longer known.
	 * @param snapshot What is known instead: that the server is out of reach, or nothing yet.
	 */
	#disconnect(snapshot: SpecForgeSnapshot): void {
		const connection = this.#connection;
		this.#connection = undefined;
		connection?.controller.abort();
		clearTimeout(connection?.timer);
		this.#publish(snapshot);
	}

	/**
	 * Logs why the server is not being watched, unless that was the last thing logged.
	 * @param problem The reason; completes the sentence "Not watching SpecForge: ...".
	 */
	#note(problem: string): void {
		this.#log(`Not watching SpecForge: ${problem}; will keep trying`);
	}

	/**
	 * Logs a line about the connection, unless it was the last one logged: a key that comes and goes with the
	 * pages of the deck would otherwise say the same thing at every turn.
	 * @param message The line.
	 */
	#log(message: string): void {
		if (this.#logged !== message) {
			this.#logged = message;
			this.#options.log.info(message);
		}
	}
}
