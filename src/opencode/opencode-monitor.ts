import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

import type { Log } from "../server/hook-server";
import type { SessionStore } from "../sessions/session-store";
import { shortId } from "../sessions/short-id";
import { list, record, text } from "./json";
import {
	get,
	getJson,
	parseRegistration,
	ServiceError,
	type ServiceRegistration,
	statusError,
	verifyRegistration,
} from "./service";
import { SseParser } from "./sse";
import { type OpenCodeEvent, OpenCodeTracker, type SessionInfo, TRACKED_EVENT_TYPES } from "./tracker";

/** Options of {@link OpenCodeMonitor}. */
export type OpenCodeMonitorOptions = {
	/** Absolute path of the file in which OpenCode's background service registers itself. */
	registrationPath: string;

	/** Delay before looking for the service again after it could not be reached or the connection ended, in ms. */
	retryMs: number;

	/**
	 * How long the event stream may stay silent before the connection is taken for dead, in milliseconds. The
	 * service sends a heartbeat every 15 seconds or so.
	 */
	silenceTimeoutMs: number;

	/** Time limit of each request other than the event stream, in milliseconds. */
	requestTimeoutMs: number;

	/**
	 * Makes sure a registration still belongs to a running service before the password is sent to its address,
	 * and returns it with the address to use; rejects with a {@link ServiceError} when it does not, or when that
	 * cannot be told. Replaceable for tests.
	 */
	verify?: (registration: ServiceRegistration) => Promise<ServiceRegistration>;

	log: Log;
};

/** A connection to the service, and everything that is only valid while it lasts. */
type Connection = {
	registration: ServiceRegistration;

	/** Ends the connection and every request made on its behalf. */
	controller: AbortController;
};

/**
 * Keeps the store up to date about OpenCode's sessions.
 *
 * Nothing has to be installed into OpenCode for this. Its sessions all run in one background service, which
 * registers where it listens in a file only the user can read, and offers a stream of events for every session it
 * runs, whichever terminal or app a session was started from. The monitor listens to that stream.
 *
 * The stream promises nothing about what happened before it was opened or while it was down. So each time it
 * connects, the monitor first asks which sessions are busy and what they are waiting for; and each time the
 * connection is lost, it withdraws the OpenCode sessions from the store rather than show a state that may no longer
 * be true.
 */
export class OpenCodeMonitor {
	readonly #store: SessionStore;
	readonly #options: OpenCodeMonitorOptions;
	readonly #tracker = new OpenCodeTracker();

	/** The sessions currently in the store on this monitor's behalf, by id, each as it was last reported. */
	readonly #reported = new Map<string, string>();

	/** Work on events, done one at a time and in order: an event may have to wait for a session to be looked up. */
	#queue: Promise<void> = Promise.resolve();
	#connection?: Connection;
	#stopping?: AbortController;

	/** Settles when the previous run has wound down, so that a restart never overlaps with it. */
	#finished: Promise<void> = Promise.resolve();

	/** The last reason the service could not be watched, so that it is logged once rather than at every attempt. */
	#problem?: string;

	constructor(store: SessionStore, options: OpenCodeMonitorOptions) {
		this.#store = store;
		this.#options = options;
	}

