import { describe, expect, it } from "vitest";

import { reapSessions } from "./reaper";
import { SessionStore } from "./session-store";

const HOUR = 60 * 60 * 1000;
const STARTED = "Sat Dec 26 12:00:00 2026";

/** Builds a store holding a running session per id, all last heard from at time zero. */
function storeWith(...ids: string[]): SessionStore {
	const store = new SessionStore({ now: () => 0 });
	for (const id of ids) {
		store.apply({ hook_event_name: "UserPromptSubmit", session_id: id });
	}

	return store;
}

describe("reapSessions", () => {
	it("removes a session whose process is gone, without waiting for a timeout", async () => {
		const store = storeWith("dead", "alive");
		store.setProcess("dead", { pid: 100, startedAt: STARTED });
		store.setProcess("alive", { pid: 200, startedAt: STARTED });

		const reaped = await reapSessions(store, {
			lookup: async (pids) => {
				expect(pids.sort()).toEqual([100, 200]);
				return new Map([[200, { startedAt: STARTED }]]);
			},
			now: 1_000,
			untrackedTtlMs: 2 * HOUR,
		});

		expect(reaped.map(({ session, reason }) => [session.id, reason])).toEqual([["dead", "process-gone"]]);
		expect(store.snapshot().counts).toMatchObject({ running: 1, total: 1 });
	});

	it("removes a session whose pid now belongs to another process", async () => {
		const store = storeWith("reused");
		store.setProcess("reused", { pid: 100, startedAt: STARTED });

		const reaped = await reapSessions(store, {
			lookup: async () => new Map([[100, { startedAt: "Sat Dec 26 18:30:00 2026" }]]),
			now: 1_000,
			untrackedTtlMs: 2 * HOUR,
		});

		expect(reaped).toHaveLength(1);
		expect(store.snapshot().counts.total).toBe(0);
	});

	it("never removes a session with a live process on time alone", async () => {
		const store = storeWith("patient");
		store.setProcess("patient", { pid: 100, startedAt: STARTED });

		const reaped = await reapSessions(store, {
			lookup: async () => new Map([[100, { startedAt: STARTED }]]),
			now: 48 * HOUR,
			untrackedTtlMs: 2 * HOUR,
		});

		expect(reaped).toEqual([]);
		expect(store.snapshot().counts.total).toBe(1);
	});

	it("removes nothing when processes cannot be looked up", async () => {
		const store = storeWith("tracked", "untracked");
		store.setProcess("tracked", { pid: 100, startedAt: STARTED });

		await expect(
			reapSessions(store, {
				lookup: async () => {
					throw new Error("ps failed");
				},
				now: 48 * HOUR,
				untrackedTtlMs: 2 * HOUR,
			}),
		).rejects.toThrow("ps failed");
		expect(store.snapshot().counts.total).toBe(2);
	});

	it("falls back to time for a session whose process is unknown", async () => {
		const store = storeWith("untracked");
		const options = {
			lookup: async () => {
				throw new Error("no process to look up");
			},
			untrackedTtlMs: 2 * HOUR,
		};

		expect(await reapSessions(store, { ...options, now: 2 * HOUR })).toEqual([]);

		const reaped = await reapSessions(store, { ...options, now: 2 * HOUR + 1 });
		expect(reaped.map(({ session, reason }) => [session.id, reason])).toEqual([["untracked", "stale"]]);
		expect(store.snapshot().counts.total).toBe(0);
	});

	it("leaves the sessions of other agents to whoever reports them", async () => {
		const store = storeWith("untracked");
		// No process, and silent for days: an OpenCode session that waits on a prompt is exactly that.
		store.report({ id: "ses_1", agent: "opencode", state: "waiting", cwd: "/work/project" });

		const reaped = await reapSessions(store, {
			lookup: async () => new Map(),
			now: 48 * HOUR,
			untrackedTtlMs: 2 * HOUR,
		});

		expect(reaped.map(({ session }) => session.id)).toEqual(["untracked"]);
		expect(store.get("ses_1")?.state).toBe("waiting");
	});

	it("leaves alone a session that changed while processes were being looked up", async () => {
		const store = storeWith("ended", "restarted");
		store.setProcess("ended", { pid: 100, startedAt: STARTED });
		store.setProcess("restarted", { pid: 200, startedAt: STARTED });

		const reaped = await reapSessions(store, {
			lookup: async () => {
				// While ps runs, one session ends by itself and the other is found to belong to a new process.
				store.remove("ended");
				store.setProcess("restarted", { pid: 300, startedAt: STARTED });
				return new Map();
			},
			now: 1_000,
			untrackedTtlMs: 2 * HOUR,
		});

		expect(reaped).toEqual([]);
		expect(store.get("restarted")).toBeDefined();
	});

	it("notifies subscribers, so that the key is redrawn", async () => {
		const store = storeWith("dead");
		store.setProcess("dead", { pid: 100, startedAt: STARTED });
		const totals: number[] = [];
		store.subscribe((snapshot) => totals.push(snapshot.counts.total));

		await reapSessions(store, { lookup: async () => new Map(), now: 1_000, untrackedTtlMs: 2 * HOUR });
		expect(totals).toEqual([0]);
	});
});
