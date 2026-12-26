import { record, text } from "./json";

/** An event of OpenCode's service, as it arrives on the event stream. Only what the tracker reads is listed. */
export type OpenCodeEvent = {
	/** Event type, for example `session.execution.started`. */
	type: string;

	/** Payload; its shape depends on the type. */
	data?: unknown;
};

/** What is known about an OpenCode session, whether or not it is doing anything. */
export type SessionInfo = {
	/** The session this one was started from as a subagent; `undefined` for a session the user started. */
	parentID?: string;

	/** Directory the session works in. */
	directory?: string;
};

/** A session the user started that is busy, together with the subagent sessions below it. */
export type TrackedSession = {
	/** Id of the session the user started. */
	id: string;

	/** `waiting` when the session or one of its subagents has a prompt open, `running` otherwise. */
	state: "running" | "waiting";

	/** Directory the session works in; an empty string when unknown. */
	cwd: string;
};

/**
 * The event types the tracker reads. The stream is asked for these alone, so that what a session says, and what
 * its tools take in and put out, is never sent to the plugin in the first place. Two of them do describe what the
 * session is about to do (`permission.asked` names the command, `form.created` the question); the tracker reads
 * their ids and nothing else.
 */
export const TRACKED_EVENT_TYPES = [
	"session.created",
	"session.moved",
	"session.deleted",
	"session.execution.started",
	"session.execution.succeeded",
	"session.execution.failed",
	"session.execution.interrupted",
	"permission.asked",
	"permission.replied",
	"form.created",
	"form.replied",
	"form.cancelled",
] as const;

/** The longest chain of subagents that is followed; guards against a loop in what the service reports. */
const MAX_DEPTH = 32;

/**
 * Works out what OpenCode's sessions are doing from the events of its service.
 *
 * OpenCode runs a subagent as a session of its own, linked to the one that started it. To the person at the
 * keyboard the two are one piece of work, so a session and everything below it count as one: running while any of
 * them has a turn in progress, waiting while any of them has a prompt open.
 *
 * A session that is doing nothing is not tracked. OpenCode keeps every session forever and does not say whether
 * one is open in a terminal, so there is no telling an idle session from one that was finished weeks ago.
 *
 * The tracker performs no I/O. Whoever feeds it looks up the sessions it does not know yet, see
 * {@link OpenCodeTracker.subjectOf}; until then such a session counts as one the user started.
 */
export class OpenCodeTracker {
	readonly #info = new Map<string, SessionInfo>();

	/** Sessions with a turn in progress, in the order they started. */
	readonly #running = new Set<string>();

	/** The session each open prompt belongs to, by prompt key, in the order they were raised. */
	readonly #blockers = new Map<string, string>();

	/**
	 * Determines which session an event can make busy. That session, and the sessions above it, should be known
	 * before the event is applied, or a subagent is taken for a session of its own.
	 * @param event The event.
	 * @returns The session id, or `undefined` when the event cannot make a session busy.
	 */
	static subjectOf(event: OpenCodeEvent): string | undefined {
		const data = record(event.data);
		switch (event.type) {
			case "session.execution.started":
			case "permission.asked":
				return text(data.sessionID);
			case "form.created":
				return text(record(data.form).sessionID);
			default:
				return undefined;
		}
	}

	/**
	 * Determines whether a session has been described, by {@link OpenCodeTracker.learn} or by a `session.created`
	 * event.
	 * @param id Session id.
	 * @returns `true` when it has.
	 */
	knows(id: string): boolean {
		return this.#info.has(id);
	}

	/**
	 * Gets the session a subagent session was started from.
	 * @param id Session id.
	 * @returns The parent's id, or `undefined` when the session has none or is not known.
	 */
	parentOf(id: string): string | undefined {
		return this.#info.get(id)?.parentID;
	}

	/**
	 * Records what a session is: where it works and which session started it.
	 * @param id Session id.
	 * @param info What is known about it.
	 */
	learn(id: string, info: SessionInfo): void {
		this.#info.set(id, { parentID: info.parentID, directory: info.directory });
	}