	/** Starts watching the service, and keeps looking for it while it is not there. */
	start(): void {
		if (this.#stopping === undefined) {
			const { signal } = (this.#stopping = new AbortController());
			this.#finished = this.#finished
				.then(() => this.#run(signal))
				.catch((error: unknown) => void this.#options.log.error("Stopped watching OpenCode's service", error));
		}
	}

	/** Stops watching, and withdraws the OpenCode sessions from the store. */
	stop(): void {
		this.#stopping?.abort();
		this.#stopping = undefined;
		this.#connection?.controller.abort();
	}

	/**
	 * Watches the service until told to stop, connecting again whenever the connection ends.
	 * @param stopping Aborted when the monitor is stopped.
	 */
	async #run(stopping: AbortSignal): Promise<void> {
		const { log, retryMs } = this.#options;
		while (!stopping.aborted) {
			try {
				await this.#watch(stopping);
				if (!stopping.aborted) {
					this.#note("its event stream ended");
				}
			} catch (error) {
				if (error instanceof ServiceError) {
					this.#note(error.message);
				} else {
					log.error("Failed to watch OpenCode's service", error);
				}
			}

			this.#disconnect();
			try {
				// Must not keep the process alive by itself; see `get`.
				await sleep(retryMs, undefined, { signal: stopping, ref: false });
			} catch {
				// Stopped.
			}
		}
	}

	/**
	 * Connects to the service and reads its events until the stream ends.
	 * @param stopping Aborted when the monitor is stopped.
	 * @throws {ServiceError} When the service cannot be watched, or the connection fails.
	 */
	async #watch(stopping: AbortSignal): Promise<void> {
		const { log, registrationPath, silenceTimeoutMs } = this.#options;

		let content: string;
		try {
			content = await readFile(registrationPath, "utf8");
		} catch (error) {
			// The usual case on a machine where OpenCode is not used, or has never started its service.
			const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
			throw new ServiceError(missing ? "it has not registered a service" : "its registration file cannot be read");
		}

		const registration = await (this.#options.verify ?? verifyRegistration)(parseRegistration(content));
		if (stopping.aborted) {
			// Stopped while the file was being read or checked; a signal that has fired already would not fire below.
			return;
		}

		const controller = new AbortController();
		const connection: Connection = { registration, controller };
		this.#connection = connection;
		stopping.addEventListener("abort", () => controller.abort(), { signal: controller.signal });

		// Silence means a dead connection: the service sends a heartbeat even when nothing happens.
		const watchdog = setTimeout(() => controller.abort(new ServiceError("its event stream went silent")), silenceTimeoutMs);
		watchdog.unref();

		try {
			const query = TRACKED_EVENT_TYPES.map((type) => `types=${encodeURIComponent(type)}`).join("&");
			const response = await get(registration, `/api/event?${query}`, controller.signal, "text/event-stream");
			if (response.statusCode !== 200) {
				response.resume();
				throw statusError(response.statusCode);
			}

			const parser = new SseParser();
			const decoder = new TextDecoder();
			let synchronised = false;
			for await (const chunk of response as AsyncIterable<Buffer>) {
				watchdog.refresh();
				for (const data of parser.push(decoder.decode(chunk, { stream: true }))) {
					// The first event confirms that the stream is open: from here on nothing is missed, so this is
					// the moment to ask what was already going on.
					if (!synchronised) {
						synchronised = true;
						this.#enqueue(connection, "connected", async () => {
							await this.#synchronise(connection);
							// Only now is the service being watched: a stream alone does not tell what is going on.
							log.info(`Watching OpenCode's service at ${registration.url.origin}`);
							this.#problem = undefined;
						});
					}

					const event = parseEvent(data);
					if (event !== undefined && (TRACKED_EVENT_TYPES as readonly string[]).includes(event.type)) {
						this.#enqueue(connection, event.type, () => this.#handle(connection, event));
					}
				}
			}
		} catch (error) {
			if (stopping.aborted) {
				return;
			}

			// When the connection was given up on purpose, the reason for that says more than how the stream failed.
			const reason: unknown = controller.signal.reason;
			if (reason instanceof ServiceError) {
				throw reason;
			}

			throw error instanceof ServiceError ? error : new ServiceError("its event stream failed");
		} finally {
			clearTimeout(watchdog);
		}
	}

	/**
	 * Queues work that belongs to a connection, then brings the store in line with the tracker. Work that is still
	 * queued when its connection ends is dropped.
	 * @param connection The connection the work belongs to.
	 * @param reason What caused the work, for the log.
	 * @param work The work.
	 */
	#enqueue(connection: Connection, reason: string, work: () => Promise<void>): void {
		const current = (): boolean => this.#connection === connection && !connection.controller.signal.aborted;
		this.#queue = this.#queue.then(async () => {
			if (!current()) {
				return;
			}

