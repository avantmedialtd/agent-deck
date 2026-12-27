import { type FSWatcher, watch } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import type { Log } from "../server/hook-server";

/** What one of Claude Code's session records says about who is looking at a session. */
export type ViewerRecord = {
	/** Session id, as the hooks report it. */
	sessionId: string;

	/** Whether somebody has the session open. */
	watched: boolean;

	/** When the session's process started, in epoch milliseconds; 0 when the record does not say. */
	startedAt: number;
};

/** Options of {@link SessionViewers}. */
export type SessionViewersOptions = {
	/** Directory Claude Code keeps a record per running session in: `sessions` in its configuration directory. */
	directory: string;

	/** How often the records are read whether or not a change was noticed, in milliseconds. */
	pollMs: number;

	/** Invoked with the id of a session that somebody has just opened. */
	onWatched: (id: string) => void;

	log: Log;
};

/** A record's file is named after the pid of the session's process. */
const RECORD_FILE = /^\d+\.json$/;

/**
 * Reads one of Claude Code's session records.
 *
 * Only a background session says whether it is being looked at: its record carries `"unwatched": true` while it
 * runs out of sight, and loses the field for as long as it is open in a terminal (`claude attach`, or opened from
 * agent view). A session that was started in a terminal or in the desktop app has no such field, and its record
 * says nothing either way.
 * @param content Content of the record.
 * @returns What the record says; `null` when it says nothing, being that of another kind of session; `undefined`
 * when it is not a whole JSON document, as a record is while it is being written.
 */
export function readViewerRecord(content: string): ViewerRecord | null | undefined {
	let record: unknown;
	try {
		record = JSON.parse(content);
	} catch {
		return undefined;
	}

	if (record === null || typeof record !== "object") {
		return null;
	}

	const { sessionId, kind, unwatched, startedAt } = record as Record<string, unknown>;
	if (typeof sessionId !== "string" || sessionId === "" || kind !== "bg") {
		return null;
	}

	return { sessionId, watched: unwatched !== true, startedAt: typeof startedAt === "number" ? startedAt : 0 };
}

/**
 * Knows which of Claude Code's background sessions somebody has open, from the record Claude Code keeps of each
 * running session.
 *
 * Claude Code sends no event when a session is opened or left, so the records are the only place to learn it from.
 * They are watched for changes, and read at intervals as well in case a change goes unnoticed. Neither the records
 * nor their fields are documented: when they cannot be read, nothing is known about any session.
 */
export class SessionViewers {
	readonly #options: SessionViewersOptions;

	/** What each record said when it was last read, by file name. */
	readonly #records = new Map<string, ViewerRecord>();

	/** Whether each background session is open, by session id. */
	#watched = new Map<string, boolean>();
	#timer?: NodeJS.Timeout;
	#watcher?: FSWatcher;
	#reading = false;
	#again = false;
	#failed = false;

	constructor(options: SessionViewersOptions) {
		this.#options = options;
	}

	/** Starts following the records. */
	start(): void {
		if (this.#timer !== undefined) {
			return;
		}

		this.#timer = setInterval(() => void this.refresh(), this.#options.pollMs);
		// Must not keep the process alive by itself; see HookServer.
		this.#timer.unref();
		void this.refresh();
	}

	/** Stops following the records. */
	stop(): void {
		clearInterval(this.#timer);
		this.#timer = undefined;
		this.#watcher?.close();
		this.#watcher = undefined;
	}

	/**
	 * Tells whether somebody has a session open.
	 * @param id Session id.
	 * @returns `undefined` when the session is not a background session, or nothing is known about it.
	 */
	isWatched(id: string): boolean | undefined {
		return this.#watched.get(id);
	}

	/**
	 * Reads the records again, and reports the sessions that have been opened since they were last read. A call
	 * that arrives while they are being read makes them be read once more afterwards.
	 */
	async refresh(): Promise<void> {
		if (this.#reading) {
			this.#again = true;
			return;
		}

		this.#reading = true;
		try {
			do {
				this.#again = false;
				this.#follow();
				this.#apply(await this.#read());
			} while (this.#again);
		} finally {
			this.#reading = false;
		}
	}

	/** Watches the directory for changes, once it exists. */
	#follow(): void {
		if (this.#watcher !== undefined || this.#timer === undefined) {
			return;
		}

		try {
			const watcher = watch(this.#options.directory, { persistent: false }, () => void this.refresh());
			watcher.on("error", () => {
				// The directory is gone, say. The next reading at an interval looks for it again.
				watcher.close();
				if (this.#watcher === watcher) {
					this.#watcher = undefined;
				}
			});
			this.#watcher = watcher;
		} catch {
			// No such directory yet: Claude Code makes it when it first runs.
		}
	}

	/**
	 * Reads every record.
	 * @returns Whether each background session is open, by session id.
	 */
	async #read(): Promise<Map<string, boolean>> {
		const { directory, log } = this.#options;
		let names: string[];
		try {
			names = (await readdir(directory)).filter((name) => RECORD_FILE.test(name));
			this.#failed = false;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !this.#failed) {
				this.#failed = true;
				log.warn(`Cannot read Claude Code's session records in ${directory}; no session will show as unseen`, error);
			}

			names = [];
		}

		for (const name of [...this.#records.keys()]) {
			if (!names.includes(name)) {
				this.#records.delete(name);
			}
		}

		await Promise.all(
			names.map(async (name) => {
				let content: string;
				try {
					content = await readFile(join(directory, name), "utf8");
				} catch {
					// Gone between the listing and the reading: its session has ended.
					this.#records.delete(name);
					return;
				}

				// A record that was caught half-written keeps what it said before.
				const record = readViewerRecord(content);
				if (record === null) {
					this.#records.delete(name);
				} else if (record !== undefined) {
					this.#records.set(name, record);
				}
			}),
		);

		// A process that died without tidying up leaves its record behind, and the session may since have been
		// resumed in another: the record of the process that started last is the one that counts.
		const latest = new Map<string, ViewerRecord>();
		for (const record of this.#records.values()) {
			const known = latest.get(record.sessionId);
			if (known === undefined || record.startedAt >= known.startedAt) {
				latest.set(record.sessionId, record);
			}
		}

		return new Map([...latest].map(([id, record]) => [id, record.watched]));
	}

	/**
	 * Takes a reading, and reports the sessions that went from out of sight to open.
	 * @param watched Whether each background session is open, by session id.
	 */
	#apply(watched: Map<string, boolean>): void {
		const before = this.#watched;
		this.#watched = watched;
		for (const [id, open] of watched) {
			if (open && before.get(id) === false) {
				try {
					this.#options.onWatched(id);
				} catch (error) {
					this.#options.log.error("Failed to mark a session as seen", error);
				}
			}
		}
	}
}
