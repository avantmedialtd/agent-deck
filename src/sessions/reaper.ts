import type { SessionStore } from "./session-store";
import type { Session } from "./types";

/** Start time of each live process, by pid. */
export type LiveProcesses = ReadonlyMap<number, { startedAt: string }>;

/** Why a session was reaped. */
export type ReapReason = "process-gone" | "stale";

/** Options of {@link reapSessions}. */
export type ReapOptions = {
	/** Looks up which of the given pids are alive. */
	lookup: (pids: number[]) => Promise<LiveProcesses>;

	/** Current time, in epoch milliseconds. */
	now: number;

	/** How long a session without a known process may go without events, in milliseconds. */
	untrackedTtlMs: number;
};

/**
 * Removes the Claude Code sessions that can no longer be alive. A terminal that is killed sends no `SessionEnd`, so:
 * - a session whose process is known is removed once that process is gone (or its pid belongs to another
 *   process, which shows as a different start time);
 * - a session whose process could not be identified is removed once it has been silent for too long.
 *
 * A session with a live process is never removed on time alone: a turn, or a prompt nobody has answered, can
 * legitimately last for hours without a single event.
 * @param store Store to reap.
 * @param options How to check processes, and the time limits.
 * @returns The sessions that were removed, with the reason.
 */
export async function reapSessions(
	store: SessionStore,
	options: ReapOptions,
): Promise<{ session: Session; reason: ReapReason }[]> {
	const { sessions } = store.snapshot();
	const pids = [...new Set(sessions.flatMap((session) => (session.process ? [session.process.pid] : [])))];
	const live = pids.length > 0 ? await options.lookup(pids) : new Map<number, { startedAt: string }>();

	const reaped: { session: Session; reason: ReapReason }[] = [];
	for (const session of sessions) {
		// The lookup is asynchronous: work from the session as it is now, not as it was before the lookup.
		const current = store.get(session.id);
		if (!current) {
			continue;
		}

		// Only Claude Code sessions are judged here. A session of another agent is reported, and withdrawn, by
		// whoever watches that agent; its silence means nothing, since nothing is heard from it between changes.
		if (current.agent !== "claude") {
			continue;
		}

		let reason: ReapReason | undefined;
		if (current.process) {
			// A process that was identified after the lookup started has not been checked yet.
			if (pids.includes(current.process.pid)) {
				const found = live.get(current.process.pid);
				if (!found || found.startedAt !== current.process.startedAt) {
					reason = "process-gone";
				}
			}
		} else if (options.now - current.lastEventAt > options.untrackedTtlMs) {
			reason = "stale";
		}

		if (reason && store.remove(current.id)) {
			reaped.push({ session: current, reason });
		}
	}

	return reaped;
}