			try {
				await work();
				if (current()) {
					this.#publish(reason);
				}
			} catch (error) {
				// Whatever was being worked out is now unknown: start over rather than carry on half informed.
				if (error instanceof ServiceError) {
					connection.controller.abort(error);
				} else {
					this.#options.log.error("Failed to handle what OpenCode's service reported", error);
					connection.controller.abort(new ServiceError("what it reported could not be handled"));
				}
			}
		});
	}

	/**
	 * Applies an event, after looking up the session it is about when that session is new to the tracker.
	 * @param connection The connection the event arrived on.
	 * @param event The event.
	 */
	async #handle(connection: Connection, event: OpenCodeEvent): Promise<void> {
		const subject = OpenCodeTracker.subjectOf(event);
		if (subject !== undefined) {
			await this.#identify(connection, subject);
		}

		this.#tracker.apply(event);
	}

	/**
	 * Asks the service which sessions are busy and what they are waiting for, and tells the tracker as if the
	 * events that led there had just arrived.
	 * @param connection The connection to ask over.
	 * @throws {ServiceError} When the service does not say which sessions are busy; nothing could be shown then.
	 */
	async #synchronise(connection: Connection): Promise<void> {
		const active = record(record(await this.#request(connection, "/api/session/active")).data);
		for (const id of Object.keys(active)) {
			await this.#identify(connection, id);
			this.#tracker.apply({ type: "session.execution.started", data: { sessionID: id } });

			try {
				const path = `/api/session/${encodeURIComponent(id)}`;
				for (const permission of list(record(await this.#request(connection, `${path}/permission`)).data)) {
					this.#tracker.apply({ type: "permission.asked", data: { id: permission.id, sessionID: id } });
				}
				for (const form of list(record(await this.#request(connection, `${path}/form`)).data)) {
					this.#tracker.apply({ type: "form.created", data: { form: { id: form.id, sessionID: id } } });
				}
			} catch (error) {
				if (connection.controller.signal.aborted) {
					throw error;
				}

				// One session that cannot be asked about must not hide all the others: it shows as running, and
				// its prompts show from the next one on.
				this.#options.log.warn(`OpenCode session ${shortId(id)} could not be asked what it is waiting for`);
			}
		}
	}

	/**
	 * Makes sure the tracker knows a session and the sessions above it, by asking the service about those it does
	 * not know. A session the service will not describe stays unknown, and is asked about again next time.
	 * @param connection The connection to ask over.
	 * @param id Session id.
	 */
	async #identify(connection: Connection, id: string): Promise<void> {
		let current: string | undefined = id;
		// The depth limit guards against a loop in what the service reports.
		for (let depth = 0; current !== undefined && depth < 16; depth++) {
			if (!this.#tracker.knows(current)) {
				let info: SessionInfo;
				try {
					const answer = await this.#request(connection, `/api/session/${encodeURIComponent(current)}`);
					const session = record(record(answer).data);
					info = { parentID: text(session.parentID), directory: text(record(session.location).directory) };
				} catch (error) {
					if (connection.controller.signal.aborted) {
						throw error;
					}

					this.#options.log.warn(`OpenCode session ${shortId(current)} could not be looked up`);
					return;
				}

				this.#tracker.learn(current, info);
			}

			current = this.#tracker.parentOf(current);
		}
	}

	/**
	 * Requests a JSON document from the service, within the time limit.
	 * @param connection The connection to ask over.
	 * @param path Path to request.
	 * @returns The parsed document.
	 */
	#request(connection: Connection, path: string): Promise<unknown> {
		const signal = AbortSignal.any([connection.controller.signal, AbortSignal.timeout(this.#options.requestTimeoutMs)]);
		return getJson(connection.registration, path, signal);
	}

	/**
	 * Brings the store in line with the tracker.
	 * @param reason What caused the change, for the log.
	 */
	#publish(reason: string): void {
		const { log } = this.#options;
		const busy = this.#tracker.sessions();
		const ids = new Set(busy.map((session) => session.id));

		for (const id of this.#reported.keys()) {
			if (!ids.has(id)) {
				this.#withdraw(id, reason);
			}
		}

		for (const session of busy) {
			// Most events change one session at most; the others are left alone.
			const current = `${session.state} ${session.cwd}`;
			if (this.#reported.get(session.id) === current) {
				continue;
			}

			const before = this.#store.get(session.id)?.state;
			const after = this.#store.report({ ...session, agent: "opencode" });
			if (after === undefined) {
				continue;
			}

			this.#reported.set(session.id, current);
			if (before !== after) {
				log.info(`${shortId(session.id)} ${before ?? "new"} -> ${after} (${reason})`);
			}
		}
	}

	/**
	 * Removes a session from the store.
	 * @param id Session id.
	 * @param reason Why, for the log.
	 */
	#withdraw(id: string, reason: string): void {
		const state = this.#store.get(id)?.state;
		this.#reported.delete(id);
		if (this.#store.remove(id)) {
			this.#options.log.info(`${shortId(id)} ${state} -> done (${reason})`);
		}
	}

	/** Ends the current connection, and withdraws every OpenCode session: what they are doing is no longer known. */
	#disconnect(): void {
		this.#connection?.controller.abort();
		this.#connection = undefined;
		this.#tracker.reset();
		for (const id of [...this.#reported.keys()]) {
			this.#withdraw(id, "disconnected");
		}
	}

	/**
	 * Logs why the service is not being watched, unless that was the last thing logged.
	 * @param problem The reason; completes the sentence "Not watching OpenCode's service: ...".
	 */
	#note(problem: string): void {
		if (this.#problem !== problem) {
			this.#problem = problem;
			this.#options.log.info(`Not watching OpenCode's service: ${problem}; will keep trying`);
		}
	}
}

/**
 * Parses the data of a stream event.
 * @param data The event's data.
 * @returns The event, or `undefined` when the data is not one.
 */
function parseEvent(data: string): OpenCodeEvent | undefined {
	try {
		const value: unknown = JSON.parse(data);
		const type = record(value).type;
		return typeof type === "string" ? { type, data: record(value).data } : undefined;
	} catch {
		return undefined;
	}
}
