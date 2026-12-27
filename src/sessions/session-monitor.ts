import type { HookRequest, Log } from "../server/hook-server";
import { describeProcesses, describeSessionProcess } from "./processes";
import { reapSessions } from "./reaper";
import type { SessionStore } from "./session-store";
import { shortId } from "./short-id";

/** Options of {@link SessionMonitor}. */
export type SessionMonitorOptions = {
	/** How often dead sessions are reaped, in milliseconds. */
	reapIntervalMs: number;

	/** How long a session without a known process may go without events, in milliseconds. */
	untrackedTtlMs: number;

	log: Log;
};

/**
 * Feeds Claude Code's hook events into the store, and keeps the store honest about sessions that end without saying
 * so: it records the Claude Code process behind each session and removes the session once that process is gone.
 */
export class SessionMonitor {
	readonly #store: SessionStore;
	readonly #options: SessionMonitorOptions;
	/** Pids being verified, by session id, so that a burst of events starts a single lookup. */
	readonly #verifying = new Map<string, number>();
	#timer?: NodeJS.Timeout;
	#reaping = false;

	constructor(store: SessionStore, options: SessionMonitorOptions) {
		this.#store = store;
		this.#options = options;
	}

	/** Starts reaping dead sessions periodically. */
	start(): void {
		if (this.#timer === undefined) {
			this.#timer = setInterval(() => void this.#reap(), this.#options.reapIntervalMs);
			// Must not keep the process alive by itself; see HookServer.
			this.#timer.unref();
		}
	}

	/** Stops reaping. */
	stop(): void {
		clearInterval(this.#timer);
		this.#timer = undefined;
	}

	/**
	 * Handles a hook event.
	 * @param request The event and what is known about its sender.
	 */
	handle(request: HookRequest): void {
		const { event, reportedPid } = request;
		const { log } = this.#options;
		const id = event.session_id;

		const previous = this.#store.get(id);
		const before = previous?.state;
		const after = this.#store.apply(event);
		const unseen = this.#store.get(id)?.unseenSince !== undefined;
		if (before !== after || unseen !== (previous?.unseenSince !== undefined)) {
			// Payloads hold prompts and tool input: log what happened, never the payload.
			const mark = unseen ? ", unseen" : "";
			log.info(`${shortId(id)} ${before ?? "new"} -> ${after ?? "ended"}${mark} (${describe(request)})`);
		} else {
			log.debug(`${shortId(id)} ${after ?? "unknown"} (${describe(request)})`);
		}

		// A session keeps its id when it is resumed in another process, so follow the pid rather than set it once.
		if (
			after !== undefined &&
			reportedPid !== undefined &&
			this.#store.get(id)?.process?.pid !== reportedPid &&
			this.#verifying.get(id) !== reportedPid
		) {
			void this.#identify(id, reportedPid);
		}
	}

	/**
	 * Records the process that owns a session, once it is confirmed to be a running Claude Code process.
	 * @param id Session id.
	 * @param pid Pid reported by the session's hook.
	 */
	async #identify(id: string, pid: number): Promise<void> {
		const { log } = this.#options;
		this.#verifying.set(id, pid);
		try {
			const process = await describeSessionProcess(pid);
			if (this.#verifying.get(id) !== pid) {
				// A newer pid was reported while this one was being looked up.
				return;
			}

			if (process) {
				this.#store.setProcess(id, process);
				log.info(`${shortId(id)} is process ${process.pid}${process.tty ? ` on ${process.tty}` : ""}`);
			} else {
				log.warn(`${shortId(id)} reported pid ${pid}, which is not a running Claude Code process`);
			}
		} catch (error) {
			log.warn(`${shortId(id)} failed to identify the process`, error);
		} finally {
			if (this.#verifying.get(id) === pid) {
				this.#verifying.delete(id);
			}
		}
	}

	/** Removes the sessions whose process is gone, or that have gone stale. */
	async #reap(): Promise<void> {
		if (this.#reaping) {
			return;
		}

		this.#reaping = true;
		try {
			const reaped = await reapSessions(this.#store, {
				lookup: describeProcesses,
				now: Date.now(),
				untrackedTtlMs: this.#options.untrackedTtlMs,
			});
			for (const { session, reason } of reaped) {
				this.#options.log.info(`${shortId(session.id)} ${session.state} -> removed (${reason})`);
			}
		} catch (error) {
			this.#options.log.error("Failed to reap sessions", error);
		} finally {
			this.#reaping = false;
		}
	}
}

/**
 * Describes an event for the log without revealing its content.
 * @param request The event.
 * @returns The event name with its distinguishing detail.
 */
function describe({ event }: HookRequest): string {
	const detail = event.notification_type ?? event.tool_name ?? event.source;
	const tasks = Array.isArray(event.background_tasks) ? event.background_tasks.length : 0;
	const wakeups = Array.isArray(event.session_crons) ? event.session_crons.length : 0;
	const pending =
		(tasks > 0 ? `, ${tasks} background task${tasks === 1 ? "" : "s"} in flight` : "") +
		(wakeups > 0 ? `, ${wakeups} wakeup${wakeups === 1 ? "" : "s"} scheduled` : "");
	return `${event.hook_event_name}${detail ? `:${detail}` : ""}${event.agent_id ? " in subagent" : ""}${pending}`;
}