	/**
	 * Applies an event. Events of other types, and events that lack what they should carry, are ignored.
	 * @param event The event.
	 */
	apply(event: OpenCodeEvent): void {
		const data = record(event.data);
		const sessionID = text(data.sessionID);

		switch (event.type) {
			case "session.created":
				if (sessionID) {
					this.learn(sessionID, { parentID: text(data.parentID), directory: text(record(data.location).directory) });
				}
				break;

			case "session.moved": {
				const directory = text(record(data.location).directory);
				const known = sessionID ? this.#info.get(sessionID) : undefined;
				if (known && directory) {
					known.directory = directory;
				}
				break;
			}

			case "session.deleted":
				if (sessionID) {
					this.#running.delete(sessionID);
					this.#unblock(sessionID);
					this.#info.delete(sessionID);
				}
				break;

			case "session.execution.started":
				if (sessionID) {
					this.#running.add(sessionID);
				}
				break;

			case "session.execution.succeeded":
			case "session.execution.failed":
			case "session.execution.interrupted":
				if (sessionID) {
					this.#running.delete(sessionID);
					// A turn that is over waits for nothing, whether or not its prompts were answered first. Forgetting
					// a prompt by mistake corrects itself at the next event; keeping one by mistake never would.
					this.#unblock(sessionID);
				}
				break;

			case "permission.asked": {
				const id = text(data.id);
				if (id && sessionID) {
					this.#block(`permission|${id}`, sessionID);
				}
				break;
			}

			case "permission.replied": {
				const id = text(data.requestID);
				if (id) {
					this.#blockers.delete(`permission|${id}`);
				}
				break;
			}

			case "form.created": {
				const form = record(data.form);
				const id = text(form.id);
				const owner = text(form.sessionID);
				if (id && owner) {
					this.#block(`form|${id}`, owner);
				}
				break;
			}

			case "form.replied":
			case "form.cancelled": {
				const id = text(data.id);
				if (id) {
					this.#blockers.delete(`form|${id}`);
				}
				break;
			}

			default:
				break;
		}
	}

	/**
	 * Gets the sessions that are busy: one entry per session the user started, covering its subagents.
	 * @returns The sessions that are running or waiting.
	 */
	sessions(): TrackedSession[] {
		const states = new Map<string, TrackedSession["state"]>();
		for (const id of this.#running) {
			states.set(this.#rootOf(id), "running");
		}
		for (const owner of this.#blockers.values()) {
			states.set(this.#rootOf(owner), "waiting");
		}

		return [...states].map(([id, state]) => ({ id, state, cwd: this.#info.get(id)?.directory ?? "" }));
	}

	/** Forgets everything, as when the connection to the service is lost and nothing it said can be relied on. */
	reset(): void {
		this.#info.clear();
		this.#running.clear();
		this.#blockers.clear();
	}

	/**
	 * Records an open prompt; one that is already known keeps its place.
	 * @param key Key identifying the prompt.
	 * @param sessionID The session it belongs to.
	 */
	#block(key: string, sessionID: string): void {
		if (!this.#blockers.has(key)) {
			this.#blockers.set(key, sessionID);
		}
	}

	/**
	 * Removes every prompt of a session.
	 * @param sessionID The session.
	 */
	#unblock(sessionID: string): void {
		for (const [key, owner] of this.#blockers) {
			if (owner === sessionID) {
				this.#blockers.delete(key);
			}
		}
	}

	/**
	 * Finds the session the user started above a session.
	 * @param id Session id.
	 * @returns The topmost known session; the session itself when it has no parent or is not known.
	 */
	#rootOf(id: string): string {
		let current = id;
		for (let depth = 0; depth < MAX_DEPTH; depth++) {
			const parent = this.#info.get(current)?.parentID;
			if (parent === undefined) {
				return current;
			}

			current = parent;
		}

		// A loop: fall back to the session itself rather than to wherever the walk happened to stop.
		return id;
	}
}
